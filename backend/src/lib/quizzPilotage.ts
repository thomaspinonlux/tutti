/**
 * quizzPilotage.ts — feat/quiz-comme-le-blind-test
 *
 * Thomas : « je veux le même système pour la gestion des joueurs et
 * animateurs comme dans le blind test ».
 *
 * LE QUIZ SE JOUE COMME LE BLIND TEST : la partie d'abord, les thèmes ensuite.
 * Avant, choisir un thème de quiz CRÉAIT une nouvelle partie — et, par le
 * nettoyage des parties « zombies », terminait celle en cours : les joueurs
 * déjà connectés étaient perdus, comme le 18/09. Désormais :
 *
 *   1. on ouvre une partie Quiz (avec ou sans animateur, comme le blind test) ;
 *   2. les joueurs scannent le QR code ;
 *   3. on choisit un THÈME (et un niveau) : ses questions s'ajoutent à la
 *      partie — c'est une « manche », comme une playlist ;
 *   4. à la fin de la manche on choisit un autre thème, ou on termine.
 *
 * Tout ce qui pilote la partie passe par ici, que l'ordre vienne de la
 * console (animateur) ou du téléphone qui a la manette : mêmes règles, une
 * seule implémentation (les routes hôte et manette la dupliquaient).
 *
 * CORRIGÉ AU PASSAGE : les questions clonées gardaient la position du pack
 * officiel, numérotée à partir de 1, alors que la partie démarre à l'index
 * 0 → « Question introuvable » dès la première question. Aucune partie de
 * quiz n'avait jamais été jouée (0 sur 284), ce qui explique qu'on ne l'ait
 * pas vu. Les positions sont maintenant contiguës à partir de 0.
 */
import { Prisma, QuestionType as PrismaQuestionType, MediaType, type Question } from '@prisma/client';
import type { QuestionType } from '@tutti/shared';
import { prisma } from './prisma.js';
import { broadcastToSession } from '../socket/index.js';
import { getActiveQuestion, pauserQuestion, reprendreQuestion, setActiveQuestion } from './gameStateQuizz.js';
import {
  buildAndBroadcastQuestion,
  clearAutoReveal,
  findQuestionAtIndex,
  revealCurrentQuestion,
  scheduleAutoReveal,
} from './gameplayQuizzCore.js';
import { choisirDessinateur, demarrerDessin, fermerDessin, masquerMot } from './dessin.js';
import { demarrerEcriture, fermerEcrireVoter } from './ecrireVoter.js';
import { tirerLettre } from './petitBac.js';
import { BlindTestSimpleErreur, listerPlaylistsBlindTestSimple, tirerMancheBlindTestSimple } from './blindTestSimple.js';
import { AppleTokenError } from './appleDeveloperToken.js';

export type NiveauQuiz = 'EASY' | 'MEDIUM' | 'EXPERT' | 'MIX';

/** Questions par manche : comme une playlist du blind test (15 titres). */
export const QUESTIONS_PAR_MANCHE = 15;

/**
 * feat/dessin-a-deviner — temps pour dessiner et deviner (le quiz est à 15 s,
 * bien trop court pour un dessin).
 */
export const SECONDES_PAR_DESSIN = 75;

/**
 * feat/jeux-de-salon — temps de réponse et taille de manche par jeu. Bluff et
 * Réponse drôle : ce temps est celui de l'ÉCRITURE ; le vote suit (25 s).
 */
const SECONDES_PAR_TYPE: Partial<Record<PrismaQuestionType, number>> = {
  [PrismaQuestionType.DRAWING]: SECONDES_PAR_DESSIN,
  [PrismaQuestionType.BLUFF]: 45,
  [PrismaQuestionType.FUNNY]: 50,
  [PrismaQuestionType.PETIT_BAC]: 90,
  [PrismaQuestionType.ESTIMATION]: 20,
};
const QUESTIONS_PAR_TYPE: Partial<Record<PrismaQuestionType, number>> = {
  [PrismaQuestionType.BLUFF]: 8,
  [PrismaQuestionType.FUNNY]: 8,
  [PrismaQuestionType.PETIT_BAC]: 4,
  [PrismaQuestionType.ESTIMATION]: 10,
};

export class QuizzErreur extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status = 409,
  ) {
    super(message);
  }
}

/**
 * Dernière question LANCÉE par session. La question active est effacée entre
 * deux manches ; sans ce curseur, « question suivante » repartait de 0 et
 * rejouait la première manche.
 */
const curseurs = new Map<string, number>();

function melanger<T>(t: T[]): T[] {
  const a = [...t];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
}

async function sessionQuizz(sessionId: string) {
  const session = await prisma.session.findUnique({
    where: { id: sessionId },
    // fix/quiz-animateur-seul — l'animateur seul ne joue pas : il ne fait
    // pas partie des réponses attendues (sinon « tout le monde a répondu »
    // n'arrive jamais avant la fin du temps).
    include: {
      participants: { where: { is_kicked: false, role: { not: 'ANIMATOR_FULL' } }, select: { id: true } },
    },
  });
  if (!session) throw new QuizzErreur('NOT_FOUND', 'Partie introuvable', 404);
  if (session.game_type !== 'QUIZZ') throw new QuizzErreur('NOT_QUIZZ', "Cette partie n'est pas un quiz");
  if (session.status === 'ENDED') throw new QuizzErreur('ENDED', 'Cette partie est terminée');
  return session;
}

/**
 * Ajoute un thème (une manche) à la partie : tire `nombre` questions du pack
 * officiel, au niveau demandé, sans reprendre une question déjà posée ce
 * soir-là, et les place à la suite.
 */
export async function ajouterTheme(
  sessionId: string,
  packId: string,
  options: { niveau?: NiveauQuiz; nombre?: number } = {},
): Promise<{ set_id: string; debut: number; fin: number; nombre: number; theme: string }> {
  const session = await sessionQuizz(sessionId);
  const active = getActiveQuestion(sessionId);
  if (active && active.phase === 'asking') {
    throw new QuizzErreur('QUESTION_EN_COURS', 'Une question est en cours : attends la réponse.');
  }
  const pack = await prisma.officialQuizPack.findUnique({
    where: { id: packId },
    include: { questions: true },
  });
  if (!pack) {
    // feat/blind-test-simple — une playlist officielle se choisit comme un
    // thème : 15 extraits de 30 s, 4 propositions (cf. blindTestSimple.ts).
    const manche = await ajouterBlindTestSimple(session, packId, options);
    return manche ?? ajouterQuizPerso(session, packId);
  }

  const niveau = options.niveau ?? 'MIX';
  // feat/dessin-a-deviner — une manche de dessin = chacun dessine une fois
  // (entre 4 et 12 dessins), pas 15 dessins de 75 s d'affilée.
  const themeDessin = pack.questions.length > 0 && pack.questions.every((q) => q.type === PrismaQuestionType.DRAWING);
  const typeUnique =
    pack.questions.length > 0 && pack.questions.every((q) => q.type === pack.questions[0]!.type)
      ? pack.questions[0]!.type
      : null;
  const nombreParDefaut = themeDessin
    ? Math.max(4, Math.min(12, session.participants.length))
    : (typeUnique && QUESTIONS_PAR_TYPE[typeUnique]) || QUESTIONS_PAR_MANCHE;
  const nombre = Math.max(1, Math.min(50, options.nombre ?? nombreParDefaut));
  const langue = session.language?.startsWith('en') ? 'en' : 'fr';

  return prisma.$transaction(
    async (tx) => {
      let setId = session.question_set_id;
      if (!setId) {
        const set = await tx.questionSet.create({
          data: {
            establishment_id: session.establishment_id,
            name: `Quiz — ${session.name ?? session.short_code}`,
            // Une seule langue à l'écran : celle de la partie.
            is_bilingual: false,
            language_1: langue,
            language_2: langue === 'fr' ? 'en' : 'fr',
            is_generic: false,
            is_published: true,
          },
        });
        setId = set.id;
        await tx.session.update({ where: { id: sessionId }, data: { question_set_id: setId } });
      }

      await retirerQuestionsNonJouees(tx, sessionId, setId);
      const dejaPosees = new Set(
        (await tx.question.findMany({ where: { set_id: setId }, select: { text_lang1: true } })).map(
          (q) => q.text_lang1,
        ),
      );
      const texte = (q: (typeof pack.questions)[number]): string =>
        langue === 'en' ? q.question_en : q.question_fr;
      const candidates = pack.questions.filter(
        (q) => (niveau === 'MIX' || q.difficulty === niveau) && !dejaPosees.has(texte(q)),
      );
      if (candidates.length === 0) {
        throw new QuizzErreur(
          'THEME_EPUISE',
          niveau === 'MIX'
            ? 'Toutes les questions de ce thème ont déjà été posées ce soir.'
            : 'Plus aucune question de ce niveau dans ce thème : choisis un autre niveau.',
        );
      }
      const tirage = melanger(candidates).slice(0, nombre);

      const derniere = await tx.question.aggregate({ where: { set_id: setId }, _max: { position: true } });
      const debut = (derniere._max.position ?? -1) + 1;

      const lignes: Prisma.QuestionCreateManyInput[] = tirage.map((q, i) => {
        const enFr = langue === 'fr';
        const choix1 = enFr ? q.choices_fr : q.choices_en;
        const choix2 = enFr ? q.choices_en : q.choices_fr;
        let reponse1 = '';
        let reponse2 = '';
        let alias1: string[] = [];
        let alias2: string[] = [];
        if (q.type === PrismaQuestionType.MCQ) {
          const idx = q.correct_answer_index ?? 0;
          reponse1 = choix1[idx] ?? '';
          reponse2 = choix2[idx] ?? '';
        } else if (q.type === PrismaQuestionType.TRUE_FALSE) {
          reponse1 = reponse2 = q.correct_answer_bool ? 'true' : 'false';
        } else {
          reponse1 = (enFr ? q.correct_answer_fr : q.correct_answer_en) ?? '';
          reponse2 = (enFr ? q.correct_answer_en : q.correct_answer_fr) ?? '';
          alias1 = enFr ? q.alternatives_fr : q.alternatives_en;
          alias2 = enFr ? q.alternatives_en : q.alternatives_fr;
        }
        return {
          set_id: setId!,
          position: debut + i,
          type: q.type,
          // Le nom du thème accompagne chaque question : la TV et les
          // téléphones savent dans quelle manche on est.
          category: enFr ? pack.name_fr : pack.name_en,
          text_lang1: enFr ? q.question_fr : q.question_en,
          text_lang2: enFr ? q.question_en : q.question_fr,
          choices_lang1: choix1,
          choices_lang2: choix2,
          answer_lang1: reponse1,
          answer_lang2: reponse2,
          answer_aliases_lang1: alias1,
          answer_aliases_lang2: alias2,
          // fix/quiz-15-secondes — Thomas : à 30 s, les joueurs ont le temps
          // de chercher la réponse sur internet.
          time_limit_sec: SECONDES_PAR_TYPE[q.type] ?? 15,
          points: 100,
          media_type: q.media_type ?? MediaType.NONE,
          media_url: q.media_url,
          media_youtube_id: q.media_youtube_id,
          media_start_sec: q.media_start_sec,
          media_duration_sec: q.media_duration_sec,
        };
      });
      await tx.question.createMany({ data: lignes });

      return {
        set_id: setId!,
        debut,
        fin: debut + lignes.length - 1,
        nombre: lignes.length,
        theme: langue === 'fr' ? pack.name_fr : pack.name_en,
      };
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
  ).then((resultat) => {
    // Diffusé APRÈS l'écriture : un écran qui réagit tout de suite trouve
    // les questions en base.
    broadcastToSession(sessionId, 'quizz:theme_added', resultat);
    return resultat;
  });
}

// ── feat/quiz-entreprise — QUIZ PERSONNALISÉS ──────────────────────────────
//
// Thomas, 08/11 : « il faut pouvoir créer des quiz spécifiques entreprises
// avec leurs propres questions, où on peut choisir le temps de réponse pour
// chaque question ». Les quiz créés dans l'espace Quiz de l'établissement
// (QuestionSet à lui) se choisissent maintenant comme un thème : TOUTES leurs
// questions, dans l'ordre, avec le temps et les points réglés pour chacune.

type SessionQuizz = Awaited<ReturnType<typeof sessionQuizz>>;

/**
 * fix/quiz-un-theme-choisi — Thomas, 08/11 : « on choisit un thème à chaque
 * fois, il faut que ce soit clairement indiqué, et qu'on puisse le changer en
 * cliquant sur un autre thème ». Avant, chaque clic AJOUTAIT des questions
 * (55 questions après trois essais). Choisir un thème REMPLACE maintenant les
 * questions pas encore jouées ; celles déjà posées restent (scores intacts).
 */
async function retirerQuestionsNonJouees(
  tx: Prisma.TransactionClient,
  sessionId: string,
  setId: string,
): Promise<void> {
  const derniereJouee = await derniereQuestionJouee(tx, sessionId);
  await tx.question.deleteMany({ where: { set_id: setId, position: { gt: derniereJouee } } });
}

/** Index de la dernière question réellement lancée dans la partie (-1 : aucune). */
async function derniereQuestionJouee(
  client: Prisma.TransactionClient | typeof prisma,
  sessionId: string,
): Promise<number> {
  const active = getActiveQuestion(sessionId);
  // Le serveur a pu redémarrer (curseur perdu) : les points déjà marqués
  // disent aussi jusqu'où la partie est allée.
  const marques = await client.scoreEvent.aggregate({ where: { session_id: sessionId }, _max: { round_index: true } });
  return Math.max(active?.question_index ?? -1, curseurs.get(sessionId) ?? -1, marques._max.round_index ?? -1);
}

/**
 * feat/blind-test-simple — ajoute une manche d'extraits tirée d'une playlist
 * officielle. Rend `null` si l'identifiant n'est pas celui d'une playlist
 * (c'est alors un quiz de l'établissement).
 */
async function ajouterBlindTestSimple(
  session: SessionQuizz,
  playlistId: string,
  options: { niveau?: NiveauQuiz; nombre?: number },
): Promise<{ set_id: string; debut: number; fin: number; nombre: number; theme: string } | null> {
  const langue = session.language?.startsWith('en') ? 'en' : 'fr';
  // Les titres déjà PASSÉS ce soir (pas ceux d'une manche choisie puis
  // remplacée avant d'être jouée : ils seront retirés ci-dessous).
  const dejaJoues = new Set<string>();
  if (session.question_set_id) {
    const derniereJouee = await derniereQuestionJouee(prisma, session.id);
    const posees = await prisma.question.findMany({
      where: {
        set_id: session.question_set_id,
        position: { lte: derniereJouee },
        media_type: MediaType.AUDIO,
        media_url: { not: null },
      },
      select: { answer_lang2: true },
    });
    for (const q of posees) if (q.answer_lang2) dejaJoues.add(q.answer_lang2);
  }

  let manche: Awaited<ReturnType<typeof tirerMancheBlindTestSimple>>;
  try {
    manche = await tirerMancheBlindTestSimple(playlistId, {
      niveau: options.niveau ?? 'MIX',
      nombre: Math.max(1, Math.min(50, options.nombre ?? QUESTIONS_PAR_MANCHE)),
      dejaJoues,
      langue,
    });
  } catch (err: unknown) {
    if (err instanceof BlindTestSimpleErreur) {
      throw new QuizzErreur(err.code, err.message, err.code === 'NOT_FOUND' ? 404 : err.code === 'APPLE_INDISPONIBLE' ? 502 : 409);
    }
    if (err instanceof AppleTokenError || (err as Error)?.name === 'TimeoutError') {
      console.error('[Quizz] blind test simple — extraits Apple indisponibles :', err);
      throw new QuizzErreur('APPLE_INDISPONIBLE', 'Apple Music ne répond pas : réessaie dans un instant.', 502);
    }
    throw err;
  }
  if (!manche) return null;
  const { theme, questions } = manche;

  return prisma
    .$transaction(
      async (tx) => {
        let setId = session.question_set_id;
        if (!setId) {
          const set = await tx.questionSet.create({
            data: {
              establishment_id: session.establishment_id,
              name: `Quiz — ${session.name ?? session.short_code}`,
              is_bilingual: false,
              language_1: langue,
              language_2: langue === 'fr' ? 'en' : 'fr',
              is_generic: false,
              is_published: true,
            },
          });
          setId = set.id;
          await tx.session.update({ where: { id: session.id }, data: { question_set_id: setId } });
        }
        await retirerQuestionsNonJouees(tx, session.id, setId);
        const derniere = await tx.question.aggregate({ where: { set_id: setId }, _max: { position: true } });
        const debut = (derniere._max.position ?? -1) + 1;
        await tx.question.createMany({
          data: questions.map((q, i) => ({ ...q, set_id: setId!, position: debut + i })),
        });
        return { set_id: setId!, debut, fin: debut + questions.length - 1, nombre: questions.length, theme };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    )
    .then((resultat) => {
      broadcastToSession(session.id, 'quizz:theme_added', resultat);
      return resultat;
    });
}

/** Les quiz de l'établissement jouables comme thème (pas les jeux d'une partie). */
async function quizPersoDe(establishmentId: string) {
  const sets = await prisma.questionSet.findMany({
    where: { establishment_id: establishmentId },
    orderBy: { name: 'asc' },
    select: { id: true, name: true, _count: { select: { questions: true } } },
  });
  if (sets.length === 0) return [];
  // Les questions d'une partie de quiz sont rangées dans un QuestionSet créé
  // pour elle : ce n'est pas un quiz à rejouer.
  const deParties = new Set(
    (
      await prisma.session.findMany({
        where: { question_set_id: { in: sets.map((x) => x.id) } },
        select: { question_set_id: true },
      })
    ).map((x) => x.question_set_id),
  );
  return sets.filter((x) => x._count.questions > 0 && !deParties.has(x.id));
}

async function ajouterQuizPerso(
  session: SessionQuizz,
  setSourceId: string,
): Promise<{ set_id: string; debut: number; fin: number; nombre: number; theme: string }> {
  const source = (await quizPersoDe(session.establishment_id)).find((x) => x.id === setSourceId);
  if (!source) throw new QuizzErreur('NOT_FOUND', 'Thème introuvable', 404);
  const questions = await prisma.question.findMany({
    where: { set_id: source.id },
    orderBy: { position: 'asc' },
  });
  const langue = session.language?.startsWith('en') ? 'en' : 'fr';

  return prisma
    .$transaction(
      async (tx) => {
        let setId = session.question_set_id;
        if (!setId) {
          const set = await tx.questionSet.create({
            data: {
              establishment_id: session.establishment_id,
              name: `Quiz — ${session.name ?? session.short_code}`,
              is_bilingual: false,
              language_1: langue,
              language_2: langue === 'fr' ? 'en' : 'fr',
              is_generic: false,
              is_published: true,
            },
          });
          setId = set.id;
          await tx.session.update({ where: { id: session.id }, data: { question_set_id: setId } });
        }
        await retirerQuestionsNonJouees(tx, session.id, setId);
        const derniere = await tx.question.aggregate({ where: { set_id: setId }, _max: { position: true } });
        const debut = (derniere._max.position ?? -1) + 1;
        await tx.question.createMany({
          data: questions.map((q, i) => ({
            set_id: setId!,
            position: debut + i,
            type: q.type,
            // Le nom du quiz sert de nom de manche (compteur « 3 / 20 »).
            category: source.name,
            text_lang1: q.text_lang1,
            text_lang2: q.text_lang2,
            choices_lang1: q.choices_lang1,
            choices_lang2: q.choices_lang2,
            answer_lang1: q.answer_lang1,
            answer_lang2: q.answer_lang2,
            answer_aliases_lang1: q.answer_aliases_lang1,
            answer_aliases_lang2: q.answer_aliases_lang2,
            time_limit_sec: q.time_limit_sec,
            points: q.points,
            // feat/quiz-bareme — le barème du client suit ses questions.
            ...(q.bareme !== null ? { bareme: q.bareme as Prisma.InputJsonValue } : {}),
            media_type: q.media_type,
            media_url: q.media_url,
            media_youtube_id: q.media_youtube_id,
            media_start_sec: q.media_start_sec,
            media_duration_sec: q.media_duration_sec,
          })),
        });
        return { set_id: setId!, debut, fin: debut + questions.length - 1, nombre: questions.length, theme: source.name };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    )
    .then((resultat) => {
      broadcastToSession(session.id, 'quizz:theme_added', resultat);
      return resultat;
    });
}

/**
 * fix/quiz-nombre-de-questions — « on ne voit pas combien de questions dans
 * le quiz ». Position de la question dans sa manche (questions contiguës de
 * même thème) et taille de la manche.
 */
async function compteManche(question: Question): Promise<{ numero_manche: number; total_manche: number }> {
  const toutes = await prisma.question.findMany({
    where: { set_id: question.set_id },
    orderBy: { position: 'asc' },
    select: { position: true, category: true },
  });
  const i = toutes.findIndex((q) => q.position === question.position);
  if (i < 0) return { numero_manche: 1, total_manche: 1 };
  let debut = i;
  while (debut > 0 && toutes[debut - 1]!.category === question.category) debut--;
  let fin = i;
  while (fin < toutes.length - 1 && toutes[fin + 1]!.category === question.category) fin++;
  return { numero_manche: i - debut + 1, total_manche: fin - debut + 1 };
}

/** Lance la question d'index donné (démarre la partie si elle attendait). */
export async function lancerQuestion(sessionId: string, index: number): Promise<unknown> {
  let session = await sessionQuizz(sessionId);
  if (!session.question_set_id) {
    throw new QuizzErreur('AUCUN_THEME', "Choisis d'abord un thème.");
  }
  if (session.status === 'WAITING') {
    const maj = await prisma.session.update({
      where: { id: sessionId },
      data: { status: 'PLAYING', started_at: new Date() },
    });
    broadcastToSession(sessionId, 'session:started', { session: maj });
    session = { ...session, ...maj };
  }
  const [set, question] = await Promise.all([
    prisma.questionSet.findUnique({ where: { id: session.question_set_id! }, select: { is_bilingual: true } }),
    findQuestionAtIndex(session.question_set_id!, index),
  ]);
  if (!set || !question) throw new QuizzErreur('NO_QUESTION', 'Question introuvable', 404);
  return demarrer(sessionId, question, set.is_bilingual, session.participants.map((p) => p.id));
}

async function demarrer(
  sessionId: string,
  question: Question,
  bilingue: boolean,
  participants: string[],
): Promise<unknown> {
  // feat/dessin-a-deviner — une question DRAWING a un dessinateur, qui ne
  // répond pas : il sort des réponses attendues (sinon « tout le monde a
  // répondu » n'arriverait jamais avant la fin du temps).
  let dessinateur: { id: string; pseudo: string } | null = null;
  if (question.type === PrismaQuestionType.DRAWING) {
    dessinateur = await choisirDessinateur(sessionId);
    if (!dessinateur) {
      throw new QuizzErreur('DESSIN_JOUEURS', 'Il faut au moins 2 joueurs pour le dessin.');
    }
  }
  clearAutoReveal(sessionId);
  fermerDessin(sessionId);
  fermerEcrireVoter(sessionId);
  const ecrireVoter = question.type === PrismaQuestionType.BLUFF || question.type === PrismaQuestionType.FUNNY;
  const lettre =
    question.type === PrismaQuestionType.PETIT_BAC ? tirerLettre(sessionId, question.position) : undefined;
  const compte = await compteManche(question);
  const state = buildAndBroadcastQuestion(
    sessionId,
    question,
    bilingue,
    dessinateur
      ? {
          ...compte,
          dessinateur: { participant_id: dessinateur.id, pseudo: dessinateur.pseudo },
          indice: masquerMot(question.answer_lang1),
        }
      : ecrireVoter
        ? { ...compte, etape: 'ecriture' }
        : lettre
          ? { ...compte, lettre }
          : compte,
  );
  setActiveQuestion(sessionId, {
    question_index: question.position,
    question_id: question.id,
    question_type: question.type as QuestionType,
    time_limit_ms: question.time_limit_sec * 1000,
    points: question.points,
    expected_participants: dessinateur ? participants.filter((p) => p !== dessinateur!.id) : participants,
  });
  if (ecrireVoter) {
    demarrerEcriture(
      sessionId,
      question.position,
      question.type as 'BLUFF' | 'FUNNY',
      question.type === PrismaQuestionType.BLUFF
        ? { answer_lang1: question.answer_lang1, answer_aliases_lang1: question.answer_aliases_lang1 }
        : null,
      participants,
    );
  }
  if (dessinateur) {
    demarrerDessin(
      sessionId,
      question.position,
      { answer_lang1: question.answer_lang1, answer_aliases_lang1: question.answer_aliases_lang1 },
      dessinateur,
    );
  }
  curseurs.set(sessionId, question.position);
  scheduleAutoReveal(sessionId, question.time_limit_sec * 1000, () => {
    void revealCurrentQuestion(sessionId);
  });
  return state;
}

/**
 * Question suivante. À la fin d'une manche, la partie N'EST PLUS TERMINÉE
 * d'office : on annonce la fin de manche, et l'animateur choisit un autre
 * thème ou termine lui-même la partie — comme au blind test.
 */
export async function questionSuivante(
  sessionId: string,
): Promise<{ state: unknown } | { fin_de_manche: true }> {
  const session = await sessionQuizz(sessionId);
  if (!session.question_set_id) throw new QuizzErreur('AUCUN_THEME', "Choisis d'abord un thème.");
  const active = getActiveQuestion(sessionId);
  // fix/quiz-apres-redemarrage — le curseur vit en mémoire : après un
  // redémarrage du serveur, « question suivante » repartait de la 1re
  // question. Les points déjà enregistrés disent jusqu'où on était allé.
  let precedente = active?.question_index ?? curseurs.get(sessionId);
  if (precedente === undefined) {
    const marques = await prisma.scoreEvent.aggregate({
      where: { session_id: sessionId },
      _max: { round_index: true },
    });
    precedente = marques._max.round_index ?? -1;
  }
  const question = await findQuestionAtIndex(session.question_set_id, precedente + 1);
  if (!question) {
    clearAutoReveal(sessionId);
    broadcastToSession(sessionId, 'quizz:block_ended', { derniere: precedente });
    return { fin_de_manche: true };
  }
  const set = await prisma.questionSet.findUnique({
    where: { id: session.question_set_id },
    select: { is_bilingual: true },
  });
  return {
    state: await demarrer(sessionId, question, set?.is_bilingual ?? false, session.participants.map((p) => p.id)),
  };
}

/**
 * feat/quiz-pause — met en pause ou reprend la question en cours. Le chrono
 * se fige (le serveur ne révèle plus la réponse à la fin du temps) et les
 * réponses sont refusées pendant la pause. Pour les questions simples
 * (choix, vrai/faux, réponse libre, juste prix) ; les jeux (dessin, bluff,
 * réponse drôle, P'tit Bac) ont leurs propres étapes.
 */
export async function basculerPause(
  sessionId: string,
  pause: boolean,
): Promise<{ en_pause: boolean; restant_ms: number; started_at?: string }> {
  await sessionQuizz(sessionId);
  const active = getActiveQuestion(sessionId);
  if (!active || active.phase !== 'asking') {
    throw new QuizzErreur('PAS_DE_QUESTION', "Aucune question en cours à mettre en pause.");
  }
  if (!['MCQ', 'TRUE_FALSE', 'FREE_TEXT', 'ESTIMATION'].includes(active.question_type)) {
    throw new QuizzErreur('PAUSE_IMPOSSIBLE', 'La pause ne marche pas pendant ce jeu.');
  }
  if (pause) {
    const restant = pauserQuestion(sessionId);
    if (restant === null) throw new QuizzErreur('DEJA_EN_PAUSE', 'Le jeu est déjà en pause.');
    clearAutoReveal(sessionId);
    const msg = { question_index: active.question_index, en_pause: true, restant_ms: restant };
    broadcastToSession(sessionId, 'quizz:pause', msg);
    return msg;
  }
  const reprise = reprendreQuestion(sessionId);
  if (!reprise) throw new QuizzErreur('PAS_EN_PAUSE', "Le jeu n'est pas en pause.");
  scheduleAutoReveal(sessionId, reprise.restant_ms, () => {
    void revealCurrentQuestion(sessionId);
  });
  const msg = {
    question_index: active.question_index,
    en_pause: false,
    restant_ms: reprise.restant_ms,
    started_at: reprise.started_at,
  };
  broadcastToSession(sessionId, 'quizz:pause', msg);
  return msg;
}

/** Révéler la réponse maintenant (sans attendre la fin du temps). */
export async function revelerQuestion(sessionId: string): Promise<void> {
  await sessionQuizz(sessionId);
  await revealCurrentQuestion(sessionId);
}

/**
 * Thèmes proposés : les packs officiels publics, avec le nombre de questions
 * par niveau — et, en tête, les quiz de l'établissement (`perso: true`).
 */
export interface ThemePropose {
  id: string;
  nom_fr: string;
  nom_en: string;
  categorie: string | null;
  /**
   * feat/back-office-en-familles — la famille de jeu : le choix du thème les
   * présente dans trois onglets (Quiz, Jeux de salon, Blind test simple).
   */
  famille: 'quiz' | 'jeux' | 'blind_test';
  /** Blind test simple : la rubrique de la playlist (Époques, Genres…). */
  groupe_fr?: string;
  groupe_en?: string;
  niveaux: Record<string, number>;
  total: number;
  perso?: boolean;
}

export type FamilleDeJeu = ThemePropose['famille'];

/** La famille de jeu d'où vient la partie (carte du back-office) ; quiz par défaut. */
export async function familleDeLaPartie(sessionId: string): Promise<FamilleDeJeu> {
  const s = await prisma.session.findUnique({ where: { id: sessionId }, select: { famille: true } });
  return s?.famille === 'jeux' || s?.famille === 'blind_test' ? s.famille : 'quiz';
}

export async function listerThemes(sessionId?: string): Promise<ThemePropose[]> {
  const session = sessionId
    ? await prisma.session.findUnique({ where: { id: sessionId }, select: { establishment_id: true } })
    : null;
  const [perso, officiels, playlists] = await Promise.all([
    session ? quizPersoDe(session.establishment_id) : Promise.resolve([]),
    listerPacksOfficiels(),
    listerPlaylistsBlindTestSimple(),
  ]);
  return [
    ...perso.map((x) => ({
      id: x.id,
      nom_fr: x.name,
      nom_en: x.name,
      categorie: null,
      famille: 'quiz' as const,
      niveaux: { EASY: 0, MEDIUM: 0, EXPERT: 0 },
      total: x._count.questions,
      perso: true,
    })),
    ...officiels.map((o) => ({ ...o, famille: o.categorie === 'jeux' ? ('jeux' as const) : ('quiz' as const) })),
    ...playlists,
  ];
}

async function listerPacksOfficiels(): Promise<
  Array<{ id: string; nom_fr: string; nom_en: string; categorie: string | null; niveaux: Record<string, number>; total: number }>
> {
  const packs = await prisma.officialQuizPack.findMany({
    where: { visibility: 'public' },
    orderBy: [{ category: 'asc' }, { name_fr: 'asc' }],
    select: { id: true, name_fr: true, name_en: true, category: true },
  });
  const comptes = await prisma.officialQuizQuestion.groupBy({
    by: ['pack_id', 'difficulty'],
    _count: { _all: true },
  });
  return packs.map((p) => {
    const niveaux: Record<string, number> = { EASY: 0, MEDIUM: 0, EXPERT: 0 };
    for (const c of comptes) if (c.pack_id === p.id) niveaux[c.difficulty] = c._count._all;
    return {
      id: p.id,
      nom_fr: p.name_fr,
      nom_en: p.name_en,
      categorie: p.category,
      niveaux,
      total: niveaux.EASY! + niveaux.MEDIUM! + niveaux.EXPERT!,
    };
  });
}

/** À appeler quand la partie se termine : le curseur ne sert plus. */
export function oublierQuizz(sessionId: string): void {
  curseurs.delete(sessionId);
}
