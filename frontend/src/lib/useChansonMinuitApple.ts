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

interface Options {
  apple: UseAppleMusicPlayerResult;
  /** Minuit est passé, la fête est à l'écran, et le son passe par Apple. */
  fete: boolean;
  /** Une manche est en cours (sinon la musique d'attente reprend seule). */
  enManche: boolean;
  enPause: boolean;
}

export function useChansonMinuitApple({
  apple,
  fete,
  enManche,
  enPause,
}: Options): MutableRefObject<boolean> {
  /** Vrai tant que la file du lecteur contient la chanson à la place du jeu. */
  const fileRemplacee = useRef(false);
  const appleRef = useRef(apple);
  appleRef.current = apple;
  const etatRef = useRef({ enManche, enPause });
  etatRef.current = { enManche, enPause };

  useEffect(() => {
    if (!fete) return;
    fileRemplacee.current = true;
    remoteLog('minuit', 'chanson de minuit demandée au lecteur Apple', {
      id: CHANSON_MINUIT_APPLE,
    });
    void appleRef.current.play(CHANSON_MINUIT_APPLE).then((ok) => {
      // Entre deux manches, le lecteur du jeu est au repos et refuse : on passe
      // par le pont, comme la musique d'attente.
      if (ok || !nativeMusicKit.isAvailable()) return;
      void nativeMusicKit.play(CHANSON_MINUIT_APPLE).catch(() => undefined);
    });
    return () => {
      // Pas d'annulation au démontage : si la partie est toujours en pause
      // (« garder la pause »), la chanson doit s'arrêter.
      window.setTimeout(() => {
        const e = etatRef.current;
        if (fileRemplacee.current && e.enManche && e.enPause) void appleRef.current.pause();
      }, ATTENTE_REPRISE_MS);
    };
  }, [fete]);

  return fileRemplacee;
}
