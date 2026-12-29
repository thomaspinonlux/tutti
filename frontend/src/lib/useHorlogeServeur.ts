/**
 * useHorlogeServeur — feat/decompte-nouvel-an
 * L'heure du serveur, tenue à jour : mesure au montage, puis toutes les cinq
 * minutes et à chaque retour au premier plan (un iPad qui dort dérive).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { mesurerHorlogeServeur } from './minuit.js';

export type SourceHorloge = 'mesure' | 'serveur' | 'appareil';

/** `actif` à false : aucune requête (téléphones loin de minuit). */
export function useHorlogeServeur(actif = true): {
  maintenant: () => number;
  source: SourceHorloge;
} {
  const ecart = useRef(0);
  const [source, setSource] = useState<SourceHorloge>('mesure');

  useEffect(() => {
    if (!actif) return;
    let vivant = true;
    const mesurer = async (): Promise<void> => {
      const m = await mesurerHorlogeServeur();
      if (!vivant) return;
      if (m) {
        ecart.current = m.ecartMs;
        setSource('serveur');
      } else {
        // On garde le dernier écart connu s'il y en a un ; sinon l'appareil.
        setSource((s) => (s === 'serveur' ? 'serveur' : 'appareil'));
      }
    };
    void mesurer();
    const minuteur = window.setInterval(() => void mesurer(), 5 * 60 * 1000);
    const auRetour = (): void => {
      if (document.visibilityState === 'visible') void mesurer();
    };
    document.addEventListener('visibilitychange', auRetour);
    return () => {
      vivant = false;
      window.clearInterval(minuteur);
      document.removeEventListener('visibilitychange', auRetour);
    };
  }, [actif]);

  const maintenant = useCallback((): number => Date.now() + ecart.current, []);
  return { maintenant, source };
}
