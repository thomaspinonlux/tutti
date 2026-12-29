/**
 * minuitSon.ts — feat/decompte-nouvel-an
 *
 * Thomas, 29/12/2026 : « faut un son tic-tac et une musique pour minuit ».
 *
 * Tout est FABRIQUÉ par le navigateur (Web Audio) : aucun fichier à charger,
 * rien qui puisse manquer à 23 h 59. Trois sons :
 *   - le tic-tac des dernières secondes (plus grave et plus fort sur les dix
 *     dernières, plus aigu sur les trois dernières) ;
 *   - à minuit, un grand accord, puis « Auld Lang Syne » (« Ce n'est qu'un au
 *     revoir »), air traditionnel du domaine public, en timbre de carillon ;
 *   - une détonation sourde à chaque fusée du feu d'artifice.
 *
 * Un navigateur ne laisse sortir du son qu'après un geste (clic, touche) sur
 * la page : `activer()` est appelé au premier geste, et `actif()` dit si le
 * son sortira. Sans geste, la page reste muette et le dit.
 */

type Note = [hauteur: number | null, temps: number];

/** Demi-tons depuis le la 440 → fréquence. */
const hz = (demiTons: number): number => 440 * 2 ** (demiTons / 12);
// Hauteurs utiles, en demi-tons depuis le la 440 (tonalité de fa majeur).
const DO4 = -9;
const RE4 = -7;
const FA4 = -4;
const SOL4 = -2;
const LA4 = 0;
const DO5 = 3;
const RE5 = 5;

/**
 * Auld Lang Syne, 16 mesures à quatre temps précédées d'une levée.
 * Motif de chaque mesure : noire pointée, croche, noire, noire.
 */
const MELODIE: Note[] = [
  [DO4, 1],
  [FA4, 1.5],
  [FA4, 0.5],
  [FA4, 1],
  [LA4, 1],
  [SOL4, 1.5],
  [FA4, 0.5],
  [SOL4, 1],
  [LA4, 1],
  [FA4, 1.5],
  [FA4, 0.5],
  [LA4, 1],
  [DO5, 1],
  [RE5, 3],
  [RE5, 1],
  [DO5, 1.5],
  [LA4, 0.5],
  [LA4, 1],
  [FA4, 1],
  [SOL4, 1.5],
  [FA4, 0.5],
  [SOL4, 1],
  [LA4, 1],
  [FA4, 1.5],
  [RE4, 0.5],
  [RE4, 1],
  [DO4, 1],
  [FA4, 3],
  [RE5, 1],
  [DO5, 1.5],
  [LA4, 0.5],
  [LA4, 1],
  [FA4, 1],
  [SOL4, 1.5],
  [FA4, 0.5],
  [SOL4, 1],
  [RE5, 1],
  [DO5, 1.5],
  [LA4, 0.5],
  [LA4, 1],
  [DO5, 1],
  [RE5, 3],
  [RE5, 1],
  [DO5, 1.5],
  [LA4, 0.5],
  [LA4, 1],
  [FA4, 1],
  [SOL4, 1.5],
  [FA4, 0.5],
  [SOL4, 1],
  [LA4, 1],
  [FA4, 1.5],
  [RE4, 0.5],
  [RE4, 1],
  [DO4, 1],
  [FA4, 4],
];

/** Fondamentale de l'accord de chaque mesure (fa, do, si bémol), une octave plus bas. */
const FA = -28;
const DO = -33;
const SIB = -35;
const BASSES: number[] = [FA, DO, FA, SIB, FA, DO, SIB, FA, FA, DO, FA, SIB, FA, DO, SIB, FA];
/** Durée d'un temps, en secondes (≈ 96 à la noire : l'air dure une quarantaine de secondes). */
const TEMPS = 0.625;

export class SonMinuit {
  private ctx: AudioContext | null = null;
  private sortie: GainNode | null = null;
  private musique: GainNode | null = null;
  private coupe = false;

  /** À appeler sur un geste de l'utilisateur. Sans effet si le son est déjà ouvert. */
  activer(): void {
    try {
      if (!this.ctx) {
        const Ctx =
          window.AudioContext ??
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!Ctx) return;
        this.ctx = new Ctx();
        const limiteur = this.ctx.createDynamicsCompressor();
        limiteur.threshold.value = -10;
        limiteur.ratio.value = 6;
        this.sortie = this.ctx.createGain();
        this.sortie.gain.value = this.coupe ? 0 : 0.9;
        this.sortie.connect(limiteur);
        limiteur.connect(this.ctx.destination);
      }
      if (this.ctx.state === 'suspended') void this.ctx.resume().catch(() => undefined);
    } catch {
      this.ctx = null;
    }
  }

  /** Vrai si un son joué maintenant sortirait vraiment. */
  actif(): boolean {
    return !!this.ctx && this.ctx.state === 'running' && !this.coupe;
  }

  /** Vrai si le navigateur a accepté d'ouvrir le son (geste reçu). */
  ouvert(): boolean {
    return !!this.ctx && this.ctx.state === 'running';
  }

  couper(coupe: boolean): void {
    this.coupe = coupe;
    if (this.ctx && this.sortie) {
      this.sortie.gain.setTargetAtTime(coupe ? 0 : 0.9, this.ctx.currentTime, 0.03);
    }
  }

  estCoupe(): boolean {
    return this.coupe;
  }

  /** Le tic (secondes paires) ou le tac (impaires) d'une seconde du décompte. */
  tic(secondesRestantes: number): void {
    const c = this.ctx;
    if (!c || !this.sortie || c.state !== 'running') return;
    const t = c.currentTime;
    const fin = secondesRestantes <= 3;
    const fort = secondesRestantes <= 10;
    const f = fin ? 1320 : secondesRestantes % 2 === 0 ? 880 : 660;
    this.coup(f, t, fort ? 0.5 : 0.22, fin ? 0.22 : 0.07, 'square');
    if (fort) this.coup(fin ? 196 : 110, t, 0.55, 0.16, 'sine');
  }

  /** Minuit : l'accord, puis l'air. */
  minuit(): void {
    const c = this.ctx;
    if (!c || !this.sortie || c.state !== 'running') return;
    this.arreterMusique();
    const t = c.currentTime + 0.02;
    // L'accord de fa majeur, large, qui s'éteint en trois secondes.
    for (const n of [FA, -21, -16, FA4, LA4, DO5, 8]) this.cloche(hz(n), t, 3.2, 0.2, this.sortie);
    this.souffle(t, 1.6, 0.35, 6000);
    this.jouerAir(t + 2.4);
  }

  /** La détonation d'une fusée. */
  fusee(): void {
    const c = this.ctx;
    if (!c || !this.sortie || c.state !== 'running') return;
    const t = c.currentTime;
    const o = c.createOscillator();
    const g = c.createGain();
    o.type = 'sine';
    o.frequency.setValueAtTime(110, t);
    o.frequency.exponentialRampToValueAtTime(42, t + 0.35);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.32, t + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.42);
    o.connect(g).connect(this.sortie);
    o.start(t);
    o.stop(t + 0.45);
    this.souffle(t + 0.03, 0.5, 0.09, 2600);
  }

  /** Coupe l'air (fin de répétition, sortie de la page). */
  arreterMusique(): void {
    const c = this.ctx;
    if (!c || !this.musique) return;
    const m = this.musique;
    this.musique = null;
    m.gain.cancelScheduledValues(c.currentTime);
    m.gain.setTargetAtTime(0, c.currentTime, 0.08);
    window.setTimeout(() => m.disconnect(), 600);
  }

  fermer(): void {
    this.arreterMusique();
    void this.ctx?.close().catch(() => undefined);
    this.ctx = null;
    this.sortie = null;
  }

  private jouerAir(depart: number): void {
    const c = this.ctx;
    if (!c || !this.sortie) return;
    const bus = c.createGain();
    bus.gain.value = 1;
    bus.connect(this.sortie);
    this.musique = bus;
    let t = depart;
    for (const [n, temps] of MELODIE) {
      const duree = temps * TEMPS;
      if (n !== null) {
        this.tenue(hz(n), t, duree, 0.3, bus);
        this.cloche(hz(n + 12), t, duree * 0.9, 0.07, bus);
      }
      t += duree;
    }
    // Les basses : la fondamentale sur le premier et le troisième temps de
    // chaque mesure (la première mesure commence après la levée d'un temps).
    BASSES.forEach((b, mesure) => {
      const debut = depart + (1 + mesure * 4) * TEMPS;
      this.cloche(hz(b), debut, TEMPS * 2.4, 0.3, bus, 'sine');
      this.cloche(hz(b + 7), debut + 2 * TEMPS, TEMPS * 2, 0.18, bus, 'sine');
      this.cloche(hz(b + 12), debut, TEMPS * 3.6, 0.08, bus);
      this.cloche(hz(b + 16), debut, TEMPS * 3.6, 0.06, bus);
      this.cloche(hz(b + 19), debut, TEMPS * 3.6, 0.06, bus);
    });
  }

  /** Une note de carillon : attaque franche, longue extinction. */
  private cloche(
    f: number,
    t: number,
    duree: number,
    volume: number,
    vers: AudioNode,
    forme: OscillatorType = 'triangle',
  ): void {
    const c = this.ctx;
    if (!c) return;
    const o = c.createOscillator();
    const g = c.createGain();
    o.type = forme;
    o.frequency.value = f;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(volume, t + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t + Math.max(0.12, duree));
    o.connect(g).connect(vers);
    o.start(t);
    o.stop(t + Math.max(0.12, duree) + 0.05);
  }

  /** Une note chantée : attaque franche, puis tenue jusqu'à la note suivante. */
  private tenue(f: number, t: number, duree: number, volume: number, vers: AudioNode): void {
    const c = this.ctx;
    if (!c) return;
    const o = c.createOscillator();
    const g = c.createGain();
    o.type = 'triangle';
    o.frequency.value = f;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(volume, t + 0.015);
    g.gain.setTargetAtTime(volume * 0.55, t + 0.015, 0.22);
    g.gain.setTargetAtTime(0.0001, t + duree - 0.03, 0.09);
    o.connect(g).connect(vers);
    o.start(t);
    o.stop(t + duree + 0.5);
  }

  /** Un coup bref (le tic-tac). */
  private coup(f: number, t: number, volume: number, duree: number, forme: OscillatorType): void {
    const c = this.ctx;
    if (!c || !this.sortie) return;
    const o = c.createOscillator();
    const g = c.createGain();
    o.type = forme;
    o.frequency.value = f;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(volume, t + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0001, t + duree);
    o.connect(g).connect(this.sortie);
    o.start(t);
    o.stop(t + duree + 0.03);
  }

  /** Un souffle de bruit filtré (la gerbe d'une fusée, la cymbale de minuit). */
  private souffle(t: number, duree: number, volume: number, coupure: number): void {
    const c = this.ctx;
    if (!c || !this.sortie) return;
    const n = Math.floor(c.sampleRate * duree);
    const tampon = c.createBuffer(1, n, c.sampleRate);
    const d = tampon.getChannelData(0);
    for (let i = 0; i < n; i += 1) d[i] = Math.random() * 2 - 1;
    const s = c.createBufferSource();
    s.buffer = tampon;
    const filtre = c.createBiquadFilter();
    filtre.type = 'lowpass';
    filtre.frequency.value = coupure;
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(volume, t + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, t + duree);
    s.connect(filtre).connect(g).connect(this.sortie);
    s.start(t);
    s.stop(t + duree + 0.02);
  }
}
