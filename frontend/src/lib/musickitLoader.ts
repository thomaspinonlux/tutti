/**
 * musickitLoader.ts — chargement partagé du SDK MusicKit JS (v3) + types
 * minimaux. Utilisé par useAppleMusicPlayer (lecture) et par la connexion
 * interactive Apple Music (Settings). feat/apple-music (étape 5).
 */

const SDK_SCRIPT_URL = 'https://js-cdn.music.apple.com/musickit/v3/musickit.js';
const SDK_SCRIPT_ID = 'apple-musickit-js';

export interface MusicKitSetQueueOptions {
  song?: string;
  songs?: string[];
  /** Playlist du catalogue (pl.xxxx) — musique d'accueil sur le web. */
  playlist?: string;
}
export interface MusicKitInstance {
  /** feat/next-track-preload — ajoute des titres en fin de file sans couper la lecture. */
  playLater(descriptor: { songs: string[] }): Promise<void>;
  /** feat/next-track-preload — passe à l'entrée suivante de la file (préchargée). */
  skipToNextItem(): Promise<void>;
  isAuthorized: boolean;
  /** 0 = dans l'ordre, 1 = aléatoire (MusicKit.PlayerShuffleMode). */
  shuffleMode?: number;
  /** 0 = pas de boucle, 1 = un titre, 2 = toute la file (MusicKit.PlayerRepeatMode). */
  repeatMode?: number;
  volume: number;
  currentPlaybackTime: number;
  currentPlaybackDuration: number;
  isPlaying: boolean;
  authorize(): Promise<string>;
  unauthorize?(): Promise<void>;
  setQueue(opts: MusicKitSetQueueOptions): Promise<unknown>;
  play(): Promise<void>;
  pause(): Promise<void>;
  stop(): Promise<void>;
  seekToTime(seconds: number): Promise<void>;
  addEventListener(name: string, cb: (e: unknown) => void): void;
  removeEventListener(name: string, cb: (e: unknown) => void): void;
}
export interface MusicKitNamespace {
  configure(config: {
    developerToken: string;
    app: { name: string; build: string };
  }): Promise<MusicKitInstance>;
  getInstance(): MusicKitInstance | undefined;
}

declare global {
  interface Window {
    MusicKit?: MusicKitNamespace;
  }
}

/**
 * fix/ne-jamais-annuler-un-jeton (29/11) — LE LECTEUR NE DOIT JAMAIS DEMANDER
 * À APPLE D'ANNULER UN JETON.
 *
 * `music.unauthorize()` ne vide pas seulement le navigateur : le lecteur
 * d'Apple appelle `…/webPlayerLogout` avec le jeton courant, et Apple
 * l'invalide (lu dans musickit.js : unauthorize → storekit.revokeUserToken →
 * _webPlayerLogout). Le lecteur le fait aussi de lui-même sur certaines
 * erreurs (renouvellement refusé, boutique illisible).
 *
 * Conséquence constatée : la page « Comptes Apple » se déconnectait avant
 * chaque ajout, donc chaque compte ajouté tuait le jeton du précédent — quatre
 * jetons du parc sur cinq étaient morts, seul le dernier ajouté vivait. Le
 * 29/11, trois comptes re-signés ont été refusés par Apple dans la minute.
 *
 * Ce garde-fou coupe l'appel de déconnexion côté Apple sur l'instance. Rend
 * vrai s'il est bien posé. Champ interne du lecteur : on vérifie son effet, et
 * AUCUN code de Tutti n'appelle plus `unauthorize()`.
 */
export function interdireLaDeconnexionChezApple(music: MusicKitInstance): boolean {
  type Connexion = { _disableLogoutURL?: boolean; logoutURL?: string };
  const estConnexion = (o: unknown): o is Connexion =>
    !!o && typeof o === 'object' && '_disableLogoutURL' in (o as object);
  // Le module de connexion du lecteur n'est pas exposé : on le trouve à sa place
  // connue, sinon en parcourant l'instance (faible profondeur).
  const trouver = (racine: unknown): Connexion[] => {
    const trouves: Connexion[] = [];
    const vus = new Set<unknown>();
    const parcourir = (o: unknown, profondeur: number): void => {
      if (!o || typeof o !== 'object' || vus.has(o) || profondeur > 4) return;
      vus.add(o);
      for (const cle of Object.getOwnPropertyNames(o)) {
        let v: unknown;
        try {
          v = (o as Record<string, unknown>)[cle];
        } catch {
          continue;
        }
        if (estConnexion(v) && !trouves.includes(v)) trouves.push(v);
        if (v && typeof v === 'object') parcourir(v, profondeur + 1);
      }
    };
    parcourir(racine, 0);
    return trouves;
  };
  try {
    const connu = (
      music as unknown as { _services?: { apiManager?: { store?: { storekit?: unknown } } } }
    )._services?.apiManager?.store?.storekit;
    const cibles = estConnexion(connu) ? [connu, ...trouver(music)] : trouver(music);
    if (cibles.length === 0) return false;
    let pose = true;
    for (const c of cibles) {
      c._disableLogoutURL = true;
      if (c.logoutURL !== undefined) pose = false;
    }
    return pose;
  } catch {
    return false;
  }
}

/**
 * fix/lecteur-web-retenu (29/11) — LE LECTEUR D'APPLE RESTE COINCÉ APRÈS UN SON
 * RETENU PAR LE NAVIGATEUR.
 *
 * Mesuré dans Chrome avec un compte du parc : quand le navigateur refuse de
 * laisser sortir le son (aucun geste encore fait sur la page), `play()` rend
 * la main sans rien jouer, mais le lecteur garde un « démarrage en suspens »
 * (`_deferredPlay`) qui ne se termine jamais. Or `pause()`, `stop()` et donc
 * `setQueue()` attendent tous la fin de ce démarrage : ils ne répondent plus
 * jamais. Le bouton « Démarrer la lecture » de la console, qui rechargeait la
 * file, restait donc sans effet, et aucun morceau suivant ne pouvait partir.
 *
 * Ces deux fonctions lisent et terminent ce démarrage en suspens. Champ
 * interne du lecteur : si Apple le renomme, elles ne font rien (et rendent
 * faux), la console retrouve alors son comportement d'avant.
 */
type JoueurInterne = { _deferredPlay?: unknown; finishPlaybackSequence?: () => unknown };
function joueurInterne(music: MusicKitInstance): JoueurInterne | null {
  try {
    const j = (music as unknown as { _mediaItemPlayback?: { _currentPlayer?: JoueurInterne } })
      ._mediaItemPlayback?._currentPlayer;
    return j && typeof j === 'object' ? j : null;
  } catch {
    return null;
  }
}

/** true = un démarrage de lecture n'est pas terminé dans le lecteur. */
export function demarrageEnSuspens(music: MusicKitInstance): boolean {
  const j = joueurInterne(music);
  return !!j && !!j._deferredPlay;
}

/** Termine le démarrage en suspens. Rend vrai s'il y en avait un et qu'il est parti. */
export function terminerLeDemarrageEnSuspens(music: MusicKitInstance): boolean {
  const j = joueurInterne(music);
  if (!j || !j._deferredPlay || typeof j.finishPlaybackSequence !== 'function') return false;
  try {
    j.finishPlaybackSequence();
  } catch {
    return false;
  }
  return !j._deferredPlay;
}

/**
 * Oublie, DANS CE NAVIGATEUR SEULEMENT, le compte Apple resté connecté au
 * lecteur — sans rien dire à Apple. Sert à présenter la fenêtre de connexion
 * pour un autre compte. Le jeton déjà enregistré chez nous reste valide.
 */
export function oublierLeCompteAppleDuNavigateur(): void {
  try {
    const cles: string[] = [];
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const cle = window.localStorage.key(i);
      if (cle && /^music\..*\.(media-user-token|itua|itre|pldfltcid|pltvcid)$/.test(cle)) {
        cles.push(cle);
      }
    }
    cles.forEach((cle) => window.localStorage.removeItem(cle));
  } catch {
    /* stockage indisponible (navigation privée stricte) : rien à oublier */
  }
}

/** Charge le script MusicKit une seule fois. Résout quand window.MusicKit est prêt. */
export async function loadMusicKitSdk(): Promise<MusicKitNamespace> {
  if (typeof window === 'undefined') throw new Error('SSR non supporté');
  if (window.MusicKit) return window.MusicKit;

  await new Promise<void>((resolve, reject) => {
    const done = (): void => {
      if (window.MusicKit) resolve();
      else reject(new Error('MusicKit indisponible après chargement'));
    };
    if (document.getElementById(SDK_SCRIPT_ID)) {
      if (window.MusicKit) return resolve();
      document.addEventListener('musickitloaded', () => done(), { once: true });
      window.setTimeout(
        () => (window.MusicKit ? resolve() : reject(new Error('MusicKit timeout'))),
        10_000,
      );
      return;
    }
    const script = document.createElement('script');
    script.id = SDK_SCRIPT_ID;
    script.src = SDK_SCRIPT_URL;
    script.async = true;
    document.addEventListener('musickitloaded', () => done(), { once: true });
    script.onerror = () => reject(new Error('Échec de chargement de MusicKit JS'));
    document.head.appendChild(script);
    // fix/apple-music-attente-infinie — CE DÉLAI DOIT TRANCHER.
    // Il ne faisait rien quand MusicKit manquait : la promesse restait en
    // attente pour toujours, et l'écran de contrôle semblait figé au lancement
    // d'une manche Apple Music. Désormais il échoue, ce qui laisse l'appelant
    // afficher une erreur au lieu de tourner dans le vide.
    window.setTimeout(
      () => (window.MusicKit ? resolve() : reject(new Error('MusicKit timeout (script chargé)'))),
      10_000,
    );
  });
  if (!window.MusicKit) throw new Error('MusicKit indisponible');
  return window.MusicKit;
}
