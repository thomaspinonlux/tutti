/**
 * Routes /api/sessions/* — création, configuration, join, gestion participants,
 * rounds, scores cumulés.
 *
 *   POST   /                                : créer une session (sans playlist)
 *   GET    /by-id/:id                       : détails (host) + rounds + scores
 *   GET    /by-code/:short_code             : vue publique (joueur)
 *   PATCH  /:id                             : éditer name/mode/teams/language
 *   POST   /:id/start                       : WAITING → PLAYING (host)
 *   POST   /:id/end                         : termine la session
 *
 *   POST   /:id/rounds                      : créer une manche { playlist_id }
 *   POST   /:id/rounds/:roundId/start       : passer round PENDING → PLAYING
 *                                              (le précédent passe à ENDED)
 *   POST   /:id/rounds/:roundId/end         : passer round PLAYING → ENDED
 *
 *   POST   /by-code/:short_code/join        : joueur rejoint (sans auth)
 *   PATCH  /:id/participants/:pid           : host change l'équipe
 *   DELETE /:id/participants/:pid           : host kick (soft)
 */

import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import {
  GameType,
  GameMode,
  SessionStatus,
  RoundStatus,
  Prisma,
  ScoreEventType,
} from '@prisma/client';
import type { Team, GameMode as GameModeType, ParticipantRole } from '@tutti/shared';
import { isAnimatorRole } from '@tutti/shared';
import { prisma } from '../lib/prisma.js';
import { refusHorsCreneau } from '../lib/creneauClient.js';
import { clearLyricsOverlay } from '../lib/lyrics/lyricsOverlayStore.js';
import { getUsableLyrics } from '../lib/lyrics/lyricsStore.js';
import {
  toggleLyricsOverlay,
  rejectCurrentLyrics,
  lyricsErrorStatus,
} from '../lib/lyrics/lyricsActions.js';
import { requireAuth } from '../middleware/auth.js';
import { requireWorkspace } from '../middleware/tenant.js';
import { generateUniqueShortCode } from '../lib/shortCode.js';
import { generateUniqueTvCode } from '../lib/tvCode.js';
import { broadcastToSession, participantEstConnecte } from '../socket/index.js';
import { getActiveTrack, clearActiveTrack } from '../lib/gameState.js';
import { clearActiveQuestion } from '../lib/gameStateQuizz.js';
import { clearAutoReveal } from '../lib/gameplayQuizzCore.js';
import { cancelPhase2Timer } from './gameplayParticipant.js';
import {
  DEFAULT_SESSION_SIZE,
  getEffectiveRoundTrackCount,
  pickRandomTrackIdsForRound,
  isTrackAnswerPublic,
} from '../lib/gameplayCore.js';
import { signParticipantToken } from '../lib/participantToken.js';
import { getCumulativeScores } from '../lib/scores.js';
import { EquipeErreur, ajouterEquipe, changerEquipe, pointsParJoueur } from '../lib/equipes.js';
import { classementMancheParEquipe, classementMancheParJoueur } from '../lib/roundResults.js';

const router: Router = Router();

// ── Helpers ───────────────────────────────────────────────────────────────

async function ensureOwnSession(sessionId: string, workspaceId: string) {
  return prisma.session.findFirst({
    where: { id: sessionId, establishment: { workspace_id: workspaceId } },
    include: {
      participants: { where: { is_kicked: false }, orderBy: { joined_at: 'asc' } },
      rounds: {
        orderBy: { position: 'asc' },
        include: {
          playlist: {
            select: {
              id: true,
              name: true,
              level: true,
              _count: { select: { playlist_tracks: true } },
            },
          },
        },
      },
    },
  });
}

type EnrichedSession = Awaited<ReturnType<typeof ensureOwnSession>>;

function serializeSession(session: NonNullable<EnrichedSession>) {
  return {
    ...session,
    rounds: session.rounds.map((r) => ({
      ...r,
      playlist: {
        id: r.playlist.id,
        name: r.playlist.name,
        level: r.playlist.level,
        tracks_count: getEffectiveRoundTrackCount(r),
      },
    })),
  };
}

// ── POST / : création (host) — sans playlist au démarrage ─────────────────

const teamSchema = z.object({
  id: z.string().uuid(),
  name: z.string().trim().min(1).max(40),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/u),
});

const createSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  game_type: z.enum(['TRACKS', 'QUIZZ']).default('TRACKS'),
  mode: z.enum(['SOLO', 'TEAMS']).default('SOLO'),
  // feat/equipes-en-cours-de-partie — plus de plafond au nombre d'équipes
  // (Thomas, 03/12).
  teams_config: z.array(teamSchema).optional(),
  language: z.enum(['fr', 'en']).default('fr'),
  question_set_id: z.string().uuid().optional(),
  // Mode A vs B. Défaut B (false) = "tout le monde joue", c'est le défaut B2C.
  has_animator: z.boolean().default(false),
  // feat/option-vocal — partie 100 % écrite quand false : le téléphone des
  // joueurs n'affiche pas le buzzer vocal, seule la saisie clavier reste.
  voice_enabled: z.boolean().default(true),
  // feat/back-office-en-familles — la carte d'où vient la partie de quiz.
  famille: z.enum(['quiz', 'jeux', 'blind_test']).optional(),
});

router.post(
  '/',
  requireAuth,
  requireWorkspace,
  async (req: Request, res: Response): Promise<void> => {
    const workspaceId = req.workspaceId!;
    const parsed = createSchema.safeParse(req.body);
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
    try {
      // feat/granular-tracks-quizz-access — gate par game_type sur les
      // flags member.can_use_tracks / can_use_quizz. Defense in depth :
      // l'UI désactive les boutons côté frontend, mais on revérifie
      // côté backend pour éviter contournement via call API direct.
      if (req.userId) {
        const member = await prisma.workspaceMember.findFirst({
          where: { user_id: req.userId },
          select: { can_use_tracks: true, can_use_quizz: true },
        });
        // feat/reservation-de-creneaux — un CLIENT joue pendant son créneau
        // (garde partagée avec le lancement d'un quiz, cf. creneauClient).
        const refus = await refusHorsCreneau(req.userId, req.userEmail, workspaceId);
        if (refus) {
          res.status(refus.status).json({ error: { code: refus.code, message: refus.message } });
          return;
        }
        if (member) {
          if (parsed.data.game_type === 'TRACKS' && !member.can_use_tracks) {
            res.status(403).json({
              error: { code: 'TRACKS_NOT_ALLOWED', message: 'Accès Tracks non autorisé' },
            });
            return;
          }
          if (parsed.data.game_type === 'QUIZZ' && !member.can_use_quizz) {
            res.status(403).json({
              error: { code: 'QUIZZ_NOT_ALLOWED', message: 'Accès Quizz non autorisé' },
            });
            return;
          }
        }
      }

      const establishment = await prisma.establishment.findFirst({
        where: { workspace_id: workspaceId },
        orderBy: { created_at: 'asc' },
      });
      if (!establishment) {
        res
          .status(404)
          .json({ error: { code: 'NO_ESTABLISHMENT', message: 'Aucun établissement' } });
        return;
      }

      const shortCode = await generateUniqueShortCode(establishment.name);
      // feat/tv-join-code-multidevice — code court "Écran TV" généré à la
      // création, mort avec la session.
      const tvCode = await generateUniqueTvCode();

      // Bug 4 (fix/critical-bugs-v3) — Auto-cleanup zombies AVANT de créer
      // la nouvelle session. Toute session WAITING/PLAYING antérieure du
      // workspace (admin a fermé l'onglet sans abandonner / crashée /
      // abandon non commit) est forcée à ENDED + reset is_paused. Idem
      // pour les rounds PLAYING associés.
      //
      // Règle : une seule session active par workspace à la fois. Sans
      // ce cleanup, findRepresentativeSession retournait la zombie au
      // lieu de la session ENDED récente → TV bloquée sur PAUSED de
      // l'ancienne, dashboard host vide.
      const cleanup = await prisma.session.updateMany({
        where: {
          establishment: { workspace_id: workspaceId },
          status: { in: ['WAITING', 'PLAYING'] },
        },
        data: {
          status: 'ENDED',
          ended_at: new Date(),
          // feat/parc-comptes-apple — la partie finie REND SON COMPTE au parc :
          // une autre salle peut démarrer dans la foulée.
          apple_music_account_id: null,
          is_paused: false,
        },
      });
      if (cleanup.count > 0) {
        console.info(
          `[Session Cleanup] Abandoned ${cleanup.count} zombie session(s) before creating new one in workspace=${workspaceId}`,
        );
        await prisma.sessionRound.updateMany({
          where: {
            session: { establishment: { workspace_id: workspaceId } },
            status: 'PLAYING',
          },
          data: { status: 'ENDED', ended_at: new Date() },
        });
      }

      // feat/quizz-sans-equipes — LE QUIZ NE SE JOUE PAS EN ÉQUIPE.
      // Thomas : « pas d'équipe pour quizz - ils feront des équipes avec un
      // téléphone chacun ». Au quiz, chacun répond sur son écran et marque
      // pour lui ; les joueurs qui veulent jouer à plusieurs se groupent
      // autour d'un téléphone. On force donc l'individuel, quoi qu'envoie le
      // client — un vieil onglet ouvert, par exemple.
      // feat/quiz-en-equipes (08/11) — Thomas veut maintenant les équipes au
      // quiz, avec la règle du blind test : plusieurs téléphones par équipe,
      // seul le premier qui répond juste fait marquer l'équipe.
      const enEquipes = parsed.data.mode === 'TEAMS';

      const session = await prisma.session.create({
        data: {
          establishment_id: establishment.id,
          name: parsed.data.name ?? null,
          game_type: parsed.data.game_type as GameType,
          mode: (enEquipes ? 'TEAMS' : 'SOLO') as GameMode,
          teams_config:
            enEquipes && parsed.data.teams_config
              ? (parsed.data.teams_config as Prisma.InputJsonValue)
              : Prisma.JsonNull,
          language: parsed.data.language,
          famille: parsed.data.game_type === 'QUIZZ' ? (parsed.data.famille ?? null) : null,
          question_set_id: parsed.data.question_set_id ?? null,
          has_animator: parsed.data.has_animator,
          voice_enabled: parsed.data.voice_enabled,
          short_code: shortCode,
          tv_code: tvCode,
          status: 'WAITING',
        },
      });
      res.status(201).json({ session });
    } catch (err: unknown) {
      console.error('[POST /sessions] error:', err);
      res
        .status(500)
        .json({ error: { code: 'INTERNAL_ERROR', message: 'Erreur création session' } });
    }
  },
);

// ── GET /current (host) ──────────────────────────────────────────────────
// Retourne la session active la plus récente du workspace (status WAITING
// ou PLAYING). Permet de proposer "Reprendre la partie" après reload.

router.get(
  '/current',
  requireAuth,
  requireWorkspace,
  async (req: Request, res: Response): Promise<void> => {
    const workspaceId = req.workspaceId!;
    try {
      const session = await prisma.session.findFirst({
        where: {
          establishment: { workspace_id: workspaceId },
          status: { in: ['WAITING', 'PLAYING'] },
        },
        orderBy: { created_at: 'desc' },
        select: {
          id: true,
          short_code: true,
          name: true,
          status: true,
          game_type: true,
          mode: true,
          started_at: true,
          created_at: true,
          _count: { select: { participants: true } },
        },
      });
      if (!session) {
        res.status(204).end();
        return;
      }
      res.json({
        session: {
          id: session.id,
          short_code: session.short_code,
          name: session.name,
          status: session.status,
          game_type: session.game_type,
          mode: session.mode,
          started_at: session.started_at,
          created_at: session.created_at,
          participants_count: session._count.participants,
        },
      });
    } catch (err: unknown) {
      console.error('[GET /sessions/current] error:', err);
      res
        .status(500)
        .json({ error: { code: 'INTERNAL_ERROR', message: 'Erreur récupération session' } });
    }
  },
);

// ── GET /by-id/:id (host) ─────────────────────────────────────────────────

router.get(
  '/by-id/:id',
  requireAuth,
  requireWorkspace,
  async (req: Request<{ id: string }>, res: Response): Promise<void> => {
    const workspaceId = req.workspaceId!;
    const session = await ensureOwnSession(req.params.id, workspaceId);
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
    res.json({ session: serializeSession(session), cumulative });
  },
);

// ── GET /by-code/:short_code (public) ─────────────────────────────────────

router.get(
  '/by-code/:short_code',
  async (req: Request<{ short_code: string }>, res: Response): Promise<void> => {
    const code = req.params.short_code.toUpperCase();
    try {
      const session = await prisma.session.findUnique({
        where: { short_code: code },
        include: {
          establishment: { select: { name: true, branding_color: true } },
          participants: {
            where: { is_kicked: false },
            select: { id: true, pseudo: true, is_master: true },
          },
          rounds: {
            where: { status: 'PLAYING' },
            select: { id: true, position: true, playlist: { select: { name: true } } },
            take: 1,
          },
        },
      });
      if (!session) {
        res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Session introuvable' } });
        return;
      }
      const currentRound = session.rounds[0] ?? null;
      const masterPseudo = session.participants.find((p) => p.is_master)?.pseudo ?? null;
      res.json({
        session: {
          short_code: session.short_code,
          status: session.status,
          mode: session.mode,
          teams_config: session.teams_config,
          language: session.language,
          game_type: session.game_type,
          // Pivot B2C — pas d'exposition du nom d'établissement aux joueurs.
          // On envoie session.name (nom personnalisé de la partie) si présent,
          // sinon "Tutti". Le nom de l'établissement reste interne.
          establishment_name: session.name ?? 'Tutti',
          branding_color: session.establishment.branding_color,
          participants_count: session.participants.length,
          has_animator: session.has_animator,
          // feat/option-vocal — le telephone doit savoir, des l ecran d accueil,
          // s il affiche le buzzer vocal ou seulement la saisie ecrite.
          voice_enabled: session.voice_enabled,
          master_pseudo: masterPseudo,
          current_round: currentRound
            ? {
                // feat/boitier-vocal (03/12) — le boîtier vocal n'a pas de socket :
                // il lit ici la manche en cours pour envoyer sa réponse vocale.
                id: currentRound.id,
                position: currentRound.position,
                playlist_name: currentRound.playlist.name,
              }
            : null,
        },
      });
    } catch (err: unknown) {
      console.error('[GET /sessions/by-code] error:', err);
      res
        .status(500)
        .json({ error: { code: 'INTERNAL_ERROR', message: 'Erreur récupération session' } });
    }
  },
);

// ── GET /by-code/:short_code/lyrics/current (public, TV) ─────────────────
// feat/synced-lyrics — sert le TEXTE des paroles du morceau courant.
//
// C'EST LA GARDE ANTI-TRICHE CENTRALE. Les paroles donnent la réponse : cette
// route refuse tant que le morceau n'est pas révélé (403 LYRICS_NOT_PUBLIC).
// En phase 1/2, la réponse ne fuit donc ni par l'état socket (le state ne
// porte qu'un booléen), ni par ici.
//
// `no-store` : jamais de mise en cache d'une réponse dépendant de la phase.

router.get(
  '/by-code/:short_code/lyrics/current',
  async (req: Request<{ short_code: string }>, res: Response): Promise<void> => {
    res.setHeader('Cache-Control', 'no-store');
    const code = req.params.short_code.toUpperCase();
    try {
      const session = await prisma.session.findUnique({
        where: { short_code: code },
        select: { id: true },
      });
      if (!session) {
        res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Session introuvable' } });
        return;
      }
      const round = await prisma.sessionRound.findFirst({
        where: { session_id: session.id, status: 'PLAYING' },
        select: { id: true },
      });
      if (!round) {
        res.status(404).json({ error: { code: 'NO_ACTIVE_TRACK', message: 'Aucune manche' } });
        return;
      }
      const active = getActiveTrack(round.id);
      if (!active) {
        res.status(404).json({ error: { code: 'NO_ACTIVE_TRACK', message: 'Aucun morceau' } });
        return;
      }
      // Garde : jamais de paroles avant la révélation.
      if (!isTrackAnswerPublic(active.phase)) {
        res
          .status(403)
          .json({ error: { code: 'LYRICS_NOT_PUBLIC', message: 'Morceau pas encore révélé' } });
        return;
      }
      const track = await prisma.track.findUnique({
        where: { id: active.track_id },
        select: { provider: true, provider_track_id: true, duration_ms: true },
      });
      if (!track) {
        res
          .status(404)
          .json({ error: { code: 'NO_ACTIVE_TRACK', message: 'Morceau introuvable' } });
        return;
      }
      const lyrics = await getUsableLyrics(track.provider, track.provider_track_id);
      if (!lyrics) {
        res.status(404).json({ error: { code: 'LYRICS_UNAVAILABLE', message: 'Pas de paroles' } });
        return;
      }
      // fix/lyrics-duration-check — CONTRÔLE DE SYNCHRO au moment de servir :
      // les paroles ont été validées pour une version d'une durée précise. Si
      // le morceau réellement JOUÉ a une durée qui s'en écarte de plus de 3 s
      // (autre édit, autre version), la synchro serait fausse du début à la
      // fin → on refuse de les afficher plutôt que d'afficher faux.
      if (
        typeof lyrics.providerDurationMs === 'number' &&
        lyrics.providerDurationMs > 0 &&
        typeof track.duration_ms === 'number' &&
        track.duration_ms > 0 &&
        Math.abs(lyrics.providerDurationMs - track.duration_ms) > 3000
      ) {
        console.warn(
          `[lyrics/current] durée paroles (${lyrics.providerDurationMs}ms) ≠ morceau joué (${track.duration_ms}ms) → refus`,
        );
        res
          .status(404)
          .json({ error: { code: 'LYRICS_VERSION_MISMATCH', message: 'Version différente' } });
        return;
      }
      res.json({ provider_track_id: track.provider_track_id, lrc: lyrics.lrc });
    } catch (err: unknown) {
      console.error('[GET /sessions/by-code/:code/lyrics/current] error:', err);
      res.status(500).json({ error: { code: 'INTERNAL', message: 'Erreur serveur' } });
    }
  },
);

// ── GET /by-code/:short_code/snapshot (public, screen TV) ────────────────
// Snapshot complet de la session destiné à la vue /screen TV (cast par code).
// Read-only, pas de tokens, pas d'infos sensibles.

router.get(
  '/by-code/:short_code/snapshot',
  async (req: Request<{ short_code: string }>, res: Response): Promise<void> => {
    const code = req.params.short_code.toUpperCase();
    try {
      const session = await prisma.session.findUnique({
        where: { short_code: code },
        include: {
          establishment: {
            select: { name: true, branding_color: true, branding_logo: true },
          },
          participants: {
            where: { is_kicked: false },
            orderBy: { joined_at: 'asc' },
          },
          rounds: {
            orderBy: { position: 'asc' },
            include: {
              playlist: {
                select: {
                  id: true,
                  name: true,
                  level: true,
                  _count: { select: { playlist_tracks: true } },
                },
              },
            },
          },
        },
      });
      if (!session) {
        res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Session introuvable' } });
        return;
      }
      const participantsForScores = session.participants.map((p) => ({
        id: p.id,
        pseudo: p.pseudo,
        team_id: p.team_id,
      }));
      const teams = (session.teams_config as Team[] | null) ?? null;
      const cumulative = await getCumulativeScores({
        sessionId: session.id,
        mode: session.mode as GameModeType,
        teams,
        participants: participantsForScores,
      });
      // Sérialise les rounds en enrichissant playlist.tracks_count.
      const rounds = session.rounds.map((r) => ({
        ...r,
        playlist: {
          id: r.playlist.id,
          name: r.playlist.name,
          level: r.playlist.level,
          tracks_count: getEffectiveRoundTrackCount(r),
        },
      }));
      res.json({
        session: {
          ...session,
          rounds,
          // Pivot B2C — pas d'exposition du nom d'établissement aux joueurs.
          // On envoie session.name (nom personnalisé de la partie) si présent,
          // sinon "Tutti". Le nom de l'établissement reste interne.
          establishment_name: session.name ?? 'Tutti',
          branding_color: session.establishment.branding_color,
          branding_logo: session.establishment.branding_logo,
        },
        cumulative,
      });
    } catch (err: unknown) {
      console.error('[GET /sessions/by-code/snapshot] error:', err);
      res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Erreur snapshot' } });
    }
  },
);

// ── feat/tv-playlist-carousel ─────────────────────────────────────────────
//
// 3 endpoints lobby-phase :
//   GET  /by-code/:short_code/library-playlists  : catalogue OfficialPlaylist
//                                                  public, sert TV + Player
//   POST /by-code/:short_code/proposals          : participant token →
//                                                  insère PlaylistProposal +
//                                                  broadcast socket
//   GET  /:id/proposals                          : host (workspace) →
//                                                  liste agrégée counts

// ── GET /by-code/:short_code/library-playlists (public) ──────────────────
router.get(
  '/by-code/:short_code/library-playlists',
  async (req: Request<{ short_code: string }>, res: Response): Promise<void> => {
    try {
      // Garde de session : 404 si pas trouvée. Évite d'exposer le catalogue
      // sans contexte (même si déjà public, on veut associer à une session).
      const session = await prisma.session.findUnique({
        where: { short_code: req.params.short_code.toUpperCase() },
        select: { id: true },
      });
      if (!session) {
        res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Session introuvable' } });
        return;
      }
      // Catalogue public : visibility public, ordered by updated_at.
      // Limit 30 par défaut (carrousel TV). feat/player-browse-library — la
      // modale joueur « Voir les playlists » demande ?limit=400 pour parcourir
      // TOUTE la bibliothèque officielle (jamais les playlists perso : cette
      // route ne lit que official_playlists).
      const rawLimit = Number(req.query.limit);
      const take = Number.isFinite(rawLimit)
        ? Math.min(Math.max(Math.trunc(rawLimit), 1), 400)
        : 30;
      const playlists = await prisma.officialPlaylist.findMany({
        where: { visibility: 'public' },
        orderBy: { updated_at: 'desc' },
        take,
        include: { _count: { select: { tracks: true } } },
      });
      res.json({
        playlists: playlists.map((p) => ({
          id: p.id,
          slug: p.slug,
          name_fr: p.name_fr,
          name_en: p.name_en,
          description_fr: p.description_fr,
          description_en: p.description_en,
          locale_primary: p.locale_primary,
          theme: p.theme,
          difficulty: p.difficulty,
          track_count: p._count.tracks,
          // feat/tv-carousel-polish — override DB si cover fixée manuellement,
          // sinon URL dynamique mosaïque (génération on-demand par
          // GET /api/library-cover/:slug.jpg, cache 6h in-memory + 24h HTTP).
          cover_url: p.cover_url ?? `/api/library-cover/${p.slug}.jpg`,
        })),
      });
    } catch (err) {
      console.error('[GET /sessions/by-code/library-playlists] error:', err);
      res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Erreur catalogue' } });
    }
  },
);

// ── POST /by-code/:short_code/quitter (participant) ──────────────────────
// feat/joueur-peut-quitter — Thomas, 23/11 : « le téléphone d'un joueur doit
// avoir un bouton quitter ».
//
// Ce point d'entrée ne sert que DANS LA SALLE D'ATTENTE : le joueur qui part
// avant le départ est retiré de la liste (sinon son nom restait sur la TV et
// on l'attendait). Une fois la partie lancée, le téléphone se contente de se
// déconnecter : la place et le score restent, et le même pseudo les retrouve
// (cf. « reprendre ma place » dans /join).
// Un animateur n'est jamais retiré ainsi : la partie perdrait sa télécommande.
const quitterSchema = z.object({ token: z.string().min(1) });

router.post(
  '/by-code/:short_code/quitter',
  async (req: Request<{ short_code: string }>, res: Response): Promise<void> => {
    const parsed = quitterSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'token requis' } });
      return;
    }
    const { verifyParticipantToken } = await import('../lib/participantToken.js');
    let payload: { participant_id: string; session_id: string };
    try {
      payload = verifyParticipantToken(parsed.data.token);
    } catch {
      res.status(401).json({ error: { code: 'INVALID_TOKEN', message: 'Token invalide' } });
      return;
    }
    try {
      const session = await prisma.session.findUnique({
        where: { short_code: req.params.short_code.toUpperCase() },
        select: { id: true, status: true },
      });
      if (!session || session.id !== payload.session_id) {
        res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Session introuvable' } });
        return;
      }
      if (session.status !== 'WAITING') {
        res.status(409).json({
          error: { code: 'NOT_IN_LOBBY', message: 'Retrait possible uniquement avant le départ' },
        });
        return;
      }
      const cible = await prisma.participant.findUnique({
        where: { id: payload.participant_id },
        select: { id: true, is_kicked: true, is_master: true, session_id: true },
      });
      if (!cible || cible.is_kicked || cible.session_id !== session.id) {
        res
          .status(403)
          .json({ error: { code: 'PARTICIPANT_INVALID', message: 'Participant invalide' } });
        return;
      }
      if (cible.is_master) {
        res.status(409).json({
          error: { code: 'ANIMATEUR', message: 'Un animateur ne se retire pas de la partie' },
        });
        return;
      }
      const participant = await prisma.participant.update({
        where: { id: cible.id },
        data: { is_kicked: true },
      });
      console.info(`[quitter] ${participant.pseudo} (${participant.id}) quitte la salle d'attente`);
      // Même événement que l'exclusion : console, TV et autres téléphones
      // savent déjà retirer le joueur de leurs listes.
      broadcastToSession(session.id, 'participant:kicked', { participant });
      res.json({ ok: true });
    } catch (err: unknown) {
      console.error('[POST by-code/quitter] error:', err);
      res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Erreur au retrait' } });
    }
  },
);

// ── POST /by-code/:short_code/classement (participant) ───────────────────
// feat/classement-sur-le-telephone — Thomas, 25/11 : les joueurs doivent
// pouvoir voir sur leur téléphone le classement de la manche et le classement
// général (ceux de la terrasse ne voient pas la TV).
//
// - `general` : le même calcul que la TV et la console (par équipe en mode
//   équipes, avec le même départage).
// - `manche`  : les points marqués dans la manche en cours, sinon dans la
//   dernière manche terminée ; null quand la partie n'a pas de manches (quiz,
//   jeux de salon) ou qu'aucune n'a commencé.
const classementSchema = z.object({ token: z.string().min(1) });

router.post(
  '/by-code/:short_code/classement',
  async (req: Request<{ short_code: string }>, res: Response): Promise<void> => {
    const parsed = classementSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'token requis' } });
      return;
    }
    const { verifyParticipantToken } = await import('../lib/participantToken.js');
    let payload: { participant_id: string; session_id: string };
    try {
      payload = verifyParticipantToken(parsed.data.token);
    } catch {
      res.status(401).json({ error: { code: 'INVALID_TOKEN', message: 'Token invalide' } });
      return;
    }
    try {
      const session = await prisma.session.findUnique({
        where: { short_code: req.params.short_code.toUpperCase() },
        select: {
          id: true,
          mode: true,
          game_type: true,
          teams_config: true,
          participants: {
            where: { is_kicked: false },
            select: { id: true, pseudo: true, team_id: true },
          },
          rounds: {
            where: { status: { in: ['PLAYING', 'ENDED'] } },
            orderBy: { position: 'desc' },
            select: { id: true, position: true, status: true },
          },
        },
      });
      if (!session || session.id !== payload.session_id) {
        res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Session introuvable' } });
        return;
      }
      const moi = session.participants.find((p) => p.id === payload.participant_id);
      if (!moi) {
        res
          .status(403)
          .json({ error: { code: 'PARTICIPANT_INVALID', message: 'Participant invalide' } });
        return;
      }

      const general = await getCumulativeScores({
        sessionId: session.id,
        mode: session.mode as GameMode,
        teams: (session.teams_config as Team[] | null) ?? null,
        participants: session.participants,
      });

      // La manche affichée : celle qui se joue, sinon la dernière terminée.
      // Le quiz et les jeux de salon n'ont pas de manches à points.
      const mancheVisee =
        session.game_type === 'QUIZZ'
          ? null
          : (session.rounds.find((r) => r.status === 'PLAYING') ?? session.rounds[0] ?? null);
      let manche: {
        position: number;
        en_cours: boolean;
        classement: Array<{ id: string; label: string; points: number }>;
        /** Mode équipes : les joueurs, sous le classement des équipes. */
        joueurs?: Array<{ id: string; label: string; points: number; equipe: string | null }>;
      } | null = null;
      const equipes =
        session.mode === 'TEAMS' ? ((session.teams_config as Team[] | null) ?? []) : [];
      if (mancheVisee && equipes.length > 0) {
        // fix/podium-par-equipe — en équipes, la manche se lit par équipe,
        // comme le général : une ligne par équipe, toutes présentes.
        const [lignes, joueurs] = await Promise.all([
          classementMancheParEquipe(session.id, mancheVisee.id, equipes),
          classementMancheParJoueur(session.id, mancheVisee.id, session.participants, equipes),
        ]);
        manche = {
          position: mancheVisee.position,
          en_cours: mancheVisee.status === 'PLAYING',
          classement: lignes.map((l) => ({
            id: l.participant_id,
            label: l.pseudo,
            points: l.points,
          })),
          joueurs: joueurs.map((l) => ({
            id: l.participant_id,
            label: l.pseudo,
            points: l.points,
            equipe: l.equipe,
          })),
        };
      } else if (mancheVisee) {
        const parJoueur = await prisma.scoreEvent.groupBy({
          by: ['participant_id'],
          where: { session_id: session.id, session_round_id: mancheVisee.id },
          _sum: { points: true },
        });
        const points = new Map(parJoueur.map((l) => [l.participant_id, l._sum.points ?? 0]));
        manche = {
          position: mancheVisee.position,
          en_cours: mancheVisee.status === 'PLAYING',
          // Tous les joueurs présents, même à zéro : chacun doit se retrouver.
          classement: session.participants
            .map((p) => ({ id: p.id, label: p.pseudo, points: points.get(p.id) ?? 0 }))
            .sort((a, b) => b.points - a.points || a.label.localeCompare(b.label)),
        };
      }

      res.setHeader('Cache-Control', 'no-store, max-age=0');
      res.json({
        mode: session.mode,
        moi: { participant_id: moi.id, team_id: moi.team_id },
        general,
        manche,
      });
    } catch (err: unknown) {
      console.error('[POST by-code/classement] error:', err);
      res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Erreur classement' } });
    }
  },
);

// ── POST /by-code/:short_code/proposals (participant) ────────────────────
const proposeSchema = z.object({
  token: z.string().min(1),
  official_playlist_id: z.string().uuid(),
});

router.post(
  '/by-code/:short_code/proposals',
  async (req: Request<{ short_code: string }>, res: Response): Promise<void> => {
    const parsed = proposeSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: { code: 'VALIDATION_ERROR', message: 'token + official_playlist_id requis' },
      });
      return;
    }
    const { verifyParticipantToken } = await import('../lib/participantToken.js');
    let payload: { participant_id: string; session_id: string };
    try {
      payload = verifyParticipantToken(parsed.data.token);
    } catch {
      res.status(401).json({ error: { code: 'INVALID_TOKEN', message: 'Token invalide' } });
      return;
    }

    const session = await prisma.session.findUnique({
      where: { short_code: req.params.short_code.toUpperCase() },
      select: { id: true, status: true },
    });
    if (!session || session.id !== payload.session_id) {
      res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Session introuvable' } });
      return;
    }
    // Propositions uniquement en lobby (WAITING) — en PLAYING/ENDED ça
    // n'aurait pas de sens.
    if (session.status !== 'WAITING') {
      res.status(409).json({
        error: { code: 'NOT_IN_LOBBY', message: 'Propositions ouvertes uniquement en lobby' },
      });
      return;
    }

    const participant = await prisma.participant.findUnique({
      where: { id: payload.participant_id },
      select: { id: true, pseudo: true, is_kicked: true, session_id: true },
    });
    if (!participant || participant.is_kicked || participant.session_id !== session.id) {
      res
        .status(403)
        .json({ error: { code: 'PARTICIPANT_INVALID', message: 'Participant invalide' } });
      return;
    }

    const playlist = await prisma.officialPlaylist.findUnique({
      where: { id: parsed.data.official_playlist_id },
      select: { id: true, name_fr: true, name_en: true, visibility: true },
    });
    if (!playlist || playlist.visibility !== 'public') {
      res
        .status(404)
        .json({ error: { code: 'PLAYLIST_NOT_FOUND', message: 'Playlist introuvable' } });
      return;
    }

    try {
      const created = await prisma.playlistProposal.upsert({
        where: {
          session_id_participant_id_official_playlist_id: {
            session_id: session.id,
            participant_id: participant.id,
            official_playlist_id: playlist.id,
          },
        },
        update: {}, // déjà proposée par ce joueur → no-op idempotent
        create: {
          session_id: session.id,
          participant_id: participant.id,
          official_playlist_id: playlist.id,
          playlist_name: playlist.name_fr ?? playlist.name_en ?? 'Playlist',
        },
      });
      // Broadcast socket pour notifier le host (badge counter live).
      broadcastToSession(session.id, 'proposal:received', {
        proposal_id: created.id,
        official_playlist_id: playlist.id,
        playlist_name: created.playlist_name,
        participant_id: participant.id,
        participant_pseudo: participant.pseudo,
        created_at: created.created_at.toISOString(),
      });
      res.status(201).json({ proposal: created });
    } catch (err) {
      console.error('[POST /sessions/proposals] error:', err);
      res
        .status(500)
        .json({ error: { code: 'INTERNAL_ERROR', message: 'Erreur création proposition' } });
    }
  },
);

// ── GET /:id/proposals (host) ────────────────────────────────────────────
router.get(
  '/:id/proposals',
  requireAuth,
  requireWorkspace,
  async (req: Request<{ id: string }>, res: Response): Promise<void> => {
    const workspaceId = req.workspaceId!;
    const session = await prisma.session.findFirst({
      where: { id: req.params.id, establishment: { workspace_id: workspaceId } },
      select: { id: true },
    });
    if (!session) {
      res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Session introuvable' } });
      return;
    }
    // Agrégation : par official_playlist_id, count + participants pseudos.
    const proposals = await prisma.playlistProposal.findMany({
      where: { session_id: session.id },
      orderBy: { created_at: 'desc' },
      include: { participant: { select: { pseudo: true } } },
    });
    const byPlaylist = new Map<
      string,
      { official_playlist_id: string; playlist_name: string; count: number; participants: string[] }
    >();
    for (const p of proposals) {
      const entry = byPlaylist.get(p.official_playlist_id) ?? {
        official_playlist_id: p.official_playlist_id,
        playlist_name: p.playlist_name,
        count: 0,
        participants: [],
      };
      entry.count += 1;
      entry.participants.push(p.participant.pseudo);
      byPlaylist.set(p.official_playlist_id, entry);
    }
    const summary = Array.from(byPlaylist.values()).sort((a, b) => b.count - a.count);
    res.json({ total: proposals.length, summary });
  },
);

// ── PATCH /:id (host) ─────────────────────────────────────────────────────

const patchSchema = z.object({
  name: z.string().trim().min(1).max(120).nullable().optional(),
  mode: z.enum(['SOLO', 'TEAMS']).optional(),
  teams_config: z.array(teamSchema).nullable().optional(),
  language: z.enum(['fr', 'en']).optional(),
  question_set_id: z.string().uuid().nullable().optional(),
});

router.patch(
  '/:id',
  requireAuth,
  requireWorkspace,
  async (req: Request<{ id: string }>, res: Response): Promise<void> => {
    const workspaceId = req.workspaceId!;
    const parsed = patchSchema.safeParse(req.body);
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
    const own = await ensureOwnSession(req.params.id, workspaceId);
    if (!own) {
      res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Session introuvable' } });
      return;
    }
    if (own.status !== 'WAITING') {
      res.status(409).json({
        error: {
          code: 'INVALID_STATUS',
          message: 'Configuration impossible : session déjà démarrée',
        },
      });
      return;
    }
    try {
      const updateData: Prisma.SessionUpdateInput = {};
      if (parsed.data.name !== undefined) updateData.name = parsed.data.name;
      if (parsed.data.mode) {
        updateData.mode = parsed.data.mode as GameMode;
      }
      if (parsed.data.teams_config !== undefined) {
        updateData.teams_config = parsed.data.teams_config
          ? (parsed.data.teams_config as Prisma.InputJsonValue)
          : Prisma.JsonNull;
      }
      if (parsed.data.language) updateData.language = parsed.data.language;
      if (parsed.data.question_set_id !== undefined) {
        updateData.question_set_id = parsed.data.question_set_id;
      }
      const session = await prisma.session.update({
        where: { id: req.params.id },
        data: updateData,
      });
      broadcastToSession(session.id, 'session:state', { session });
      res.json({ session });
    } catch (err: unknown) {
      console.error('[PATCH /sessions/:id] error:', err);
      res
        .status(500)
        .json({ error: { code: 'INTERNAL_ERROR', message: 'Erreur mise à jour session' } });
    }
  },
);

// ── POST /:id/start (host) ────────────────────────────────────────────────

router.post(
  '/:id/start',
  requireAuth,
  requireWorkspace,
  async (req: Request<{ id: string }>, res: Response): Promise<void> => {
    const workspaceId = req.workspaceId!;
    const own = await ensureOwnSession(req.params.id, workspaceId);
    if (!own) {
      res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Session introuvable' } });
      return;
    }
    if (own.status !== 'WAITING') {
      res
        .status(409)
        .json({ error: { code: 'INVALID_STATUS', message: 'Session pas en WAITING' } });
      return;
    }
    // feat/playlist-search-and-host-improvements F2 — autoriser le démarrage
    // sans joueur connecté (mode démo / test / animateur seul). L'host peut
    // toujours choisir d'attendre via l'UI s'il préfère.
    // Ancienne valeur : MIN_PLAYERS_TO_START = 1.
    try {
      const session = await prisma.session.update({
        where: { id: req.params.id },
        data: { status: 'PLAYING' as SessionStatus, started_at: new Date() },
      });
      broadcastToSession(session.id, 'session:started', { session });
      res.json({ session });
    } catch (err: unknown) {
      console.error('[POST /sessions/:id/start] error:', err);
      res
        .status(500)
        .json({ error: { code: 'INTERNAL_ERROR', message: 'Erreur démarrage session' } });
    }
  },
);

// ── POST /:id/end (host) — termine toute la session ───────────────────────

// ── feat/synced-lyrics — overlay paroles (console animateur) ──────────────
// Affichage MANUEL uniquement. Les gardes (morceau révélé + paroles vérifiées)
// vivent dans lib/lyrics/lyricsActions.ts, partagées avec la route master.

router.post(
  '/:id/lyrics-overlay',
  requireAuth,
  requireWorkspace,
  async (req: Request<{ id: string }>, res: Response): Promise<void> => {
    const parsed = z.object({ on: z.boolean() }).safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: { code: 'INVALID_BODY', message: parsed.error.message } });
      return;
    }
    const session = await prisma.session.findFirst({
      where: { id: req.params.id, establishment: { workspace_id: req.workspaceId! } },
      select: { id: true },
    });
    if (!session) {
      res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Session introuvable' } });
      return;
    }
    const result = await toggleLyricsOverlay(session.id, parsed.data.on);
    if (!result.ok) {
      res
        .status(lyricsErrorStatus(result.error!))
        .json({ error: { code: result.error, message: 'Paroles indisponibles pour ce morceau' } });
      return;
    }
    res.json({ ok: true, on: parsed.data.on });
  },
);

router.post(
  '/:id/lyrics-reject',
  requireAuth,
  requireWorkspace,
  async (req: Request<{ id: string }>, res: Response): Promise<void> => {
    const session = await prisma.session.findFirst({
      where: { id: req.params.id, establishment: { workspace_id: req.workspaceId! } },
      select: { id: true },
    });
    if (!session) {
      res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Session introuvable' } });
      return;
    }
    const result = await rejectCurrentLyrics(session.id);
    if (!result.ok) {
      res
        .status(lyricsErrorStatus(result.error!))
        .json({ error: { code: result.error, message: 'Aucun morceau courant' } });
      return;
    }
    res.json({ ok: true });
  },
);

router.post(
  '/:id/end',
  requireAuth,
  requireWorkspace,
  async (req: Request<{ id: string }>, res: Response): Promise<void> => {
    const workspaceId = req.workspaceId!;
    const own = await ensureOwnSession(req.params.id, workspaceId);
    if (!own) {
      res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Session introuvable' } });
      return;
    }
    if (own.status === 'ENDED') {
      res.status(409).json({ error: { code: 'INVALID_STATUS', message: 'Session déjà terminée' } });
      return;
    }
    try {
      // Termine d'abord le round courant éventuel
      // fix/manche-fantome-en-memoire — L'ÉTAT MÉMOIRE EST PURGÉ AUSSI.
      // Terminer ne fermait la manche qu'en base : son état (buzz, bonnes
      // réponses) restait en mémoire du serveur pour toujours, et un minuteur
      // de fin de phase pouvait encore diffuser sur une soirée close.
      const manchesEnCours = await prisma.sessionRound.findMany({
        where: { session_id: req.params.id, status: 'PLAYING' },
        select: { id: true },
      });
      for (const m of manchesEnCours) {
        clearActiveTrack(m.id);
        cancelPhase2Timer(m.id);
      }
      clearAutoReveal(req.params.id);
      clearActiveQuestion(req.params.id);
      await prisma.sessionRound.updateMany({
        where: { session_id: req.params.id, status: 'PLAYING' },
        data: { status: 'ENDED', ended_at: new Date() },
      });
      const session = await prisma.session.update({
        where: { id: req.params.id },
        data: {
          status: 'ENDED',
          ended_at: new Date(),
          // Bug 1 — Reset is_paused à la fin de session pour que les clients
          // sortent de l'état "pause" et affichent le podium proprement.
          is_paused: false,
        },
      });

      // Scores cumulés finaux pour le podium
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
      // feat/synced-lyrics — fin de session : on éteint l'overlay paroles.
      clearLyricsOverlay(session.id);
      broadcastToSession(session.id, 'lyrics:overlay', { on: false });
      broadcastToSession(session.id, 'session:ended', { session, cumulative });
      res.json({ session, cumulative });
    } catch (err: unknown) {
      console.error('[POST /sessions/:id/end] error:', err);
      res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Erreur fin session' } });
    }
  },
);

// ── POST /:id/abandon (host) — abandon silencieux de la session ───────────
// Utilisé quand l'admin clique "Retour au tableau de bord" sans avoir cliqué
// "Terminer le blind test". Marque la session ENDED en DB sans broadcast
// public (joueurs/écran TV repassent en IDLE au prochain poll screen-state).
// Pas de cumulative final, pas de notification.

// ── POST /:id/hide-podium ────────────────────────────────────────────────────
// feat/classement-final-persistant — l'animateur ferme le podium final depuis
// la console. Jusque-là, la TV et la console gardent le classement affiché.
router.post(
  '/:id/hide-podium',
  requireAuth,
  requireWorkspace,
  async (req: Request<{ id: string }>, res: Response): Promise<void> => {
    const own = await ensureOwnSession(req.params.id, req.workspaceId!);
    if (!own) {
      res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Session introuvable' } });
      return;
    }
    try {
      await prisma.session.updateMany({
        where: { id: own.id, podium_hidden_at: null },
        data: { podium_hidden_at: new Date() },
      });
      broadcastToSession(own.id, 'session:podium_hidden', { session_id: own.id });
      res.json({ ok: true });
    } catch (err: unknown) {
      console.error('[POST /sessions/:id/hide-podium] error:', err);
      res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Erreur' } });
    }
  },
);

// feat/pilote-automatique — LA CONSOLE ENCHAÎNE SEULE.
//
// Contrairement à /voice-mode juste en dessous, cet interrupteur se bascule
// EN COURS DE PARTIE, et c'est tout l'intérêt : l'animateur part servir au bar,
// allume le pilote, revient dix minutes plus tard et le coupe. Il n'y a donc
// pas de garde `status: 'WAITING'` ici — ce serait exactement l'inverse du
// besoin.
//
// L'état est diffusé pour que la TV et le téléphone master affichent que la
// partie tourne toute seule : sans ça, personne dans la salle ne comprend
// pourquoi les morceaux s'enchaînent sans que personne ne touche l'iPad.
router.post(
  '/:id/pilote-auto',
  requireAuth,
  requireWorkspace,
  async (req: Request<{ id: string }>, res: Response): Promise<void> => {
    const parsed = z.object({ pilote_auto: z.boolean() }).safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'pilote_auto requis' } });
      return;
    }
    const own = await ensureOwnSession(req.params.id, req.workspaceId!);
    if (!own) {
      res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Session introuvable' } });
      return;
    }
    try {
      await prisma.session.update({
        where: { id: own.id },
        data: { pilote_auto: parsed.data.pilote_auto },
      });
      broadcastToSession(own.id, 'session:pilote_auto', {
        session_id: own.id,
        pilote_auto: parsed.data.pilote_auto,
      });
      res.json({ ok: true, pilote_auto: parsed.data.pilote_auto });
    } catch (err: unknown) {
      console.error('[POST /sessions/:id/pilote-auto] error:', err);
      res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Erreur' } });
    }
  },
);

// feat/option-vocal — L ANIMATEUR CHANGE D AVIS AVANT DE LANCER.
// La reconnaissance vocale se decide a la creation de la partie, mais la
// salle se juge sur place : trop bruyante, un micro qui refuse, un groupe
// qui prefere ecrire. Tant que la partie n a pas demarre, l interrupteur
// reste accessible depuis la console.
router.post(
  '/:id/voice-mode',
  requireAuth,
  requireWorkspace,
  async (req: Request<{ id: string }>, res: Response): Promise<void> => {
    const parsed = z.object({ voice_enabled: z.boolean() }).safeParse(req.body);
    if (!parsed.success) {
      res
        .status(400)
        .json({ error: { code: 'VALIDATION_ERROR', message: 'voice_enabled requis' } });
      return;
    }
    const own = await ensureOwnSession(req.params.id, req.workspaceId!);
    if (!own) {
      res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Session introuvable' } });
      return;
    }
    try {
      // Une partie deja lancee ne change pas de mode en cours de route : les
      // joueurs ont commence a repondre, certains avec le micro ouvert.
      const maj = await prisma.session.updateMany({
        where: { id: own.id, status: 'WAITING' },
        data: { voice_enabled: parsed.data.voice_enabled },
      });
      if (maj.count === 0) {
        res.status(409).json({
          error: {
            code: 'SESSION_DEJA_LANCEE',
            message: 'La partie a déjà démarré — le mode de réponse ne change plus.',
          },
        });
        return;
      }
      broadcastToSession(own.id, 'session:voice_mode', {
        session_id: own.id,
        voice_enabled: parsed.data.voice_enabled,
      });
      res.json({ ok: true, voice_enabled: parsed.data.voice_enabled });
    } catch (err: unknown) {
      console.error('[POST /sessions/:id/voice-mode] error:', err);
      res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Erreur' } });
    }
  },
);

router.post(
  '/:id/abandon',
  requireAuth,
  requireWorkspace,
  async (req: Request<{ id: string }>, res: Response): Promise<void> => {
    const workspaceId = req.workspaceId!;
    const own = await ensureOwnSession(req.params.id, workspaceId);
    if (!own) {
      res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Session introuvable' } });
      return;
    }
    if (own.status === 'ENDED') {
      res.json({ ok: true, alreadyEnded: true });
      return;
    }
    try {
      console.info(`[Cleanup] Abandoning session ${own.id} (admin returned to dashboard)`);
      // fix/manche-fantome-en-memoire — L'ÉTAT MÉMOIRE EST PURGÉ AUSSI.
      // Terminer ne fermait la manche qu'en base : son état (buzz, bonnes
      // réponses) restait en mémoire du serveur pour toujours, et un minuteur
      // de fin de phase pouvait encore diffuser sur une soirée close.
      const manchesEnCours = await prisma.sessionRound.findMany({
        where: { session_id: req.params.id, status: 'PLAYING' },
        select: { id: true },
      });
      for (const m of manchesEnCours) {
        clearActiveTrack(m.id);
        cancelPhase2Timer(m.id);
      }
      clearAutoReveal(req.params.id);
      clearActiveQuestion(req.params.id);
      await prisma.sessionRound.updateMany({
        where: { session_id: req.params.id, status: 'PLAYING' },
        data: { status: 'ENDED', ended_at: new Date() },
      });
      await prisma.session.update({
        where: { id: req.params.id },
        data: {
          status: 'ENDED',
          ended_at: new Date(),
          // feat/parc-comptes-apple — la partie finie REND SON COMPTE au parc :
          // une autre salle peut démarrer dans la foulée.
          apple_music_account_id: null,
          is_paused: false,
        },
      });
      // feat/synced-lyrics — abandon : idem, plus de paroles à l'écran.
      clearLyricsOverlay(req.params.id);
      broadcastToSession(req.params.id, 'lyrics:overlay', { on: false });
      // Pas de broadcast 'session:ended' — abandon silencieux. L'écran TV
      // détectera le passage à IDLE via polling /screen-state.
      res.json({ ok: true });
    } catch (err: unknown) {
      console.error('[POST /sessions/:id/abandon] error:', err);
      res
        .status(500)
        .json({ error: { code: 'INTERNAL_ERROR', message: 'Erreur abandon session' } });
    }
  },
);

// ── ROUNDS ────────────────────────────────────────────────────────────────

const createRoundSchema = z.object({
  playlist_id: z.string().uuid(),
  /**
   * feat/vocal-par-manche — mode de réponse pour CETTE manche uniquement.
   * Absent ou null : la manche suit le réglage de la partie, qui reste le
   * défaut de toutes les playlists. Une valeur ici est un choix volontaire
   * fait au lancement de cette playlist et ne vaut que pour elle.
   */
  voice_enabled: z.boolean().nullish(),
});

router.post(
  '/:id/rounds',
  requireAuth,
  requireWorkspace,
  async (req: Request<{ id: string }>, res: Response): Promise<void> => {
    const workspaceId = req.workspaceId!;
    const parsed = createRoundSchema.safeParse(req.body);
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
    const own = await ensureOwnSession(req.params.id, workspaceId);
    if (!own) {
      res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Session introuvable' } });
      return;
    }
    if (own.status === 'ENDED') {
      res.status(409).json({ error: { code: 'INVALID_STATUS', message: 'Session terminée' } });
      return;
    }
    // Vérif tenant playlist
    const playlist = await prisma.playlist.findFirst({
      where: { id: parsed.data.playlist_id, establishment: { workspace_id: workspaceId } },
      include: { _count: { select: { playlist_tracks: true } } },
    });
    if (!playlist) {
      res
        .status(404)
        .json({ error: { code: 'PLAYLIST_NOT_FOUND', message: 'Playlist introuvable' } });
      return;
    }
    if (playlist._count.playlist_tracks === 0) {
      res.status(400).json({ error: { code: 'EMPTY_PLAYLIST', message: 'Playlist vide' } });
      return;
    }
    try {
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
      const selected = pick.selectedTrackIds;

      console.info(
        `[POST /rounds] session=${req.params.id} playlist=${parsed.data.playlist_id} | pool=${pick.poolSize} played=${pick.playedSize} eligible=${pick.eligibleSize} session_size=${sessionSize} → selected=${selected.length}`,
      );

      const lastRound = await prisma.sessionRound.findFirst({
        where: { session_id: req.params.id },
        orderBy: { position: 'desc' },
        select: { position: true },
      });
      const round = await prisma.sessionRound.create({
        data: {
          session_id: req.params.id,
          playlist_id: parsed.data.playlist_id,
          position: (lastRound?.position ?? 0) + 1,
          status: 'PENDING',
          selected_track_ids: selected,
          voice_enabled: parsed.data.voice_enabled ?? null,
        },
        include: {
          playlist: {
            select: {
              id: true,
              name: true,
              level: true,
              _count: { select: { playlist_tracks: true } },
            },
          },
        },
      });
      const enriched = {
        ...round,
        playlist: {
          id: round.playlist.id,
          name: round.playlist.name,
          level: round.playlist.level,
          tracks_count: getEffectiveRoundTrackCount(round),
          // Côté UI on affiche aussi la taille effective du round (selected).
          selected_tracks_count: selected.length,
        },
      };
      broadcastToSession(req.params.id, 'round:created', { round: enriched });
      res.status(201).json({ round: enriched });
    } catch (err: unknown) {
      console.error('[POST /sessions/:id/rounds] error:', err);
      res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Erreur création round' } });
    }
  },
);

router.post(
  '/:id/rounds/:roundId/start',
  requireAuth,
  requireWorkspace,
  async (req: Request<{ id: string; roundId: string }>, res: Response): Promise<void> => {
    const workspaceId = req.workspaceId!;
    const own = await ensureOwnSession(req.params.id, workspaceId);
    if (!own) {
      res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Session introuvable' } });
      return;
    }
    if (own.status !== 'PLAYING') {
      res
        .status(409)
        .json({ error: { code: 'INVALID_STATUS', message: 'Démarre la session avant un round' } });
      return;
    }
    try {
      // Termine les autres rounds PLAYING (au cas où)
      await prisma.sessionRound.updateMany({
        where: { session_id: req.params.id, status: 'PLAYING', NOT: { id: req.params.roundId } },
        data: { status: 'ENDED', ended_at: new Date() },
      });
      const round = await prisma.sessionRound.update({
        where: { id: req.params.roundId, session_id: req.params.id },
        data: { status: 'PLAYING' as RoundStatus, started_at: new Date() },
        include: {
          playlist: {
            select: {
              id: true,
              name: true,
              level: true,
              _count: { select: { playlist_tracks: true } },
            },
          },
        },
      });
      const enriched = {
        ...round,
        playlist: {
          id: round.playlist.id,
          name: round.playlist.name,
          level: round.playlist.level,
          tracks_count: getEffectiveRoundTrackCount(round),
        },
      };
      broadcastToSession(req.params.id, 'round:started', { round: enriched });
      res.json({ round: enriched });
    } catch (err: unknown) {
      console.error('[POST /sessions/:id/rounds/:roundId/start] error:', err);
      res
        .status(500)
        .json({ error: { code: 'INTERNAL_ERROR', message: 'Erreur démarrage round' } });
    }
  },
);

router.post(
  '/:id/rounds/:roundId/end',
  requireAuth,
  requireWorkspace,
  async (req: Request<{ id: string; roundId: string }>, res: Response): Promise<void> => {
    const workspaceId = req.workspaceId!;
    const own = await ensureOwnSession(req.params.id, workspaceId);
    if (!own) {
      res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Session introuvable' } });
      return;
    }
    try {
      const round = await prisma.sessionRound.update({
        where: { id: req.params.roundId, session_id: req.params.id },
        data: { status: 'ENDED' as RoundStatus, ended_at: new Date() },
        include: {
          playlist: {
            select: {
              id: true,
              name: true,
              level: true,
              _count: { select: { playlist_tracks: true } },
            },
          },
        },
      });
      const enriched = {
        ...round,
        playlist: {
          id: round.playlist.id,
          name: round.playlist.name,
          level: round.playlist.level,
          tracks_count: getEffectiveRoundTrackCount(round),
        },
      };
      broadcastToSession(req.params.id, 'round:ended', { round: enriched });
      res.json({ round: enriched });
    } catch (err: unknown) {
      console.error('[POST /sessions/:id/rounds/:roundId/end] error:', err);
      res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Erreur fin round' } });
    }
  },
);

// ── JOIN (joueur, sans auth) ──────────────────────────────────────────────

const joinSchema = z.object({
  pseudo: z.string().trim().min(1).max(40),
  team_id: z.string().uuid().nullable().optional(),
  fingerprint: z.string().max(64).optional(),
});

router.post(
  '/by-code/:short_code/join',
  async (req: Request<{ short_code: string }>, res: Response): Promise<void> => {
    const code = req.params.short_code.toUpperCase();
    const parsed = joinSchema.safeParse(req.body);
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
    try {
      const session = await prisma.session.findUnique({
        where: { short_code: code },
        select: {
          id: true,
          status: true,
          mode: true,
          teams_config: true,
        },
      });
      if (!session) {
        res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Session introuvable' } });
        return;
      }
      // On accepte les joueurs en WAITING ET en PLAYING (latecomers OK).
      // Refuser uniquement quand session terminée.
      if (session.status === 'ENDED') {
        res
          .status(409)
          .json({ error: { code: 'NOT_ACCEPTING_PLAYERS', message: 'Session terminée' } });
        return;
      }
      // Pas de cap sur le nombre de joueurs par session : le champ
      // Session.max_participants reste informatif (exposé dans screenState)
      // mais n'est plus appliqué au join — les sessions acceptent un nombre
      // illimité de participants.

      let teamId: string | null = null;
      if (session.mode === 'TEAMS') {
        const teams = (session.teams_config as Array<{ id: string }> | null) ?? [];
        if (!parsed.data.team_id || !teams.some((t) => t.id === parsed.data.team_id)) {
          res.status(400).json({
            error: {
              code: 'INVALID_TEAM',
              message: 'team_id requis et valide pour le mode TEAMS',
            },
          });
          return;
        }
        teamId = parsed.data.team_id;
      }

      // feat/reprendre-ma-place — LE MEME PSEUDO REPREND SA PLACE, PAS UNE
      // NOUVELLE.
      //
      // Soiree du 11/09 : un joueur a perdu sa session (telephone en veille,
      // onglet ferme). En revenant il retapait son pseudo — et le serveur
      // creait un SECOND participant : score a zero, et son nom en double sur
      // la TV. Desormais, si ce pseudo existe deja dans la soiree, on lui rend
      // sa place avec son score.
      //
      // Condition, choisie par Thomas : SEULEMENT si l autre appareil est
      // deconnecte. Tant que le telephone d origine est en ligne, la place lui
      // appartient — sinon il suffirait de taper le pseudo d un joueur pour
      // jouer a sa place (et le sortir de la partie).
      const memeNom = await prisma.participant.findFirst({
        where: {
          session_id: session.id,
          pseudo: { equals: parsed.data.pseudo, mode: 'insensitive' },
          is_kicked: false,
        },
        orderBy: { joined_at: 'asc' },
      });
      if (memeNom) {
        if (await participantEstConnecte(memeNom.id)) {
          res.status(409).json({
            error: {
              code: 'PSEUDO_DEJA_EN_LIGNE',
              message: 'Ce pseudo est deja utilise par un appareil connecte',
            },
          });
          return;
        }
        const repris = await prisma.participant.update({
          where: { id: memeNom.id },
          data: {
            // L equipe peut avoir change entre-temps (le joueur en choisit une
            // au moment de revenir) ; le score, lui, ne bouge pas.
            ...(session.mode === 'TEAMS' && teamId ? { team_id: teamId } : {}),
            fingerprint: parsed.data.fingerprint ?? memeNom.fingerprint,
          },
        });
        const jeton = signParticipantToken({ participantId: repris.id, sessionId: session.id });
        console.info(`[join] reprise de place : ${repris.pseudo} (${repris.id})`);
        broadcastToSession(session.id, 'participant:joined', { participant: repris });
        res.status(200).json({ participant: repris, token: jeton, reprise: true });
        return;
      }

      const participant = await prisma.participant.create({
        data: {
          session_id: session.id,
          pseudo: parsed.data.pseudo,
          team_id: teamId,
          fingerprint: parsed.data.fingerprint ?? null,
        },
      });

      const token = signParticipantToken({ participantId: participant.id, sessionId: session.id });
      broadcastToSession(session.id, 'participant:joined', { participant });
      res.status(201).json({ participant, token });
    } catch (err: unknown) {
      console.error('[POST /sessions/by-code/join] error:', err);
      res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Erreur join session' } });
    }
  },
);

// ── PARTICIPANTS (host) ───────────────────────────────────────────────────

// feat/equipes-en-cours-de-partie (Thomas, 03/12) — changer un joueur
// d'équipe, avant ou pendant la partie, avec ou sans ses points. La règle des
// points est dans lib/equipes.ts.
const movePartSchema = z.object({
  team_id: z.string().uuid().nullable(),
  avec_points: z.boolean().optional(),
});

function repondreErreurEquipe(res: Response, err: unknown, contexte: string): void {
  if (err instanceof EquipeErreur) {
    res.status(err.status).json({ error: { code: err.code, message: err.message } });
    return;
  }
  console.error(`[${contexte}] error:`, err);
  res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Erreur équipes' } });
}

router.patch(
  '/:id/participants/:pid',
  requireAuth,
  requireWorkspace,
  async (req: Request<{ id: string; pid: string }>, res: Response): Promise<void> => {
    const workspaceId = req.workspaceId!;
    const parsed = movePartSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Body invalide' } });
      return;
    }
    const own = await ensureOwnSession(req.params.id, workspaceId);
    if (!own) {
      res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Session introuvable' } });
      return;
    }
    try {
      const { participant, bilan } = await changerEquipe({
        sessionId: own.id,
        participantId: req.params.pid,
        equipeId: parsed.data.team_id,
        avecPoints: parsed.data.avec_points === true,
      });
      broadcastToSession(own.id, 'participant:moved_team', { participant });
      if (bilan) broadcastToSession(own.id, 'scores:invalidated', {});
      res.json({ participant, bilan });
    } catch (err: unknown) {
      repondreErreurEquipe(res, err, 'PATCH /sessions/:id/participants/:pid');
    }
  },
);

// ── Ajouter une équipe, avant ou pendant la partie (host) ─────────────────
const ajoutEquipeSchema = z.object({ name: z.string().trim().min(1).max(40) });

router.post(
  '/:id/teams',
  requireAuth,
  requireWorkspace,
  async (req: Request<{ id: string }>, res: Response): Promise<void> => {
    const parsed = ajoutEquipeSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: { code: 'NOM_INVALIDE', message: 'Le nom de l’équipe fait de 1 à 40 caractères' },
      });
      return;
    }
    const own = await ensureOwnSession(req.params.id, req.workspaceId!);
    if (!own) {
      res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Session introuvable' } });
      return;
    }
    try {
      const { equipe, equipes } = await ajouterEquipe(own.id, parsed.data.name);
      broadcastToSession(own.id, 'session:teams', { teams_config: equipes });
      // Les écrans joueurs relisent leur état sur ce signal : la nouvelle équipe
      // apparaît au classement, à zéro.
      broadcastToSession(own.id, 'scores:invalidated', {});
      res.json({ team: equipe, teams_config: equipes });
    } catch (err: unknown) {
      repondreErreurEquipe(res, err, 'POST /sessions/:id/teams');
    }
  },
);

// ── Points de chaque joueur dans chaque équipe (host) ─────────────────────
router.get(
  '/:id/points-joueurs',
  requireAuth,
  requireWorkspace,
  async (req: Request<{ id: string }>, res: Response): Promise<void> => {
    const own = await ensureOwnSession(req.params.id, req.workspaceId!);
    if (!own) {
      res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Session introuvable' } });
      return;
    }
    try {
      res.json({ points: await pointsParJoueur(own.id) });
    } catch (err: unknown) {
      repondreErreurEquipe(res, err, 'GET /sessions/:id/points-joueurs');
    }
  },
);

// ── POST /:id/participants/:pid/master (host) ────────────────────────────
// Désigne un participant comme master (animateur du tel) en mode B.
// Désigne via toggle : si déjà master → le révoque, sinon → le promeut et
// révoque tous les autres masters de la session (un seul master à la fois).
// Mode A : utile aussi pour donner accès au menu master à un participant
// précis, même si le pilotage principal reste sur l'iPad.
router.post(
  '/:id/participants/:pid/master',
  requireAuth,
  requireWorkspace,
  async (req: Request<{ id: string; pid: string }>, res: Response): Promise<void> => {
    const workspaceId = req.workspaceId!;
    const own = await ensureOwnSession(req.params.id, workspaceId);
    if (!own) {
      res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Session introuvable' } });
      return;
    }
    try {
      const target = await prisma.participant.findFirst({
        where: { id: req.params.pid, session_id: req.params.id, is_kicked: false },
      });
      if (!target) {
        res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Participant introuvable' } });
        return;
      }
      const willBeMaster = !target.is_master;
      // Atomic : démasterise tous les autres puis (dé)masterise la cible.
      // feat/multi-animator-roles — on garde `role` synchronisé avec is_master
      // (invariant is_master === isAnimatorRole(role)). Ce bouton "console"
      // reste single-master ; l'attribution multi-animateurs passe par /role.
      const [, updatedTarget] = await prisma.$transaction([
        prisma.participant.updateMany({
          where: { session_id: req.params.id, is_master: true, NOT: { id: req.params.pid } },
          data: { is_master: false, role: 'PLAYER' },
        }),
        prisma.participant.update({
          where: { id: req.params.pid },
          // Profil animateur par défaut = ANIMATOR_PLAYING (comportement
          // historique du master : il pilote ET peut jouer).
          data: { is_master: willBeMaster, role: willBeMaster ? 'ANIMATOR_PLAYING' : 'PLAYER' },
        }),
      ]);
      broadcastToSession(own.id, 'participant:master_changed', {
        participant: updatedTarget,
        // Aide les clients à savoir si quelqu'un d'autre vient d'être démasterisé
        // (un seul master à la fois, donc on les démasterise tous puis on remet).
        is_master: willBeMaster,
      });
      res.json({ participant: updatedTarget });
    } catch (err: unknown) {
      console.error('[POST /sessions/:id/participants/:pid/master] error:', err);
      res
        .status(500)
        .json({ error: { code: 'INTERNAL_ERROR', message: 'Erreur désignation master' } });
    }
  },
);

// ── POST /:id/participants/:pid/role (host) ──────────────────────────────
// feat/multi-animator-roles — attribue un rôle EXPLICITE à un participant.
// Contrairement à /master (single-master, toggle), cette route est
// MULTI-ANIMATEURS (n'affecte pas les autres) et RÉVOCABLE (role=PLAYER).
//   - PLAYER            : joueur simple
//   - ANIMATOR_FULL     : pilote + voit les réponses en avance (canal privilégié)
//   - ANIMATOR_PLAYING  : pilote MAIS ne voit pas les réponses avant reveal (joue)
// is_master reste synchronisé (true dès qu'un rôle animateur) pour l'ancien code.
const roleSchema = z.object({
  role: z.enum(['PLAYER', 'ANIMATOR_FULL', 'ANIMATOR_PLAYING']),
});
router.post(
  '/:id/participants/:pid/role',
  requireAuth,
  requireWorkspace,
  async (req: Request<{ id: string; pid: string }>, res: Response): Promise<void> => {
    const workspaceId = req.workspaceId!;
    const parsed = roleSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'role invalide (PLAYER|ANIMATOR_FULL|ANIMATOR_PLAYING)',
        },
      });
      return;
    }
    const own = await ensureOwnSession(req.params.id, workspaceId);
    if (!own) {
      res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Session introuvable' } });
      return;
    }
    const role = parsed.data.role as ParticipantRole;
    try {
      const target = await prisma.participant.findFirst({
        where: { id: req.params.pid, session_id: req.params.id, is_kicked: false },
      });
      if (!target) {
        res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Participant introuvable' } });
        return;
      }
      const updated = await prisma.participant.update({
        where: { id: req.params.pid },
        // Invariant : is_master = isAnimatorRole(role).
        data: { role, is_master: isAnimatorRole(role) },
      });
      // Diffuse à toute la session : les clients rafraîchissent le sélecteur de
      // rôle + le concerné (re)synchronise son canal réponses via answers:subscribe.
      broadcastToSession(own.id, 'participant:role_changed', {
        participant: updated,
        participant_id: updated.id,
        role: updated.role,
      });
      res.json({ participant: updated });
    } catch (err: unknown) {
      console.error('[POST /sessions/:id/participants/:pid/role] error:', err);
      res
        .status(500)
        .json({ error: { code: 'INTERNAL_ERROR', message: 'Erreur attribution de rôle' } });
    }
  },
);

// feat/manette-console-master — le self-claim télécommande a été RETIRÉ.
// L'animateur (master) est désormais désigné exclusivement DEPUIS LA CONSOLE
// via POST /:id/participants/:pid/master (host, plus haut). Un joueur ne peut
// plus se donner la manette depuis son tel.

router.delete(
  '/:id/participants/:pid',
  requireAuth,
  requireWorkspace,
  async (req: Request<{ id: string; pid: string }>, res: Response): Promise<void> => {
    const workspaceId = req.workspaceId!;
    const own = await ensureOwnSession(req.params.id, workspaceId);
    if (!own) {
      res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Session introuvable' } });
      return;
    }
    try {
      const participant = await prisma.participant.update({
        where: { id: req.params.pid, session_id: req.params.id },
        data: { is_kicked: true },
      });
      broadcastToSession(own.id, 'participant:kicked', { participant });
      res.json({ ok: true });
    } catch (err: unknown) {
      console.error('[DELETE /sessions/:id/participants/:pid] error:', err);
      res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Erreur kick' } });
    }
  },
);

// ── PATCH /:id/players/:pid/score (host adjust points) ────────────────────
// Feature 3 — édition manuelle des points par l'animateur (mode A iPad).
// Mirror du /master/adjust-points (mode B) avec auth Supabase + workspace.

const adjustPointsBody = z.object({
  delta: z.number().int().min(-1000).max(1000),
  reason: z.string().trim().max(200).optional(),
});

router.patch(
  '/:id/players/:pid/score',
  requireAuth,
  requireWorkspace,
  async (req: Request<{ id: string; pid: string }>, res: Response): Promise<void> => {
    const workspaceId = req.workspaceId!;
    const parsed = adjustPointsBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: { code: 'VALIDATION_ERROR', message: 'delta requis (entier -1000..1000)' },
      });
      return;
    }
    // Vérifie que la session appartient au workspace
    const session = await prisma.session.findFirst({
      where: { id: req.params.id, establishment: { workspace_id: workspaceId } },
      select: { id: true },
    });
    if (!session) {
      res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Session introuvable' } });
      return;
    }
    const target = await prisma.participant.findUnique({
      where: { id: req.params.pid },
      select: { id: true, session_id: true, team_id: true, is_kicked: true },
    });
    if (!target || target.is_kicked || target.session_id !== session.id) {
      res
        .status(404)
        .json({ error: { code: 'TARGET_INVALID', message: 'Participant cible invalide' } });
      return;
    }
    const round = await prisma.sessionRound.findFirst({
      where: { session_id: session.id },
      orderBy: { position: 'desc' },
      select: { id: true },
    });
    const active = round ? getActiveTrack(round.id) : null;
    try {
      await prisma.scoreEvent.create({
        data: {
          session_id: session.id,
          session_round_id: round?.id ?? null,
          participant_id: target.id,
          team_id: target.team_id,
          round_index: active?.track_index ?? -1,
          type: ScoreEventType.MANUAL_ADJUSTMENT,
          points: parsed.data.delta,
          match_artist: false,
          match_title: false,
          is_public: false,
          reason: parsed.data.reason ?? `host:${req.userEmail ?? req.userId}`,
        } as Prisma.ScoreEventUncheckedCreateInput,
      });
      broadcastToSession(session.id, 'scores:invalidated', {});
      res.json({ ok: true });
    } catch (err: unknown) {
      console.error('[PATCH /sessions/:id/players/:pid/score] error:', err);
      res
        .status(500)
        .json({ error: { code: 'INTERNAL_ERROR', message: 'Erreur ajustement points' } });
    }
  },
);

// ── POST /:id/reset-played-tracks — admin only ───────────────────────────
//
// feat/session-no-duplicate-tracks — réinitialise l'historique des tracks
// déjà joués pour cette session. Utile si l'animateur veut "tout rejouer"
// après plusieurs manches sans relancer une nouvelle session.
//
// Auth : workspace owner / member uniquement (gating via requireWorkspace).
// Effet : DELETE FROM session_played_tracks WHERE session_id = :id.
// Réponse : { deleted: number }.

router.post(
  '/:id/reset-played-tracks',
  requireAuth,
  requireWorkspace,
  async (req: Request<{ id: string }>, res: Response): Promise<void> => {
    const workspaceId = req.workspaceId!;
    const session = await prisma.session.findFirst({
      where: { id: req.params.id, establishment: { workspace_id: workspaceId } },
      select: { id: true },
    });
    if (!session) {
      res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Session introuvable' } });
      return;
    }
    try {
      const result = await prisma.sessionPlayedTrack.deleteMany({
        where: { session_id: session.id },
      });
      console.info(
        `[POST /sessions/:id/reset-played-tracks] session=${session.id} deleted=${result.count}`,
      );
      res.json({ ok: true, deleted: result.count });
    } catch (err: unknown) {
      console.error('[POST /sessions/:id/reset-played-tracks] error:', err);
      res
        .status(500)
        .json({ error: { code: 'INTERNAL_ERROR', message: 'Erreur réinitialisation historique' } });
    }
  },
);

export default router;
