/**
 * Routes /api/sessions/:id/master/* — pilotage de la session par le joueur
 * désigné master (mode B "Sans animateur"). Utile aussi en mode A pour
 * éventuellement déléguer un sous-pouvoir, mais le pilotage principal mode A
 * reste sur l'iPad/Mac via les routes host.
 *
 *   POST /next-track      : avance au morceau suivant (depuis cooldown)
 *   POST /skip-track      : avance au morceau suivant (depuis listening/buzzed,
 *                            cancel buzz éventuel sans score)
 *   POST /reveal          : "Réponse" — révèle artist+titre, 0 point
 *   POST /pause           : flip is_paused = true, broadcast session:paused
 *   POST /resume          : flip is_paused = false, broadcast session:resumed
 *   POST /end-round       : termine le round PLAYING
 *   POST /end-session     : termine toute la session (avec podium)
 *   POST /pick-round      : crée + démarre + lance le 1ᵉʳ track d'une playlist
 *                            (combine create-round + start-round + play-track)
 *   POST /adjust-points   : ajuste les points d'un participant (silencieux,
 *                            pas de broadcast public — seul le score se met
 *                            à jour, transparent pour les joueurs)
 *
 * Auth : middleware requireMasterParticipant (token participant + is_master).
 */

import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { Prisma, RoundStatus, ScoreEventType } from '@prisma/client';
import type { GameMode, Team, ParticipantRole } from '@tutti/shared';
import { isAnimatorRole } from '@tutti/shared';
import { prisma } from '../lib/prisma.js';
import { clearLyricsOverlay } from '../lib/lyrics/lyricsOverlayStore.js';
import {
  toggleLyricsOverlay,
  rejectCurrentLyrics,
  lyricsErrorStatus,
} from '../lib/lyrics/lyricsActions.js';
import { corrigerReponse, CorrectionErreur } from '../lib/gameplayQuizzCore.js';
import { requireMasterParticipant } from '../middleware/master.js';
import { prendreVerrouLancement, libererVerrouLancement } from '../lib/verrouLancement.js';
import { broadcastToSession } from '../socket/index.js';
import { commanderDecompte } from '../lib/decompteMinuitPartie.js';
import { clearActiveTrack, getActiveTrack, restartActiveTrack } from '../lib/gameState.js';
import { cancelPhase2Timer } from './gameplayParticipant.js';
import { getCumulativeScores } from '../lib/scores.js';
import { EquipeErreur, ajouterEquipe, changerEquipe, pointsParJoueur } from '../lib/equipes.js';
import {
  advanceToNextOrEndRound,
  buildAndBroadcastTrack,
  DEFAULT_SESSION_SIZE,
  endRoundInternal,
  findRoundForSession,
  getEffectiveRoundTrackCount,
  pickRandomTrackIdsForRound,
  restartCurrentTrackAndBroadcast,
  revealCurrentTrack,
  trackStateForRole,
} from '../lib/gameplayCore.js';
import {
  listVisiblePlaylistsForWorkspace,
  getVisiblePlaylistDetailForWorkspace,
} from '../lib/officialLibraryQueries.js';
import {
  launchOfficialPlaylistForSession,
  NoPlayableTrackError,
} from '../lib/officialPlaylistLaunch.js';
import { setFocusedPlaylist } from '../lib/playlistSelectionStore.js';
import {
  QuizzErreur,
  ajouterTheme,
  lancerQuestion,
  listerThemes,
  familleDeLaPartie,
  questionSuivante,
  revelerQuestion,
  basculerPause,
} from '../lib/quizzPilotage.js';

const router: Router = Router({ mergeParams: true });

// Toutes les routes sont protégées par le middleware master.
router.use(requireMasterParticipant);

// ── Schemas ───────────────────────────────────────────────────────────────

const roundIdSchema = z.object({ token: z.string(), round_id: z.string().uuid() });
const pickRoundSchema = z.object({ token: z.string(), playlist_id: z.string().uuid() });
const adjustPointsSchema = z.object({
  token: z.string(),
  target_participant_id: z.string().uuid(),
  delta: z.number().int().min(-1000).max(1000),
  reason: z.string().max(200).optional(),
});

// ── Helpers ───────────────────────────────────────────────────────────────

const PLAYLIST_LIGHT = {
  id: true,
  name: true,
  level: true,
  _count: { select: { playlist_tracks: true } },
} as const;

function enrichRound<
  R extends {
    selected_track_ids?: string[] | null;
    playlist: { id: string; name: string; level: string; _count: { playlist_tracks: number } };
  },
>(round: R) {
  return {
    ...round,
    playlist: {
      id: round.playlist.id,
      name: round.playlist.name,
      level: round.playlist.level,
      tracks_count: getEffectiveRoundTrackCount(round),
    },
  };
}

// ── POST /scores ──────────────────────────────────────────────────────────
// Renvoie la cumulative de la session pour que le master puisse voir les
// totaux courants quand il ouvre le panneau d'ajustement de points.

router.post('/scores', async (req: Request<{ id: string }>, res: Response): Promise<void> => {
  const session = await prisma.session.findUnique({
    where: { id: req.params.id },
    include: { participants: { where: { is_kicked: false } } },
  });
  if (!session) {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Session introuvable' } });
    return;
  }
  const teams = (session.teams_config as Team[] | null) ?? null;
  const cumulative = await getCumulativeScores({
    sessionId: session.id,
    mode: session.mode as GameMode,
    teams,
    participants: session.participants.map((p) => ({
      id: p.id,
      pseudo: p.pseudo,
      team_id: p.team_id,
    })),
  });
  res.json({ cumulative });
});

// ── POST /ecran ────────────────────────────────────────────────────────────
// feat/ecran-joueurs-telecommande — Thomas, 25/11 : pouvoir afficher à tout
// moment, depuis le téléphone de l'animateur, le QR code qui branche un
// écran joueurs de plus (un iPad sur la terrasse, par exemple). Le code TV
// n'était connu que de la console ; on le donne aux animateurs, et à eux seuls.
router.post('/ecran', async (req: Request<{ id: string }>, res: Response): Promise<void> => {
  try {
    const session = await prisma.session.findUnique({
      where: { id: req.params.id },
      select: { tv_code: true },
    });
    if (!session) {
      res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Session introuvable' } });
      return;
    }
    res.json({ tv_code: session.tv_code });
  } catch (err: unknown) {
    console.error('[POST master/ecran] error:', err);
    res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Erreur code écran' } });
  }
});

// ── POST /playlists ───────────────────────────────────────────────────────
// Renvoie la liste des playlists publiables disponibles pour l'établissement
// de la session (pour que le master puisse choisir la manche suivante depuis
// son tel). Pas en GET car l'auth master se fait via token dans le body.

router.post('/playlists', async (req: Request<{ id: string }>, res: Response): Promise<void> => {
  const session = await prisma.session.findUnique({
    where: { id: req.params.id },
    select: { establishment_id: true },
  });
  if (!session) {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Session introuvable' } });
    return;
  }
  const playlists = await prisma.playlist.findMany({
    where: {
      establishment_id: session.establishment_id,
      is_published: true,
    },
    orderBy: { updated_at: 'desc' },
    select: {
      id: true,
      name: true,
      description: true,
      cover_url: true,
      level: true,
      language: true,
      is_express: true,
      is_official_tutti: true,
      _count: { select: { playlist_tracks: true } },
    },
  });
  res.json({
    playlists: playlists.map((p) => ({
      id: p.id,
      name: p.name,
      description: p.description,
      cover_url: p.cover_url,
      level: p.level,
      language: p.language,
      is_express: p.is_express,
      is_official_tutti: p.is_official_tutti,
      tracks_count: p._count.playlist_tracks,
    })),
  });
});

// ── POST /library/playlists ───────────────────────────────────────────────
// feat/animator-full-control — le master (animateur désigné) parcourt la
// bibliothèque OFFICIELLE Tutti (comme le host), depuis son tel. Auth = master
// participant (pas de userId/workspaceId) → on dérive le workspace depuis
// l'établissement de la session, et on réutilise listVisiblePlaylistsForWorkspace
// pour le calcul premium/visibilité. Sortie = même LibraryPlaylistSummary[]
// que la route host GET /api/library/playlists.

const libraryListSchema = z.object({
  token: z.string(),
  provider: z.enum(['youtube', 'spotify', 'apple_music']).optional(),
});

router.post(
  '/library/playlists',
  async (req: Request<{ id: string }>, res: Response): Promise<void> => {
    const parsed = libraryListSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Body invalide' } });
      return;
    }
    const session = await prisma.session.findUnique({
      where: { id: req.params.id },
      select: { establishment_id: true },
    });
    if (!session) {
      res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Session introuvable' } });
      return;
    }
    const establishment = await prisma.establishment.findUnique({
      where: { id: session.establishment_id },
      select: { workspace_id: true },
    });
    if (!establishment) {
      res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Établissement introuvable' } });
      return;
    }
    // provider n'est pas un filtre serveur : la LibraryPlaylistSummary porte
    // déjà spotify_count/youtube_count/difficulty_counts, le frontend filtre.
    const playlists = await listVisiblePlaylistsForWorkspace(establishment.workspace_id, {});
    res.json({ playlists });
  },
);

// ── POST /library/playlists/:playlistId/launch ────────────────────────────
// feat/animator-full-control — le master lance une playlist officielle dans la
// session (clone official → Playlist user + SessionRound). Réutilise EXACTEMENT
// la logique host (launchOfficialPlaylistForSession). Auth master → workspace
// dérivé de l'établissement, visibilité via getVisiblePlaylistDetailForWorkspace.
// Réponse { round, state } alignée sur POST /pick-round (le frontend traite les
// deux identiquement). state est null ici (round créé PENDING, pas encore lancé).

const libraryLaunchSchema = z.object({
  token: z.string(),
  preferProvider: z.enum(['youtube', 'spotify', 'apple_music']).default('youtube'),
  difficulty: z.enum(['EASY', 'MEDIUM', 'EXPERT']).optional(),
});

router.post(
  '/library/playlists/:playlistId/launch',
  async (req: Request<{ id: string; playlistId: string }>, res: Response): Promise<void> => {
    const parsed = libraryLaunchSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Body invalide' } });
      return;
    }
    // fix/double-lancement-de-manche — cf. /pick-round, même garde.
    if (!prendreVerrouLancement(req.params.id)) {
      res
        .status(409)
        .json({ error: { code: 'LANCEMENT_EN_COURS', message: 'Lancement déjà en cours' } });
      return;
    }
    try {
      await lancerDepuisBibliotheque(req, res);
    } finally {
      libererVerrouLancement(req.params.id);
    }
  },
);

async function lancerDepuisBibliotheque(
  req: Request<{ id: string; playlistId: string }>,
  res: Response,
): Promise<void> {
  {
    const parsed = libraryLaunchSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Body invalide' } });
      return;
    }
    const session = await prisma.session.findUnique({
      where: { id: req.params.id },
      select: { establishment_id: true, status: true },
    });
    if (!session) {
      res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Session introuvable' } });
      return;
    }
    if (session.status === 'ENDED') {
      res.status(409).json({ error: { code: 'INVALID_STATUS', message: 'Session terminée' } });
      return;
    }
    const establishment = await prisma.establishment.findUnique({
      where: { id: session.establishment_id },
      select: { workspace_id: true },
    });
    if (!establishment) {
      res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Établissement introuvable' } });
      return;
    }
    const detail = await getVisiblePlaylistDetailForWorkspace(
      establishment.workspace_id,
      req.params.playlistId,
    );
    if (!detail) {
      res
        .status(403)
        .json({ error: { code: 'FORBIDDEN', message: 'Playlist introuvable ou inaccessible' } });
      return;
    }

    try {
      // 1) Clone official → Playlist + SessionRound PENDING (broadcast round:created).
      const result = await launchOfficialPlaylistForSession(
        detail,
        req.params.id,
        session.establishment_id,
        { preferProvider: parsed.data.preferProvider, difficulty: parsed.data.difficulty },
      );
      const roundId = result.round.id;

      // 2) Démarre RÉELLEMENT la manche (comme /pick-round : le master lance pour
      //    JOUER, pas juste préparer). WAITING → PLAYING.
      if (session.status === 'WAITING') {
        const updated = await prisma.session.update({
          where: { id: req.params.id },
          data: { status: 'PLAYING', started_at: new Date() },
        });
        broadcastToSession(req.params.id, 'session:started', { session: updated });
      }

      // 3) Termine les autres rounds PLAYING (le nouveau est PENDING → non touché).
      const otherPlaying = await prisma.sessionRound.findMany({
        where: { session_id: req.params.id, status: 'PLAYING' },
        select: { id: true },
      });
      for (const r of otherPlaying) clearActiveTrack(r.id);
      await prisma.sessionRound.updateMany({
        where: { session_id: req.params.id, status: 'PLAYING' },
        data: { status: 'ENDED', ended_at: new Date() },
      });

      // 4) Démarre le round (PENDING → PLAYING) + broadcast round:started.
      const started = await prisma.sessionRound.update({
        where: { id: roundId },
        data: { status: 'PLAYING' as RoundStatus, started_at: new Date() },
        include: { playlist: { select: PLAYLIST_LIGHT } },
      });
      const enrichedStarted = enrichRound(started);
      broadcastToSession(req.params.id, 'round:started', { round: enrichedStarted });

      // 5) Lance le 1ᵉʳ track (broadcast track:start) → la CONSOLE joue le son.
      const fullRound = await findRoundForSession(roundId, req.params.id);
      if (!fullRound) {
        res
          .status(500)
          .json({ error: { code: 'INTERNAL_ERROR', message: 'Round créé introuvable' } });
        return;
      }
      const state = await buildAndBroadcastTrack(req.params.id, fullRound, 0);
      // ANTI-TRICHE — un master ANIMATOR_PLAYING ne reçoit pas la réponse en HTTP.
      res.json({
        round: enrichedStarted,
        state: state ? trackStateForRole(state, req.master!.role) : null,
      });
    } catch (err: unknown) {
      if (err instanceof NoPlayableTrackError) {
        res.status(400).json({ error: { code: err.code, message: err.message } });
        return;
      }
      console.error('[POST master/library/launch] error:', err);
      res
        .status(500)
        .json({ error: { code: 'INTERNAL_ERROR', message: 'Erreur lancement de la manche' } });
    }
  }
}

// ── POST /screen/focus ─────────────────────────────────────────────────────
// feat/animator-tv-library — quand l'animateur parcourt la bibliothèque sur son
// tel, on alimente le MÊME store que le host (setFocusedPlaylist) → la TV
// (/screen) passe en PLAYLIST_SELECTION et affiche la grille catalogue +
// surligne la playlist focus. playlist_id=null → sort de la sélection.
const screenFocusSchema = z.object({
  token: z.string(),
  playlist_id: z.string().uuid().nullable(),
});

router.post('/screen/focus', async (req: Request<{ id: string }>, res: Response): Promise<void> => {
  const parsed = screenFocusSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Body invalide' } });
    return;
  }
  const session = await prisma.session.findUnique({
    where: { id: req.params.id },
    select: { establishment_id: true },
  });
  if (!session) {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Session introuvable' } });
    return;
  }
  const establishment = await prisma.establishment.findUnique({
    where: { id: session.establishment_id },
    select: { workspace_id: true },
  });
  if (!establishment) {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Établissement introuvable' } });
    return;
  }
  setFocusedPlaylist(establishment.workspace_id, parsed.data.playlist_id, 0, undefined, null);
  broadcastToSession(req.params.id, 'screen-state:focus-changed', {
    playlist_id: parsed.data.playlist_id,
  });
  res.json({ ok: true });
});

// ── POST /next-track ──────────────────────────────────────────────────────

router.post('/next-track', async (req: Request<{ id: string }>, res: Response): Promise<void> => {
  const parsed = roundIdSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'round_id requis' } });
    return;
  }
  const round = await findRoundForSession(parsed.data.round_id, req.params.id);
  if (!round) {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Round introuvable' } });
    return;
  }
  // fix/morceau-relance-apres-fin — LA MANCHE DOIT ÊTRE EN COURS.
  // Sans ce contrôle, un « Suivant » ou un « Passer » arrivé après la fin de
  // manche recréait un morceau en mémoire sur une manche déjà terminée : la
  // console rejouait un titre alors que l'écran de fin de manche était affiché.
  if (round.status !== 'PLAYING') {
    res
      .status(409)
      .json({ error: { code: 'ROUND_NOT_PLAYING', message: 'La manche est terminée' } });
    return;
  }
  const result = await advanceToNextOrEndRound(req.params.id, round);
  // ANTI-TRICHE — caviarde le nouveau state pour un master ANIMATOR_PLAYING.
  res.json(
    result.ended ? result : { ...result, state: trackStateForRole(result.state, req.master!.role) },
  );
});

// ── POST /skip-track ──────────────────────────────────────────────────────
// Master a appuyé sur "Sauter" (mauvaise piste glissée dans la playlist).
// Différence avec /next-track : on broadcast track:phase_changed → phase3-skipped
// AVANT d'avancer, pour que les clients puissent stopper la lecture audio
// proprement (au lieu de juste enchainer sur le suivant).

router.post('/skip-track', async (req: Request<{ id: string }>, res: Response): Promise<void> => {
  const parsed = roundIdSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'round_id requis' } });
    return;
  }
  const round = await findRoundForSession(parsed.data.round_id, req.params.id);
  if (!round) {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Round introuvable' } });
    return;
  }
  // fix/morceau-relance-apres-fin — LA MANCHE DOIT ÊTRE EN COURS.
  // Sans ce contrôle, un « Suivant » ou un « Passer » arrivé après la fin de
  // manche recréait un morceau en mémoire sur une manche déjà terminée : la
  // console rejouait un titre alors que l'écran de fin de manche était affiché.
  if (round.status !== 'PLAYING') {
    res
      .status(409)
      .json({ error: { code: 'ROUND_NOT_PLAYING', message: 'La manche est terminée' } });
    return;
  }
  // Marque la phase phase3-skipped pour que les clients sachent ne pas
  // afficher de reveal. Puis avance.
  broadcastToSession(req.params.id, 'track:phase_changed', {
    round_id: parsed.data.round_id,
    track_index: round.current_track_index,
    phase: 'phase3-skipped',
  });
  const result = await advanceToNextOrEndRound(req.params.id, round);
  // ANTI-TRICHE — caviarde le nouveau state pour un master ANIMATOR_PLAYING.
  res.json(
    result.ended ? result : { ...result, state: trackStateForRole(result.state, req.master!.role) },
  );
});

// ── POST /give-answer ─────────────────────────────────────────────────────
// "Donner la réponse" master : personne n'a trouvé pendant la phase 1, on
// révèle artist+titre, 0 point, on passe en phase3-revealed (la musique
// continue à jouer jusqu'à ce que master clique "Suivant"). Alias historique
// /reveal préservé temporairement pour rétrocompat. Broadcast track:revealed.

const giveAnswerHandler = async (req: Request<{ id: string }>, res: Response): Promise<void> => {
  const parsed = roundIdSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'round_id requis' } });
    return;
  }
  const reveal = await revealCurrentTrack(req.params.id, parsed.data.round_id);
  if (!reveal) {
    res.status(409).json({
      error: {
        code: 'INVALID_PHASE',
        message: 'Le morceau ne peut être révélé que pendant les phases 1 ou 2',
      },
    });
    return;
  }
  res.json({ reveal });
};

router.post('/give-answer', giveAnswerHandler);
// Alias rétrocompat — supprimable après mise à jour du frontend (commit 5).
router.post('/reveal', giveAnswerHandler);

// ── POST /pause ───────────────────────────────────────────────────────────

// ── feat/synced-lyrics — overlay paroles (télécommande animateur) ─────────
// Mêmes gardes que la route host (lib/lyrics/lyricsActions.ts) : morceau
// révélé + paroles vérifiées, sinon 409.

router.post('/lyrics-overlay', async (req: Request<{ id: string }>, res: Response) => {
  const parsed = z.object({ on: z.boolean() }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: { code: 'INVALID_BODY', message: parsed.error.message } });
    return;
  }
  const result = await toggleLyricsOverlay(req.master!.sessionId, parsed.data.on);
  if (!result.ok) {
    res
      .status(lyricsErrorStatus(result.error!))
      .json({ error: { code: result.error, message: 'Paroles indisponibles pour ce morceau' } });
    return;
  }
  res.json({ ok: true, on: parsed.data.on });
});

router.post('/lyrics-reject', async (req: Request<{ id: string }>, res: Response) => {
  const result = await rejectCurrentLyrics(req.master!.sessionId);
  if (!result.ok) {
    res
      .status(lyricsErrorStatus(result.error!))
      .json({ error: { code: result.error, message: 'Aucun morceau courant' } });
    return;
  }
  res.json({ ok: true });
});

router.post('/pause', async (req: Request<{ id: string }>, res: Response): Promise<void> => {
  try {
    const session = await prisma.session.update({
      where: { id: req.params.id },
      data: { is_paused: true },
    });
    broadcastToSession(req.params.id, 'session:paused', {
      session_id: session.id,
      requested_by: req.master!.pseudo,
    });
    res.json({ ok: true });
  } catch (err: unknown) {
    console.error('[POST master/pause] error:', err);
    res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Erreur pause' } });
  }
});

// ── POST /resume ──────────────────────────────────────────────────────────

router.post('/resume', async (req: Request<{ id: string }>, res: Response): Promise<void> => {
  try {
    const session = await prisma.session.update({
      where: { id: req.params.id },
      data: { is_paused: false },
    });
    broadcastToSession(req.params.id, 'session:resumed', { session_id: session.id });
    res.json({ ok: true });
  } catch (err: unknown) {
    console.error('[POST master/resume] error:', err);
    res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Erreur reprise' } });
  }
});

// ── POST /decompte — feat/decompte-nouvel-an ──────────────────────────────

router.post('/decompte', async (req: Request<{ id: string }>, res: Response): Promise<void> => {
  try {
    const r = await commanderDecompte(req.params.id, req.body);
    if (!r) {
      res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Action inconnue' } });
      return;
    }
    res.json(r);
  } catch (err: unknown) {
    console.error('[POST master/decompte] error:', err);
    res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Erreur décompte' } });
  }
});

// ── POST /audio-kick ──────────────────────────────────────────────────────
// feat/relancer-le-son-telecommande — l'animateur au téléphone constate que le
// son ne part pas (blocage autoplay iOS au 1er lancement, lecteur coincé). Il
// appuie sur « Relancer le son » : on ne touche à RIEN côté état de jeu, on
// demande simplement à la CONSOLE (seule à émettre du son) de relancer le
// morceau en cours sur son lecteur.
router.post('/audio-kick', async (req: Request<{ id: string }>, res: Response): Promise<void> => {
  try {
    broadcastToSession(req.params.id, 'audio:kick', {
      session_id: req.params.id,
      requested_by: req.master!.pseudo,
    });
    res.json({ ok: true });
  } catch (err: unknown) {
    console.error('[POST master/audio-kick] error:', err);
    res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Erreur relance son' } });
  }
});

// ── POST /seek ────────────────────────────────────────────────────────────
// feat/sans-animateur — la télécommande (master) demande un seek (avance/recul
// ±10s → position absolue). On NE touche PAS started_at (ancre buzz/scoring) :
// on broadcast track:seek, et la CONSOLE applique sur SON lecteur (seule à émettre
// du son). La télécommande n'émet aucun son.
router.post('/seek', async (req: Request<{ id: string }>, res: Response): Promise<void> => {
  const positionMs = Number((req.body as { position_ms?: unknown } | undefined)?.position_ms);
  if (!Number.isFinite(positionMs) || positionMs < 0) {
    res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'position_ms invalide' } });
    return;
  }
  broadcastToSession(req.params.id, 'track:seek', {
    session_id: req.params.id,
    position_ms: Math.round(positionMs),
  });
  res.json({ ok: true });
});

// ── POST /set-volume ────────────────────────────────────────────────────────
// feat/master-volume — la manette animateur règle le VOLUME de lecture (0..1).
// On broadcast track:volume et la CONSOLE applique sur SON lecteur (Spotify SDK
// setVolume / YouTube setVolume). La télécommande n'émet aucun son : comme le
// seek, c'est une commande sans état serveur (pas de persistance en base).
router.post('/set-volume', async (req: Request<{ id: string }>, res: Response): Promise<void> => {
  const volume = Number((req.body as { volume?: unknown } | undefined)?.volume);
  if (!Number.isFinite(volume) || volume < 0 || volume > 1) {
    res
      .status(400)
      .json({ error: { code: 'VALIDATION_ERROR', message: 'volume invalide (attendu 0..1)' } });
    return;
  }
  broadcastToSession(req.params.id, 'track:volume', {
    session_id: req.params.id,
    volume,
  });
  res.json({ ok: true });
});

// ── POST /restart-track ──────────────────────────────────────────────────
// "Recommencer le morceau" : broadcast track:restart aux clients pour qu'ils
// relancent l'audio Spotify à position_ms=0. Ne change pas la phase ni le
// timer côté serveur (V1 simple). Le master assume que l'erreur est rare.

router.post(
  '/restart-track',
  async (req: Request<{ id: string }>, res: Response): Promise<void> => {
    const parsed = roundIdSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'round_id requis' } });
      return;
    }
    const round = await findRoundForSession(parsed.data.round_id, req.params.id);
    if (!round) {
      res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Round introuvable' } });
      return;
    }
    // Reset gameState + re-broadcast track:start (cf. gameplay.ts).
    // fix/reponse-revelee-apres-recommencer — cf. gameplay.ts /restart-track.
    cancelPhase2Timer(parsed.data.round_id);
    restartActiveTrack(parsed.data.round_id);
    const state = await restartCurrentTrackAndBroadcast(req.params.id, round);
    // ANTI-TRICHE — caviarde pour un master ANIMATOR_PLAYING.
    res.json({ ok: true, state: state ? trackStateForRole(state, req.master!.role) : null });
  },
);

// ── POST /end-round ───────────────────────────────────────────────────────

router.post('/end-round', async (req: Request<{ id: string }>, res: Response): Promise<void> => {
  const parsed = roundIdSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'round_id requis' } });
    return;
  }
  try {
    const round = await endRoundInternal(req.params.id, parsed.data.round_id);
    res.json({ round });
  } catch (err: unknown) {
    console.error('[POST master/end-round] error:', err);
    res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Erreur fin round' } });
  }
});

// ── POST /end-session ─────────────────────────────────────────────────────

// ── POST /hide-podium ─────────────────────────────────────────────────────────
// feat/classement-final-persistant — l'animateur ferme le podium final depuis
// son téléphone. La TV repasse en attente, la console revient au tableau de
// bord.
router.post('/hide-podium', async (req: Request<{ id: string }>, res: Response): Promise<void> => {
  try {
    await prisma.session.updateMany({
      where: { id: req.params.id, podium_hidden_at: null },
      data: { podium_hidden_at: new Date() },
    });
    broadcastToSession(req.params.id, 'session:podium_hidden', { session_id: req.params.id });
    res.json({ ok: true });
  } catch (err: unknown) {
    console.error('[POST master/hide-podium] error:', err);
    res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Erreur' } });
  }
});

router.post('/end-session', async (req: Request<{ id: string }>, res: Response): Promise<void> => {
  const own = await prisma.session.findUnique({
    where: { id: req.params.id },
    include: {
      participants: { where: { is_kicked: false } },
    },
  });
  if (!own) {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Session introuvable' } });
    return;
  }
  if (own.status === 'ENDED') {
    res.status(409).json({ error: { code: 'INVALID_STATUS', message: 'Session déjà terminée' } });
    return;
  }
  try {
    // Termine d'abord le round courant éventuel (cleanup gameState aussi)
    const playingRounds = await prisma.sessionRound.findMany({
      where: { session_id: req.params.id, status: 'PLAYING' },
      select: { id: true },
    });
    for (const r of playingRounds) clearActiveTrack(r.id);
    await prisma.sessionRound.updateMany({
      where: { session_id: req.params.id, status: 'PLAYING' },
      data: { status: 'ENDED', ended_at: new Date() },
    });

    const session = await prisma.session.update({
      where: { id: req.params.id },
      // fix/pause-collee — LA PAUSE EST LEVÉE EN MÊME TEMPS.
      // Terminer une soirée alors qu'elle était en pause laissait le drapeau
      // actif : la soirée suivante repartait « en pause » et l'animateur
      // devait appuyer sur reprendre sans comprendre pourquoi.
      data: { status: 'ENDED', ended_at: new Date(), is_paused: false },
    });

    const teams = (own.teams_config as Team[] | null) ?? null;
    const cumulative = await getCumulativeScores({
      sessionId: session.id,
      mode: session.mode as GameMode,
      teams,
      participants: own.participants.map((p) => ({
        id: p.id,
        pseudo: p.pseudo,
        team_id: p.team_id,
      })),
    });
    // feat/synced-lyrics — fin de session (télécommande).
    clearLyricsOverlay(session.id);
    broadcastToSession(session.id, 'lyrics:overlay', { on: false });
    broadcastToSession(session.id, 'session:ended', { session, cumulative });
    res.json({ session, cumulative });
  } catch (err: unknown) {
    console.error('[POST master/end-session] error:', err);
    res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Erreur fin session' } });
  }
});

// ── POST /pick-round ──────────────────────────────────────────────────────
// Combine create-round + start-round + play-track en 1 seul appel pour le
// master (qui est sur tel, donc on évite 3 round-trips).

router.post('/pick-round', async (req: Request<{ id: string }>, res: Response): Promise<void> => {
  const parsed = pickRoundSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'playlist_id requis' } });
    return;
  }
  // fix/double-lancement-de-manche — UN SEUL LANCEMENT À LA FOIS.
  // Deux demandes quasi simultanées (double appui, ou iPad et téléphone
  // ensemble) créaient deux manches : la seconde terminait celle que la
  // première venait de démarrer. La musique jouait, mais la manche était close
  // en base et « Suivant » répondait « la manche est terminée ».
  if (!prendreVerrouLancement(req.params.id)) {
    res
      .status(409)
      .json({ error: { code: 'LANCEMENT_EN_COURS', message: 'Lancement déjà en cours' } });
    return;
  }
  // Vérif tenant playlist via l'établissement de la session.
  const session = await prisma.session.findUnique({
    where: { id: req.params.id },
    select: { establishment_id: true, status: true },
  });
  if (!session) {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Session introuvable' } });
    return;
  }
  if (session.status === 'ENDED') {
    res.status(409).json({ error: { code: 'INVALID_STATUS', message: 'Session terminée' } });
    return;
  }
  const playlist = await prisma.playlist.findFirst({
    where: { id: parsed.data.playlist_id, establishment_id: session.establishment_id },
    include: { _count: { select: { playlist_tracks: true } } },
  });
  if (!playlist) {
    res.status(404).json({
      error: { code: 'PLAYLIST_NOT_FOUND', message: 'Playlist introuvable pour cet établissement' },
    });
    return;
  }
  if (playlist._count.playlist_tracks === 0) {
    res.status(400).json({ error: { code: 'EMPTY_PLAYLIST', message: 'Playlist vide' } });
    return;
  }

  try {
    // 1) Si la session est en WAITING, la passer en PLAYING d'abord.
    if (session.status === 'WAITING') {
      const updated = await prisma.session.update({
        where: { id: req.params.id },
        data: { status: 'PLAYING', started_at: new Date() },
      });
      broadcastToSession(req.params.id, 'session:started', { session: updated });
    }

    // 2) Termine les autres rounds PLAYING (au cas où).
    const playingRounds = await prisma.sessionRound.findMany({
      where: { session_id: req.params.id, status: 'PLAYING' },
      select: { id: true },
    });
    for (const r of playingRounds) clearActiveTrack(r.id);
    await prisma.sessionRound.updateMany({
      where: { session_id: req.params.id, status: 'PLAYING' },
      data: { status: 'ENDED', ended_at: new Date() },
    });

    // 3) Crée le nouveau round à la position suivante.
    //    fix/session-pick-respect-default-size — random pick depuis le pool.
    //    Avant ce fix, ce path créait des rounds avec selected_track_ids
    //    vide → gameplayCore fallback sur full playlist → 80 tracks joués
    //    au lieu des 15 attendus pour les playlists enrichies.
    const sessionSize = playlist.default_session_size ?? DEFAULT_SESSION_SIZE;
    const pick = await pickRandomTrackIdsForRound(
      req.params.id,
      parsed.data.playlist_id,
      sessionSize,
    );
    if (pick.eligibleSize === 0) {
      res.status(409).json({
        error: {
          code: 'EXHAUSTED_POOL',
          message:
            'Plus aucun morceau disponible dans cette playlist pour cette session (déjà tous joués)',
        },
      });
      return;
    }
    console.info(
      `[POST /pick-round] session=${req.params.id} playlist=${parsed.data.playlist_id} | pool=${pick.poolSize} played=${pick.playedSize} eligible=${pick.eligibleSize} session_size=${sessionSize} → selected=${pick.selectedTrackIds.length}`,
    );

    const lastRound = await prisma.sessionRound.findFirst({
      where: { session_id: req.params.id },
      orderBy: { position: 'desc' },
      select: { position: true },
    });
    const created = await prisma.sessionRound.create({
      data: {
        session_id: req.params.id,
        playlist_id: parsed.data.playlist_id,
        position: (lastRound?.position ?? 0) + 1,
        status: 'PENDING',
        selected_track_ids: pick.selectedTrackIds,
      },
      include: { playlist: { select: PLAYLIST_LIGHT } },
    });
    const enrichedCreated = enrichRound(created);
    broadcastToSession(req.params.id, 'round:created', { round: enrichedCreated });

    // 4) Démarre le round (PENDING → PLAYING).
    const started = await prisma.sessionRound.update({
      where: { id: created.id },
      data: { status: 'PLAYING' as RoundStatus, started_at: new Date() },
      include: { playlist: { select: PLAYLIST_LIGHT } },
    });
    const enrichedStarted = enrichRound(started);
    broadcastToSession(req.params.id, 'round:started', { round: enrichedStarted });

    // 5) Lance le 1ᵉʳ track. On a besoin du round avec tracks pour ça.
    const fullRound = await findRoundForSession(created.id, req.params.id);
    if (!fullRound) {
      res
        .status(500)
        .json({ error: { code: 'INTERNAL_ERROR', message: 'Round créé introuvable' } });
      return;
    }
    const state = await buildAndBroadcastTrack(req.params.id, fullRound, 0);
    res.json({ round: enrichedStarted, state });
  } catch (err: unknown) {
    console.error('[POST master/pick-round] error:', err);
    res.status(500).json({
      error: { code: 'INTERNAL_ERROR', message: 'Erreur lancement de la manche' },
    });
  } finally {
    libererVerrouLancement(req.params.id);
  }
});

// ── POST /adjust-points ───────────────────────────────────────────────────
// Crée un ScoreEvent type MANUAL_ADJUSTMENT. Pas de broadcast public (pas de
// notif), seul l'invalidation des scores est diffusée pour que les clients
// rafraîchissent silencieusement leur cumulative.

router.post(
  '/adjust-points',
  async (req: Request<{ id: string }>, res: Response): Promise<void> => {
    const parsed = adjustPointsSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Body invalide',
          details: parsed.error.flatten(),
        },
      });
      return;
    }
    const target = await prisma.participant.findUnique({
      where: { id: parsed.data.target_participant_id },
      select: { id: true, session_id: true, team_id: true, is_kicked: true },
    });
    if (!target || target.is_kicked || target.session_id !== req.params.id) {
      res
        .status(404)
        .json({ error: { code: 'TARGET_INVALID', message: 'Participant cible invalide' } });
      return;
    }

    // Cherche le round PLAYING pour rattacher l'event (sinon le plus récent).
    const round = await prisma.sessionRound.findFirst({
      where: { session_id: req.params.id },
      orderBy: { position: 'desc' },
      select: { id: true },
    });
    const active = round ? getActiveTrack(round.id) : null;

    try {
      await prisma.scoreEvent.create({
        data: {
          session_id: req.params.id,
          session_round_id: round?.id ?? null,
          participant_id: target.id,
          team_id: target.team_id,
          round_index: active?.track_index ?? -1,
          type: ScoreEventType.MANUAL_ADJUSTMENT,
          points: parsed.data.delta,
          match_artist: false,
          match_title: false,
          // Cf. brief : pas de notif publique. is_public=false rend l'event
          // exclus des feeds publics éventuels (la cumulative agrège tout).
          is_public: false,
          reason: parsed.data.reason ?? `master:${req.master!.pseudo}`,
        } as Prisma.ScoreEventUncheckedCreateInput,
      });
      // Signal silencieux : les clients rafraîchissent leur cumulative.
      broadcastToSession(req.params.id, 'scores:invalidated', {});
      res.json({ ok: true });
    } catch (err: unknown) {
      console.error('[POST master/adjust-points] error:', err);
      res
        .status(500)
        .json({ error: { code: 'INTERNAL_ERROR', message: 'Erreur ajustement points' } });
    }
  },
);

// ═══ Gestion des joueurs depuis la télécommande (feat/joueurs-sur-la-manette) ══
// Thomas, 20/11 : « avoir la gestion des joueurs sur l'iPhone de contrôle »,
// comme sur l'iPad : retirer un joueur et changer son rôle. Mêmes effets que
// les routes console (DELETE /:id/participants/:pid, POST …/role) et mêmes
// événements diffusés, pour que console, TV et téléphones suivent.

const kickSchema = z.object({
  token: z.string(),
  target_participant_id: z.string().uuid(),
});

router.post('/kick', async (req: Request<{ id: string }>, res: Response): Promise<void> => {
  const parsed = kickSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Body invalide' } });
    return;
  }
  if (parsed.data.target_participant_id === req.master!.participantId) {
    res
      .status(400)
      .json({ error: { code: 'SELF_KICK', message: 'Tu ne peux pas te retirer toi-même' } });
    return;
  }
  const target = await prisma.participant.findUnique({
    where: { id: parsed.data.target_participant_id },
    select: { id: true, session_id: true, is_kicked: true },
  });
  if (!target || target.is_kicked || target.session_id !== req.params.id) {
    res
      .status(404)
      .json({ error: { code: 'TARGET_INVALID', message: 'Participant cible invalide' } });
    return;
  }
  try {
    const participant = await prisma.participant.update({
      where: { id: target.id },
      data: { is_kicked: true },
    });
    broadcastToSession(req.params.id, 'participant:kicked', { participant });
    res.json({ ok: true });
  } catch (err: unknown) {
    console.error('[POST master/kick] error:', err);
    res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Erreur exclusion' } });
  }
});

const roleSchema = z.object({
  token: z.string(),
  target_participant_id: z.string().uuid(),
  role: z.enum(['PLAYER', 'ANIMATOR_FULL', 'ANIMATOR_PLAYING']),
});

router.post('/role', async (req: Request<{ id: string }>, res: Response): Promise<void> => {
  const parsed = roleSchema.safeParse(req.body);
  if (!parsed.success) {
    res
      .status(400)
      .json({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'role invalide (PLAYER|ANIMATOR_FULL|ANIMATOR_PLAYING)',
        },
      });
    return;
  }
  const target = await prisma.participant.findUnique({
    where: { id: parsed.data.target_participant_id },
    select: { id: true, session_id: true, is_kicked: true },
  });
  if (!target || target.is_kicked || target.session_id !== req.params.id) {
    res
      .status(404)
      .json({ error: { code: 'TARGET_INVALID', message: 'Participant cible invalide' } });
    return;
  }
  const role = parsed.data.role as ParticipantRole;
  try {
    const participant = await prisma.participant.update({
      where: { id: target.id },
      // Invariant : is_master = isAnimatorRole(role) (cf. routes/sessions.ts).
      data: { role, is_master: isAnimatorRole(role) },
    });
    broadcastToSession(req.params.id, 'participant:role_changed', {
      participant,
      participant_id: participant.id,
      role: participant.role,
    });
    res.json({ participant });
  } catch (err: unknown) {
    console.error('[POST master/role] error:', err);
    res
      .status(500)
      .json({ error: { code: 'INTERNAL_ERROR', message: 'Erreur attribution de rôle' } });
  }
});

// ═══ Équipes depuis la télécommande (feat/equipes-en-cours-de-partie) ══════
// Thomas, 03/12 : ajouter une équipe en cours de partie, voir les points de
// chaque joueur, changer un joueur d'équipe avec ou sans ses points — sur la
// console ET sur le téléphone de l'animateur. Mêmes fonctions (lib/equipes.ts)
// et mêmes événements diffusés que les routes console.

function erreurEquipe(res: Response, err: unknown, contexte: string): void {
  if (err instanceof EquipeErreur) {
    res.status(err.status).json({ error: { code: err.code, message: err.message } });
    return;
  }
  console.error(`[${contexte}] error:`, err);
  res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Erreur équipes' } });
}

const ajoutEquipeMaitreSchema = z.object({
  token: z.string(),
  name: z.string().trim().min(1).max(40),
});

router.post('/teams', async (req: Request<{ id: string }>, res: Response): Promise<void> => {
  const parsed = ajoutEquipeMaitreSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: { code: 'NOM_INVALIDE', message: 'Le nom de l’équipe fait de 1 à 40 caractères' },
    });
    return;
  }
  try {
    const { equipe, equipes } = await ajouterEquipe(req.params.id, parsed.data.name);
    broadcastToSession(req.params.id, 'session:teams', { teams_config: equipes });
    broadcastToSession(req.params.id, 'scores:invalidated', {});
    res.json({ team: equipe, teams_config: equipes });
  } catch (err: unknown) {
    erreurEquipe(res, err, 'POST master/teams');
  }
});

const changementEquipeMaitreSchema = z.object({
  token: z.string(),
  target_participant_id: z.string().uuid(),
  team_id: z.string().uuid(),
  avec_points: z.boolean().optional(),
});

router.post('/move-team', async (req: Request<{ id: string }>, res: Response): Promise<void> => {
  const parsed = changementEquipeMaitreSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Body invalide' } });
    return;
  }
  try {
    const { participant, bilan } = await changerEquipe({
      sessionId: req.params.id,
      participantId: parsed.data.target_participant_id,
      equipeId: parsed.data.team_id,
      avecPoints: parsed.data.avec_points === true,
    });
    broadcastToSession(req.params.id, 'participant:moved_team', { participant });
    if (bilan) broadcastToSession(req.params.id, 'scores:invalidated', {});
    res.json({ participant, bilan });
  } catch (err: unknown) {
    erreurEquipe(res, err, 'POST master/move-team');
  }
});

router.post(
  '/points-joueurs',
  async (req: Request<{ id: string }>, res: Response): Promise<void> => {
    try {
      res.json({ points: await pointsParJoueur(req.params.id) });
    } catch (err: unknown) {
      erreurEquipe(res, err, 'POST master/points-joueurs');
    }
  },
);

// ═══ Tutti Quizz — routes manette (feat/quiz-comme-le-blind-test) ══════════
// Mêmes actions que la console, même logique (lib/quizzPilotage) : le
// téléphone qui a la manette choisit les thèmes et pilote les questions.

function erreurQuizz(res: Response, err: unknown): void {
  if (err instanceof QuizzErreur || err instanceof CorrectionErreur) {
    res.status(err.status).json({ error: { code: err.code, message: err.message } });
    return;
  }
  console.error('[Quizz manette] erreur :', err);
  res.status(500).json({ error: { code: 'INTERNAL', message: 'Erreur du quiz' } });
}

const tokenSchema = z.object({ token: z.string() });

router.post(
  '/quizz/themes/liste',
  async (req: Request<{ id: string }>, res: Response): Promise<void> => {
    const [themes, famille] = await Promise.all([
      listerThemes(req.params.id),
      familleDeLaPartie(req.params.id),
    ]);
    res.json({ themes, famille });
  },
);

const themeManetteSchema = z.object({
  token: z.string(),
  pack_id: z.string().uuid(),
  niveau: z.enum(['EASY', 'MEDIUM', 'EXPERT', 'MIX']).optional(),
  nombre: z.number().int().min(1).max(50).optional(),
});

router.post('/quizz/themes', async (req: Request<{ id: string }>, res: Response): Promise<void> => {
  const parsed = themeManetteSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Thème invalide' } });
    return;
  }
  try {
    res.json({ manche: await ajouterTheme(req.params.id, parsed.data.pack_id, parsed.data) });
  } catch (err: unknown) {
    erreurQuizz(res, err);
  }
});

const playQuestionMasterSchema = z.object({
  token: z.string(),
  question_index: z.number().int().min(0).optional(),
});

router.post(
  '/quizz/play-question',
  async (req: Request<{ id: string }>, res: Response): Promise<void> => {
    const parsed = playQuestionMasterSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Body invalide' } });
      return;
    }
    try {
      res.json({ state: await lancerQuestion(req.params.id, parsed.data.question_index ?? 0) });
    } catch (err: unknown) {
      erreurQuizz(res, err);
    }
  },
);

router.post(
  '/quizz/next-question',
  async (req: Request<{ id: string }>, res: Response): Promise<void> => {
    if (!tokenSchema.safeParse(req.body).success) {
      res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Body invalide' } });
      return;
    }
    try {
      res.json(await questionSuivante(req.params.id));
    } catch (err: unknown) {
      erreurQuizz(res, err);
    }
  },
);

router.post(
  '/quizz/reveal-question',
  async (req: Request<{ id: string }>, res: Response): Promise<void> => {
    if (!tokenSchema.safeParse(req.body).success) {
      res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Body invalide' } });
      return;
    }
    try {
      await revelerQuestion(req.params.id);
      res.json({ ok: true });
    } catch (err: unknown) {
      erreurQuizz(res, err);
    }
  },
);

// feat/quiz-bareme — la manette corrige les points d'une réponse révélée.
const corrigerQuizzSchema = z.object({
  token: z.string(),
  target_participant_id: z.string().uuid(),
  points: z.number().int().min(0).max(100000),
});

router.post('/quizz/corriger', async (req: Request<{ id: string }>, res: Response): Promise<void> => {
  const parsed = corrigerQuizzSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Body invalide' } });
    return;
  }
  try {
    res.json({
      revelation: await corrigerReponse(req.params.id, parsed.data.target_participant_id, parsed.data.points),
    });
  } catch (err: unknown) {
    erreurQuizz(res, err);
  }
});

// feat/quiz-pause — la manette met en pause / reprend la question.
router.post('/quizz/pause', async (req: Request<{ id: string }>, res: Response): Promise<void> => {
  if (!tokenSchema.safeParse(req.body).success) {
    res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Body invalide' } });
    return;
  }
  try {
    res.json(await basculerPause(req.params.id, req.body?.pause === true));
  } catch (err: unknown) {
    erreurQuizz(res, err);
  }
});

export default router;
