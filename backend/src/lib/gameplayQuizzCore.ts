/**
 * Helpers métier partagés Tutti Quizz V0 — utilisés par les routes host
 * (gameplayQuizz.ts) ET master (sessionMaster.ts → quizz/*).
 *
 * Logique :
 *   - findQuestionAtIndex   : récupère une Question DB par (set_id, position)
 *   - buildAndBroadcastQuestion : construit le CurrentQuestionState + broadcast
 *                                 quizz:question_start
 *   - scheduleAutoReveal    : programme le timeout serveur d'auto-reveal
 *   - clearAutoReveal       : annule le timeout
 *   - revealCurrentQuestion : passe la question en revealed, score les réponses,
 *                             persiste les ScoreEvents, broadcast le reveal
 *
 * V0 : pas de SessionRound pour QUIZZ — on travaille directement sur
 * Session.question_set_id et un index incrémental.
 */

import { ScoreEventType, type Question } from '@prisma/client';
import type { CurrentQuestionState, QuestionType } from '@tutti/shared';
import { prisma } from './prisma.js';
import { broadcastToSession } from '../socket/index.js';
import {
  derniereRevelation,
  getActiveQuestion,
  memoriserEtat,
  memoriserRevelation,
  revealAnswers,
  type RevelationQuizz,
} from './gameStateQuizz.js';
import { lireBareme, pointsDuBareme, pointsPossibles } from './quizzBareme.js';
import { computeQuestionScore } from './quizzScoring.js';
import { matchAnswer } from './quizzMatch.js';
import { bilanDessin } from './dessin.js';
import { VOTE_SECONDES, bilanEcrireVoter, etapeEcrireVoter, passerAuVote } from './ecrireVoter.js';
import { bilanBac, lettreDe } from './petitBac.js';

// Stockage des timers d'auto-reveal par session_id.
const revealTimers = new Map<string, NodeJS.Timeout>();

export async function findQuestionAtIndex(
  questionSetId: string,
  index: number,
): Promise<Question | null> {
  return prisma.question.findFirst({
    where: { set_id: questionSetId, position: index },
  });
}

/**
 * Construit le CurrentQuestionState à partir d'une Question DB et du
 * is_bilingual du set, puis broadcast 'quizz:question_start'.
 *
 * Pour les questions ESTIMATION, parse answer_lang1 en JSON pour exposer
 * estimation_min/max/unit aux clients (sans révéler target).
 *
 * TODO(feat/multi-animator-roles — mode QUIZZ) : CAVIARDER LES RÉPONSES QUIZ.
 * Le garde-fou anti-triche multi-animateurs n'est PAS encore appliqué au quiz.
 * Aujourd'hui l'état question ne porte pas la bonne réponse (choix sans flag
 * correct, estimation target exclu), donc pas de fuite dans quizz:question_start.
 * MAIS quand on ajoutera un canal "réponse" pour l'animateur (équivalent
 * `track:answer` du blind test, pour valider), il devra être PRIVILÉGIÉ :
 * seul ANIMATOR_FULL le reçoit ; ANIMATOR_PLAYING jamais avant le reveal.
 * Réutiliser la room `answers:{sessionId}` + un helper `emitQuestionAnswer`
 * calqué sur `emitTrackAnswer`, et caviarder les réponses HTTP master quizz
 * (sessionMaster next-question/reveal) via le rôle req.master.role.
 * Voir gameplayCore.ts (isTrackAnswerPublic / trackStateForRole) pour le modèle.
 */
export function buildAndBroadcastQuestion(
  sessionId: string,
  question: Question,
  isBilingual: boolean,
  /** feat/dessin-a-deviner — dessinateur et mot masqué d'une question DRAWING. */
  extra?: Pick<CurrentQuestionState, 'dessinateur' | 'indice' | 'lettre' | 'etape' | 'numero_manche' | 'total_manche'>,
): CurrentQuestionState {
  const state: CurrentQuestionState = {
    round_id: '', // pas de round V0 pour QUIZZ
    question_index: question.position,
    question_id: question.id,
    text: question.text_lang1,
    text_alt: isBilingual ? (question.text_lang2 ?? undefined) : undefined,
    type: question.type as QuestionType,
    category: question.category,
    choices: question.choices_lang1,
    choices_alt: isBilingual ? question.choices_lang2 : undefined,
    media_type: question.media_type as CurrentQuestionState['media_type'],
    media_url: question.media_url,
    media_youtube_id: question.media_youtube_id,
    media_start_sec: question.media_start_sec,
    media_duration_sec: question.media_duration_sec,
    started_at: new Date().toISOString(),
    time_limit_sec: question.time_limit_sec,
    points: question.points,
    phase: 'asking',
    ...(extra ?? {}),
  };

  if (question.type === 'ESTIMATION') {
    try {
      const meta = JSON.parse(question.answer_lang1) as {
        target?: number;
        min?: number;
        max?: number;
        unit?: string;
      };
      state.estimation_min = meta.min;
      state.estimation_max = meta.max;
      state.estimation_unit = meta.unit;
    } catch {
      /* fallback : pas de bornes */
    }
  }

  // feat/quiz-bareme — la console sait quelles valeurs l'animateur peut donner.
  const bareme = lireBareme(question.bareme);
  if (bareme) {
    state.points_possibles = pointsPossibles(bareme, question.points);
    if (bareme.reponses_visibles) state.reponses_visibles = true;
  }

  memoriserEtat(sessionId, state);
  broadcastToSession(sessionId, 'quizz:question_start', { state });
  return state;
}

export function scheduleAutoReveal(
  sessionId: string,
  timeLimitMs: number,
  doReveal: () => void,
): void {
  const existing = revealTimers.get(sessionId);
  if (existing) clearTimeout(existing);
  const timer = setTimeout(() => {
    revealTimers.delete(sessionId);
    // fix/serveur-qui-s-arrete — une erreur dans ce déclenchement différé
    // remontait jusqu'à Node, qui arrêtait le processus en pleine partie.
    try {
      doReveal();
    } catch (err: unknown) {
      console.error('[quizz] révélation automatique en échec :', err);
    }
  }, timeLimitMs);
  revealTimers.set(sessionId, timer);
}

export function clearAutoReveal(sessionId: string): void {
  const existing = revealTimers.get(sessionId);
  if (existing) {
    clearTimeout(existing);
    revealTimers.delete(sessionId);
  }
}

/**
 * Reveal de la question active : applique le scoring, persiste les
 * ScoreEvent CORRECT_ANSWER (pour les bonnes réponses uniquement, V0),
 * broadcast quizz:question_revealed avec results triés.
 */
const revelationsEnCours = new Set<string>();

export async function revealCurrentQuestion(sessionId: string): Promise<void> {
  clearAutoReveal(sessionId);
  const active = getActiveQuestion(sessionId);
  if (!active || active.phase === 'revealed') return;

  // feat/jeux-de-salon — BLUFF / FUNNY se jouent en deux temps : la fin de
  // l'écriture (chrono, tout le monde a écrit, ou bouton de l'animateur)
  // ouvre le vote ; c'est la fin du vote qui révèle.
  if (
    (active.question_type === 'BLUFF' || active.question_type === 'FUNNY') &&
    etapeEcrireVoter(sessionId) === 'ecriture' &&
    passerAuVote(sessionId)
  ) {
    scheduleAutoReveal(sessionId, VOTE_SECONDES * 1000, () => {
      void revealCurrentQuestion(sessionId);
    });
    return;
  }

  // fix/points-du-quiz-comptes-deux-fois — UNE SEULE RÉVÉLATION À LA FOIS.
  // Trois déclencheurs coexistent : le chrono qui expire, le bouton de
  // l'animateur, et « tout le monde a répondu ». Le contrôle « déjà révélé ? »
  // se faisait avant une lecture en base, donc deux déclencheurs simultanés le
  // passaient tous les deux et créaient deux jeux de points : chaque joueur
  // encaissait le double, sans possibilité de correction depuis la console.
  if (revelationsEnCours.has(sessionId)) return;
  revelationsEnCours.add(sessionId);
  try {
    await revelerInterne(sessionId, active);
  } finally {
    revelationsEnCours.delete(sessionId);
  }
}

async function revelerInterne(
  sessionId: string,
  active: NonNullable<ReturnType<typeof getActiveQuestion>>,
): Promise<void> {
  const question = await prisma.question.findUnique({ where: { id: active.question_id } });
  if (!question) return;
  // Deuxième contrôle après l'attente : l'état a pu changer entre-temps.
  const encore = getActiveQuestion(sessionId);
  if (!encore || encore.phase === 'revealed') return;

  // feat/jeux-de-salon — Bluff, Réponse drôle et P'tit Bac ont leur propre
  // décompte (votes, grilles) : traité à part, même diffusion à la fin.
  if (question.type === 'BLUFF' || question.type === 'FUNNY' || question.type === 'PETIT_BAC') {
    await revelerJeuDeSalon(sessionId, encore, question);
    return;
  }

  // V0 simple : on score toujours en langue 1 (lang1).
  const playerLang = 'lang1' as const;
  // feat/quiz-bareme — barème du client : paliers de points, bonus de rapidité
  // au choix. Sans barème, la notation habituelle.
  const bareme = lireBareme(question.bareme);
  const state = revealAnswers(
    sessionId,
    ({ value, submitted_at_ms, started_at_ms, time_limit_ms, base_points }) => {
      if (bareme && bareme.paliers.length > 0) {
        const points = pointsDuBareme(bareme, value);
        const score = computeQuestionScore({
          is_correct: points > 0,
          base_points: points,
          submitted_at_ms,
          started_at_ms,
          time_limit_ms,
          sans_bonus: !bareme.bonus_vitesse,
        });
        return { is_correct: score.is_correct, score: score.score };
      }
      const matchResult = matchAnswer(question, value, playerLang);
      const score = computeQuestionScore({
        is_correct: matchResult.is_correct,
        estimation_distance: matchResult.estimation_distance,
        base_points,
        submitted_at_ms,
        started_at_ms,
        time_limit_ms,
        sans_bonus: bareme ? !bareme.bonus_vitesse : false,
      });
      return { is_correct: score.is_correct, score: score.score };
    },
  );
  if (!state) return;

  const [participants, sessionMode] = await Promise.all([
    prisma.participant.findMany({
      where: { session_id: sessionId, is_kicked: false },
      select: { id: true, pseudo: true, team_id: true },
    }),
    prisma.session.findUnique({ where: { id: sessionId }, select: { mode: true } }),
  ]);
  const participantsById = new Map(participants.map((p) => [p.id, p]));

  // fix/quiz-equipes-un-seul-marqueur — EN ÉQUIPES, UNE ÉQUIPE MARQUE UNE FOIS.
  // Thomas, 08/11 : même règle qu'au blind test, « le 1er téléphone de
  // l'équipe qui répond juste donne les points à l'équipe ; on ne peut pas
  // avoir 3 téléphones de la même équipe qui marquent ». Avant, chaque bonne
  // réponse d'un coéquipier s'ajoutait au total de l'équipe. On garde la
  // première bonne réponse (au juste prix : la meilleure estimation), les
  // autres restent « justes » mais à 0 point.
  const dejaMarqueParEquipe = new Set<string>();
  if (sessionMode?.mode === 'TEAMS') {
    const estimation = question.type === 'ESTIMATION';
    const marquants = [...state.answers.values()]
      .filter((a) => (a.score ?? 0) > 0)
      .sort((a, b) =>
        estimation && (b.score ?? 0) !== (a.score ?? 0)
          ? (b.score ?? 0) - (a.score ?? 0)
          : a.submitted_at_ms - b.submitted_at_ms,
      );
    const equipesServies = new Set<string>();
    for (const a of marquants) {
      const equipe = participantsById.get(a.participant_id)?.team_id;
      if (!equipe) continue;
      if (equipesServies.has(equipe)) {
        a.score = 0;
        dejaMarqueParEquipe.add(a.participant_id);
      } else {
        equipesServies.add(equipe);
      }
    }
  }

  const events: Promise<unknown>[] = [];
  for (const ans of state.answers.values()) {
    if (ans.score && ans.score > 0) {
      const p = participantsById.get(ans.participant_id);
      events.push(
        prisma.scoreEvent.create({
          data: {
            session_id: sessionId,
            session_round_id: null,
            participant_id: ans.participant_id,
            team_id: p?.team_id ?? null,
            round_index: state.question_index,
            type: ScoreEventType.CORRECT_ANSWER,
            points: ans.score,
            answer: ans.value.slice(0, 200),
            // feat/quiz-departage — temps de réponse, pour départager les ex aequo.
            buzz_time_ms: Math.max(0, ans.submitted_at_ms - state.started_at_ms),
          },
        }),
      );
    }
  }
  // feat/dessin-a-deviner — LE DESSINATEUR MARQUE AUSSI. Sa part grandit
  // avec la proportion de joueurs qui ont trouvé : tout le monde → les
  // points pleins de la question, personne → rien (dessin à revoir).
  let resultatDessinateur: {
    participant_id: string;
    pseudo: string;
    team_id: string | null;
    is_correct: boolean;
    answered_at_ms: number;
    score: number;
    submitted: string;
  } | null = null;
  if (question.type === 'DRAWING') {
    const bilan = bilanDessin(sessionId, state.question_index);
    if (bilan) {
      const attendus = Math.max(1, state.expected_participants.size);
      const score = bilan.trouves > 0 ? Math.round((state.points * bilan.trouves) / attendus) : 0;
      const p = participantsById.get(bilan.dessinateurId);
      if (score > 0) {
        events.push(
          prisma.scoreEvent.create({
            data: {
              session_id: sessionId,
              session_round_id: null,
              participant_id: bilan.dessinateurId,
              team_id: p?.team_id ?? null,
              round_index: state.question_index,
              type: ScoreEventType.CORRECT_ANSWER,
              points: score,
              answer: '✏️',
              reason: 'dessinateur',
            },
          }),
        );
      }
      resultatDessinateur = {
        participant_id: bilan.dessinateurId,
        pseudo: p?.pseudo ?? bilan.dessinateurPseudo,
        team_id: p?.team_id ?? null,
        is_correct: score > 0,
        answered_at_ms: 0,
        score,
        submitted: '✏️',
      };
    }
  }

  await Promise.all(events);

  const results = [...state.answers.values()].map((ans) => {
    const p = participantsById.get(ans.participant_id);
    return {
      participant_id: ans.participant_id,
      pseudo: p?.pseudo ?? '?',
      team_id: p?.team_id ?? null,
      is_correct: ans.is_correct ?? false,
      answered_at_ms: ans.submitted_at_ms - state.started_at_ms,
      score: ans.score ?? 0,
      submitted: ans.value,
      ...(dejaMarqueParEquipe.has(ans.participant_id) ? { equipe_deja_marque: true } : {}),
    };
  });
  if (resultatDessinateur) results.push(resultatDessinateur);
  results.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.answered_at_ms - b.answered_at_ms;
  });

  const reveal = {
    answer: question.answer_lang1,
    answer_alt: question.answer_lang2 ?? undefined,
  };

  const revelation = { question_index: state.question_index, reveal, results };
  memoriserRevelation(sessionId, revelation);
  broadcastToSession(sessionId, 'quizz:question_revealed', revelation);
}

/**
 * feat/jeux-de-salon — révélation de Bluff / Réponse drôle / P'tit Bac :
 * points calculés par leur module, enregistrés comme ceux du quiz, et diffusés
 * avec le détail (qui a écrit quoi, qui a voté quoi / la grille de chacun).
 */
async function revelerJeuDeSalon(
  sessionId: string,
  active: NonNullable<ReturnType<typeof getActiveQuestion>>,
  question: Question,
): Promise<void> {
  active.phase = 'revealed';
  const participants = await prisma.participant.findMany({
    where: { session_id: sessionId, is_kicked: false },
    select: { id: true, pseudo: true, team_id: true },
  });
  const parId = new Map(participants.map((p) => [p.id, p]));

  type Ligne = { participant_id: string; score: number; trouve: boolean; texte: string };
  let lignes: Ligne[] = [];
  let details: unknown = null;

  if (question.type === 'PETIT_BAC') {
    const lettre = lettreDe(sessionId, active.question_index) ?? '?';
    const grilles = [...active.answers.values()].map((a) => ({
      participant_id: a.participant_id,
      pseudo: parId.get(a.participant_id)?.pseudo ?? '?',
      valeur: a.value,
    }));
    const bac = bilanBac(lettre, question.choices_lang1, grilles);
    details = bac;
    lignes = bac.lignes.map((l) => ({
      participant_id: l.participant_id,
      score: l.total,
      trouve: l.total > 0,
      texte: l.reponses.map((r) => r.texte || '—').join(' · '),
    }));
  } else {
    const bilan = bilanEcrireVoter(sessionId, active.question_index);
    if (bilan) {
      details = bilan.details;
      lignes = [...bilan.scores.entries()].map(([pid, v]) => ({
        participant_id: pid,
        score: v.score,
        trouve: v.trouve,
        texte: v.texte,
      }));
    }
  }

  await Promise.all(
    lignes
      .filter((l) => l.score > 0 && parId.has(l.participant_id))
      .map((l) =>
        prisma.scoreEvent.create({
          data: {
            session_id: sessionId,
            session_round_id: null,
            participant_id: l.participant_id,
            team_id: parId.get(l.participant_id)?.team_id ?? null,
            round_index: active.question_index,
            type: ScoreEventType.CORRECT_ANSWER,
            points: l.score,
            answer: l.texte.slice(0, 200),
            reason: question.type.toLowerCase(),
          },
        }),
      ),
  );

  const results = lignes
    .filter((l) => parId.has(l.participant_id))
    .map((l) => {
      const p = parId.get(l.participant_id)!;
      return {
        participant_id: l.participant_id,
        pseudo: p.pseudo,
        team_id: p.team_id ?? null,
        is_correct: l.trouve,
        answered_at_ms: 0,
        score: l.score,
        submitted: l.texte,
      };
    })
    .sort((a, b) => b.score - a.score);

  const revelation = {
    question_index: active.question_index,
    reveal: { answer: question.type === 'BLUFF' ? question.answer_lang1 : '' },
    results,
    details,
  };
  memoriserRevelation(sessionId, revelation);
  broadcastToSession(sessionId, 'quizz:question_revealed', revelation);
}

// ── feat/quiz-bareme — CORRECTION PAR L'ANIMATEUR ──────────────────────────
//
// Thomas, 08/12 : « l'animateur a un accès pour pouvoir faire les modifs s'il
// a besoin ». Une réponse libre peut être juste sans ressembler à la réponse
// attendue, et la réponse la plus drôle ne se décide pas par un calcul : une
// fois la question révélée, l'animateur donne à une réponse une des valeurs du
// barème (ou 0). Les points déjà comptés pour cette réponse sont remplacés.

export class CorrectionErreur extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status = 409,
  ) {
    super(message);
  }
}

const TYPES_CORRIGEABLES: readonly string[] = ['MCQ', 'TRUE_FALSE', 'FREE_TEXT', 'ESTIMATION'];
const correctionsEnCours = new Map<string, Promise<unknown>>();

export function corrigerReponse(
  sessionId: string,
  participantId: string,
  points: number,
): Promise<RevelationQuizz> {
  // Une correction à la fois par partie : deux touches rapprochées ne se
  // marchent pas dessus.
  const avant = correctionsEnCours.get(sessionId) ?? Promise.resolve();
  const suite = avant.catch(() => undefined).then(() => corrigerInterne(sessionId, participantId, points));
  correctionsEnCours.set(sessionId, suite);
  void suite.catch(() => undefined).finally(() => {
    if (correctionsEnCours.get(sessionId) === suite) correctionsEnCours.delete(sessionId);
  });
  return suite;
}

async function corrigerInterne(
  sessionId: string,
  participantId: string,
  points: number,
): Promise<RevelationQuizz> {
  const active = getActiveQuestion(sessionId);
  const revelation = derniereRevelation(sessionId);
  if (
    !active ||
    active.phase !== 'revealed' ||
    !revelation ||
    revelation.question_index !== active.question_index
  ) {
    throw new CorrectionErreur('RIEN_A_CORRIGER', "Aucune question révélée à corriger pour l'instant.");
  }
  const question = await prisma.question.findUnique({ where: { id: active.question_id } });
  if (!question) throw new CorrectionErreur('NOT_FOUND', 'Question introuvable', 404);
  if (!TYPES_CORRIGEABLES.includes(question.type)) {
    throw new CorrectionErreur('TYPE_NON_CORRIGEABLE', 'Ce jeu ne se corrige pas à la main.');
  }
  const possibles = pointsPossibles(lireBareme(question.bareme), question.points);
  if (!possibles.includes(points)) {
    throw new CorrectionErreur('POINTS_INVALIDES', `Valeurs possibles : ${possibles.join(', ')}`, 400);
  }
  const reponse = active.answers.get(participantId);
  if (!reponse) throw new CorrectionErreur('SANS_REPONSE', "Ce joueur n'a pas répondu à cette question.", 404);
  const participant = await prisma.participant.findFirst({
    where: { id: participantId, session_id: sessionId, is_kicked: false },
    select: { id: true, pseudo: true, team_id: true },
  });
  if (!participant) throw new CorrectionErreur('NOT_FOUND', 'Joueur introuvable', 404);

  await prisma.$transaction([
    prisma.scoreEvent.deleteMany({
      where: {
        session_id: sessionId,
        participant_id: participantId,
        session_round_id: null,
        round_index: active.question_index,
        type: ScoreEventType.CORRECT_ANSWER,
      },
    }),
    ...(points > 0
      ? [
          prisma.scoreEvent.create({
            data: {
              session_id: sessionId,
              session_round_id: null,
              participant_id: participantId,
              team_id: participant.team_id ?? null,
              round_index: active.question_index,
              type: ScoreEventType.CORRECT_ANSWER,
              points,
              answer: reponse.value.slice(0, 200),
              buzz_time_ms: Math.max(0, reponse.submitted_at_ms - active.started_at_ms),
              reason: 'correction-animateur',
            },
          }),
        ]
      : []),
  ]);

  reponse.score = points;
  reponse.is_correct = points > 0;
  type Ligne = {
    participant_id: string;
    score: number;
    is_correct: boolean;
    answered_at_ms: number;
    corrige?: boolean;
    equipe_deja_marque?: boolean;
  };
  const lignes = revelation.results as Ligne[];
  const ligne = lignes.find((l) => l.participant_id === participantId);
  if (ligne) {
    ligne.score = points;
    ligne.is_correct = points > 0;
    ligne.corrige = true;
    delete ligne.equipe_deja_marque;
  }
  lignes.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.answered_at_ms - b.answered_at_ms));
  memoriserRevelation(sessionId, revelation);
  console.info(
    `[quizz] correction animateur | session=${sessionId} | question=${active.question_index} | joueur=${participant.pseudo} | points=${points}`,
  );
  broadcastToSession(sessionId, 'quizz:question_revealed', revelation);
  broadcastToSession(sessionId, 'scores:invalidated', { reason: 'correction-quiz' });
  return revelation;
}
