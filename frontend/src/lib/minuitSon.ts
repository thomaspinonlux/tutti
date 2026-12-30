/**
 * minuitSon.ts — feat/decompte-nouvel-an
 *
 * Thomas, 29/12/2026 : « faut un son tic-tac et une musique pour minuit ».
 * Thomas, 30/12/2026 : « le son de la fin est nul […] mets une vraie musique
 * […] super festif ». L'ancien air fabriqué par le navigateur est supprimé.
 *
 * Trois sons :
 *   - le tic-tac des dernières secondes, fabriqué par le navigateur ;
 *   - à minuit, une vraie chanson de fête (`/audio/minuit-fete.mp3`, 1 min 44,
 *     création originale), chargée et décodée D'AVANCE, dès l'ouverture de la
 *     page : rien à télécharger à 23 h 59 ;
 *   - une détonation sourde à chaque fusée du feu d'artifice.
 *
 * Si le fichier n'a pas pu être chargé, on réessaie toutes les cinq secondes ;
 * s'il arrive après minuit, la chanson démarre à ce moment-là. En attendant,
 * minuit sonne quand même (cymbale et détonations).
 *
 * Un navigateur ne laisse sortir du son qu'après un geste (clic, touche) sur
 * la page : `activer()` est appelé au premier geste, et `actif()` dit si le
 * son sortira. Sans geste, la page reste muette et le dit.
 */

const CHANSON = '/audio/minuit-fete.mp3';
const NOUVEL_ESSAI_MS = 5000;
/** Au-delà, on ne lance plus une chanson arrivée en retard. */
const RETARD_MAX_MS = 45000;

/** Le fichier, gardé pour toutes les ouvertures de la page. */
let octets: Promise<ArrayBuffer> | null = null;
function telecharger(): Promise<ArrayBuffer> {
  octets ??= fetch(CHANSON)
    .then((r) => {
      if (!r.ok || !(r.headers.get('content-type') ?? '').startsWith('audio')) {
        throw new Error(`musique de minuit : ${r.status}`);
      }
      return r.arrayBuffer();
    })
    .catch((e: unknown) => {
      octets = null;
      throw e;
    });
  return octets;
}

export class SonMinuit {
  private ctx: AudioContext | null = null;
  private sortie: GainNode | null = null;
  /** Voie de la chanson : à part, le limiteur du tic-tac l'écraserait. */
  private voieChanson: GainNode | null = null;
  private musique: { source: AudioBufferSourceNode; gain: GainNode } | null = null;
  private chanson: AudioBuffer | null = null;
  private chargement = false;
  private ferme = false;
  /** Instant de minuit si la chanson n'était pas prête : elle partira dès son arrivée. */
  private attendueDepuis: number | null = null;
  private coupe = false;

  constructor() {
    void telecharger().catch(() => undefined);
  }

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
        this.voieChanson = this.ctx.createGain();
        this.voieChanson.gain.value = this.coupe ? 0 : 1;
        this.voieChanson.connect(this.ctx.destination);
        this.ferme = false;
        void this.preparer();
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
      this.voieChanson?.gain.setTargetAtTime(coupe ? 0 : 1, this.ctx.currentTime, 0.03);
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

  /** Vrai quand la chanson est prête à partir. */
  pret(): boolean {
    return this.chanson !== null;
  }

  /** Minuit : la cymbale et la chanson, ensemble. */
  minuit(): void {
    const c = this.ctx;
    if (!c || !this.sortie || c.state !== 'running') return;
    this.arreterMusique();
    this.souffle(c.currentTime + 0.01, 1.6, 0.3, 6000);
    if (this.chanson) this.jouerChanson();
    else this.attendueDepuis = Date.now();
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
    g.gain.exponentialRampToValueAtTime(0.2, t + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.42);
    o.connect(g).connect(this.sortie);
    o.start(t);
    o.stop(t + 0.45);
    this.souffle(t + 0.03, 0.5, 0.06, 2600);
  }

  /** Éteint la chanson en fondu (fin de répétition, reprise de la partie, sortie). */
  arreterMusique(): void {
    this.attendueDepuis = null;
    const c = this.ctx;
    const m = this.musique;
    this.musique = null;
    if (!c || !m) return;
    m.gain.gain.cancelScheduledValues(c.currentTime);
    m.gain.gain.setTargetAtTime(0, c.currentTime, 0.25);
    m.source.stop(c.currentTime + 1.5);
  }

  fermer(): void {
    this.arreterMusique();
    this.ferme = true;
    const c = this.ctx;
    this.ctx = null;
    this.sortie = null;
    this.voieChanson = null;
    // Le temps du fondu, puis on rend le son à l'appareil.
    window.setTimeout(() => void c?.close().catch(() => undefined), 1600);
  }

  /** Télécharge et décode la chanson ; réessaie tant que la page est ouverte. */
  private async preparer(): Promise<void> {
    if (this.chargement || this.chanson) return;
    this.chargement = true;
    while (!this.ferme && !this.chanson && this.ctx) {
      try {
        const brut = await telecharger();
        // Une copie : le décodage vide le tampon qu'on lui donne.
        const c: AudioContext | null = this.ctx;
        if (!c) break;
        this.chanson = await c.decodeAudioData(brut.slice(0));
      } catch {
        await new Promise((r) => window.setTimeout(r, NOUVEL_ESSAI_MS));
      }
    }
    this.chargement = false;
    if (this.attendueDepuis !== null && Date.now() - this.attendueDepuis < RETARD_MAX_MS) {
      this.jouerChanson();
    }
    this.attendueDepuis = null;
  }

  private jouerChanson(): void {
    const c = this.ctx;
    if (!c || !this.voieChanson || !this.chanson) return;
    const source = c.createBufferSource();
    source.buffer = this.chanson;
    const gain = c.createGain();
    source.connect(gain).connect(this.voieChanson);
    source.onended = () => gain.disconnect();
    source.start();
    this.musique = { source, gain };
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
