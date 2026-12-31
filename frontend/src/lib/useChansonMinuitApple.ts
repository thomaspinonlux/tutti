/**
 * useChansonMinuitApple — feat/decompte-nouvel-an, 31/12/2026
 *
 * Thomas : « est-ce que tu as vraiment testé la mise en pause […] et la reprise
 * du jeu ? Je voudrais pas que tu me fasses un bug ».
 *
 * Sur l'iPad, au blind test, la page ne doit produire AUCUN son (sonNatif.ts) :
 * toutes les coupures connues tombent sur le premier morceau Apple qui suit un
 * son joué par l'app. Le tic-tac et la chanson de minuit en étaient un, juste
 * avant la reprise de la partie.
 *
 * Ici, la chanson de minuit passe donc par le lecteur Apple lui-même, avec la
 * commande qui sert à changer de morceau toute la soirée. À la reprise, le
 * morceau du jeu est relancé par la même commande : « reprendre » relancerait
 * la chanson de minuit (cf. `fileRemplacee` dans useAppleMusicAudioSync).
 */
import { useEffect, useRef, type MutableRefObject } from 'react';
import { nativeMusicKit } from './nativeMusicKit.js';
import { remoteLog } from './remoteLog.js';
import type { UseAppleMusicPlayerResult } from './useAppleMusicPlayer.js';

/** « Celebration », Kool & The Gang (présent dans les playlists du jeu). */
export const CHANSON_MINUIT_APPLE = '1444107530';
/** La partie reprend juste après : on ne met en pause que si elle ne l'a pas fait. */
const ATTENTE_REPRISE_MS = 1500;

/** Lecteur occupé (la musique de fond lui rend la main) : on réessaie. */
const ESSAIS = 4;
const ECART_ESSAIS_MS = 1500;

interface Options {
  apple: UseAppleMusicPlayerResult;
  /** Le décompte est affiché avant minuit : la musique d'attente sert de fond. */
  fond: boolean;
  /** Minuit est passé, la fête est à l'écran, et le son passe par Apple. */
  fete: boolean;
  /** Une manche est en cours (sinon la musique d'attente reprend seule). */
  enManche: boolean;
  enPause: boolean;
  /** Identifiant Apple du morceau du jeu en cours, s'il y en a un. */
  morceauJeu: string | null;
}

export function useChansonMinuitApple({
  apple,
  fond,
  fete,
  enManche,
  enPause,
  morceauJeu,
}: Options): { fileRemplacee: MutableRefObject<boolean>; repriseA: MutableRefObject<number> } {
  /** Vrai tant que la file du lecteur contient autre chose que le morceau du jeu. */
  const fileRemplacee = useRef(false);
  /** Où en était le morceau du jeu, pour le reprendre au même endroit. */
  const repriseA = useRef(0);
  const morceauRef = useRef(morceauJeu);
  morceauRef.current = morceauJeu;
  const appleRef = useRef(apple);
  appleRef.current = apple;
  const etatRef = useRef({ enManche, enPause });
  etatRef.current = { enManche, enPause };

  // Dès que la musique de fond ou la chanson prend le lecteur, « reprendre »
  // ne vaut plus : le morceau du jeu devra être relancé.
  const occupe = fond || fete;
  useEffect(() => {
    if (!occupe) return;
    // Si la pause n'est pas encore arrivée, le lecteur est toujours sur le
    // morceau du jeu : on note où il en est avant que le fond ne le remplace.
    const a = appleRef.current;
    if (
      repriseA.current === 0 &&
      morceauRef.current &&
      a.readNowPlayingId() === morceauRef.current
    ) {
      repriseA.current = a.positionMs;
    }
    fileRemplacee.current = true;
    return () => {
      // La partie reprend juste après. Si elle reste en pause (« garder la
      // pause », pause de l'animateur), la musique doit s'arrêter.
      window.setTimeout(() => {
        const e = etatRef.current;
        if (fileRemplacee.current && e.enManche && e.enPause) void appleRef.current.pause();
      }, ATTENTE_REPRISE_MS);
    };
  }, [occupe]);

  useEffect(() => {
    if (!fete) return;
    let vivant = true;
    remoteLog('minuit', 'chanson de minuit demandée au lecteur Apple', {
      id: CHANSON_MINUIT_APPLE,
    });
    const essayer = async (essai: number): Promise<void> => {
      if (!vivant) return;
      let ok = await appleRef.current.play(CHANSON_MINUIT_APPLE);
      // Entre deux manches, le lecteur du jeu est au repos et refuse : on passe
      // par le pont, comme la musique d'attente.
      if (!ok && vivant && nativeMusicKit.isAvailable()) {
        ok = await nativeMusicKit
          .play(CHANSON_MINUIT_APPLE)
          .then((r) => r.ok)
          .catch(() => false);
      }
      if (ok || !vivant) return;
      if (essai < ESSAIS) window.setTimeout(() => void essayer(essai + 1), ECART_ESSAIS_MS);
      else remoteLog('minuit', 'chanson de minuit : pas démarrée', {}, 'warn');
    };
    void essayer(1);
    return () => {
      vivant = false;
    };
  }, [fete]);

  return { fileRemplacee, repriseA };
}
