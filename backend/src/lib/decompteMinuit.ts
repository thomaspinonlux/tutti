/**
 * decompteMinuit.ts — feat/decompte-nouvel-an
 *
 * Thomas, 29/12/2026 : « que ça mette en pause la partie s'ils sont en train
 * de jouer et que le système nous propose de mettre le décompte en place dans
 * les 15 ou 20 secondes avant minuit […] on reprend au bout d'une minute la
 * partie sans doute ou un peu plus ».
 *
 * Le serveur est le seul à conduire le décompte d'une partie :
 * Thomas, 31/12/2026 : « on va pas couper à 20 secondes, mais plutôt à 30 ».
 *
 *   programmer → rien ne change jusqu'à `debut` (30 s avant minuit)
 *   debut      → la partie est mise en pause, tous les écrans affichent le décompte
 *   cible      → minuit, animation Bonne année
 *   reprise    → 90 s plus tard, la partie reprend seule (sauf « garder la pause »)
 *
 * La console le programme d'office à 23 h 55 ; un animateur peut l'annuler,
 * ou l'afficher plus tôt. L'état vit en mémoire : si le serveur redémarre, il
 * est perdu et la console le reprogramme.
 */

/** Le décompte s'affiche ce nombre de millisecondes avant minuit. */
export const AVANCE_MS = 30_000;
/** La partie reprend toute seule ce nombre de millisecondes après minuit. */
export const REPRISE_MS = 90_000;
/** Une partie gardée en pause est lâchée au bout d'une heure. */
const OUBLI_MS = 60 * 60 * 1000;

export interface EtatDecompte {
  /** Instants en millisecondes, heure du serveur. */
  debut: number;
  cible: number;
  /** Reprise automatique, ou null si l'animateur garde la pause. */
  reprise: number | null;
  repetition: boolean;
}

/** Ce que le décompte demande à la partie. Séparé pour pouvoir être essayé. */
export interface PiloteDecompte {
  /** Met en pause. Rend true si c'est NOUS qui avons mis la pause. */
  pauser: (sessionId: string) => Promise<boolean>;
  reprendre: (sessionId: string) => Promise<void>;
  diffuser: (sessionId: string, etat: EtatDecompte | null) => void;
}

interface Entree {
  etat: EtatDecompte;
  notrePause: boolean;
  minuteurs: NodeJS.Timeout[];
}

export class ConducteurDecompte {
  private readonly parties = new Map<string, Entree>();
  /** Minuit annulé par un animateur : on ne le reprogramme pas d'office. */
  private readonly refus = new Map<string, number>();

  constructor(
    private readonly pilote: PiloteDecompte,
    private readonly avanceMs = AVANCE_MS,
    private readonly repriseMs = REPRISE_MS,
  ) {}

  lire(sessionId: string): EtatDecompte | null {
    return this.parties.get(sessionId)?.etat ?? null;
  }

  /**
   * `des` : instant où le décompte s'affiche et où la partie se met en pause.
   * Par défaut 30 s avant minuit ; plus tôt si l'animateur l'affiche lui-même.
   */
  programmer(sessionId: string, cible: number, repetition = false, des?: number): EtatDecompte {
    const deja = this.parties.get(sessionId);
    const debut = Math.min(des ?? Infinity, cible - this.avanceMs);
    // Deux animateurs acceptent en même temps : le second ne relance rien.
    if (deja && Math.abs(deja.etat.cible - cible) < 1000 && deja.etat.debut <= debut) {
      return deja.etat;
    }
    this.refus.delete(sessionId);
    const etat: EtatDecompte = { debut, cible, reprise: cible + this.repriseMs, repetition };
    if (deja) deja.minuteurs.forEach(clearTimeout);
    const entree: Entree = { etat, notrePause: deja?.notrePause ?? false, minuteurs: [] };
    this.parties.set(sessionId, entree);
    // La pause est redemandée juste avant minuit : un morceau lancé pendant le
    // décompte relâche la pause (gameplayCore), et la musique couvrirait tout.
    for (const quand of [debut, cible - this.avanceMs / 2, cible - this.avanceMs / 20]) {
      this.a(entree, quand, () => this.pause(sessionId, entree));
    }
    this.a(entree, etat.reprise!, () => this.terminer(sessionId, entree));
    this.pilote.diffuser(sessionId, etat);
    return etat;
  }

  /**
   * Programmation d'office, sans geste (31/12 : « tu programmes un switch […]
   * 30 secondes avant minuit »). Sans effet si un animateur a annulé ce minuit-là.
   */
  programmerDOffice(sessionId: string, cible: number): EtatDecompte | null {
    if (this.refus.get(sessionId) === cible) return this.lire(sessionId);
    return this.programmer(sessionId, cible);
  }

  /** Plus de reprise automatique : la partie reste en pause. */
  garderPause(sessionId: string): EtatDecompte | null {
    const e = this.parties.get(sessionId);
    if (!e) return null;
    e.minuteurs.forEach(clearTimeout);
    e.minuteurs = [];
    e.etat = { ...e.etat, reprise: null };
    // Avant minuit, la pause doit quand même tomber à l'heure.
    this.a(e, e.etat.debut, () => this.pause(sessionId, e));
    this.a(e, e.etat.cible + OUBLI_MS, async () => {
      if (this.parties.get(sessionId) !== e) return;
      this.parties.delete(sessionId);
      this.pilote.diffuser(sessionId, null);
    });
    this.pilote.diffuser(sessionId, e.etat);
    return e.etat;
  }

  /**
   * Avant minuit : annule (et on ne reprogramme plus d'office) — sauf si le
   * décompte avait été affiché EN AVANCE par l'animateur : il revient au jeu,
   * et le décompte d'office reste prévu 30 s avant minuit.
   * Après minuit : reprend la partie tout de suite.
   */
  async arreter(sessionId: string): Promise<void> {
    const e = this.parties.get(sessionId);
    if (!e) return;
    const { cible, debut, repetition } = e.etat;
    const t = Date.now();
    const enAvance = !repetition && t >= debut && t < cible - this.avanceMs - 5000;
    await this.terminer(sessionId, e);
    if (repetition || t >= cible) return;
    if (enAvance) this.programmer(sessionId, cible);
    else this.refus.set(sessionId, cible);
  }

  private a(e: Entree, quand: number, faire: () => Promise<void>): void {
    const t = setTimeout(
      () => {
        faire().catch((err: unknown) => console.error('[Décompte] étape en échec :', err));
      },
      Math.max(0, quand - Date.now()),
    );
    t.unref();
    e.minuteurs.push(t);
  }

  private async pause(sessionId: string, e: Entree): Promise<void> {
    if (this.parties.get(sessionId) !== e) return;
    const parNous = await this.pilote.pauser(sessionId);
    if (!parNous) return;
    // Annulé pendant l'aller-retour : on ne laisse pas la partie en pause.
    if (this.parties.get(sessionId) !== e) await this.pilote.reprendre(sessionId);
    else e.notrePause = true;
  }

  private async terminer(sessionId: string, e: Entree): Promise<void> {
    if (this.parties.get(sessionId) !== e) return;
    e.minuteurs.forEach(clearTimeout);
    this.parties.delete(sessionId);
    this.pilote.diffuser(sessionId, null);
    // Une pause mise par l'animateur avant le décompte reste la sienne.
    if (e.notrePause) await this.pilote.reprendre(sessionId);
  }
}
