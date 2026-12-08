/**
 * Routes /api/sessions/:id/quizz/* — boucle de jeu Tutti Quizz V0.
 *
 *   Host (Supabase auth) :
 *     POST /play-question     : démarre la question à `question_index`
 *     POST /next-question     : avance à la suivante (auto-end si fini)
 *     POST /reveal-question   : passe immédiatement en phase 'revealed'
 *
 *   Joueur (token JWT participant) :
 *     POST /submit-answer     : soumet une réponse (1 par joueur par question)
 *
 * V0 : pas de SessionRound pour QUIZZ — on travaille directement sur
 * Session.question_set_id. Pour V1.1, on pourra utiliser SessionRound pour
 * enchaîner plusieurs packs de questions dans la même session.
 *
 * Helpers métier (revealCurrentQuestion, scheduleAutoReveal, etc.) factorisés
 * dans lib/gameplayQuizzCore.ts pour partage avec les routes master.
 */

import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { requireAuth } from '../middleware/auth.js';
import { requireWorkspace } from '../middleware/tenant.js';
import { verifyParticipantToken } from '../lib/participantToken.js';
import { broadcastToSession } from '../socket/index.js';
import { etatPourReprise, getActiveQuestion, trySubmitAnswer } from '../lib/gameStateQuizz.js';
import { etatPublic, motPourDessinateur, proposer } from '../lib/dessin.js';
import { ecrire, etatPublicEcrireVoter, mesChoix, voter } from '../lib/ecrireVoter.js';
import {
  clearAutoReveal,
  corrigerReponse,
  CorrectionErreur,
  revealCurrentQuestion,
} from '../lib/gameplayQuizzCore.js';
import {
  QuizzErreur,
  ajouterTheme,
  basculerPause,
  lancerQuestion,
  listerThemes,
  familleDeLaPartie,
  questionSuivante,
  revelerQuestion,
} from '../lib/quizzPilotage.js';

const router: Router = Router({ mergeParams: true });

// ── Helpers ──────────────────────────────────────────────────────────────

async function ensureOwnSession(sessionId: string, workspaceId: string) {
  return prisma.session.findFirst({
    where: { id: sessionId, establishment: { workspace_id: workspaceId } },
    include: {
      participants: { where: { is_kicked: false }, select: { id: true } },
    },
  });
}

// ── Pilotage console — feat/quiz-comme-le-blind-test ──────────────────────
// Toute la logique vit dans lib/quizzPilotage (partagée avec la manette).

function repondreErreur(res: Response, err: unknown): void {
  if (err instanceof QuizzErreur || err instanceof CorrectionErreur) {
    res.status(err.status).json({ error: { code: err.code, message: err.message } });
    return;
  }
  console.error('[Quizz] erreur de pilotage :', err);
  res.status(500).json({ error: { code: 'INTERNAL', message: 'Erreur du quiz' } });
}

/** Les thèmes proposés, avec le nombre de questions par niveau. */
router.get('/themes', requireAuth, requireWorkspace, async (req: Request<{ id: string }>, res: Response): Promise<void> => {
  const [themes, famille] = await Promise.all([listerThemes(req.params.id), familleDeLaPartie(req.params.id)]);
  res.json({ themes, famille });
});

const themeSchema = z.object({
  pack_id: z.string().uuid(),
  niveau: z.enum(['EASY', 'MEDIUM', 'EXPERT', 'MIX']).optional(),
  nombre: z.number().int().min(1).max(50).optional(),
});

/** Ajoute un thème (une manche) à la partie. */
router.post(
  '/themes',
  requireAuth,
  requireWorkspace,
  async (req: Request<{ id: string }>, res: Response): Promise<void> => {
    const parsed = themeSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Thème invalide' } });
      return;
    }
    if (!(await ensureOwnSession(req.params.id, req.workspaceId!))) {
      res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Session introuvable' } });
      return;
    }
    try {
      res.json({ manche: await ajouterTheme(req.params.id, parsed.data.pack_id, parsed.data) });
    } catch (err: unknown) {
      repondreErreur(res, err);
    }
  },
);

const playQuestionSchema = z.object({ question_index: z.number().int().min(0) });

router.post(
  '/play-question',
  requireAuth,
  requireWorkspace,
  async (req: Request<{ id: string }>, res: Response): Promise<void> => {
    const parsed = playQuestionSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Body invalide' } });
      return;
    }
    if (!(await ensureOwnSession(req.params.id, req.workspaceId!))) {
      res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Session introuvable' } });
      return;
    }
    try {
      res.json({ state: await lancerQuestion(req.params.id, parsed.data.question_index) });
    } catch (err: unknown) {
      repondreErreur(res, err);
    }
  },
);

/** Question suivante — ou fin de manche (la partie continue). */
router.post(
  '/next-question',
  requireAuth,
  requireWorkspace,
  async (req: Request<{ id: string }>, res: Response): Promise<void> => {
    if (!(await ensureOwnSession(req.params.id, req.workspaceId!))) {
      res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Session introuvable' } });
      return;
    }
    try {
      res.json(await questionSuivante(req.params.id));
    } catch (err: unknown) {
      repondreErreur(res, err);
    }
  },
);

// feat/quiz-bareme — l'animateur corrige les points d'une réponse révélée.
const corrigerSchema = z.object({
  participant_id: z.string().uuid(),
  points: z.number().int().min(0).max(100000),
});

router.post(
  '/corriger',
  requireAuth,
  requireWorkspace,
  async (req: Request<{ id: string }>, res: Response): Promise<void> => {
    const parsed = corrigerSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Body invalide' } });
      return;
    }
    if (!(await ensureOwnSession(req.params.id, req.workspaceId!))) {
      res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Session introuvable' } });
      return;
    }
    try {
      res.json({
        revelation: await corrigerReponse(req.params.id, parsed.data.participant_id, parsed.data.points),
      });
    } catch (err: unknown) {
      repondreErreur(res, err);
    }
  },
);

router.post(
  '/reveal-question',
  requireAuth,
  requireWorkspace,
  async (req: Request<{ id: string }>, res: Response): Promise<void> => {
    if (!(await ensureOwnSession(req.params.id, req.workspaceId!))) {
      res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Session introuvable' } });
      return;
    }
    try {
      await revelerQuestion(req.params.id);
      res.json({ ok: true });
    } catch (err: unknown) {
      repondreErreur(res, err);
    }
  },
);

// feat/quiz-pause — POST /pause { pause: true | false } (console).
router.post(
  '/pause',
  requireAuth,
  requireWorkspace,
  async (req: Request<{ id: string }>, res: Response): Promise<void> => {
    if (!(await ensureOwnSession(req.params.id, req.workspaceId!))) {
      res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Session introuvable' } });
      return;
    }
    try {
      res.json(await basculerPause(req.params.id, req.body?.pause === true));
    } catch (err: unknown) {
      repondreErreur(res, err);
    }
  },
);

// ── POST /submit-answer (joueur) ─────────────────────────────────────────

const submitSchema = z.object({
  token: z.string(),
  // P'tit Bac : la grille entière part en une fois (JSON).
  value: z.string().max(1500),
});

router.post(
  '/submit-answer',
  async (req: Request<{ id: string }>, res: Response): Promise<void> => {
    const parsed = submitSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Body invalide' } });
      return;
    }
    let payload: { participant_id: string; session_id: string };
    try {
      payload = verifyParticipantToken(parsed.data.token);
    } catch {
      res.status(401).json({ error: { code: 'INVALID_TOKEN', message: 'Token invalide' } });
      return;
    }
    if (payload.session_id !== req.params.id) {
      res.status(403).json({
        error: { code: 'WRONG_SESSION', message: 'Token / session ne correspond pas' },
      });
      return;
    }
    const participant = await prisma.participant.findUnique({
      where: { id: payload.participant_id },
      select: { id: true, pseudo: true, is_kicked: true, session_id: true, role: true },
    });
    if (!participant || participant.is_kicked || participant.session_id !== req.params.id) {
      res
        .status(403)
        .json({ error: { code: 'PARTICIPANT_INVALID', message: 'Participant invalide' } });
      return;
    }
    // fix/quiz-animateur-seul — l'animateur seul anime, il ne joue pas.
    if (participant.role === 'ANIMATOR_FULL') {
      res.status(403).json({ error: { code: 'ANIMATEUR_SEUL', message: "Tu es animateur seul : tu ne réponds pas" } });
      return;
    }

    // feat/dessin-a-deviner — au dessin, on propose autant de fois qu'on
    // veut : une mauvaise proposition n'est pas une réponse, elle s'affiche
    // sur la TV et le joueur peut réessayer.
    if (getActiveQuestion(req.params.id)?.question_type === 'DRAWING') {
      const r = proposer(req.params.id, payload.participant_id, participant.pseudo, parsed.data.value);
      if (r.statut === 'refuse') {
        const messages: Record<typeof r.raison, string> = {
          PAS_DE_DESSIN: 'Le dessin est terminé',
          DESSINATEUR: 'Tu dessines : tu ne peux pas deviner',
          DEJA_TROUVE: 'Tu as déjà trouvé',
          TROP_VITE: 'Doucement : une proposition à la fois',
        };
        res.status(409).json({ error: { code: r.raison, message: messages[r.raison] } });
        return;
      }
      if (r.statut === 'trouve') {
        broadcastToSession(req.params.id, 'quizz:answer_submitted', {
          participant_id: payload.participant_id,
          pseudo: participant.pseudo,
        });
        if (r.allAnswered) {
          clearAutoReveal(req.params.id);
          await revealCurrentQuestion(req.params.id);
        }
        res.json({ ok: true, allAnswered: r.allAnswered, dessin: 'trouve', rang: r.rang });
        return;
      }
      res.json({ ok: true, allAnswered: false, dessin: r.statut });
      return;
    }

    // feat/jeux-de-salon — Bluff / Réponse drôle : on écrit d'abord (on peut
    // corriger jusqu'au vote), on vote ensuite par POST /vote.
    const typeActif = getActiveQuestion(req.params.id)?.question_type;
    if (typeActif === 'BLUFF' || typeActif === 'FUNNY') {
      const r = ecrire(req.params.id, payload.participant_id, participant.pseudo, parsed.data.value);
      if (r.statut === 'refuse') {
        const messages: Record<typeof r.raison, string> = {
          PAS_EN_ECRITURE: "Le temps d'écrire est terminé",
          VIDE: 'Écris quelque chose',
          C_EST_LA_VERITE: "C'est la bonne réponse ! Invente plutôt un mensonge crédible",
        };
        res.status(409).json({ error: { code: r.raison, message: messages[r.raison] } });
        return;
      }
      broadcastToSession(req.params.id, 'quizz:answer_submitted', {
        participant_id: payload.participant_id,
        pseudo: participant.pseudo,
      });
      if (r.tousOntEcrit) {
        clearAutoReveal(req.params.id);
        await revealCurrentQuestion(req.params.id); // ouvre le vote
      }
      res.json({ ok: true, allAnswered: r.tousOntEcrit });
      return;
    }

    const result = trySubmitAnswer(req.params.id, payload.participant_id, parsed.data.value);
    if (!result.ok) {
      const codeMap: Record<typeof result.reason, number> = {
        NO_QUESTION: 404,
        PHASE_LOCKED: 409,
        TIME_EXPIRED: 409,
        ALREADY_ANSWERED: 409,
        PAUSED: 409,
      };
      res.status(codeMap[result.reason]).json({
        error: {
          code: result.reason,
          message: result.reason === 'PAUSED' ? 'Le jeu est en pause' : 'Réponse refusée',
        },
      });
      return;
    }

    // Broadcast discret : un joueur a répondu (sans révéler la valeur).
    broadcastToSession(req.params.id, 'quizz:answer_submitted', {
      participant_id: payload.participant_id,
      pseudo: participant.pseudo,
    });

    // fix/quiz-chrono-jusquau-bout — Thomas, 08/11 : « tu dois laisser le
    // compteur aller jusqu'au bout, plusieurs personnes doivent pouvoir
    // répondre ; sinon quelle logique de mettre plusieurs niveaux de points ».
    // Plus de révélation anticipée quand tous les attendus ont répondu : un
    // joueur qui arrive ou revient peut encore répondre, et le bonus de
    // rapidité garde son sens. L'animateur peut toujours « Révéler maintenant ».

    res.json({ ok: true, allAnswered: result.allAnswered });
  },
);

// ── feat/jeux-de-salon — vote (Bluff / Réponse drôle) ─────────────────────

const voteSchema = z.object({ token: z.string(), choix_id: z.string().max(10) });

router.post('/vote', async (req: Request<{ id: string }>, res: Response): Promise<void> => {
  const parsed = voteSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Body invalide' } });
    return;
  }
  let payload: { participant_id: string; session_id: string };
  try {
    payload = verifyParticipantToken(parsed.data.token);
  } catch {
    res.status(401).json({ error: { code: 'INVALID_TOKEN', message: 'Token invalide' } });
    return;
  }
  if (payload.session_id !== req.params.id) {
    res.status(403).json({ error: { code: 'WRONG_SESSION', message: 'Token / session ne correspond pas' } });
    return;
  }
  const participant = await prisma.participant.findUnique({
    where: { id: payload.participant_id },
    select: { pseudo: true, is_kicked: true, session_id: true },
  });
  if (!participant || participant.is_kicked || participant.session_id !== req.params.id) {
    res.status(403).json({ error: { code: 'PARTICIPANT_INVALID', message: 'Participant invalide' } });
    return;
  }
  const r = voter(req.params.id, payload.participant_id, participant.pseudo, parsed.data.choix_id);
  if (r.statut === 'refuse') {
    const messages: Record<typeof r.raison, string> = {
      PAS_EN_VOTE: 'Le vote est terminé',
      CHOIX_INCONNU: 'Choix inconnu',
      SON_PROPRE_CHOIX: 'Tu ne peux pas voter pour ta propre réponse',
      DEJA_VOTE: 'Tu as déjà voté',
    };
    res.status(409).json({ error: { code: r.raison, message: messages[r.raison] } });
    return;
  }
  if (r.tousOntVote) {
    clearAutoReveal(req.params.id);
    await revealCurrentQuestion(req.params.id);
  }
  res.json({ ok: true });
});

/**
 * fix/quiz-telephone-qui-decroche — la question en cours, pour un écran qui
 * revient (page rechargée, téléphone sorti de veille, socket reconnecté).
 * Avec le jeton d'un joueur : sa réponse déjà envoyée, pour ne pas lui
 * reproposer la question. Jeton dans le corps, jamais dans l'adresse.
 */
router.post('/etat', (req: Request<{ id: string }>, res: Response): void => {
  const token = typeof req.body?.token === 'string' ? req.body.token : '';
  let participantId: string | null = null;
  if (token) {
    try {
      const p = verifyParticipantToken(token);
      if (p.session_id === req.params.id) participantId = p.participant_id;
    } catch {
      /* jeton périmé : on renvoie quand même l'état public */
    }
  }
  res.json(etatPourReprise(req.params.id, participantId));
});

/** Où en est le Bluff / la Réponse drôle (écran rechargé en plein jeu). */
router.get('/etat-jeu', (req: Request<{ id: string }>, res: Response): void => {
  res.json({ jeu: etatPublicEcrireVoter(req.params.id) });
});

/** Les choix écrits par ce joueur (grisés sur son téléphone pendant le vote). */
router.post('/mes-choix', (req: Request<{ id: string }>, res: Response): void => {
  const token = typeof req.body?.token === 'string' ? req.body.token : '';
  try {
    const p = verifyParticipantToken(token);
    if (p.session_id !== req.params.id) throw new Error('session');
    res.json({ choix: mesChoix(req.params.id, p.participant_id) });
  } catch {
    res.status(401).json({ error: { code: 'INVALID_TOKEN', message: 'Token invalide' } });
  }
});

// ── feat/dessin-a-deviner — reprise du dessin après rechargement ──────────

/** Les traits et propositions du dessin en cours (public : rien de secret). */
router.get('/dessin', (req: Request<{ id: string }>, res: Response): void => {
  res.json({ dessin: etatPublic(req.params.id) });
});

/** Le mot, pour le seul dessinateur (son téléphone a été rechargé). */
router.post('/dessin/mot', (req: Request<{ id: string }>, res: Response): void => {
  const token = typeof req.body?.token === 'string' ? req.body.token : '';
  let payload: { participant_id: string; session_id: string };
  try {
    payload = verifyParticipantToken(token);
  } catch {
    res.status(401).json({ error: { code: 'INVALID_TOKEN', message: 'Token invalide' } });
    return;
  }
  if (payload.session_id !== req.params.id) {
    res.status(403).json({ error: { code: 'WRONG_SESSION', message: 'Token / session ne correspond pas' } });
    return;
  }
  res.json({ mot: motPourDessinateur(req.params.id, payload.participant_id) });
});

export default router;
