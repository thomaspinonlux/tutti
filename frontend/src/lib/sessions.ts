/**
 * Wrapper API /api/sessions/* — host ET joueur (le 2nd ne nécessite pas de
 * token Supabase, on s'appuie sur les routes "by-code").
 */

import type {
  BilanTransfert,
  BuzzResult,
  CumulativeScore,
  CurrentQuestionState,
  CurrentTrackState,
  GameMode,
  GameType,
  JoinResponse,
  Participant,
  ParticipantRole,
  PointsJoueurEquipe,
  PublicSessionView,
  RoundProgramResponse,
  Session,
  SessionRoundWithPlaylist,
  SessionWithParticipants,
  Team,
} from '@tutti/shared';
import { api, ApiError } from './api.js';
import type { LibraryPlaylistSummary } from './library.js';

export interface CreateSessionInput {
  name?: string;
  game_type?: GameType;
  mode?: GameMode;
  teams_config?: Team[];
  language?: 'fr' | 'en';
  question_set_id?: string;
  /** false = mode B "tout le monde joue" (défaut), true = mode A avec animateur. */
  has_animator?: boolean;
  /**
   * feat/option-vocal — false = partie 100 % écrite : le téléphone des
   * joueurs n'affiche pas le buzzer vocal, seule la saisie clavier reste.
   * Défaut true.
   */
  voice_enabled?: boolean;
  /** feat/back-office-en-familles — la carte d'où vient la partie de quiz. */
  famille?: FamilleDeJeu;
}

/** Les familles de jeu d'une partie de quiz (onglets du choix du thème). */
export type FamilleDeJeu = 'quiz' | 'jeux' | 'blind_test';

export async function createSession(input: CreateSessionInput): Promise<Session> {
  const data = await api<{ session: Session }>('/api/sessions', { method: 'POST', body: input });
  return data.session;
}

export async function getSession(
  id: string,
): Promise<{ session: SessionWithParticipants; cumulative: CumulativeScore[] }> {
  return api<{ session: SessionWithParticipants; cumulative: CumulativeScore[] }>(
    `/api/sessions/by-id/${encodeURIComponent(id)}`,
  );
}

/**
 * feat/option-vocal — bascule le mode de reponse avant le lancement.
 * Refuse (409) si la partie a deja demarre.
 */
export async function setVoiceMode(id: string, voiceEnabled: boolean): Promise<void> {
  await api(`/api/sessions/${encodeURIComponent(id)}/voice-mode`, {
    method: 'POST',
    body: { voice_enabled: voiceEnabled },
  });
}

/**
 * feat/pilote-automatique — allume ou éteint le pilote.
 * Basculable EN COURS DE PARTIE, contrairement au mode vocal.
 */
export async function setPiloteAuto(id: string, piloteAuto: boolean): Promise<void> {
  await api(`/api/sessions/${encodeURIComponent(id)}/pilote-auto`, {
    method: 'POST',
    body: { pilote_auto: piloteAuto },
  });
}

/** feat/classement-final-persistant — ferme le podium final (console). */
export async function hidePodium(id: string): Promise<void> {
  await api(`/api/sessions/${encodeURIComponent(id)}/hide-podium`, { method: 'POST' });
}

/** feat/classement-final-persistant — ferme le podium final (téléphone animateur). */
export async function masterHidePodium(sessionId: string, token: string): Promise<void> {
  await api(`/api/sessions/${encodeURIComponent(sessionId)}/master/hide-podium`, {
    method: 'POST',
    body: { token },
    anonymous: true,
  });
}

export async function endSession(
  id: string,
): Promise<{ session: Session; cumulative: CumulativeScore[] }> {
  return api<{ session: Session; cumulative: CumulativeScore[] }>(
    `/api/sessions/${encodeURIComponent(id)}/end`,
    { method: 'POST' },
  );
}

export interface CurrentActiveSession {
  id: string;
  short_code: string;
  name: string | null;
  status: 'WAITING' | 'PLAYING' | 'ENDED';
  game_type: GameType;
  mode: GameMode;
  started_at: string | null;
  created_at: string;
  participants_count: number;
}

/** Récupère la session active du workspace (WAITING ou PLAYING) ou null. */
export async function getCurrentSession(): Promise<CurrentActiveSession | null> {
  try {
    const data = await api<{ session: CurrentActiveSession } | null>('/api/sessions/current');
    return data?.session ?? null;
  } catch (err: unknown) {
    // fix/panne-reseau-prise-pour-une-absence-de-partie — ON DISTINGUE LES DEUX.
    // Tout était avalé, y compris un serveur qui ne répond pas : l'animateur
    // qui rechargeait sa console pendant un creux réseau se voyait annoncer
    // « aucune partie en cours » alors que la salle jouait toujours.
    const code = err instanceof ApiError ? err.code : '';
    if (code === 'TIMEOUT' || code === 'NETWORK') throw err;
    return null;
  }
}

/** Vue publique (joueur, sans auth). */
export async function getPublicSession(shortCode: string): Promise<PublicSessionView> {
  const data = await api<{ session: PublicSessionView }>(
    `/api/sessions/by-code/${encodeURIComponent(shortCode)}`,
    { anonymous: true },
  );
  return data.session;
}

/** Snapshot complet de la session pour le screen TV (read-only, sans auth). */
export async function getSessionSnapshot(
  shortCode: string,
): Promise<{ session: SessionWithParticipants; cumulative: CumulativeScore[] }> {
  return api<{ session: SessionWithParticipants; cumulative: CumulativeScore[] }>(
    `/api/sessions/by-code/${encodeURIComponent(shortCode)}/snapshot`,
    { anonymous: true },
  );
}

export async function patchSession(
  id: string,
  patch: Partial<{
    name: string | null;
    mode: GameMode;
    teams_config: Team[] | null;
    language: 'fr' | 'en';
    question_set_id: string | null;
  }>,
): Promise<Session> {
  const data = await api<{ session: Session }>(`/api/sessions/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: patch,
  });
  return data.session;
}

export async function startSession(id: string): Promise<Session> {
  const data = await api<{ session: Session }>(`/api/sessions/${encodeURIComponent(id)}/start`, {
    method: 'POST',
  });
  return data.session;
}

// ───── Rounds ─────────────────────────────────────────────────────────────

export async function createRound(
  sessionId: string,
  playlistId: string,
  /** feat/vocal-par-manche — mode de réponse pour CETTE manche uniquement. */
  voiceEnabled?: boolean | null,
): Promise<SessionRoundWithPlaylist> {
  const data = await api<{ round: SessionRoundWithPlaylist }>(
    `/api/sessions/${encodeURIComponent(sessionId)}/rounds`,
    {
      method: 'POST',
      body: {
        playlist_id: playlistId,
        ...(voiceEnabled === null || voiceEnabled === undefined
          ? {}
          : { voice_enabled: voiceEnabled }),
      },
    },
  );
  return data.round;
}

export async function startRound(
  sessionId: string,
  roundId: string,
): Promise<SessionRoundWithPlaylist> {
  const data = await api<{ round: SessionRoundWithPlaylist }>(
    `/api/sessions/${encodeURIComponent(sessionId)}/rounds/${encodeURIComponent(roundId)}/start`,
    { method: 'POST' },
  );
  return data.round;
}

export async function endRound(
  sessionId: string,
  roundId: string,
): Promise<SessionRoundWithPlaylist> {
  const data = await api<{ round: SessionRoundWithPlaylist }>(
    `/api/sessions/${encodeURIComponent(sessionId)}/rounds/${encodeURIComponent(roundId)}/end`,
    { method: 'POST' },
  );
  return data.round;
}

// ───── Participants ───────────────────────────────────────────────────────

export async function joinSession(
  shortCode: string,
  body: { pseudo: string; team_id?: string | null; fingerprint?: string },
): Promise<JoinResponse> {
  return api<JoinResponse>(`/api/sessions/by-code/${encodeURIComponent(shortCode)}/join`, {
    method: 'POST',
    body,
    anonymous: true,
  });
}

/**
 * feat/joueur-peut-quitter — le joueur se retire de la SALLE D'ATTENTE.
 * Refusé par le serveur une fois la partie lancée (la place et le score sont
 * alors gardés) et pour un animateur.
 */
export async function quitterSalleAttente(shortCode: string, token: string): Promise<void> {
  await api(`/api/sessions/by-code/${encodeURIComponent(shortCode)}/quitter`, {
    method: 'POST',
    body: { token },
    anonymous: true,
  });
}

/** feat/classement-sur-le-telephone — les classements vus par un joueur. */
export interface ClassementJoueur {
  mode: 'SOLO' | 'TEAMS';
  moi: { participant_id: string; team_id: string | null };
  /** Classement général : par joueur, ou par équipe en mode équipes. */
  general: Array<{ id: string; label: string; color: string | null; total_points: number }>;
  /** Manche en cours, sinon dernière manche terminée ; null sans manches (quiz). */
  manche: {
    position: number;
    en_cours: boolean;
    classement: Array<{ id: string; label: string; points: number }>;
    /** Mode équipes : les joueurs, affichés sous les équipes. */
    joueurs?: Array<{ id: string; label: string; points: number; equipe: string | null }>;
  } | null;
}

export async function getClassementJoueur(
  shortCode: string,
  token: string,
): Promise<ClassementJoueur> {
  return api<ClassementJoueur>(
    `/api/sessions/by-code/${encodeURIComponent(shortCode)}/classement`,
    { method: 'POST', body: { token }, anonymous: true },
  );
}

export async function moveParticipantTeam(
  sessionId: string,
  participantId: string,
  teamId: string | null,
): Promise<Participant> {
  const data = await api<{ participant: Participant }>(
    `/api/sessions/${encodeURIComponent(sessionId)}/participants/${encodeURIComponent(participantId)}`,
    { method: 'PATCH', body: { team_id: teamId } },
  );
  return data.participant;
}

// ─── feat/equipes-en-cours-de-partie (Thomas, 03/12) ────────────────────────
// Ajouter une équipe pendant la partie, voir les points de chaque joueur dans
// chaque équipe, changer un joueur d'équipe avec ou sans ses points. Les
// versions « master » sont celles du téléphone de l'animateur (jeton joueur).

/** Console — change un joueur d'équipe, avec ou sans ses points. */
export async function changerEquipeJoueur(
  sessionId: string,
  participantId: string,
  teamId: string,
  avecPoints: boolean,
): Promise<BilanTransfert | null> {
  const data = await api<{ participant: Participant; bilan: BilanTransfert | null }>(
    `/api/sessions/${encodeURIComponent(sessionId)}/participants/${encodeURIComponent(participantId)}`,
    { method: 'PATCH', body: { team_id: teamId, avec_points: avecPoints } },
  );
  return data.bilan;
}

/** Console — ajoute une équipe (avant ou pendant la partie). */
export async function ajouterEquipe(sessionId: string, nom: string): Promise<Team[]> {
  const data = await api<{ team: Team; teams_config: Team[] }>(
    `/api/sessions/${encodeURIComponent(sessionId)}/teams`,
    { method: 'POST', body: { name: nom } },
  );
  return data.teams_config;
}

/** Console — points de chaque joueur pour chaque équipe. */
export async function getPointsJoueurs(sessionId: string): Promise<PointsJoueurEquipe[]> {
  const data = await api<{ points: PointsJoueurEquipe[] }>(
    `/api/sessions/${encodeURIComponent(sessionId)}/points-joueurs`,
  );
  return data.points;
}

/** Téléphone de l'animateur — change un joueur d'équipe. */
export async function masterChangerEquipe(
  sessionId: string,
  token: string,
  participantId: string,
  teamId: string,
  avecPoints: boolean,
): Promise<BilanTransfert | null> {
  const data = await api<{ participant: Participant; bilan: BilanTransfert | null }>(
    `/api/sessions/${encodeURIComponent(sessionId)}/master/move-team`,
    {
      method: 'POST',
      body: {
        token,
        target_participant_id: participantId,
        team_id: teamId,
        avec_points: avecPoints,
      },
      anonymous: true,
    },
  );
  return data.bilan;
}

/** Téléphone de l'animateur — ajoute une équipe. */
export async function masterAjouterEquipe(
  sessionId: string,
  token: string,
  nom: string,
): Promise<Team[]> {
  const data = await api<{ team: Team; teams_config: Team[] }>(
    `/api/sessions/${encodeURIComponent(sessionId)}/master/teams`,
    { method: 'POST', body: { token, name: nom }, anonymous: true },
  );
  return data.teams_config;
}

/** Téléphone de l'animateur — points de chaque joueur pour chaque équipe. */
export async function masterPointsJoueurs(
  sessionId: string,
  token: string,
): Promise<PointsJoueurEquipe[]> {
  const data = await api<{ points: PointsJoueurEquipe[] }>(
    `/api/sessions/${encodeURIComponent(sessionId)}/master/points-joueurs`,
    { method: 'POST', body: { token }, anonymous: true },
  );
  return data.points;
}

export async function kickParticipant(sessionId: string, participantId: string): Promise<void> {
  await api(
    `/api/sessions/${encodeURIComponent(sessionId)}/participants/${encodeURIComponent(participantId)}`,
    { method: 'DELETE' },
  );
}

/**
 * Toggle master sur un participant. Au plus un master par session — si quelqu'un
 * d'autre l'était, il est démasterisé en transaction.
 */
export async function toggleParticipantMaster(
  sessionId: string,
  participantId: string,
): Promise<Participant> {
  const data = await api<{ participant: Participant }>(
    `/api/sessions/${encodeURIComponent(sessionId)}/participants/${encodeURIComponent(participantId)}/master`,
    { method: 'POST' },
  );
  return data.participant;
}

/**
 * feat/multi-animator-roles — attribue un rôle EXPLICITE à un participant.
 * Multi-animateurs (n'affecte pas les autres) et révocable (role='PLAYER').
 *   - ANIMATOR_FULL    : pilote + voit les réponses en avance
 *   - ANIMATOR_PLAYING : pilote MAIS ne voit pas les réponses avant reveal (joue)
 */
export async function setParticipantRole(
  sessionId: string,
  participantId: string,
  role: ParticipantRole,
): Promise<Participant> {
  const data = await api<{ participant: Participant }>(
    `/api/sessions/${encodeURIComponent(sessionId)}/participants/${encodeURIComponent(participantId)}/role`,
    { method: 'POST', body: { role } },
  );
  return data.participant;
}

// ───── Gameplay (étape 10) ────────────────────────────────────────────────

export async function playTrack(sessionId: string, roundId: string): Promise<CurrentTrackState> {
  const data = await api<{ state: CurrentTrackState }>(
    `/api/sessions/${encodeURIComponent(sessionId)}/rounds/${encodeURIComponent(roundId)}/play-track`,
    { method: 'POST' },
  );
  return data.state;
}

export async function nextTrack(
  sessionId: string,
  roundId: string,
): Promise<{ state?: CurrentTrackState; ended?: boolean; round?: SessionRoundWithPlaylist }> {
  return api<{ state?: CurrentTrackState; ended?: boolean; round?: SessionRoundWithPlaylist }>(
    `/api/sessions/${encodeURIComponent(sessionId)}/rounds/${encodeURIComponent(roundId)}/next-track`,
    { method: 'POST' },
  );
}

export async function skipTrack(
  sessionId: string,
  roundId: string,
): Promise<{ state?: CurrentTrackState; ended?: boolean; round?: SessionRoundWithPlaylist }> {
  return api<{ state?: CurrentTrackState; ended?: boolean; round?: SessionRoundWithPlaylist }>(
    `/api/sessions/${encodeURIComponent(sessionId)}/rounds/${encodeURIComponent(roundId)}/skip-track`,
    { method: 'POST' },
  );
}

export async function giveAnswer(
  sessionId: string,
  roundId: string,
): Promise<{ reveal: { artist: string; title: string; track_index: number } }> {
  return api<{ reveal: { artist: string; title: string; track_index: number } }>(
    `/api/sessions/${encodeURIComponent(sessionId)}/rounds/${encodeURIComponent(roundId)}/give-answer`,
    { method: 'POST' },
  );
}

export async function postBuzz(
  sessionId: string,
  roundId: string,
  token: string,
): Promise<{ ok: boolean; buzz_time_ms: number }> {
  return api<{ ok: boolean; buzz_time_ms: number }>(
    `/api/sessions/${encodeURIComponent(sessionId)}/rounds/${encodeURIComponent(roundId)}/buzz`,
    { method: 'POST', body: { token }, anonymous: true },
  );
}

// feat/round-end-rankings — résultats fin de manche (RoundIntermissionScreen).
export interface RoundRankingEntry {
  participant_id: string;
  pseudo: string;
  points: number;
  rank: number;
}
export interface CumulativeRankingEntry {
  participant_id: string;
  pseudo: string;
  total_points: number;
  rank: number;
}
export interface FastestPlayer {
  participant_id: string;
  pseudo: string;
  avg_buzz_ms: number;
  first_buzz_count: number;
  buzz_count: number;
}
/** Mode équipes : une ligne du classement par joueur, sous celui des équipes. */
export interface RoundPlayerEntry {
  participant_id: string;
  pseudo: string;
  points: number;
  rank: number;
  equipe: string | null;
}
export interface RoundResults {
  round_id: string;
  round_position: number;
  round_ranking: RoundRankingEntry[];
  /** Absent en solo (round_ranking est déjà par joueur) ou sur un vieux serveur. */
  round_ranking_joueurs?: RoundPlayerEntry[] | null;
  cumulative_ranking: CumulativeRankingEntry[];
  fastest_player: FastestPlayer | null;
}

export async function getRoundResults(sessionId: string, roundId: string): Promise<RoundResults> {
  return api<RoundResults>(
    `/api/sessions/${encodeURIComponent(sessionId)}/rounds/${encodeURIComponent(roundId)}/results`,
  );
}

// ───── Host (Supabase auth) — pause/resume/restart audio ──────────────────

export async function hostPauseSession(sessionId: string, roundId: string): Promise<void> {
  await api(
    `/api/sessions/${encodeURIComponent(sessionId)}/rounds/${encodeURIComponent(roundId)}/pause`,
    { method: 'POST' },
  );
}

export async function hostResumeSession(sessionId: string, roundId: string): Promise<void> {
  await api(
    `/api/sessions/${encodeURIComponent(sessionId)}/rounds/${encodeURIComponent(roundId)}/resume`,
    { method: 'POST' },
  );
}

export async function hostRestartTrack(sessionId: string, roundId: string): Promise<void> {
  await api(
    `/api/sessions/${encodeURIComponent(sessionId)}/rounds/${encodeURIComponent(roundId)}/restart-track`,
    { method: 'POST' },
  );
}

/**
 * GET /api/sessions/:id/rounds/:rid/program — Phase 2.1
 * Programme complet de la manche (tracks + statut PLAYED/CURRENT/UPCOMING).
 */
export async function getRoundProgram(
  sessionId: string,
  roundId: string,
): Promise<RoundProgramResponse> {
  return api<RoundProgramResponse>(
    `/api/sessions/${encodeURIComponent(sessionId)}/rounds/${encodeURIComponent(roundId)}/program`,
  );
}

/**
 * Feature 3 — édition manuelle des points par l'animateur (mode A).
 * delta peut être négatif. broadcast scores:invalidated → tous les clients
 * rafraîchissent leur cumulative.
 */
export async function hostAdjustPoints(
  sessionId: string,
  participantId: string,
  delta: number,
  reason?: string,
): Promise<void> {
  await api(
    `/api/sessions/${encodeURIComponent(sessionId)}/players/${encodeURIComponent(participantId)}/score`,
    { method: 'PATCH', body: { delta, reason } },
  );
}

// ───── Tutti Quizz gameplay (étape 15) ────────────────────────────────────

export async function playQuestion(
  sessionId: string,
  questionIndex: number,
): Promise<CurrentQuestionState> {
  const data = await api<{ state: CurrentQuestionState }>(
    `/api/sessions/${encodeURIComponent(sessionId)}/quizz/play-question`,
    { method: 'POST', body: { question_index: questionIndex } },
  );
  return data.state;
}

/**
 * Question suivante. En fin de manche la partie continue : `fin_de_manche`
 * invite à choisir un autre thème ou à terminer (comme au blind test).
 */
export async function nextQuestion(
  sessionId: string,
): Promise<{ state?: CurrentQuestionState; fin_de_manche?: boolean }> {
  return api<{ state?: CurrentQuestionState; fin_de_manche?: boolean }>(
    `/api/sessions/${encodeURIComponent(sessionId)}/quizz/next-question`,
    { method: 'POST' },
  );
}

// ───── Quiz : thèmes (feat/quiz-comme-le-blind-test) ───────────────────────

export type NiveauQuiz = 'EASY' | 'MEDIUM' | 'EXPERT' | 'MIX';

export interface ThemeQuiz {
  id: string;
  nom_fr: string;
  nom_en: string;
  categorie: string | null;
  /** Quiz, jeux de salon ou blind test simple (absent = quiz). */
  famille?: FamilleDeJeu;
  /** Blind test simple : la rubrique de la playlist (Époques, Genres…). */
  groupe_fr?: string;
  groupe_en?: string;
  niveaux: Record<'EASY' | 'MEDIUM' | 'EXPERT', number>;
  total: number;
  /** Quiz créé par l'établissement (toutes ses questions, dans l'ordre). */
  perso?: boolean;
}

export interface MancheAjoutee {
  set_id: string;
  debut: number;
  fin: number;
  nombre: number;
  theme: string;
}

/** Les thèmes proposés et la famille de jeu de la partie (onglet ouvert d'abord). */
export interface ThemesDeLaPartie {
  themes: ThemeQuiz[];
  famille?: FamilleDeJeu;
}

export async function listerThemesQuiz(sessionId: string): Promise<ThemesDeLaPartie> {
  return api<ThemesDeLaPartie>(`/api/sessions/${encodeURIComponent(sessionId)}/quizz/themes`);
}

export async function ajouterThemeQuiz(
  sessionId: string,
  packId: string,
  niveau: NiveauQuiz,
): Promise<MancheAjoutee> {
  const data = await api<{ manche: MancheAjoutee }>(
    `/api/sessions/${encodeURIComponent(sessionId)}/quizz/themes`,
    { method: 'POST', body: { pack_id: packId, niveau } },
  );
  return data.manche;
}

export async function masterListerThemesQuiz(
  sessionId: string,
  token: string,
): Promise<ThemesDeLaPartie> {
  return api<ThemesDeLaPartie>(
    `/api/sessions/${encodeURIComponent(sessionId)}/master/quizz/themes/liste`,
    { method: 'POST', body: { token }, anonymous: true },
  );
}

export async function masterAjouterThemeQuiz(
  sessionId: string,
  token: string,
  packId: string,
  niveau: NiveauQuiz,
): Promise<MancheAjoutee> {
  const data = await api<{ manche: MancheAjoutee }>(
    `/api/sessions/${encodeURIComponent(sessionId)}/master/quizz/themes`,
    { method: 'POST', body: { token, pack_id: packId, niveau }, anonymous: true },
  );
  return data.manche;
}

/** feat/quiz-pause — met en pause (true) ou reprend (false) la question. */
export async function pauseQuiz(sessionId: string, pause: boolean): Promise<void> {
  await api(`/api/sessions/${encodeURIComponent(sessionId)}/quizz/pause`, {
    method: 'POST',
    body: { pause },
  });
}

export async function masterPauseQuiz(
  sessionId: string,
  token: string,
  pause: boolean,
): Promise<void> {
  await api(`/api/sessions/${encodeURIComponent(sessionId)}/master/quizz/pause`, {
    method: 'POST',
    body: { token, pause },
    anonymous: true,
  });
}

/** feat/quiz-bareme — la console donne ses points à une réponse révélée. */
export async function corrigerReponseQuizz(
  sessionId: string,
  participantId: string,
  points: number,
): Promise<void> {
  await api(`/api/sessions/${encodeURIComponent(sessionId)}/quizz/corriger`, {
    method: 'POST',
    body: { participant_id: participantId, points },
  });
}

/** feat/quiz-bareme — même correction depuis le téléphone de l'animateur. */
export async function masterCorrigerReponseQuizz(
  sessionId: string,
  token: string,
  participantId: string,
  points: number,
): Promise<void> {
  await api(`/api/sessions/${encodeURIComponent(sessionId)}/master/quizz/corriger`, {
    method: 'POST',
    body: { token, target_participant_id: participantId, points },
    anonymous: true,
  });
}

export async function revealQuestion(sessionId: string): Promise<void> {
  await api(`/api/sessions/${encodeURIComponent(sessionId)}/quizz/reveal-question`, {
    method: 'POST',
  });
}

/**
 * Réponse du serveur. Au dessin (feat/dessin-a-deviner), `dessin` dit si la
 * proposition est le mot (« trouve », avec le rang), presque (« proche ») ou
 * fausse (« rate ») — le joueur peut alors réessayer.
 */
export interface ReponseQuizz {
  ok: boolean;
  allAnswered: boolean;
  dessin?: 'trouve' | 'proche' | 'rate';
  rang?: number;
}

export async function submitQuizzAnswer(
  sessionId: string,
  token: string,
  value: string,
): Promise<ReponseQuizz> {
  return api<ReponseQuizz>(`/api/sessions/${encodeURIComponent(sessionId)}/quizz/submit-answer`, {
    method: 'POST',
    body: { token, value },
    anonymous: true,
  });
}

/**
 * fix/quiz-telephone-qui-decroche — la question en cours, pour un écran qui
 * revient (veille, autre appli, réseau). Jeton dans le corps.
 */
export interface RepriseQuizz {
  state: CurrentQuestionState | null;
  revelation: {
    question_index: number;
    reveal: { answer: string; answer_alt?: string };
    results: unknown[];
    details?: unknown;
  } | null;
  ma_reponse: string | null;
}

export async function repriseQuizz(sessionId: string, token?: string): Promise<RepriseQuizz> {
  return api<RepriseQuizz>(`/api/sessions/${encodeURIComponent(sessionId)}/quizz/etat`, {
    method: 'POST',
    body: { token: token ?? '' },
    anonymous: true,
  });
}

// ───── Master actions (mode B — joueur master pilote depuis son tel) ─────

export interface MasterPlaylistEntry {
  id: string;
  name: string;
  description: string | null;
  cover_url: string | null;
  level: string;
  language: string;
  is_express: boolean;
  is_official_tutti: boolean;
  tracks_count: number;
}

export async function masterListScores(
  sessionId: string,
  token: string,
): Promise<CumulativeScore[]> {
  const data = await api<{ cumulative: CumulativeScore[] }>(
    `/api/sessions/${encodeURIComponent(sessionId)}/master/scores`,
    { method: 'POST', body: { token }, anonymous: true },
  );
  return data.cumulative;
}

/**
 * feat/ecran-joueurs-telecommande — le code qui branche un écran joueurs de
 * plus (page /tv). Réservé aux animateurs ; null si la partie n'en a pas.
 */
export async function masterCodeEcran(sessionId: string, token: string): Promise<string | null> {
  const data = await api<{ tv_code: string | null }>(
    `/api/sessions/${encodeURIComponent(sessionId)}/master/ecran`,
    { method: 'POST', body: { token }, anonymous: true },
  );
  return data.tv_code ?? null;
}

export async function masterListPlaylists(
  sessionId: string,
  token: string,
): Promise<MasterPlaylistEntry[]> {
  const data = await api<{ playlists: MasterPlaylistEntry[] }>(
    `/api/sessions/${encodeURIComponent(sessionId)}/master/playlists`,
    { method: 'POST', body: { token }, anonymous: true },
  );
  return data.playlists;
}

export async function masterNextTrack(
  sessionId: string,
  roundId: string,
  token: string,
): Promise<{ state?: CurrentTrackState; ended?: boolean; round?: SessionRoundWithPlaylist }> {
  return api(`/api/sessions/${encodeURIComponent(sessionId)}/master/next-track`, {
    method: 'POST',
    body: { token, round_id: roundId },
    anonymous: true,
  });
}

export async function masterSkipTrack(
  sessionId: string,
  roundId: string,
  token: string,
): Promise<{ state?: CurrentTrackState; ended?: boolean; round?: SessionRoundWithPlaylist }> {
  return api(`/api/sessions/${encodeURIComponent(sessionId)}/master/skip-track`, {
    method: 'POST',
    body: { token, round_id: roundId },
    anonymous: true,
  });
}

export async function masterGiveAnswer(
  sessionId: string,
  roundId: string,
  token: string,
): Promise<{ reveal: { artist: string; title: string; track_index: number } }> {
  return api(`/api/sessions/${encodeURIComponent(sessionId)}/master/give-answer`, {
    method: 'POST',
    body: { token, round_id: roundId },
    anonymous: true,
  });
}
// Alias rétrocompat — anciens consommateurs.
export const masterReveal = masterGiveAnswer;

export async function masterPause(sessionId: string, token: string): Promise<void> {
  await api(`/api/sessions/${encodeURIComponent(sessionId)}/master/pause`, {
    method: 'POST',
    body: { token },
    anonymous: true,
  });
}

/**
 * feat/relancer-le-son-telecommande — demande à la CONSOLE de relancer le son
 * du morceau en cours (blocage autoplay iOS, lecteur muet). N'altère aucun
 * état de jeu : ni position, ni phase, ni score.
 */
/**
 * fix/rebuzz-refuse — prévient le serveur que le joueur abandonne son
 * enregistrement, pour que sa fenêtre de buzz soit refermée tout de suite.
 */
export async function cancelVoiceBuzz(
  sessionId: string,
  roundId: string,
  token: string,
): Promise<void> {
  await api(
    `/api/sessions/${encodeURIComponent(sessionId)}/rounds/${encodeURIComponent(roundId)}/voice-cancel`,
    { method: 'POST', body: { token }, anonymous: true },
  ).catch(() => undefined);
}

export async function masterAudioKick(sessionId: string, token: string): Promise<void> {
  await api(`/api/sessions/${encodeURIComponent(sessionId)}/master/audio-kick`, {
    method: 'POST',
    body: { token },
    anonymous: true,
  });
}

export async function masterResume(sessionId: string, token: string): Promise<void> {
  await api(`/api/sessions/${encodeURIComponent(sessionId)}/master/resume`, {
    method: 'POST',
    body: { token },
    anonymous: true,
  });
}

/**
 * feat/sans-animateur — la télécommande demande un seek (avance/recul ±10s →
 * position absolue en ms). Broadcast track:seek → la console applique sur SON
 * lecteur. La télécommande n'émet aucun son.
 */
export async function masterSeek(
  sessionId: string,
  token: string,
  positionMs: number,
): Promise<void> {
  await api(`/api/sessions/${encodeURIComponent(sessionId)}/master/seek`, {
    method: 'POST',
    body: { token, position_ms: Math.max(0, Math.round(positionMs)) },
    anonymous: true,
  });
}

/**
 * feat/master-volume — la manette règle le volume de lecture (0..1). Broadcast
 * track:volume → la console applique sur SON lecteur. La télécommande n'émet
 * aucun son.
 */
export async function masterSetVolume(
  sessionId: string,
  token: string,
  volume: number,
): Promise<void> {
  await api(`/api/sessions/${encodeURIComponent(sessionId)}/master/set-volume`, {
    method: 'POST',
    body: { token, volume: Math.min(1, Math.max(0, volume)) },
    anonymous: true,
  });
}

// ── feat/synced-lyrics — overlay paroles depuis la télécommande ───────────
// Le serveur refuse (409) si le morceau n'est pas révélé ou si aucune parole
// vérifiée n'existe : la garde n'est jamais côté client.

export async function masterLyricsOverlay(
  sessionId: string,
  token: string,
  on: boolean,
): Promise<void> {
  await api(`/api/sessions/${encodeURIComponent(sessionId)}/master/lyrics-overlay`, {
    method: 'POST',
    body: { token, on },
    anonymous: true,
  });
}

/** « Paroles fausses » — rejet DÉFINITIF pour ce titre, toutes parties confondues. */
export async function masterRejectLyrics(sessionId: string, token: string): Promise<void> {
  await api(`/api/sessions/${encodeURIComponent(sessionId)}/master/lyrics-reject`, {
    method: 'POST',
    body: { token },
    anonymous: true,
  });
}

export async function masterRestartTrack(
  sessionId: string,
  roundId: string,
  token: string,
): Promise<void> {
  await api(`/api/sessions/${encodeURIComponent(sessionId)}/master/restart-track`, {
    method: 'POST',
    body: { token, round_id: roundId },
    anonymous: true,
  });
}

export async function masterEndRound(
  sessionId: string,
  roundId: string,
  token: string,
): Promise<void> {
  await api(`/api/sessions/${encodeURIComponent(sessionId)}/master/end-round`, {
    method: 'POST',
    body: { token, round_id: roundId },
    anonymous: true,
  });
}

export async function masterEndSession(
  sessionId: string,
  token: string,
): Promise<{ session: Session; cumulative: CumulativeScore[] }> {
  return api(`/api/sessions/${encodeURIComponent(sessionId)}/master/end-session`, {
    method: 'POST',
    body: { token },
    anonymous: true,
  });
}

export async function masterPickRound(
  sessionId: string,
  playlistId: string,
  token: string,
): Promise<{ round: SessionRoundWithPlaylist; state: CurrentTrackState | null }> {
  return api(`/api/sessions/${encodeURIComponent(sessionId)}/master/pick-round`, {
    method: 'POST',
    body: { token, playlist_id: playlistId },
    anonymous: true,
  });
}

/**
 * feat/animator-full-control — l'animateur (master) liste la BIBLIOTHÈQUE
 * OFFICIELLE (visibilité déterminée par le workspace de la session, pas un user).
 */
export async function masterListOfficialPlaylists(
  sessionId: string,
  token: string,
  provider?: 'youtube' | 'spotify' | 'apple_music',
): Promise<LibraryPlaylistSummary[]> {
  const data = await api<{ playlists: LibraryPlaylistSummary[] }>(
    `/api/sessions/${encodeURIComponent(sessionId)}/master/library/playlists`,
    { method: 'POST', body: { token, ...(provider ? { provider } : {}) }, anonymous: true },
  );
  return data.playlists;
}

/**
 * feat/animator-full-control — l'animateur clone + lance une playlist officielle
 * (source + niveau) → même effet que le launch host. Réponse identique à
 * masterPickRound ({round, state}) → le front traite les 2 pareil.
 */
export async function masterLaunchOfficial(
  sessionId: string,
  playlistId: string,
  token: string,
  preferProvider: 'youtube' | 'spotify' | 'apple_music' = 'youtube',
  // fix/mix-em-types — aligné sur launchLibraryPlaylist (library.ts), qui
  // accepte déjà 'MIX_EM'.
  difficulty?: 'EASY' | 'MEDIUM' | 'EXPERT' | 'MIX_EM',
): Promise<{ round: SessionRoundWithPlaylist; state: CurrentTrackState | null }> {
  return api(
    `/api/sessions/${encodeURIComponent(sessionId)}/master/library/playlists/${encodeURIComponent(playlistId)}/launch`,
    {
      method: 'POST',
      body: { token, preferProvider, ...(difficulty ? { difficulty } : {}) },
      anonymous: true,
    },
  );
}

/**
 * feat/animator-tv-library — l'animateur pousse la playlist qu'il regarde dans
 * la biblio → la TV (/screen) affiche la grille catalogue + surligne cette
 * playlist (même canal que le host). `null` = sort de la sélection.
 */
export async function masterSetScreenFocus(
  sessionId: string,
  token: string,
  playlistId: string | null,
): Promise<void> {
  await api(`/api/sessions/${encodeURIComponent(sessionId)}/master/screen/focus`, {
    method: 'POST',
    body: { token, playlist_id: playlistId },
    anonymous: true,
  });
}

/** feat/joueurs-sur-la-manette — retirer un joueur depuis la télécommande. */
export async function masterKick(
  sessionId: string,
  token: string,
  targetId: string,
): Promise<void> {
  await api(`/api/sessions/${encodeURIComponent(sessionId)}/master/kick`, {
    method: 'POST',
    body: { token, target_participant_id: targetId },
    anonymous: true,
  });
}

/** feat/joueurs-sur-la-manette — changer le rôle d'un joueur depuis la télécommande. */
export async function masterSetRole(
  sessionId: string,
  token: string,
  targetId: string,
  role: ParticipantRole,
): Promise<void> {
  await api(`/api/sessions/${encodeURIComponent(sessionId)}/master/role`, {
    method: 'POST',
    body: { token, target_participant_id: targetId, role },
    anonymous: true,
  });
}

export async function masterAdjustPoints(
  sessionId: string,
  token: string,
  args: { target_participant_id: string; delta: number; reason?: string },
): Promise<void> {
  await api(`/api/sessions/${encodeURIComponent(sessionId)}/master/adjust-points`, {
    method: 'POST',
    body: { token, ...args },
    anonymous: true,
  });
}

export async function postAnswer(
  sessionId: string,
  roundId: string,
  token: string,
  matched: { matched_artist: boolean; matched_title: boolean },
): Promise<{ result: BuzzResult }> {
  return api<{ result: BuzzResult }>(
    `/api/sessions/${encodeURIComponent(sessionId)}/rounds/${encodeURIComponent(roundId)}/answer`,
    { method: 'POST', body: { token, ...matched }, anonymous: true },
  );
}

// ───── Tutti Quizz — master actions (mode B) ──────────────────────────────

export async function masterPlayQuestion(
  sessionId: string,
  token: string,
  questionIndex = 0,
): Promise<{ state: CurrentQuestionState }> {
  return api<{ state: CurrentQuestionState }>(
    `/api/sessions/${encodeURIComponent(sessionId)}/master/quizz/play-question`,
    { method: 'POST', body: { token, question_index: questionIndex }, anonymous: true },
  );
}

export async function masterNextQuestion(
  sessionId: string,
  token: string,
): Promise<{ state?: CurrentQuestionState; fin_de_manche?: boolean }> {
  return api(`/api/sessions/${encodeURIComponent(sessionId)}/master/quizz/next-question`, {
    method: 'POST',
    body: { token },
    anonymous: true,
  });
}

export async function masterRevealQuestion(sessionId: string, token: string): Promise<void> {
  await api(`/api/sessions/${encodeURIComponent(sessionId)}/master/quizz/reveal-question`, {
    method: 'POST',
    body: { token },
    anonymous: true,
  });
}
