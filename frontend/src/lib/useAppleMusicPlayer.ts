/**
 * useAppleMusicPlayer — charge MusicKit JS (v3) et l'initialise pour lire de
 * l'audio Apple Music dans le navigateur du host (le son sort de la console,
 * comme Spotify/YouTube). feat/apple-music (étape 4).
 *
 * Modèle symétrique à useSpotifyPlayer :
 *   - developer token : minté côté backend (/api/auth/apple/developer-token),
 *     nécessaire pour configurer MusicKit + appeler l'Apple Music API.
 *   - Music User Token : le host connecte SON compte Apple Music abonné via
 *     MusicKit.authorize() (popup). MusicKit persiste l'autorisation ; on peut
 *     aussi injecter un token explicite (TV publique) via `musicUserToken`.
 *   - lecture full-track requiert un abonnement Apple Music actif (≈ Premium).
 *
 * L'étape 5 (UI) branchera ce hook dans HostPage ; ici on fournit juste la
 * mécanique (play/pause/resume/seek/volume + statut).
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { getAppleDeveloperToken } from './appleMusic.js';
import {
  demarrageEnSuspens,
  interdireLaDeconnexionChezApple,
  loadMusicKitSdk,
  terminerLeDemarrageEnSuspens,
  type MusicKitInstance,
} from './musickitLoader.js';
import { borner } from './borner.js';
import { supportsNativeAppleMusic } from './platform.js';
import { nativeMusicKit } from './nativeMusicKit.js';
import { remoteLog } from './remoteLog.js';

/** fix/un-seul-chemin — préchargement natif du titre suivant (insertion dans
 *  la file + saut). Désactivé : voir prepareNext. */
const PRECHARGEMENT_NATIF = false;

export type AppleMusicPlayerStatus =
  | 'idle'
  | 'loading_sdk'
  | 'loading_token'
  | 'configuring'
  | 'ready'
  | 'error';

export interface UseAppleMusicPlayerOptions {
  /** Active le hook (par défaut on n'instancie pas MusicKit pour rien). */
  enabled: boolean;
  /** Volume initial 0..1 (défaut 0.5). */
  initialVolume?: number;
  /** Override du fetcher de developer token (défaut = getAppleDeveloperToken). */
  developerTokenFetcher?: () => Promise<string>;
  /**
   * Music User Token explicite (TV publique via token-public). Si absent, on
   * s'appuie sur l'autorisation MusicKit déjà stockée (host qui a connecté son
   * compte). N'affiche PAS de popup ici : la connexion se fait en étape 5.
   */
  musicUserToken?: string | null;
}

export type EtatPrechauffage = 'en-cours' | 'pret' | 'indisponible' | 'echec';

/**
 * feat/accueil-apple-sur-le-web — réponse du lecteur web à « joue la playlist
 * d'accueil » :
 *   - 'joue'   : la musique sort ;
 *   - 'bloque' : la file est prête mais le navigateur attend un geste (toucher,
 *                clic) pour laisser sortir le son ;
 *   - 'echec'  : pas de lecteur, pas de compte, playlist refusée ;
 *   - 'annule' : un ordre plus récent (arrêt, morceau du jeu) a pris la suite.
 */
export type EtatAmbianceWeb = 'joue' | 'bloque' | 'echec' | 'annule';

/**
 * fix/lecteur-web-retenu — le navigateur laisse-t-il sortir du son sans geste ?
 * On le lui demande avec un son vide, sur un élément à part : la réponse ne
 * touche pas au lecteur d'Apple.
 */
const SON_VIDE =
  'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEARKwAAIhYAQACABAAZGF0YQAAAAA=';
async function sonPermisSansGeste(): Promise<boolean> {
  try {
    const essai = new Audio(SON_VIDE);
    essai.volume = 0.01;
    await essai.play();
    essai.pause();
    return true;
  } catch (err: unknown) {
    // Seul un refus explicite du navigateur compte ; tout autre échec (format
    // du son vide non lu, par exemple) ne dit rien.
    return (err as { name?: string } | null)?.name !== 'NotAllowedError';
  }
}

/** Ordre de lecture du lecteur web (MusicKit.PlayerShuffleMode / RepeatMode). */
function reglerModes(music: MusicKitInstance, aleatoire: boolean, enBoucle: boolean): void {
  try {
    music.shuffleMode = aleatoire ? 1 : 0;
    music.repeatMode = enBoucle ? 2 : 0;
  } catch {
    /* réglage best-effort : la lecture reste possible sans lui */
  }
}

/** Une seule fois par lancement de l'app (le hook peut être remonté). */
let prechauffageLance = false;
let dernierPrechauffage: EtatPrechauffage | null = null;

export interface UseAppleMusicPlayerResult {
  status: AppleMusicPlayerStatus;
  error: string | null;
  errorCode: string | null;
  /** true si l'utilisateur a autorisé un compte Apple Music abonné. */
  isAuthorized: boolean;
  isPlaying: boolean;
  positionMs: number;
  /**
   * feat/synced-lyrics — position RÉELLE du lecteur, lue à la demande.
   * `positionMs` (état React) n'est rafraîchi qu'à ~1 Hz : trop grossier pour
   * synchroniser des paroles. Cette fonction interroge directement MusicKit,
   * ce qui permet à l'overlay de la relire à chaque frame.
   */
  readPositionMs: () => number;
  durationMs: number;
  /** Joue un morceau par son catalog id Apple Music. */
  play: (catalogId: string) => Promise<boolean>;
  /** feat/next-track-preload — met le morceau SUIVANT en tampon pendant la lecture. */
  prepareNext: (catalogId: string) => Promise<boolean>;
  /** feat/next-track-preload — bascule instantanée sur le morceau préchargé. */
  playPrepared: (catalogId: string) => Promise<boolean>;
  /** fix/live-sync-check — id du morceau réellement en lecture ('' = inconnu). */
  readNowPlayingId: () => string;
  pause: () => Promise<void>;
  resume: () => Promise<void>;
  seek: (ms: number) => Promise<void>;
  setVolume: (v: number) => Promise<void>;
  /** Débloque l'audio après une interaction user (autoplay policy). */
  activate: () => Promise<boolean>;
  /**
   * fix/robust-autoplay-no-refresh (Apple) — true si le play() a été refusé
   * par la politique d'autoplay du navigateur (geste user non conservé) OU si
   * MusicKit n'est pas autorisé. L'UI affiche alors l'overlay « Démarrer la
   * lecture » (identique YouTube/Spotify) qui appelle `unblockAudio()` depuis
   * un geste user frais. JAMAIS d'alert() ni de reload.
   */
  audioBlocked: boolean;
  /** fix/refus-apple-dit-vrai — le pont natif a REFUSÉ ce morceau (Apple ne
   *  peut pas le lire : droits de streaming absents, identifiant mort…).
   *  Ce n'est PAS un blocage d'autoplay : la console passe au suivant. */
  refusNatif: { id: string; message: string } | null;
  /**
   * fix/premier-morceau-avant-la-partie — état du préchauffage du lecteur
   * natif (iPad). null hors iPad natif.
   */
  prechauffage: EtatPrechauffage | null;
  /**
   * fix/robust-autoplay-no-refresh (Apple) — relance le dernier morceau
   * demandé depuis un geste user frais (clic sur l'overlay de secours).
   * (Ré)autorise MusicKit si besoin puis rejoue. Reset `audioBlocked` au
   * succès. Miroir de youtube.tapToStart / spotify.unblockAudio.
   */
  unblockAudio: () => Promise<boolean>;
  /**
   * feat/accueil-apple-sur-le-web — joue la playlist d'accueil dans le lecteur
   * web (en boucle, aléatoire si demandé). Tant qu'elle tient le lecteur, les
   * « pause » du jeu sont ignorées : seuls `stopAmbiance` ou un morceau du jeu
   * (`play`) l'arrêtent. Sans effet dans l'app (le pont natif a son chemin).
   */
  playAmbiance: (playlistId: string, aleatoire: boolean) => Promise<EtatAmbianceWeb>;
  /** Arrête la playlist d'accueil — sauf si un morceau du jeu a déjà pris la suite. */
  stopAmbiance: () => Promise<void>;
}

/**
 * fix/jamais-de-console-bloquee — AUCUN APPEL NATIF N'EST ATTENDU SANS ÉCHÉANCE.
 *
 * Le pont Swift borne déjà ses propres appels Apple à 6 s, mais cette borne
 * n'est pas une garantie dure : `withThrowingTaskGroup` attend ses tâches
 * filles, et l'annulation en Swift est coopérative — MusicKit ne l'honore pas.
 * Quand `player.play()` reste pendu (le fichier Swift en documente lui-même un
 * cas à 48 s), la promesse rendue au JavaScript ne se résout JAMAIS : aucun
 * refus n'est signalé, et toute la cascade de rattrapage de la console, qui
 * part d'un refus reçu, ne démarre pas.
 *
 * On transforme donc l'attente infinie en refus ordinaire, que la console sait
 * déjà traiter (nouvel essai, puis passage au suivant).
 */
const DELAI_DE_GARDE_MS = 9000;

function avecDelaiDeGarde<T extends { ok: boolean; verifie?: boolean }>(
  promesse: Promise<T>,
  delaiMs: number,
  catalogId: string,
): Promise<T> {
  return new Promise<T>((resoudre, rejeter) => {
    let repondu = false;
    const minuteur = window.setTimeout(() => {
      if (repondu) return;
      repondu = true;
      remoteLog(
        'apple',
        'LE PONT NATIF NE RÉPOND PAS — on traite comme un refus',
        { id: catalogId, delaiMs },
        'error',
      );
      rejeter(
        new Error(`Apple Music ne répond pas (${Math.round(delaiMs / 1000)} s) — morceau suivant`),
      );
    }, delaiMs);
    promesse.then(
      (v) => {
        if (repondu) return;
        repondu = true;
        window.clearTimeout(minuteur);
        resoudre(v);
      },
      (e: unknown) => {
        if (repondu) return;
        repondu = true;
        window.clearTimeout(minuteur);
        rejeter(e as Error);
      },
    );
  });
}

export function useAppleMusicPlayer({
  enabled,
  initialVolume = 0.5,
  developerTokenFetcher,
  musicUserToken,
}: UseAppleMusicPlayerOptions): UseAppleMusicPlayerResult {
  const fetchDevToken =
    developerTokenFetcher ?? (async (): Promise<string> => (await getAppleDeveloperToken()).token);

  const [status, setStatus] = useState<AppleMusicPlayerStatus>('idle');
  const [error, setError] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [isAuthorized, setIsAuthorized] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [positionMs, setPositionMs] = useState(0);
  const [durationMs, setDurationMs] = useState(0);
  // fix/robust-autoplay-no-refresh (Apple) — autoplay bloqué → overlay de
  // secours (identique YouTube/Spotify), jamais d'alert().
  const [audioBlocked, setAudioBlocked] = useState(false);
  const [refusNatif, setRefusNatif] = useState<{ id: string; message: string } | null>(null);
  const [prechauffage, setPrechauffage] = useState<EtatPrechauffage | null>(
    () => dernierPrechauffage,
  );

  const musicRef = useRef<MusicKitInstance | null>(null);
  // fix/apple-ecouteurs-empiles — retire les écouteurs posés sur l'instance.
  const detacherEcouteurs = useRef<(() => void) | null>(null);
  // Dernier morceau demandé — rejoué par unblockAudio() depuis un geste frais.
  const lastCatalogIdRef = useRef<string | null>(null);
  // feat/next-track-preload — id du morceau actuellement PRÉCHARGÉ dans la
  // file du lecteur (web : setQueue/playLater ; natif : queueNext Swift).
  const preparedNextRef = useRef<string | null>(null);
  // fix/live-sync-check — identité du morceau RÉELLEMENT en lecture (sonde
  // native 250 ms / nowPlayingItem web). '' = inconnue (vieux binaire).
  const nowPlayingIdRef = useRef<string>('');
  // fix/no-auto-advance — fenêtre pendant laquelle un changement de file est
  // LÉGITIME (play/playPrepared viennent de l'ordonner). Hors fenêtre, un
  // changement = le lecteur a enchaîné TOUT SEUL sur le titre préchargé → on
  // coupe : ce son est celui de la PROCHAINE réponse.
  const queueChangeAllowedUntilRef = useRef<number>(0);
  // feat/accueil-apple-sur-le-web — la playlist d'accueil TIENT le lecteur web
  // (elle joue, ou attend un geste pour jouer).
  const ambianceRef = useRef(false);
  // Playlist d'accueil actuellement chargée dans la file du lecteur web (même
  // en pause). null = la file appartient au jeu.
  const ambianceFileRef = useRef<string | null>(null);
  // Chaque ordre (accueil, arrêt, morceau du jeu) périme les ordres d'accueil
  // encore en vol.
  const ambianceJetonRef = useRef(0);
  // Chargement de la playlist d'accueil en cours chez Apple. Un morceau du jeu
  // demandé pendant ce temps attend qu'il soit fini, sinon la playlist
  // arriverait dans la file APRÈS lui et prendrait sa place.
  const ambianceChargementRef = useRef<Promise<unknown> | null>(null);
  const attendreLAccueilEnVol = useCallback(async (): Promise<void> => {
    const enVol = ambianceChargementRef.current;
    if (!enVol) return;
    await Promise.race([
      enVol.catch(() => undefined),
      new Promise((r) => window.setTimeout(r, 5000)),
    ]);
  }, []);
  // fix/lecteur-web-retenu — cf. musickitLoader.demarrageEnSuspens.
  // Heure du dernier « play » donné au lecteur web, et constat que le
  // navigateur a retenu le son (sonde faite après un démarrage sans lecture).
  const dernierPlayRef = useRef(0);
  const sonRetenuRef = useRef(false);
  // Morceau du jeu actuellement chargé dans la file du lecteur web.
  const fileJeuRef = useRef<string | null>(null);
  /** Donne « play » au lecteur web en notant l'heure. */
  const jouerLecteur = useCallback((music: MusicKitInstance): Promise<void> => {
    dernierPlayRef.current = Date.now();
    return music.play();
  }, []);
  /**
   * Avant tout ordre qui attendrait la fin d'un démarrage (pause, nouvelle
   * file) : si un démarrage est resté en suspens et qu'il est périmé, on le
   * termine. Périmé = le son joue malgré lui, ou le navigateur a retenu le
   * son, ou il traîne depuis plus de 4 s.
   */
  const libererSiPerime = useCallback((music: MusicKitInstance): void => {
    if (!demarrageEnSuspens(music)) {
      sonRetenuRef.current = false;
      return;
    }
    const perime =
      music.isPlaying || sonRetenuRef.current || Date.now() - dernierPlayRef.current > 4000;
    if (!perime) return;
    sonRetenuRef.current = false;
    if (terminerLeDemarrageEnSuspens(music)) {
      remoteLog(
        'apple',
        'lecteur web : démarrage resté en suspens (son retenu par le navigateur) — terminé',
        {},
        'warn',
      );
    }
  }, []);
  // Vérifie 1,5 s après play() que la lecture a bien démarré (sinon → bloqué).
  const unlockCheckRef = useRef<number | null>(null);
  const enabledRef = useRef(enabled);
  useEffect(() => {
    enabledRef.current = enabled;
  }, [enabled]);

  // feat/native (phase 1) — sur iPad natif avec le plugin MusicKit présent, on
  // pilote la lecture via le PONT NATIF (ApplicationMusicPlayer Swift) au lieu de
  // MusicKit JS : lecture full-track sans blocage autoplay. Partout ailleurs
  // (web, desktop, iPad sans plugin) `useNative` est faux → chemin web inchangé.
  const useNative = supportsNativeAppleMusic() && nativeMusicKit.isAvailable();
  const useNativeRef = useRef(useNative);
  useNativeRef.current = useNative;

  // ── Initialisation MusicKit ────────────────────────────────────────────────
  useEffect(() => {
    if (!enabled) return;
    if (useNative) return; // chemin natif : voir l'effet dédié plus bas.
    let cancelled = false;

    void (async () => {
      try {
        setStatus('loading_sdk');
        const MusicKit = await loadMusicKitSdk();
        if (cancelled) return;

        setStatus('loading_token');
        const developerToken = await fetchDevToken();
        if (cancelled) return;

        setStatus('configuring');
        const music = await MusicKit.configure({
          developerToken,
          app: { name: 'Tutti', build: '1.0.0' },
        });
        if (cancelled) return;
        musicRef.current = music;
        // `configure` rend un lecteur NEUF (et ferme l'ancien) : sa file est
        // vide, rien de ce qu'on savait de l'ancienne ne vaut plus.
        ambianceFileRef.current = null;
        ambianceChargementRef.current = null;
        fileJeuRef.current = null;
        preparedNextRef.current = null;
        sonRetenuRef.current = false;
        // fix/ne-jamais-annuler-un-jeton — ce lecteur reçoit un jeton du parc :
        // il ne doit en aucun cas le faire annuler par Apple, même sur erreur.
        interdireLaDeconnexionChezApple(music);

        // TV publique : injecte le Music User Token connu (best-effort — selon
        // la version MusicKit, l'autorisation peut nécessiter authorize()).
        if (musicUserToken) {
          try {
            (music as unknown as { musicUserToken?: string }).musicUserToken = musicUserToken;
          } catch {
            /* ignore : fallback sur l'autorisation stockée */
          }
        }
        setIsAuthorized(music.isAuthorized);
        try {
          music.volume = initialVolume;
        } catch {
          /* volume best-effort */
        }

        const onPlayback = (): void => {
          const m = musicRef.current;
          if (!m) return;
          setIsPlaying(m.isPlaying);
          // La lecture a réellement démarré → autoplay OK, on lève le blocage
          // et on annule la vérification différée (miroir YT onStateChange
          // PLAYING → setAudioBlocked(false)).
          if (m.isPlaying) {
            setAudioBlocked(false);
            if (unlockCheckRef.current !== null) {
              window.clearTimeout(unlockCheckRef.current);
              unlockCheckRef.current = null;
            }
          }
        };
        const onTime = (): void => {
          const m = musicRef.current;
          if (!m) return;
          setPositionMs(Math.round((m.currentPlaybackTime ?? 0) * 1000));
          setDurationMs(Math.round((m.currentPlaybackDuration ?? 0) * 1000));
        };
        // fix/apple-ecouteurs-empiles — LES ÉCOUTEURS SONT RETIRÉS À LA SORTIE.
        // MusicKit.configure() rend toujours la MÊME instance : à chaque
        // relance de cet effet (changement de jeton, remontage de la page) une
        // nouvelle série d'écouteurs s'ajoutait aux précédentes sans jamais
        // partir. Au bout de quelques manches, le garde-fou d'avance de file
        // se déclenchait en cascade et mettait la musique en pause tout seul.
        const onQueue = (): void => {
          // La playlist d'accueil enchaîne ses titres toute seule : c'est voulu.
          if (ambianceRef.current || ambianceFileRef.current !== null) return;
          if (Date.now() > queueChangeAllowedUntilRef.current) {
            console.warn('[Apple] avance de file NON demandée → pause immédiate');
            void musicRef.current?.pause();
          }
        };
        music.addEventListener('playbackStateDidChange', onPlayback);
        music.addEventListener('playbackTimeDidChange', onTime);
        // fix/no-auto-advance — cf. queueChangeAllowedUntilRef.
        music.addEventListener('queuePositionDidChange', onQueue);
        detacherEcouteurs.current = () => {
          try {
            music.removeEventListener('playbackStateDidChange', onPlayback);
            music.removeEventListener('playbackTimeDidChange', onTime);
            music.removeEventListener('queuePositionDidChange', onQueue);
          } catch {
            /* retrait best-effort : jamais bloquant */
          }
        };

        setStatus('ready');
      } catch (err: unknown) {
        if (cancelled) return;
        setError((err as Error).message);
        setErrorCode('APPLE_INIT_FAILED');
        setStatus('error');
      }
    })();

    return () => {
      cancelled = true;
      detacherEcouteurs.current?.();
      detacherEcouteurs.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, musicUserToken]);

  // ── Initialisation NATIVE (iPad, plugin TuttiMusicKit) ──────────────────────
  // feat/native (phase 1) — pas de SDK JS à charger : on autorise MusicKit natif
  // puis on sonde l'état (250 ms) pour interpoler position/lecture, symétrique au
  // `playbackTimeDidChange` du chemin web.
  useEffect(() => {
    if (!enabled || !useNative) return;
    let cancelled = false;
    let poll: number | null = null;
    void (async () => {
      setStatus('configuring');
      // fix/apple-bloque-en-configuration — L'AUTORISATION EST BORNÉE ET
      // RATTRAPÉE. Sans limite ni capture d'erreur, si la boîte de dialogue
      // iOS s'affichait derrière l'écran externe, ou si le pont refusait
      // (abonnement expiré), le statut restait sur « configuration » pour
      // toujours : plus aucun morceau ne pouvait être joué, sans le moindre
      // message, et le refus partait en promesse non rattrapée.
      let authorized = false;
      try {
        ({ authorized } = await borner(
          nativeMusicKit.authorize(),
          20_000,
          'Autorisation Apple Music',
        ));
      } catch (err: unknown) {
        if (cancelled) return;
        console.error('[Apple natif] autorisation impossible :', err);
        setError((err as Error).message);
        setErrorCode('APPLE_INIT_FAILED');
        setStatus('error');
        return;
      }
      if (cancelled) return;
      setIsAuthorized(authorized);
      setStatus('ready');
      // fix/premier-morceau-avant-la-partie — le premier « jouer » d'Apple
      // (celui qui a figé l'iPad 3 fois le 30/10) part maintenant, avant
      // l'arrivée des joueurs. Une seule fois par lancement de l'app.
      if (authorized && !prechauffageLance) {
        prechauffageLance = true;
        dernierPrechauffage = 'en-cours';
        setPrechauffage('en-cours');
        remoteLog('apple', 'préchauffage du lecteur Apple — début', {}, 'info');
        const delai = window.setTimeout(() => {
          if (dernierPrechauffage !== 'en-cours') return;
          dernierPrechauffage = 'echec';
          setPrechauffage('echec');
          remoteLog('apple', 'préchauffage du lecteur Apple — pas de réponse en 30 s', {}, 'error');
        }, 30_000);
        void nativeMusicKit.prechauffer().then((r) => {
          window.clearTimeout(delai);
          dernierPrechauffage = r;
          setPrechauffage(r);
          remoteLog(
            'apple',
            `préchauffage du lecteur Apple — ${r}`,
            {},
            r === 'echec' ? 'error' : 'info',
          );
        });
      }
      poll = window.setInterval(() => {
        void nativeMusicKit.getStatus().then((s) => {
          if (cancelled) return;
          setIsPlaying(s.isPlaying);
          setPositionMs(Math.round(s.positionMs));
          setDurationMs(Math.round(s.durationMs));
          nowPlayingIdRef.current = s.nowPlayingId ?? '';
          if (s.isPlaying) setAudioBlocked(false);
        });
      }, 250);
    })();
    return () => {
      cancelled = true;
      if (poll !== null) window.clearInterval(poll);
    };
  }, [enabled, useNative]);

  // ── Contrôles ──────────────────────────────────────────────────────────────

  /**
   * fix/robust-autoplay-no-refresh (Apple) — planifie une vérification 1,5 s
   * après play() : si MusicKit n'est pas en lecture, l'autoplay a été bloqué
   * (le geste user du clic « Démarrer » n'a pas été conservé jusqu'ici, car le
   * play réel est déclenché par la synchro serveur, pas par le clic). On lève
   * `audioBlocked` → l'UI affiche l'overlay de secours. Miroir de
   * useYouTubePlayer.scheduleAutoplayRetry (sans alert, sans reload).
   */
  const scheduleUnlockCheck = useCallback((): void => {
    if (unlockCheckRef.current !== null) {
      window.clearTimeout(unlockCheckRef.current);
      unlockCheckRef.current = null;
    }
    unlockCheckRef.current = window.setTimeout(() => {
      unlockCheckRef.current = null;
      const m = musicRef.current;
      if (!m) return;
      if (!m.isPlaying) {
        console.warn('[Apple] play did not start after 1.5s → audioBlocked=true (UI fallback)');
        setAudioBlocked(true);
        // Le navigateur a-t-il retenu le son ? Si oui le lecteur est coincé :
        // on le note pour le libérer au prochain ordre.
        void sonPermisSansGeste().then((permis) => {
          if (!permis) sonRetenuRef.current = true;
        });
      }
    }, 1500);
  }, []);

  const verifierQueLeSonAvance = (catalogId: string): void => {
    const lire = async (
      etiquette: string,
    ): Promise<{ isPlaying: boolean; positionMs: number; nowPlayingId?: string } | null> => {
      try {
        const s = await nativeMusicKit.getStatus();
        return {
          isPlaying: s.isPlaying,
          positionMs: Math.round(s.positionMs),
          nowPlayingId: s.nowPlayingId,
        };
      } catch (err: unknown) {
        remoteLog(
          'apple',
          `${etiquette} : lecture d'état impossible`,
          { err: String(err) },
          'warn',
        );
        return null;
      }
    };
    window.setTimeout(() => {
      void lire('+1s').then((a) => {
        window.setTimeout(() => {
          void lire('+3s').then((b) => {
            const avance = !!a && !!b && b.positionMs > a.positionMs;
            const bonMorceau = !b?.nowPlayingId || b.nowPlayingId === catalogId;
            remoteLog(
              'apple',
              avance && b?.isPlaying && bonMorceau ? 'son vérifié : avance' : 'SON NON VÉRIFIÉ',
              { id: catalogId, a1s: a, a3s: b, avance, bonMorceau },
              avance && b?.isPlaying && bonMorceau ? 'info' : 'warn',
            );
          });
        }, 2000);
      });
    }, 1000);
  };

  const play = useCallback(
    async (catalogId: string): Promise<boolean> => {
      lastCatalogIdRef.current = catalogId;
      // feat/native (phase 1) — chemin natif iPad : ApplicationMusicPlayer joue
      // full-track sans politique d'autoplay. En cas de non-autorisation, on
      // lève l'overlay de secours (identique web).
      if (useNativeRef.current) {
        // fix/silence-sans-message — le pont natif REJETTE quand le morceau est
        // introuvable ou que la lecture échoue (abonnement expiré, identifiant
        // mort, réseau). Sans ce filet l'exception se perdait : aucun son,
        // aucun message, et pas d'overlay de secours pour l'animateur.
        try {
          if (!enabledRef.current) return false;
          const auth = await nativeMusicKit.authorize();
          setIsAuthorized(auth.authorized);
          if (!auth.authorized) {
            setErrorCode('APPLE_NOT_AUTHORIZED');
            // Le statut exact vient du greffon (build >= 57) : refuse,
            // restreint ou jamais demande n'appellent pas le meme geste.
            setRefusNatif({
              id: catalogId,
              message: `Apple Music non autorisé sur cet iPad (${auth.status ?? 'statut inconnu'})`,
            });
            return false;
          }
          queueChangeAllowedUntilRef.current = Date.now() + 4000;
          const r = await avecDelaiDeGarde(
            nativeMusicKit.play(catalogId),
            DELAI_DE_GARDE_MS,
            catalogId,
          );
          preparedNextRef.current = null; // nouvelle file → l'ancien préchargé est perdu
          if (!r.ok) {
            remoteLog('apple', 'lecture native refusée par le pont', { id: catalogId }, 'error');
            setRefusNatif({ id: catalogId, message: 'Apple Music a refusé ce morceau' });
            return false;
          }
          setAudioBlocked(false);
          setRefusNatif(null);
          if (r.verifie === false) {
            // Le pont a lancé la lecture mais Apple n'a pas annoncé ce morceau
            // dans les 3 s : on le journalise tel quel, sans relancer ici.
            remoteLog(
              'apple',
              'lecture acceptée mais NON vérifiée par le pont',
              { id: catalogId },
              'warn',
            );
          }
          // diag/son-qui-ne-part-pas — ON VÉRIFIE QUE LE SON AVANCE VRAIMENT.
          // « lecture acceptée » ne veut pas dire « on entend quelque chose ».
          // On relit l'état du lecteur 1 s puis 3 s après : s'il n'est pas en
          // lecture ou si la position n'avance pas, la ligne le dit noir sur
          // blanc dans le journal serveur.
          verifierQueLeSonAvance(catalogId);
          return true;
        } catch (err: unknown) {
          // fix/refus-apple-dit-vrai — Journal du 09/09 19:44:57 :
          //   ■ play {erreur: "MPMusicPlayerControllerErrorDomain error 1"}
          // « Train de vie » (Koba LaD) : présent dans la boutique FR mais
          // isStreamable=false — Apple ne PEUT pas le lire. L'app affichait
          // « le navigateur bloque l'autoplay » : faux, et sans issue pour
          // l'animateur. On dit la vraie raison et la console passe au suivant.
          const message = (err as Error)?.message ?? String(err);
          console.warn('[Apple] lecture native refusée :', message);
          remoteLog(
            'apple',
            'Apple ne peut pas lire ce morceau',
            { id: catalogId, erreur: message },
            'error',
          );
          setErrorCode('APPLE_PLAY_FAILED');
          setRefusNatif({ id: catalogId, message });
          return false;
        }
      }
      const music = musicRef.current;
      if (!music || !enabledRef.current) return false;
      // feat/accueil-apple-sur-le-web — LE JEU PREND LA MAIN. À partir d'ici la
      // playlist d'accueil ne tient plus le lecteur ; si le morceau ne peut pas
      // partir, on la fait taire plutôt que de la laisser jouer sur la manche.
      ambianceJetonRef.current += 1;
      ambianceRef.current = false;
      const faireTaireLAccueil = (): void => {
        if (ambianceFileRef.current === null) return;
        libererSiPerime(music);
        void music.pause().catch(() => undefined);
      };
      // BONUS — un MusicKit NON autorisé ne joue que des extraits de 30 s
      // (preview). Plutôt que de dégrader silencieusement, on lève l'overlay de
      // secours : le tap user (geste frais) déclenchera authorize()+play via
      // unblockAudio() (le Music User Token en base est ré-injecté côté client,
      // cf. prop `musicUserToken`).
      if (!music.isAuthorized) {
        setIsAuthorized(false);
        setErrorCode('APPLE_NOT_AUTHORIZED');
        setAudioBlocked(true);
        faireTaireLAccueil();
        return false;
      }
      try {
        preparedNextRef.current = null; // nouvelle file → l'ancien préchargé est perdu
        // Un démarrage resté en suspens ferait attendre la nouvelle file sans fin.
        libererSiPerime(music);
        await attendreLAccueilEnVol();
        libererSiPerime(music);
        queueChangeAllowedUntilRef.current = Date.now() + 4000;
        fileJeuRef.current = null;
        await music.setQueue({ song: catalogId });
        fileJeuRef.current = catalogId;
        if (ambianceFileRef.current !== null) {
          ambianceFileRef.current = null;
          reglerModes(music, false, false);
        }
        await jouerLecteur(music);
        // La lecture peut échouer silencieusement (autoplay policy) sans throw :
        // on vérifie l'état réel 1,5 s plus tard.
        scheduleUnlockCheck();
        return true;
      } catch (err: unknown) {
        // Chrome/Edge REJETTENT play() quand l'autoplay est bloqué
        // ("play() failed because the user didn't interact…"). On NE remonte
        // PAS une erreur bloquante : on lève l'overlay de secours (geste frais).
        console.warn('[Apple] play() rejected → audioBlocked=true:', (err as Error).message);
        faireTaireLAccueil();
        setAudioBlocked(true);
        return false;
      }
    },
    [scheduleUnlockCheck, attendreLAccueilEnVol, libererSiPerime, jouerLecteur],
  );

  /**
   * feat/next-track-preload — met le morceau SUIVANT en file d'attente du
   * lecteur PENDANT le morceau courant. Le lecteur le met en tampon : le
   * moment venu, playPrepared() démarre quasi instantanément.
   * Best-effort : false = pas préchargé (binaire natif trop ancien, API web
   * absente…) — le flux normal play() reste le repli, rien ne casse.
   */
  const prepareNext = useCallback(async (catalogId: string): Promise<boolean> => {
    if (preparedNextRef.current === catalogId) return true;
    if (useNativeRef.current) {
      // fix/un-seul-chemin — PLUS DE PRÉCHARGEMENT NATIF.
      //
      // Toutes les pannes depuis le 05/09 ont le même point commun : le
      // préchargement crée un DEUXIÈME chemin (insérer dans la file, sauter)
      // qui doit rester cohérent avec le premier (jouer), avec la fiche
      // d'état, avec les relances de la console et avec le garde-fou. Le
      // 09/09 : quatre copies du même morceau empilées, un titre qui ne
      // correspond pas à l'écran, un démarrage refusé à cause d'un
      // préchargement en cours.
      //
      // Un seul chemin désormais : à chaque titre, play(id) — file remplacée,
      // lecture, vérification. Prix : ~1 s de silence au changement de
      // titre. Pour remettre le préchargement : PRECHARGEMENT_NATIF = true.
      if (!PRECHARGEMENT_NATIF) return false;
      const ok = await nativeMusicKit.queueNext(catalogId);
      if (ok) preparedNextRef.current = catalogId;
      return ok;
    }
    const music = musicRef.current;
    if (!music) return false;
    // La file est celle de la musique d'accueil : on n'y ajoute rien pour le jeu.
    if (ambianceRef.current || ambianceFileRef.current !== null) return false;
    try {
      // MusicKit JS : ajoute en fin de file sans toucher à la lecture en cours.
      await music.playLater({ songs: [catalogId] });
      preparedNextRef.current = catalogId;
      return true;
    } catch {
      return false;
    }
  }, []);

  /**
   * feat/next-track-preload — démarre le morceau attendu s'il est déjà
   * préchargé (saut de file instantané). false → l'appelant fait play().
   */
  const playPrepared = useCallback(async (catalogId: string): Promise<boolean> => {
    if (preparedNextRef.current !== catalogId) return false;
    preparedNextRef.current = null;
    lastCatalogIdRef.current = catalogId;
    queueChangeAllowedUntilRef.current = Date.now() + 4000;
    if (useNativeRef.current) {
      // fix/skip-sans-fuite-audio — le saut natif est VÉRIFIÉ : après
      // skipToNext (qui coupe d'abord l'ancien titre côté natif), on sonde le
      // lecteur jusqu'à 1.5 s pour confirmer que le morceau EN LECTURE est bien
      // la cible. Pas confirmé → return false → l'appelant fait un play()
      // complet (setQueue). Résultat : soit bascule instantanée confirmée,
      // soit rechargement franc — jamais l'ancien titre qui continue.
      const jumped = await nativeMusicKit.skipToNext(catalogId);
      if (!jumped) return false;
      for (let i = 0; i < 10; i += 1) {
        await new Promise((r) => setTimeout(r, 150));
        try {
          const st = await nativeMusicKit.getStatus();
          if (st?.nowPlayingId === catalogId) {
            nowPlayingIdRef.current = st.nowPlayingId ?? '';
            remoteLog('apple', 'saut confirmé', { id: catalogId, apresMs: (i + 1) * 150 });
            verifierQueLeSonAvance(catalogId);
            return true;
          }
        } catch {
          /* sonde indisponible → on laisse la boucle finir */
        }
      }
      console.warn('[ApplePlayer] playPrepared non confirmé en 1.5s → fallback play()');
      remoteLog(
        'apple',
        'saut NON confirmé en 1,5 s → lecture complète',
        { id: catalogId },
        'warn',
      );
      return false;
    }
    const music = musicRef.current;
    if (!music) return false;
    // La file est celle de la musique d'accueil : rien de préchargé pour le jeu.
    if (ambianceRef.current || ambianceFileRef.current !== null) return false;
    try {
      // Même principe côté web : on coupe l'ancien titre avant le saut.
      libererSiPerime(music);
      try {
        await music.pause();
      } catch {
        /* noop */
      }
      await music.skipToNextItem();
      fileJeuRef.current = null;
      if (!music.isPlaying) await jouerLecteur(music);
      scheduleUnlockCheck();
      return true;
    } catch {
      return false;
    }
  }, []);

  const pause = useCallback(async (): Promise<void> => {
    if (useNativeRef.current) {
      await nativeMusicKit.pause();
      return;
    }
    const music = musicRef.current;
    if (!music) return;
    // feat/accueil-apple-sur-le-web — une pause du JEU ne coupe pas la musique
    // d'accueil (fin de manche, morceau absent…) : seul stopAmbiance l'arrête.
    if (ambianceRef.current) return;
    libererSiPerime(music);
    try {
      await music.pause();
    } catch {
      /* noop */
    }
  }, []);

  const resume = useCallback(async (): Promise<void> => {
    if (useNativeRef.current) {
      if (!enabledRef.current) return;
      await nativeMusicKit.resume();
      return;
    }
    const music = musicRef.current;
    if (!music || !enabledRef.current) return;
    // La file contient la playlist d'accueil : « reprendre » la relancerait.
    if (ambianceFileRef.current !== null) return;
    try {
      await jouerLecteur(music);
    } catch {
      /* noop */
    }
  }, []);

  const seek = useCallback(async (ms: number): Promise<void> => {
    if (useNativeRef.current) {
      await nativeMusicKit.seek(Math.max(0, ms));
      return;
    }
    const music = musicRef.current;
    if (!music) return;
    try {
      await music.seekToTime(Math.max(0, ms) / 1000);
    } catch {
      /* noop */
    }
  }, []);

  const setVolume = useCallback(async (v: number): Promise<void> => {
    if (useNativeRef.current) {
      await nativeMusicKit.setVolume(Math.max(0, Math.min(1, v)));
      return;
    }
    const music = musicRef.current;
    if (!music) return;
    try {
      music.volume = Math.max(0, Math.min(1, v));
    } catch {
      /* noop */
    }
  }, []);

  const activate = useCallback(async (): Promise<boolean> => {
    // fix/robust-autoplay-no-refresh (Apple) — appelé DEPUIS le clic « Démarrer
    // le blind test » (geste user frais). But : déverrouiller MusicKit une fois
    // pour toute la session. On (ré)autorise si nécessaire — authorize() DOIT
    // être appelé dans un geste user, ce que ce handler garantit. On NE recrée
    // pas l'instance MusicKit (elle est persistante, clé [enabled,
    // musicUserToken]) : le claim audio est ainsi conservé entre les morceaux.
    if (useNativeRef.current) {
      const { authorized } = await nativeMusicKit.authorize();
      setIsAuthorized(authorized);
      return authorized;
    }
    const music = musicRef.current;
    if (!music) return false;
    if (!music.isAuthorized) {
      try {
        await music.authorize();
        setIsAuthorized(music.isAuthorized);
      } catch (err) {
        console.warn('[Apple] activate(): authorize() échoué (best-effort):', err);
      }
    }
    return !!musicRef.current;
  }, []);

  const unblockAudio = useCallback(async (): Promise<boolean> => {
    // Appelé depuis l'overlay de secours (geste user frais garanti). (Ré)auto-
    // rise MusicKit si besoin puis rejoue le dernier morceau demandé. Le geste
    // frais bypasse la politique d'autoplay. Miroir youtube.tapToStart.
    if (useNativeRef.current) {
      const auth = await nativeMusicKit.authorize();
      setIsAuthorized(auth.authorized);
      const id = lastCatalogIdRef.current;
      if (!id) {
        setAudioBlocked(false);
        return auth.authorized;
      }
      const r = await nativeMusicKit.play(id);
      if (r.ok) setAudioBlocked(false);
      return r.ok;
    }
    const music = musicRef.current;
    if (!music) return false;
    if (!music.isAuthorized) {
      try {
        await music.authorize();
        setIsAuthorized(music.isAuthorized);
      } catch (err) {
        console.warn('[Apple] unblockAudio(): authorize() échoué:', err);
      }
    }
    const catalogId = lastCatalogIdRef.current;
    if (!catalogId) {
      // Pas de morceau connu — au moins on lève le blocage (rien à rejouer).
      setAudioBlocked(false);
      return !!musicRef.current;
    }
    try {
      ambianceJetonRef.current += 1;
      ambianceRef.current = false;
      // fix/lecteur-web-retenu — on arrive ici par un clic sur « Démarrer la
      // lecture » : le morceau n'a pas démarré. Si le lecteur garde son
      // démarrage en suspens, recharger la file n'aboutirait jamais (mesuré).
      // On le termine, et si le morceau est déjà dans la file on donne
      // « play » tout de suite, dans le geste — ce que Safari exige aussi.
      const coince = demarrageEnSuspens(music) && !music.isPlaying;
      if (coince) sonRetenuRef.current = true;
      libererSiPerime(music);
      if (coince && fileJeuRef.current === catalogId && ambianceFileRef.current === null) {
        await jouerLecteur(music);
        setAudioBlocked(false);
        scheduleUnlockCheck();
        return true;
      }
      await attendreLAccueilEnVol();
      fileJeuRef.current = null;
      await music.setQueue({ song: catalogId });
      fileJeuRef.current = catalogId;
      if (ambianceFileRef.current !== null) {
        ambianceFileRef.current = null;
        reglerModes(music, false, false);
      }
      await jouerLecteur(music);
      setAudioBlocked(false);
      scheduleUnlockCheck();
      return true;
    } catch (err: unknown) {
      console.warn('[Apple] unblockAudio() play rejeté (reste bloqué):', (err as Error).message);
      return false;
    }
  }, [scheduleUnlockCheck, attendreLAccueilEnVol, libererSiPerime, jouerLecteur]);

  /**
   * feat/accueil-apple-sur-le-web — la playlist d'accueil dans le lecteur web.
   *
   * Thomas, 29/11 : sur le web la salle entendait encore l'ancienne boucle
   * alors que l'app joue une playlist Apple. Même lecteur que le jeu, donc
   * même compte, et aucun passage de relais entre deux sources de son.
   *
   * La file n'est chargée qu'une fois : rappelée dans un geste (toucher, clic),
   * la fonction arrive sur `play()` sans attente, ce que Safari exige pour
   * laisser sortir le son.
   */
  const playAmbiance = useCallback(
    async (playlistId: string, aleatoire: boolean): Promise<EtatAmbianceWeb> => {
      if (useNativeRef.current) return 'echec';
      const music = musicRef.current;
      if (!music || !enabledRef.current || !music.isAuthorized) return 'echec';
      const jeton = ++ambianceJetonRef.current;
      ambianceRef.current = true;
      // Un essai précédent retenu par le navigateur laisse le lecteur coincé.
      libererSiPerime(music);
      try {
        if (ambianceFileRef.current !== playlistId) {
          // Un chargement déjà parti (premier essai) : on l'attend, on n'en
          // lance pas un second.
          let chargement = ambianceChargementRef.current;
          if (!chargement) {
            // Un titre préchargé pour le jeu serait perdu avec l'ancienne file.
            preparedNextRef.current = null;
            fileJeuRef.current = null;
            reglerModes(music, aleatoire, true);
            chargement = music.setQueue({ playlist: playlistId });
            ambianceChargementRef.current = chargement;
          }
          try {
            await chargement;
          } finally {
            if (ambianceChargementRef.current === chargement) ambianceChargementRef.current = null;
          }
          // La file contient bien la playlist, même si un autre ordre est
          // arrivé entre-temps : on le note avant de lui laisser la place.
          ambianceFileRef.current = playlistId;
          if (jeton !== ambianceJetonRef.current) return 'annule';
        }
        await jouerLecteur(music);
      } catch (err: unknown) {
        if (jeton !== ambianceJetonRef.current) return 'annule';
        if (ambianceFileRef.current === playlistId) return 'bloque';
        ambianceRef.current = false;
        // La file est restée celle du jeu : on lui rend son ordre de lecture.
        reglerModes(music, false, false);
        console.warn('[Apple] playlist d accueil refusée :', (err as Error)?.message);
        return 'echec';
      }
      if (jeton !== ambianceJetonRef.current) return 'annule';
      await new Promise((r) => window.setTimeout(r, 1500));
      if (jeton !== ambianceJetonRef.current) return 'annule';
      if (music.isPlaying) return 'joue';
      // Pas de son : si c'est le navigateur qui le retient, le lecteur est
      // coincé — on le note pour le libérer au prochain ordre.
      if (!(await sonPermisSansGeste())) sonRetenuRef.current = true;
      if (jeton !== ambianceJetonRef.current) return 'annule';
      return music.isPlaying ? 'joue' : 'bloque';
    },
    [libererSiPerime, jouerLecteur],
  );

  const stopAmbiance = useCallback(async (): Promise<void> => {
    if (useNativeRef.current) return;
    const tenaitLeLecteur = ambianceRef.current;
    ambianceJetonRef.current += 1;
    ambianceRef.current = false;
    // Un morceau du jeu a déjà pris la suite : surtout ne pas le mettre en pause.
    if (!tenaitLeLecteur) return;
    const music = musicRef.current;
    if (!music) return;
    libererSiPerime(music);
    try {
      await music.pause();
    } catch {
      /* noop */
    }
  }, [libererSiPerime]);

  // Cleanup du timer de vérification au unmount.
  useEffect(() => {
    return () => {
      if (unlockCheckRef.current !== null) {
        window.clearTimeout(unlockCheckRef.current);
        unlockCheckRef.current = null;
      }
    };
  }, []);

  // feat/synced-lyrics — lecture directe de la position MusicKit (pas l'état
  // React) : l'overlay paroles l'appelle à chaque frame d'animation.
  /**
   * fix/live-sync-check — identité du morceau réellement en lecture.
   * '' = indisponible (binaire natif ancien, lecteur pas prêt) → contrôle sauté.
   */
  const readNowPlayingId = useCallback((): string => {
    if (useNativeRef.current) return nowPlayingIdRef.current;
    const m = musicRef.current as unknown as { nowPlayingItem?: { id?: string } } | null;
    return m?.nowPlayingItem?.id ?? '';
  }, []);

  const readPositionMs = useCallback((): number => {
    const m = musicRef.current;
    if (!m) return 0;
    return Math.round((m.currentPlaybackTime ?? 0) * 1000);
  }, []);

  return {
    status,
    error,
    errorCode,
    isAuthorized,
    isPlaying,
    positionMs,
    readPositionMs,
    durationMs,
    play,
    pause,
    resume,
    seek,
    setVolume,
    prepareNext,
    playPrepared,
    readNowPlayingId,
    activate,
    audioBlocked,
    refusNatif,
    prechauffage,
    unblockAudio,
    playAmbiance,
    stopAmbiance,
  };
}
