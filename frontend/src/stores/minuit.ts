/**
 * stores/minuit.ts — feat/decompte-nouvel-an
 * La page affichée (console, téléphone, TV) dit ici quelle partie elle montre ;
 * <CoucheMinuit />, posée une seule fois à la racine, fait le reste. Les pages
 * de jeu, qui ont une dizaine de rendus différents, n'ont ainsi rien à changer.
 */
import { useEffect } from 'react';
import { create } from 'zustand';
import type { Socket } from 'socket.io-client';

export interface PartieMinuit {
  sessionId: string;
  socket: Socket | null;
  /** console : son et boutons. telecommande : boutons. ecran / joueur : image seule. */
  role: 'console' | 'telecommande' | 'ecran' | 'joueur';
  /** Jeton de participant (télécommande). */
  jeton: string | null;
  anglais: boolean;
  /** iPad au blind test : la page ne joue aucun son (useChansonMinuitApple). */
  muette: boolean;
}

interface Etat {
  partie: PartieMinuit | null;
  /** Le décompte est en cours : la musique d'ambiance doit se taire. */
  affiche: boolean;
  /** Le décompte est en cours et minuit n'est pas passé : musique de fond. */
  avant: boolean;
  /** Minuit vient de passer : c'est l'heure de la chanson. */
  fete: boolean;
  /** Le bouton « Décompte » de la console a été touché : montrer le bandeau. */
  demande: boolean;
  setPartie: (p: PartieMinuit | null) => void;
  setAffiche: (a: boolean) => void;
  setDemande: (d: boolean) => void;
  setFete: (f: boolean) => void;
  setAvant: (a: boolean) => void;
}

export const useMinuitStore = create<Etat>((set) => ({
  partie: null,
  affiche: false,
  demande: false,
  fete: false,
  avant: false,
  setPartie: (partie) => set({ partie }),
  setAffiche: (affiche) => set({ affiche }),
  setDemande: (demande) => set({ demande }),
  setFete: (fete) => set({ fete }),
  setAvant: (avant) => set({ avant }),
}));

/** À appeler par une page de jeu. `sessionId` null : pas de partie en cours. */
export function useAnnoncerPartie(
  sessionId: string | null,
  socket: Socket | null,
  role: PartieMinuit['role'],
  options: { jeton?: string | null; anglais?: boolean; muette?: boolean } = {},
): void {
  const setPartie = useMinuitStore((s) => s.setPartie);
  const jeton = options.jeton ?? null;
  const anglais = options.anglais ?? false;
  const muette = options.muette ?? false;
  useEffect(() => {
    setPartie(sessionId ? { sessionId, socket, role, jeton, anglais, muette } : null);
  }, [sessionId, socket, role, jeton, anglais, muette, setPartie]);
  useEffect(() => () => setPartie(null), [setPartie]);
}
