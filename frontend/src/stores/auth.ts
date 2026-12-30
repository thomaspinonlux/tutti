/**
 * Store Zustand pour l'auth/session courante.
 *
 * Source de vérité : Supabase client (qui persiste en localStorage).
 * Ce store mirror l'état Supabase pour permettre les re-renders React.
 *
 * Le hook `useAuthInit` (à appeler une fois dans App.tsx) écoute les
 * changements via `supabase.auth.onAuthStateChange` et met à jour le store.
 */

import { create } from 'zustand';
import { isAuthRetryableFetchError, type Session, type User } from '@supabase/supabase-js';
import { supabase } from '../lib/supabase';

interface AuthState {
  session: Session | null;
  user: User | null;
  loading: boolean;
  setSession: (session: Session | null) => void;
  setLoading: (loading: boolean) => void;
  signOut: () => Promise<void>;
}

export const useAuthStore = create<AuthState>((set) => ({
  session: null,
  user: null,
  loading: true,
  setSession: (session) =>
    set({
      session,
      user: session?.user ?? null,
    }),
  setLoading: (loading) => set({ loading }),
  signOut: async () => {
    // fix/reste-connecte — CET appareil seulement. Par défaut Supabase ferme la
    // session partout : se déconnecter du téléphone déconnectait l'iPad.
    await supabase.auth.signOut({ scope: 'local' });
    set({ session: null, user: null });
  },
}));

/** Au-delà, sans réseau, on montre la connexion (elle se referme seule s'il revient). */
const ATTENTE_RESEAU_MS = 20_000;

/**
 * À appeler une fois au démarrage (dans App.tsx).
 * Initialise le store avec la session existante (si stockée en localStorage)
 * et écoute les changements d'auth.
 *
 * fix/prod-bugs-csp-covers-voice-auth — robust contre les refresh tokens
 * invalides (expirés / révoqués / format changé après hotfix Supabase).
 * Avant le fix, l'erreur "AuthApiError: Invalid Refresh Token: Refresh
 * Token Not Found" s'affichait en boucle dans la console au boot car
 * `getSession()` rejette quand le refresh échoue. On catch, on signOut
 * pour vider localStorage proprement, et on continue en non-authentifié.
 */
export function initAuth(): () => void {
  const { setSession, setLoading } = useAuthStore.getState();
  let arrete = false;
  let minuteur = 0;
  const depart = Date.now();

  const finir = (session: Session | null): void => {
    setSession(session);
    setLoading(false);
  };

  // fix/reste-connecte — PAS DE RÉSEAU N'EST PAS « PAS CONNECTÉ ». Au réveil de
  // l'iPad le Wi-Fi met quelques secondes à revenir ; la session est toujours
  // gardée sur l'appareil. On réessaie au lieu de montrer la connexion.
  const reessayer = (raison: string): void => {
    if (arrete || useAuthStore.getState().session) return;
    console.warn('[Auth] session illisible pour le moment :', raison);
    if (Date.now() - depart > ATTENTE_RESEAU_MS) setLoading(false);
    minuteur = window.setTimeout(lire, 2000);
  };

  const lire = (): void => {
    supabase.auth
      .getSession()
      .then(({ data, error }) => {
        if (arrete) return;
        if (!error) {
          finir(data.session);
          return;
        }
        if (isAuthRetryableFetchError(error)) {
          reessayer(error.message);
          return;
        }
        // Refus du serveur (jeton révoqué ou inconnu) : on vide l'appareil pour
        // ne pas retomber sur le même jeton cassé, et on demande la connexion.
        console.info('[Auth] session refusée par le serveur :', error.message);
        void supabase.auth.signOut({ scope: 'local' }).catch(() => undefined);
        finir(null);
      })
      .catch((err: unknown) => {
        if (!arrete) reessayer(err instanceof Error ? err.message : String(err));
      });
  };
  lire();

  // Écoute des changements (login, logout, refresh token)
  const { data } = supabase.auth.onAuthStateChange((event, session) => {
    // L'état de départ est lu par `lire()` : ici, il vaut « personne » dès que
    // le réseau manque, ce qui renvoyait à la connexion.
    if (event === 'INITIAL_SESSION') return;
    finir(session);
  });

  return () => {
    arrete = true;
    window.clearTimeout(minuteur);
    data.subscription.unsubscribe();
  };
}
