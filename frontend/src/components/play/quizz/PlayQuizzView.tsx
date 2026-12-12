/**
 * <PlayQuizzView /> — vue tel joueur pour les sessions Tutti Quizz.
 *
 * Phases gérées :
 *   - waitingNextQuestion : pas de question active (entre 2 questions ou avant
 *                           la 1ère). On affiche un placeholder.
 *   - asking              : UI de réponse adaptée au QuestionType.
 *   - submitted           : réponse envoyée, on attend le reveal.
 *   - revealed            : on affiche le résultat (correct / score) et la
 *                           bonne réponse. On reste là jusqu'à la prochaine.
 */

import { aUnExtrait } from '../../../lib/useExtraitQuiz.js';
import { imageDeLaQuestion } from '../../../lib/imageQuestion.js';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Socket } from 'socket.io-client';
import type { CurrentQuestionState, DetailsBac, DetailsVote, QuestionType } from '@tutti/shared';
import { Button, Card, Badge } from '../../ui/index.js';
import { repriseQuizz, submitQuizzAnswer } from '../../../lib/sessions.js';
import { appliquerPause, tempsRestantMs, type MessagePause } from '../../../lib/quizPause.js';
import { MasterQuizzMenu } from './MasterQuizzMenu.js';
import { estCorrigeable, libelleReponse } from '../../quizz/CorrectionReponses.js';
import { DessinJoueur } from '../../dessin/DessinJoueur.js';
import { EcrireVoterJoueur } from '../../jeux/EcrireVoterJoueur.js';
import { BacJoueur } from '../../jeux/BacJoueur.js';
import { Icone } from '../../ui/Icone.js';

interface RevealResult {
  participant_id: string;
  pseudo: string;
  team_id: string | null;
  is_correct: boolean;
  answered_at_ms: number;
  score: number;
  submitted: string;
  /** Équipes : un coéquipier avait déjà trouvé, cette bonne réponse ne marque pas. */
  equipe_deja_marque?: boolean;
  /** feat/quiz-bareme — points changés par l'animateur. */
  corrige?: boolean;
}

interface QuizzReveal {
  question_index: number;
  reveal: { answer: string; answer_alt?: string };
  results: RevealResult[];
  /** feat/jeux-de-salon — détail des votes ou des grilles. */
  details?: DetailsVote | DetailsBac | null;
}

interface Props {
  socket: Socket | null;
  sessionId: string;
  participantId: string;
  token: string;
  pseudo: string;
  /** true si le joueur a été désigné master (mode B → contrôles visibles). */
  isMaster?: boolean;
  /** Status de la session (WAITING / PLAYING / ENDED). */
  sessionStatus?: 'WAITING' | 'PLAYING' | 'ENDED';
  /** Animateur seul : il voit la question mais ne répond pas. */
  animateurSeul?: boolean;
  /** Manette : ouvrir l'ajustement des points. */
  onAdjustPoints?: () => void;
}

type LocalPhase = 'waitingNextQuestion' | 'asking' | 'submitted' | 'revealed';

export function PlayQuizzView({
  socket,
  sessionId,
  participantId,
  token,
  pseudo: _pseudo,
  isMaster = false,
  sessionStatus = 'PLAYING',
  animateurSeul = false,
  onAdjustPoints,
}: Props): JSX.Element {
  const { t } = useTranslation();

  const [activeQuestion, setActiveQuestion] = useState<CurrentQuestionState | null>(null);
  const [localPhase, setLocalPhase] = useState<LocalPhase>('waitingNextQuestion');
  const [submittedValue, setSubmittedValue] = useState<string | null>(null);
  const [reveal, setReveal] = useState<QuizzReveal | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // feat/quiz-comme-le-blind-test — fin de manche : la manette propose un
  // nouveau thème (gardé ici : le menu est remonté à chaque phase).
  const [finDeManche, setFinDeManche] = useState(false);

  const enCoursRef = useRef(false);
  const reprendre = useCallback(async (): Promise<void> => {
    if (enCoursRef.current) return;
    enCoursRef.current = true;
    try {
      const r = await repriseQuizz(sessionId, token);
      if (!r.state) return;
      const etat = r.state;
      setActiveQuestion((avant) => {
        // Nouvelle question (ou première connaissance) : on repart propre.
        if (!avant || avant.question_index !== etat.question_index) {
          setSubmittedValue(r.ma_reponse);
          setError(null);
          setFinDeManche(false);
        } else if (r.ma_reponse !== null) {
          setSubmittedValue(r.ma_reponse);
        }
        return etat;
      });
      if (r.revelation) {
        setReveal(r.revelation as QuizzReveal);
        setLocalPhase('revealed');
      } else {
        setReveal(null);
        setLocalPhase(r.ma_reponse !== null ? 'submitted' : 'asking');
      }
    } catch {
      /* réseau encore absent : le prochain retour réessaiera */
    } finally {
      enCoursRef.current = false;
    }
  }, [sessionId, token]);

  // ── Sockets ──────────────────────────────────────────────────────────────
  useEffect(() => {
    if (!socket) return;

    const onStart = (msg: { state: CurrentQuestionState }): void => {
      setActiveQuestion(msg.state);
      setLocalPhase('asking');
      setSubmittedValue(null);
      setReveal(null);
      setError(null);
      setFinDeManche(false);
    };
    const onBlockEnded = (): void => setFinDeManche(true);
    const onRevealed = (msg: QuizzReveal): void => {
      setReveal(msg);
      setLocalPhase('revealed');
      // La manette passe à « Question suivante » (elle restait sur « Révéler »).
      setActiveQuestion((q) =>
        q && q.question_index === msg.question_index
          ? { ...q, phase: 'revealed', reveal: msg.reveal }
          : q,
      );
    };

    socket.on('quizz:question_start', onStart);
    socket.on('quizz:question_revealed', onRevealed);
    socket.on('quizz:block_ended', onBlockEnded);
    // feat/quiz-pause — le chrono se fige / repart.
    const onPause = (m: MessagePause): void => setActiveQuestion((q) => appliquerPause(q, m));
    socket.on('quizz:pause', onPause);
    // Socket reconnecté : on a pu manquer la question ou la réponse.
    const surConnexion = (): void => void reprendre();
    socket.on('connect', surConnexion);

    return () => {
      socket.off('quizz:question_start', onStart);
      socket.off('quizz:question_revealed', onRevealed);
      socket.off('quizz:block_ended', onBlockEnded);
      socket.off('quizz:pause', onPause);
      socket.off('connect', surConnexion);
    };
  }, [socket, reprendre]);

  // fix/quiz-telephone-qui-decroche — Thomas, 08/11 : « si on sort de la page,
  // cela met du temps à se reconnecter ou ne voit pas, et on ne peut pas
  // répondre ». Le téléphone n'apprenait la question que par le socket : un
  // écran en veille au moment du lancement restait « en attente ». Au
  // montage, au retour sur la page et à chaque reconnexion, on redemande la
  // question en cours au serveur.
  useEffect(() => {
    void reprendre();
    const auRetour = (): void => {
      if (document.visibilityState === 'visible') void reprendre();
    };
    document.addEventListener('visibilitychange', auRetour);
    window.addEventListener('focus', auRetour);
    window.addEventListener('online', auRetour);
    return () => {
      document.removeEventListener('visibilitychange', auRetour);
      window.removeEventListener('focus', auRetour);
      window.removeEventListener('online', auRetour);
    };
  }, [reprendre]);

  // ── Submit ──────────────────────────────────────────────────────────────
  const submit = async (value: string): Promise<void> => {
    if (busy || localPhase !== 'asking') return;
    setBusy(true);
    setError(null);
    try {
      await submitQuizzAnswer(sessionId, token, value);
      setSubmittedValue(value);
      setLocalPhase('submitted');
    } catch (e: unknown) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  // ── Phase dérivée pour MasterQuizzMenu ─────────────────────────────────
  const masterPhase: 'waiting' | 'asking' | 'revealed' | 'no-active' | 'ended' =
    sessionStatus === 'ENDED'
      ? 'ended'
      : !activeQuestion
        ? sessionStatus === 'WAITING'
          ? 'waiting'
          : 'no-active'
        : activeQuestion.phase === 'revealed'
          ? 'revealed'
          : 'asking';

  // feat/quiz-bareme — l'animateur corrige les réponses depuis son téléphone.
  const correction =
    isMaster &&
    activeQuestion &&
    reveal &&
    reveal.question_index === activeQuestion.question_index &&
    estCorrigeable(activeQuestion.type)
      ? {
          reponses: reveal.results.map((r) => ({
            ...r,
            submitted: libelleReponse(activeQuestion.type, activeQuestion.choices, r.submitted),
          })),
          pointsPossibles: activeQuestion.points_possibles ?? [activeQuestion.points, 0],
        }
      : null;

  // ── Render ──────────────────────────────────────────────────────────────

  if (localPhase === 'waitingNextQuestion' || !activeQuestion) {
    return (
      <div className="space-y-3">
        <Card tone="cream" size="md" className="text-center">
          <p className="font-display text-2xl mb-2">{t('playQuizz.waitingNextQuestion')}</p>
          <p className="font-editorial italic text-ink-soft text-sm">
            {t('playQuizz.waitingHint')}
          </p>
        </Card>
        {isMaster && (
          <MasterQuizzMenu
            sessionId={sessionId}
            token={token}
            phase={masterPhase}
            finDeManche={finDeManche}
            onAdjustPoints={onAdjustPoints}
            correction={correction}
          />
        )}
      </div>
    );
  }

  // Si la phase serveur a basculé revealed (ex : reconnect après reveal),
  // on veut afficher le revealed.
  const phaseToRender: LocalPhase = activeQuestion.phase === 'revealed' ? 'revealed' : localPhase;

  if (phaseToRender === 'revealed') {
    return (
      <div className="space-y-3">
        <RevealedView
          question={activeQuestion}
          reveal={reveal}
          myParticipantId={participantId}
          mySubmitted={submittedValue}
        />
        {isMaster && (
          <MasterQuizzMenu
            sessionId={sessionId}
            token={token}
            phase={masterPhase}
            finDeManche={finDeManche}
            onAdjustPoints={onAdjustPoints}
            correction={correction}
          />
        )}
      </div>
    );
  }

  // feat/jeux-de-salon — Bluff / Réponse drôle / P'tit Bac ont leur vue.
  if (
    activeQuestion.type === 'BLUFF' ||
    activeQuestion.type === 'FUNNY' ||
    activeQuestion.type === 'PETIT_BAC'
  ) {
    return (
      <div className="space-y-3">
        {activeQuestion.type === 'PETIT_BAC' ? (
          <BacJoueur sessionId={sessionId} token={token} question={activeQuestion} />
        ) : (
          <EcrireVoterJoueur
            socket={socket}
            sessionId={sessionId}
            token={token}
            question={activeQuestion}
          />
        )}
        {isMaster && (
          <MasterQuizzMenu
            sessionId={sessionId}
            token={token}
            phase={masterPhase}
            finDeManche={finDeManche}
            onAdjustPoints={onAdjustPoints}
            correction={correction}
          />
        )}
      </div>
    );
  }

  // feat/dessin-a-deviner — le dessin a sa propre vue : le dessinateur
  // dessine, les autres proposent autant de fois qu'ils veulent.
  if (activeQuestion.type === 'DRAWING') {
    return (
      <div className="space-y-3">
        <DessinJoueur
          socket={socket}
          sessionId={sessionId}
          participantId={participantId}
          token={token}
          question={activeQuestion}
        />
        {isMaster && (
          <MasterQuizzMenu
            sessionId={sessionId}
            token={token}
            phase={masterPhase}
            finDeManche={finDeManche}
            onAdjustPoints={onAdjustPoints}
            correction={correction}
          />
        )}
      </div>
    );
  }

  // fix/quiz-animateur-seul — l'animateur seul suit la question sans répondre.
  if (animateurSeul) {
    return (
      <div className="space-y-3">
        <QuestionHeader question={activeQuestion} />
        <Card tone="cream" size="sm" className="text-center">
          <p className="font-display text-xl">{t('playQuizz.animateurSeul')}</p>
          <p className="font-editorial italic text-ink-soft text-sm mt-1">
            {t('playQuizz.animateurSeulHint')}
          </p>
        </Card>
        {isMaster && (
          <MasterQuizzMenu
            sessionId={sessionId}
            token={token}
            phase={masterPhase}
            finDeManche={finDeManche}
            onAdjustPoints={onAdjustPoints}
            correction={correction}
            enPause={!!activeQuestion.en_pause}
            pausable={estPausable(activeQuestion)}
          />
        )}
      </div>
    );
  }

  // Asking ou submitted : on affiche l'UI mais désactivée si déjà répondu.
  return (
    <div className="space-y-3">
      <QuestionHeader question={activeQuestion} />
      {/* feat/quiz-pause — on ne répond pas pendant la pause. */}
      {activeQuestion.en_pause && (
        <Card tone="lemon" size="sm" className="text-center">
          <p className="font-display text-xl">{t('hostQuizz.enPause')}</p>
          <p className="font-editorial italic text-ink-soft text-sm mt-1">
            {t('hostQuizz.enPauseHint')}
          </p>
        </Card>
      )}
      <AnswerUI
        question={activeQuestion}
        disabled={localPhase !== 'asking' || busy || !!activeQuestion.en_pause}
        submittedValue={submittedValue}
        onSubmit={(v) => void submit(v)}
      />
      {phaseToRender === 'submitted' && (
        <Card tone="basil" size="sm" className="text-center">
          <p className="font-display text-xl">{t('playQuizz.submitted')}</p>
          <p className="font-editorial italic text-ink-soft text-sm mt-1">
            {t('playQuizz.submittedHint')}
          </p>
        </Card>
      )}
      {error && (
        <p role="alert" className="text-raspberry text-sm text-center">
          {error}
        </p>
      )}
      {isMaster && (
        <MasterQuizzMenu
          sessionId={sessionId}
          token={token}
          phase={masterPhase}
          finDeManche={finDeManche}
          onAdjustPoints={onAdjustPoints}
          correction={correction}
          enPause={!!activeQuestion.en_pause}
          pausable={estPausable(activeQuestion)}
        />
      )}
    </div>
  );
}

function estPausable(q: CurrentQuestionState): boolean {
  return ['MCQ', 'TRUE_FALSE', 'FREE_TEXT', 'ESTIMATION'].includes(q.type);
}

// ── Header ────────────────────────────────────────────────────────────────

function QuestionHeader({ question }: { question: CurrentQuestionState }): JSX.Element {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 200);
    return () => window.clearInterval(id);
  }, []);
  const remainingMs = tempsRestantMs(question, now);
  const elapsedMs = question.time_limit_sec * 1000 - remainingMs;
  const remainingSec = Math.ceil(remainingMs / 1000);
  const ratio = Math.min(1, elapsedMs / (question.time_limit_sec * 1000));
  const tone = ratio > 0.75 ? 'bg-raspberry' : ratio > 0.5 ? 'bg-lemon' : 'bg-basil';

  return (
    <Card tone="cream" size="md">
      <div className="flex items-center gap-2 mb-2 flex-wrap">
        <Badge tone="ink" tilt={-2}>
          {question.numero_manche && question.total_manche
            ? `${question.numero_manche} / ${question.total_manche}`
            : `#${question.question_index + 1}`}
        </Badge>
        <Badge tone="spritz" tilt={1}>
          {question.type.replace('_', ' ')}
        </Badge>
        <span className="ml-auto font-mono text-2xl font-bold tabular-nums">
          {question.en_pause && <Icone nom="pause" />} {remainingSec}s
        </span>
      </div>
      <div className="w-full h-2 border-2 border-hairline rounded overflow-hidden bg-cream-2 mb-3">
        <div
          className={`h-full transition-[width] ${tone}`}
          style={{ width: `${Math.max(0, 100 - Math.round(ratio * 100))}%` }}
        />
      </div>
      <p className="font-display text-2xl leading-tight whitespace-pre-line">{question.text}</p>
      {question.text_alt && (
        <p className="font-editorial italic text-base text-ink-soft mt-1">{question.text_alt}</p>
      )}
      {/* feat/quiz-photo — la photo de la question, aussi sur le téléphone. Sa
          hauteur suit celle de l'écran : sur un petit téléphone elle rétrécit
          (84 px au moins) pour que les réponses restent visibles sans défiler. */}
      {imageDeLaQuestion(question) && (
        <img
          src={imageDeLaQuestion(question) ?? undefined}
          alt=""
          className="mt-3 mx-auto max-w-full object-contain rounded-xl max-h-[clamp(84px,calc(100vh-570px),30vh)] supports-[height:100dvh]:max-h-[clamp(84px,calc(100dvh-570px),30dvh)]"
          data-testid="tel-photo"
        />
      )}
    </Card>
  );
}

// ── Answer UI par type ────────────────────────────────────────────────────

function AnswerUI({
  question,
  disabled,
  submittedValue,
  onSubmit,
}: {
  question: CurrentQuestionState;
  disabled: boolean;
  submittedValue: string | null;
  onSubmit: (value: string) => void;
}): JSX.Element {
  const type: QuestionType = question.type;
  if (type === 'MCQ') {
    return (
      <McqAnswer
        choices={question.choices}
        choicesAlt={question.choices_alt}
        disabled={disabled}
        submittedValue={submittedValue}
        onSubmit={onSubmit}
      />
    );
  }
  if (type === 'TRUE_FALSE') {
    return (
      <TrueFalseAnswer disabled={disabled} submittedValue={submittedValue} onSubmit={onSubmit} />
    );
  }
  if (type === 'FREE_TEXT') {
    return (
      <FreeTextAnswer
        disabled={disabled}
        submittedValue={submittedValue}
        onSubmit={onSubmit}
        longueurMax={question.reponses_visibles ? 200 : 120}
      />
    );
  }
  return (
    <EstimationAnswer
      min={question.estimation_min ?? 0}
      max={question.estimation_max ?? 100}
      unit={question.estimation_unit}
      disabled={disabled}
      submittedValue={submittedValue}
      onSubmit={onSubmit}
    />
  );
}

function McqAnswer({
  choices,
  choicesAlt,
  disabled,
  submittedValue,
  onSubmit,
}: {
  choices: string[];
  choicesAlt?: string[];
  disabled: boolean;
  submittedValue: string | null;
  onSubmit: (value: string) => void;
}): JSX.Element {
  return (
    <ul className="space-y-2">
      {choices.map((choice, idx) => {
        const isSelected = submittedValue === String(idx);
        return (
          <li key={idx}>
            <button
              type="button"
              onClick={() => onSubmit(String(idx))}
              disabled={disabled}
              aria-pressed={isSelected}
              className={`w-full flex items-center gap-3 p-4 border-2 border-hairline rounded text-left font-medium transition-colors ${
                isSelected
                  ? 'bg-basil text-ink shadow-pop-sm'
                  : disabled
                    ? 'bg-cream-2 opacity-60 cursor-not-allowed'
                    : 'bg-cream hover:bg-cream-2 active:translate-y-0.5'
              }`}
            >
              <span className="font-display text-2xl shrink-0 w-8">
                {String.fromCharCode(65 + idx)}
              </span>
              <div className="flex-1 min-w-0">
                <p className="text-base break-words">{choice}</p>
                {choicesAlt && choicesAlt[idx] && (
                  <p className="font-editorial italic text-sm text-ink-soft break-words">
                    {choicesAlt[idx]}
                  </p>
                )}
              </div>
              {isSelected && <span className="text-2xl">✓</span>}
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function TrueFalseAnswer({
  disabled,
  submittedValue,
  onSubmit,
}: {
  disabled: boolean;
  submittedValue: string | null;
  onSubmit: (value: string) => void;
}): JSX.Element {
  const { t } = useTranslation();
  return (
    <div className="grid grid-cols-2 gap-3">
      {(['true', 'false'] as const).map((opt) => {
        const isSelected = submittedValue === opt;
        return (
          <button
            key={opt}
            type="button"
            onClick={() => onSubmit(opt)}
            disabled={disabled}
            aria-pressed={isSelected}
            className={`p-6 border-2 border-hairline rounded font-display text-3xl transition-colors ${
              isSelected
                ? opt === 'true'
                  ? 'bg-basil text-ink shadow-pop-sm'
                  : 'bg-raspberry text-white shadow-pop-sm'
                : disabled
                  ? 'bg-cream-2 opacity-60 cursor-not-allowed'
                  : 'bg-cream active:translate-y-0.5 hover:bg-cream-2'
            }`}
          >
            {opt === 'true' ? `✓ ${t('quizz.tfTrue')}` : `✗ ${t('quizz.tfFalse')}`}
          </button>
        );
      })}
    </div>
  );
}

function FreeTextAnswer({
  disabled,
  submittedValue,
  onSubmit,
  longueurMax = 120,
}: {
  disabled: boolean;
  submittedValue: string | null;
  onSubmit: (value: string) => void;
  /** feat/quiz-bareme — une réponse drôle a besoin d'une phrase entière. */
  longueurMax?: number;
}): JSX.Element {
  const { t } = useTranslation();
  const [text, setText] = useState(submittedValue ?? '');
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (!text.trim()) return;
        onSubmit(text.trim());
      }}
      className="space-y-3"
    >
      <input
        type="text"
        value={text}
        onChange={(e) => setText(e.target.value)}
        disabled={disabled}
        autoFocus
        placeholder={t('playQuizz.freeTextPlaceholder')}
        maxLength={longueurMax}
        className="w-full px-4 py-3 border-2 border-hairline rounded text-lg font-medium bg-cream focus:bg-cream-3"
      />
      <Button type="submit" disabled={disabled || !text.trim()} size="lg" className="w-full">
        {t('playQuizz.send')}
      </Button>
    </form>
  );
}

function EstimationAnswer({
  min,
  max,
  unit,
  disabled,
  submittedValue,
  onSubmit,
}: {
  min: number;
  max: number;
  unit?: string;
  disabled: boolean;
  submittedValue: string | null;
  onSubmit: (value: string) => void;
}): JSX.Element {
  const { t } = useTranslation();
  const initial =
    submittedValue !== null && !Number.isNaN(Number.parseFloat(submittedValue))
      ? Number.parseFloat(submittedValue)
      : Math.round((min + max) / 2);
  const [value, setValue] = useState(initial);
  return (
    <div className="space-y-3">
      <div className="text-center">
        <p className="font-display text-5xl">
          {value.toLocaleString(undefined, { maximumFractionDigits: 2 })} {unit ?? ''}
        </p>
        <p className="font-mono text-xs text-ink-soft mt-1">
          {min} {unit ?? ''} ↔ {max} {unit ?? ''}
        </p>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        // fix/juste-prix-decimales — un prix à 0,45 $ ou 1,52 € n'était pas
        // atteignable : le pas était arrondi à 1 au minimum.
        step={max - min >= 100 ? Math.round((max - min) / 100) : (max - min) / 100}
        value={value}
        onChange={(e) => setValue(Math.round(Number.parseFloat(e.target.value) * 100) / 100)}
        disabled={disabled}
        className="w-full h-3 accent-spritz"
      />
      <Button
        onClick={() => onSubmit(String(value))}
        disabled={disabled}
        size="lg"
        className="w-full"
      >
        {t('playQuizz.send')}
      </Button>
    </div>
  );
}

// ── Revealed ──────────────────────────────────────────────────────────────

function RevealedView({
  question,
  reveal,
  myParticipantId,
  mySubmitted,
}: {
  question: CurrentQuestionState;
  reveal: QuizzReveal | null;
  myParticipantId: string;
  mySubmitted: string | null;
}): JSX.Element {
  const { t } = useTranslation();
  const myResult = reveal?.results.find((r) => r.participant_id === myParticipantId);
  const isCorrect = myResult?.is_correct ?? false;
  const score = myResult?.score ?? 0;
  const myRank = reveal?.results.findIndex((r) => r.participant_id === myParticipantId) ?? -1;

  const tone = isCorrect ? 'basil' : 'raspberry';
  // feat/blind-test-simple — pour un extrait, la réponse donne le titre ET l'interprète.
  const correctAnswerDisplay =
    aUnExtrait(question) && reveal?.reveal.answer_alt
      ? reveal.reveal.answer_alt
      : displayAnswer(reveal?.reveal.answer ?? null, question.type);

  // feat/jeux-de-salon — ici pas de « bonne / mauvaise réponse » : on dit ce
  // que le joueur marque, et pourquoi.
  if (question.type === 'BLUFF' || question.type === 'FUNNY' || question.type === 'PETIT_BAC') {
    const details = reveal?.details ?? null;
    let ligne = '';
    if (details?.kind === 'vote') {
      const moi = myResult?.pseudo;
      const mien = details.choix.find((c) => !!moi && c.auteurs.includes(moi));
      ligne =
        question.type === 'BLUFF'
          ? t('jeux.revealBluff', {
              verite: reveal?.reveal.answer ?? '—',
              n: mien?.votants.length ?? 0,
            })
          : t('jeux.revealDrole', { n: mien?.votants.length ?? 0 });
    } else if (details?.kind === 'bac') {
      const l = details.lignes.find((x) => x.participant_id === myParticipantId);
      ligne = t('jeux.revealBac', { n: l?.total ?? 0 });
    }
    return (
      <Card tone={score > 0 ? 'basil' : 'cream'} size="md" className="text-center">
        <p className="font-display text-4xl">{score > 0 ? `+${score} pts` : '0 pt'}</p>
        {ligne && <p className="font-editorial italic mt-2">{ligne}</p>}
        {myRank >= 0 && (
          <p className="font-mono text-xs uppercase tracking-wider mt-2">
            {t('playQuizz.rankOnQuestion', { rank: myRank + 1 })}
          </p>
        )}
      </Card>
    );
  }

  // feat/quiz-bareme — « la réponse la plus drôle » : ni bonne ni mauvaise
  // réponse. On dit au joueur ce qu'il marque ; l'animateur peut encore choisir.
  if (question.reponses_visibles) {
    return (
      <Card tone={score > 0 ? 'basil' : 'cream'} size="md" className="text-center">
        <p className="font-display text-4xl">{score > 0 ? `+${score} pts` : '0 pt'}</p>
        {myResult?.equipe_deja_marque && (
          <p className="font-editorial italic mt-1">{t('playQuizz.equipeDejaMarque')}</p>
        )}
        {mySubmitted !== null && (
          <p className="font-editorial italic text-sm mt-2 [overflow-wrap:anywhere]">
            {t('playQuizz.yourAnswer', { value: mySubmitted })}
          </p>
        )}
      </Card>
    );
  }

  // feat/dessin-a-deviner — le dessinateur n'a pas « répondu » : on lui dit
  // combien de joueurs ont trouvé son dessin et ce qu'il marque.
  if (question.type === 'DRAWING' && question.dessinateur?.participant_id === myParticipantId) {
    const trouveurs = (reveal?.results ?? []).filter(
      (r) => r.participant_id !== myParticipantId && r.is_correct,
    ).length;
    return (
      <Card tone={trouveurs > 0 ? 'basil' : 'cream'} size="md" className="text-center">
        <p className="font-mono text-xs uppercase tracking-wider mb-1">{t('dessin.tonDessin')}</p>
        <p className="font-display text-3xl mb-1">{correctAnswerDisplay}</p>
        <p className="font-editorial italic">{t('dessin.trouvePar', { count: trouveurs })}</p>
        {score > 0 && <p className="font-display text-3xl mt-1">+{score} pts</p>}
      </Card>
    );
  }

  return (
    <div className="space-y-3">
      <Card tone={tone as 'basil' | 'raspberry'} size="md" className="text-center">
        <p className="font-display text-4xl mb-1">
          {isCorrect ? `${t('playQuizz.correct')}` : `${t('playQuizz.wrong')}`}
        </p>
        {isCorrect && score > 0 && <p className="font-display text-3xl">+{score} pts</p>}
        {isCorrect && myResult?.equipe_deja_marque && (
          <p className="font-editorial italic mt-1">{t('playQuizz.equipeDejaMarque')}</p>
        )}
        {!isCorrect && question.type === 'ESTIMATION' && score > 0 && (
          <p className="font-display text-3xl">+{score} pts</p>
        )}
        {myRank >= 0 && (
          <p className="font-mono text-xs uppercase tracking-wider mt-2">
            {t('playQuizz.rankOnQuestion', { rank: myRank + 1 })}
          </p>
        )}
      </Card>

      <Card tone="cream" size="sm">
        <p className="font-mono text-xs uppercase tracking-wider text-ink-soft mb-1">
          {t('playQuizz.correctAnswerLabel')}
        </p>
        <p className="font-display text-2xl">{correctAnswerDisplay}</p>
        {mySubmitted !== null && (
          <p className="font-editorial italic text-sm text-ink-soft mt-2">
            {t('playQuizz.yourAnswer', { value: displayUserAnswer(mySubmitted, question) })}
          </p>
        )}
      </Card>
    </div>
  );
}

function displayAnswer(raw: string | null, type: QuestionType): string {
  if (raw === null) return '—';
  if (type === 'TRUE_FALSE') return raw === 'true' ? '✓ Vrai' : '✗ Faux';
  if (type === 'ESTIMATION') {
    try {
      const meta = JSON.parse(raw) as { target: number; unit?: string };
      return `${meta.target}${meta.unit ? ` ${meta.unit}` : ''}`;
    } catch {
      return raw;
    }
  }
  return raw;
}

function displayUserAnswer(value: string, question: CurrentQuestionState): string {
  if (question.type === 'MCQ') {
    const idx = Number.parseInt(value, 10);
    if (!Number.isNaN(idx) && idx >= 0 && idx < question.choices.length) {
      return `${String.fromCharCode(65 + idx)} — ${question.choices[idx]}`;
    }
  }
  if (question.type === 'TRUE_FALSE') return value === 'true' ? '✓ Vrai' : '✗ Faux';
  return value;
}
