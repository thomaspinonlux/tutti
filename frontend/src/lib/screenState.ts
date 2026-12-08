/**
 * Wrapper API /api/workspace/screen-state — source unique pour l'écran TV.
 *
 * Réécriture complète logique état TV : polling 2s, no socket, no cache.
 * Le backend calcule l'état from scratch en lisant la DB à chaque appel.
 */

import type {
  CorrectAnswerEntry,
  CumulativeScore,
  CurrentTrackState,
  SessionWithParticipants,
} from '@tutti/shared';
import { api } from './api.js';
import type { RoundRankingEntry, RoundPlayerEntry, FastestPlayer } from './sessions.js';

export type ScreenStateValue =
  | 'IDLE'
  | 'LOBBY'
  | 'PLAYING'
  | 'PAUSED'
  | 'ROUND_PODIUM'
  | 'FINAL_PODIUM'
  | 'PLAYLIST_SELECTION';

export type ScreenState =
  | { state: 'IDLE'; lastUpdate: string }
  | {
      state: 'LOBBY';
      sessionId: string;
      joinCode: string;
      sessionName: string | null;
      /** feat/partie-en-anglais — langue de la partie : l'écran s'y met. */
      langue?: string;
      players: Array<{ id: string; pseudo: string; team_id: string | null }>;
      /** fix/tv-quiz — absent sur un serveur pas encore à jour : blind test. */
      gameType?: 'TRACKS' | 'QUIZZ';
      lastUpdate: string;
    }
  | {
      state: 'PLAYING';
      sessionId: string;
      joinCode: string;
      sessionName: string | null;
      /** feat/partie-en-anglais — langue de la partie : l'écran s'y met. */
      langue?: string;
      /**
       * Vue session enrichie pour MainScreenView (rounds + participants +
       * is_paused + has_animator + mode). Permet à la TV v2 d'afficher
       * vinyl rotation, confettis, countdown, etc. via MainScreenView.
       */
      session: SessionWithParticipants;
      currentTrack: CurrentTrackState | null;
      cumulative: CumulativeScore[];
      correctAnswers: CorrectAnswerEntry[];
      phase2StartedAt: string | null;
      roundPosition: number;
      roundsTotal: number;
      /** feat/tv-join-qr-codes — overlay QR géant demandé par l'animateur. */
      qr_overlay: boolean;
      /**
       * feat/synced-lyrics — l'animateur a demandé l'affichage des paroles.
       * Ne porte PAS le texte : la TV le charge via fetchCurrentLyrics(), qui
       * refuse tant que le morceau n'est pas révélé.
       */
      lyrics_overlay: boolean;
      lastUpdate: string;
    }
  | {
      state: 'PAUSED';
      sessionId: string;
      joinCode: string;
      sessionName: string | null;
      /** feat/partie-en-anglais — langue de la partie : l'écran s'y met. */
      langue?: string;
      session: SessionWithParticipants;
      currentTrack: CurrentTrackState | null;
      /** fix/classement-qui-disparait-en-pause — mêmes scores qu'en jeu. */
      cumulative?: CumulativeScore[];
      correctAnswers?: CorrectAnswerEntry[];
      /** feat/tv-join-qr-codes — overlay QR géant demandé par l'animateur. */
      qr_overlay: boolean;
      /** feat/synced-lyrics — cf. variante PLAYING. */
      lyrics_overlay: boolean;
      lastUpdate: string;
    }
  | {
      state: 'ROUND_PODIUM';
      sessionId: string;
      joinCode: string;
      sessionName: string | null;
      /** feat/partie-en-anglais — langue de la partie : l'écran s'y met. */
      langue?: string;
      cumulative: CumulativeScore[];
      roundRanking: RoundRankingEntry[];
      /** Mode équipes : classement par joueur, sous celui des équipes. */
      roundRankingJoueurs?: RoundPlayerEntry[] | null;
      fastestPlayer: FastestPlayer | null;
      lastEndedRoundPosition: number;
      lastUpdate: string;
    }
  | {
      state: 'FINAL_PODIUM';
      sessionId: string;
      joinCode: string;
      sessionName: string | null;
      /** feat/partie-en-anglais — langue de la partie : l'écran s'y met. */
      langue?: string;
      finalScores: CumulativeScore[];
      lastUpdate: string;
    }
  | {
      /** feat/tv-grid-mirror — la TV mirrore la GRILLE complète de l'écran de
       *  sélection animateur (catalogue fetché par la TV elle-même), highlight
       *  la playlist centrée et applique le scroll de l'animateur. */
      state: 'PLAYLIST_SELECTION';
      sessionId: string;
      joinCode: string;
      sessionName: string | null;
      /** feat/partie-en-anglais — langue de la partie : l'écran s'y met. */
      langue?: string;
      /** Playlist centrée côté animateur → carte highlightée sur la TV. */
      focused_playlist_id: string;
      /** Position de scroll VERTICALE de la grille host, ratio 0..1. */
      scroll_ratio: number;
      /** feat/tv-h-scroll — scroll HORIZONTAL par carrousel { catSlug: 0..1 }. */
      h_ratios: Record<string, number>;
      /** feat/host-tv-level-mirror — thème ouvert côté host (étape NIVEAU) ;
       *  null = étape THÈMES. La TV mirrore les cartes de niveau si non-null. */
      selected_theme_key: string | null;
      /** feat/tv-join-qr-codes — overlay QR géant demandé par l'animateur. */
      qr_overlay: boolean;
      lastUpdate: string;
    };

/**
 * POST la sélection courante : playlist centrée (null = sortie sélection) +
 * scroll VERTICAL (ratio 0..1) + scroll HORIZONTAL par catégorie
 * (`{ catSlug: 0..1 }`) pour le scroll-sync TV (vertical + horizontal).
 */
export async function postFocusedPlaylist(
  playlistId: string | null,
  scrollRatio?: number,
  hRatios?: Record<string, number>,
  selectedThemeKey?: string | null,
): Promise<void> {
  await api('/api/workspace/screen-state/focused-playlist', {
    method: 'POST',
    body: {
      playlist_id: playlistId,
      scroll_ratio: scrollRatio,
      h_ratios: hRatios,
      selected_theme_key: selectedThemeKey ?? null,
    },
  });
}

/**
 * feat/tv-join-qr-codes — toggle l'overlay QR géant sur la TV. Indépendant du
 * focus/scroll : marche pendant la partie comme pendant la sélection.
 */
// ── feat/synced-lyrics — overlay paroles depuis la console host ───────────
// Contrairement au QR (indexé workspace), les paroles suivent le MORCEAU, donc
// la session. Le serveur refuse (409) si le morceau n'est pas révélé ou si
// aucune parole vérifiée n'existe.

export async function postLyricsOverlay(sessionId: string, on: boolean): Promise<void> {
  await api(`/api/sessions/${encodeURIComponent(sessionId)}/lyrics-overlay`, {
    method: 'POST',
    body: { on },
  });
}

/** « Paroles fausses » — rejet DÉFINITIF pour ce titre, toutes parties confondues. */
export async function postRejectLyrics(sessionId: string): Promise<void> {
  await api(`/api/sessions/${encodeURIComponent(sessionId)}/lyrics-reject`, {
    method: 'POST',
  });
}

export async function postQrOverlay(enabled: boolean): Promise<void> {
  await api('/api/workspace/screen-state/qr-overlay', {
    method: 'POST',
    body: { enabled },
  });
}

/**
 * Récupère l'état screen actuel.
 * - Avec workspaceId : endpoint public (cross-browser TV)
 * - Sans workspaceId : endpoint authenticated (auto-detect via cookies Supabase)
 */
export async function getScreenState(workspaceId?: string): Promise<ScreenState> {
  const url = workspaceId
    ? `/api/workspace/screen-state/${encodeURIComponent(workspaceId)}`
    : '/api/workspace/screen-state';
  return api<ScreenState>(url);
}

/**
 * Abandon silencieux d'une session (admin retour dashboard sans cliquer
 * "Terminer le blind test"). Marque ENDED en DB sans broadcast.
 */
export async function abandonSession(sessionId: string): Promise<void> {
  await api(`/api/sessions/${encodeURIComponent(sessionId)}/abandon`, {
    method: 'POST',
  });
}
