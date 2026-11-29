/**
 * useLobbyAmbiance — feat/ambiance-salon
 *
 * De la musique dans la salle PENDANT QUE LES JOUEURS SE CONNECTENT.
 *
 * Avant, l'animateur basculait l'iPad sur une autre appli de musique le temps
 * que tout le monde scanne le QR code, puis revenait sur Tutti. Deux ennuis :
 * le geste à refaire à chaque partie, et surtout iOS qui suspend le contexte
 * audio de la WebView pendant l'aller-retour — c'est la cause la plus
 * fréquente d'un premier morceau qui ne part pas (cf. lib/audioUnlock.ts).
 *
 * Trois chemins, dans cet ordre :
 *
 *   1. iPad natif + playlist Apple Music réglée → le pont natif joue cette
 *      playlist en aléatoire et en boucle (vraie musique, jamais lassante).
 *   2. Console web + compte Apple prêt → la même playlist, dans le lecteur web
 *      du jeu (feat/accueil-apple-sur-le-web, 29/11).
 *   3. Sinon → `useSelectionBackgroundMusic`, la boucle MP3 intégrée, qui
 *      marche partout (quiz, pas de compte Apple, playlist refusée).
 *
 * Le chemin 1 partage la file de `ApplicationMusicPlayer` avec le jeu : il la
 * REND explicitement (`stopAmbiance`) avant que la partie démarre, pour que le
 * premier morceau retrouve exactement l'état qu'il connaît déjà. D'où
 * `arreter()`, que la console appelle sur le bouton de lancement — sans
 * attendre le démontage du hook, qui arriverait trop tard.
 *
 * fix/un-seul-lecteur (16/11) — sur l'iPad natif avec Apple Music, la boucle
 * MP3 n'est PLUS JAMAIS jouée, même en secours : c'est le passage de relais
 * entre elle et le lecteur Apple qui coupait la musique (cf. lib/sonNatif.ts).
 * L'ambiance passe par le lecteur Apple (playlist par défaut : Chill House),
 * et quand un morceau du jeu prend la suite, le lecteur n'est pas mis en
 * pause : le morceau remplace l'ambiance par insertion + saut.
 *
 * feat/accueil-apple-sur-le-web (29/11) — Thomas : « sur le web, la musique
 * d'accueil, c'est l'ancienne ». Le web n'avait jamais reçu le chemin Apple.
 * Il joue maintenant la playlist dans le lecteur web du jeu : même compte,
 * même lecteur, et la boucle intégrée ne sert plus que de secours (lecteur
 * pas prêt après 10 s, playlist refusée). Le navigateur peut exiger un geste
 * avant de laisser sortir le son : on relance au premier toucher ou clic.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { nativeMusicKit } from './nativeMusicKit.js';
import { remoteLog } from './remoteLog.js';
import type { EtatAmbianceWeb } from './useAppleMusicPlayer.js';
import { useSelectionBackgroundMusic } from './useSelectionBackgroundMusic.js';

/** Le lecteur Apple du web, vu par la musique d'accueil. */
export interface LecteurWebAccueil {
  /** Lecteur chargé et compte Apple accepté : la playlist peut partir. */
  pret: boolean;
  /** Lecteur en erreur ou sans compte : inutile d'attendre, boucle intégrée. */
  enEchec: boolean;
  jouer: (playlistId: string, aleatoire: boolean) => Promise<EtatAmbianceWeb>;
  arreter: () => Promise<void>;
}

interface Options {
  /** true = phase d'attente / entre-manches / sélection : il faut du son. */
  enabled: boolean;
  /** Playlist Apple Music de l'établissement (pl.xxxx), ou null. */
  playlistId: string | null;
  /** Lire la playlist en aléatoire. */
  aleatoire: boolean;
  /**
   * fix/un-seul-lecteur — true quand le lecteur Apple natif fait tout le son
   * de la soirée (iPad natif, blind test, source Apple). Alors : ambiance par
   * Apple, jamais de boucle MP3.
   */
  appleSeul: boolean;
  /**
   * fix/un-seul-lecteur — true quand la phase qui suit l'ambiance est un
   * morceau du jeu joué par Apple : on ne met pas le lecteur en pause, le
   * morceau remplace l'ambiance.
   */
  sortieVersJeu: boolean;
  /**
   * fix/un-seul-lecteur — true entre deux manches : le dernier morceau du jeu
   * n'a pas été mis en pause (l'ambiance devait le remplacer). Si l'ambiance
   * ne démarre pas, on le met en pause pour ne pas le laisser jouer.
   */
  pauseSiEchec: boolean;
  /**
   * feat/accueil-apple-sur-le-web — le lecteur Apple du web quand la musique
   * d'accueil doit passer par lui (console web, blind test, compte Apple
   * obtenu). null = pas de chemin Apple sur le web (quiz, pas de compte…).
   */
  web?: LecteurWebAccueil | null;
}

interface Resultat {
  /**
   * Rend le lecteur à la partie. À appeler au lancement, avant le 1er morceau.
   * `pause: false` quand le premier morceau est joué par Apple.
   */
  arreter: (options?: { pause?: boolean }) => Promise<void>;
  /** true quand c'est la playlist Apple qui joue (et non la boucle MP3). */
  surApple: boolean;
}

/** Nombre d'essais si le lecteur est occupé (préchauffage en cours…). */
const ESSAIS_AMBIANCE = 5;
const ECART_ESSAIS_MS = 3000;
/** Web : attente du lecteur Apple avant de se rabattre sur la boucle intégrée. */
const ATTENTE_LECTEUR_WEB_MS = 10_000;
/**
 * Web : quelques nouveaux essais d'office tant que le son ne sort pas. Au-delà,
 * seul un geste sur la page peut le débloquer : on continue de l'attendre.
 */
const ESSAIS_WEB = 6;
const ECART_ESSAIS_WEB_MS = 5000;
/**
 * Gestes pendant lesquels un navigateur accepte de laisser sortir le son
 * (doigt relevé, clic, touche). Un toucher en produit deux d'affilée
 * (touchend puis click) : le second est ignoré.
 */
const GESTES = ['touchend', 'click', 'keydown'] as const;
const ECART_ENTRE_GESTES_MS = 700;

export function useLobbyAmbiance({
  enabled,
  playlistId,
  aleatoire,
  appleSeul,
  sortieVersJeu,
  pauseSiEchec,
  web = null,
}: Options): Resultat {
  const [surApple, setSurApple] = useState(false);
  /** Garde-fou : une seule tentative par entrée en phase d'attente. */
  const tenteRef = useRef(false);
  const arreteRef = useRef(false);
  /**
   * fix/gel-au-demarrage — true seulement si la playlist Apple d'ambiance a
   * réellement été demandée au lecteur natif (on ne « rend » jamais un lecteur
   * qui n'a pas joué d'ambiance : journal du 07/11, stopAmbiance sur un lecteur
   * jamais utilisé → gel au premier morceau).
   */
  const ambianceAppleLanceeRef = useRef(false);
  /** Lu au démontage : la phase suivante est-elle un morceau Apple du jeu ? */
  const sortieVersJeuRef = useRef(sortieVersJeu);
  sortieVersJeuRef.current = sortieVersJeu;
  const pauseSiEchecRef = useRef(pauseSiEchec);
  pauseSiEchecRef.current = pauseSiEchec;

  const appleNatif =
    appleSeul && playlistId !== null && playlistId !== '' && nativeMusicKit.isAvailable();
  const peutApple = enabled && appleNatif;

  const arreter = useCallback(async (options: { pause?: boolean } = {}): Promise<void> => {
    if (arreteRef.current) return;
    arreteRef.current = true;
    setSurApple(false);
    if (!ambianceAppleLanceeRef.current) return;
    ambianceAppleLanceeRef.current = false;
    await nativeMusicKit.stopAmbiance({ pause: options.pause !== false });
  }, []);

  useEffect(() => {
    if (!peutApple || playlistId === null) {
      tenteRef.current = false;
      setSurApple(false);
      return;
    }
    if (tenteRef.current) return;
    tenteRef.current = true;
    arreteRef.current = false;

    let vivant = true;
    let minuteur: number | null = null;
    const essayer = async (essai: number): Promise<void> => {
      if (!vivant) return;
      ambianceAppleLanceeRef.current = true;
      const ok = await nativeMusicKit.playPlaylist(playlistId, aleatoire);
      if (!vivant) return;
      if (ok) {
        setSurApple(true);
        remoteLog('ambiance', 'musique d attente Apple : lecture demandée', { playlistId, essai });
        return;
      }
      // Lecteur occupé (préchauffage, morceau en cours de démarrage) ou
      // refus : on réessaie un peu plus tard. Pas de boucle MP3 en secours —
      // c'est elle qui cassait le premier morceau Apple.
      if (essai < ESSAIS_AMBIANCE) {
        minuteur = window.setTimeout(() => void essayer(essai + 1), ECART_ESSAIS_MS);
      } else {
        if (pauseSiEchecRef.current) void nativeMusicKit.pause().catch(() => undefined);
        remoteLog(
          'ambiance',
          'musique d attente Apple : pas démarrée après plusieurs essais — salle sans musique d attente',
          { playlistId },
          'warn',
        );
      }
    };
    void essayer(1);

    return () => {
      vivant = false;
      if (minuteur !== null) window.clearTimeout(minuteur);
      if (ambianceAppleLanceeRef.current) {
        ambianceAppleLanceeRef.current = false;
        void nativeMusicKit.stopAmbiance({ pause: !sortieVersJeuRef.current });
      }
      setSurApple(false);
    };
  }, [peutApple, playlistId, aleatoire]);

  // ── Console web : la playlist d'accueil dans le lecteur Apple du jeu ───────
  const appleWeb = !appleNatif && web !== null && playlistId !== null && playlistId !== '';
  const webPret = appleWeb && web !== null && web.pret;
  const webEnEchec = appleWeb && web !== null && web.enEchec;
  /** La playlist n'a pas pu partir (refusée par Apple). */
  const [webRate, setWebRate] = useState(false);
  /** Le lecteur web n'est toujours pas prêt après l'attente. */
  const [webTropLong, setWebTropLong] = useState(false);
  const webRef = useRef(web);
  webRef.current = web;

  // À chaque nouvelle phase d'attente, on redonne sa chance à Apple.
  useEffect(() => {
    if (enabled) return;
    setWebRate(false);
    setWebTropLong(false);
  }, [enabled]);

  useEffect(() => {
    if (!enabled || !appleWeb || webPret || webEnEchec) return;
    const minuteur = window.setTimeout(() => {
      setWebTropLong(true);
      remoteLog(
        'ambiance',
        'musique d accueil web : lecteur Apple pas prêt après 10 s — boucle intégrée',
        {},
        'warn',
      );
    }, ATTENTE_LECTEUR_WEB_MS);
    return () => window.clearTimeout(minuteur);
  }, [enabled, appleWeb, webPret, webEnEchec]);

  const jouerSurLeWeb = enabled && webPret && !webRate && playlistId !== null;
  useEffect(() => {
    if (!jouerSurLeWeb || playlistId === null) return;
    let vivant = true;
    let minuteur: number | null = null;
    let essais = 0;
    let lance = false;
    // Gardé pour la sortie : au moment du nettoyage, `webRef` peut déjà valoir
    // null (le chemin Apple vient d'être retiré) alors qu'il faut bien arrêter
    // la playlist qui joue.
    const arreterLeLecteur = webRef.current?.arreter;
    const retirerLesGestes = (): void => {
      for (const geste of GESTES) window.removeEventListener(geste, surGeste);
    };
    const tenter = async (dansUnGeste: boolean): Promise<void> => {
      if (!vivant || lance) return;
      const lecteur = webRef.current;
      if (!lecteur) return;
      const reponse = await lecteur.jouer(playlistId, aleatoire);
      if (!vivant || lance || reponse === 'annule') return;
      if (reponse === 'joue') {
        lance = true;
        retirerLesGestes();
        if (minuteur !== null) window.clearTimeout(minuteur);
        setSurApple(true);
        remoteLog('ambiance', 'musique d accueil web : playlist Apple en lecture', {
          playlistId,
          essais,
          dansUnGeste,
        });
        return;
      }
      if (reponse === 'echec') {
        retirerLesGestes();
        setWebRate(true);
        remoteLog(
          'ambiance',
          'musique d accueil web : playlist Apple refusée — boucle intégrée',
          { playlistId },
          'warn',
        );
        return;
      }
      // 'bloque' : le navigateur retient le son tant que personne n'a touché
      // la page. Les écouteurs ci-dessous relancent au premier geste ; on
      // réessaie aussi quelques fois d'office, au cas où le son tardait juste.
      if (dansUnGeste) return;
      essais += 1;
      if (essais === 1) {
        remoteLog('ambiance', 'musique d accueil web : son retenu, attente d un geste', {
          playlistId,
        });
      }
      if (essais >= ESSAIS_WEB) return;
      minuteur = window.setTimeout(() => void tenter(false), ECART_ESSAIS_WEB_MS);
    };
    let dernierGeste = 0;
    function surGeste(): void {
      const maintenant = Date.now();
      if (maintenant - dernierGeste < ECART_ENTRE_GESTES_MS) return;
      dernierGeste = maintenant;
      void tenter(true);
    }
    for (const geste of GESTES) window.addEventListener(geste, surGeste);
    void tenter(false);

    return () => {
      vivant = false;
      if (minuteur !== null) window.clearTimeout(minuteur);
      retirerLesGestes();
      // Sans effet si un morceau du jeu a déjà pris la suite (cf. stopAmbiance).
      void arreterLeLecteur?.();
      setSurApple(false);
    };
  }, [jouerSurLeWeb, playlistId, aleatoire]);

  // Boucle MP3 intégrée : partout SAUF sur l'iPad natif quand Apple fait tout
  // le son (fix/un-seul-lecteur — même pas en secours). Sur le web, elle ne
  // joue que si la playlist Apple ne peut pas : pas de chemin Apple, lecteur
  // en erreur ou trop long à venir, playlist refusée.
  const boucleIntegree =
    !appleNatif && (!appleWeb || webEnEchec || webRate || (webTropLong && !webPret));
  useSelectionBackgroundMusic({ enabled: enabled && boucleIntegree });

  return { arreter, surApple };
}
