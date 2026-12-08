/**
 * <HostQuizzView /> — vue host pour les sessions Tutti Quizz (étape 15).
 *
 * Affichée par HostPage quand session.game_type === 'QUIZZ'.
 *
 * États possibles :
 *   - waiting        : la session n'a pas démarré (status=WAITING)
 *   - noActiveQuestion : status=PLAYING mais aucune question lancée
 *                       (juste après startSession ou avant prochaine)
 *   - asking         : question en cours, timer running
 *   - revealed       : réponse révélée + leaderboard
 *   - ended          : session terminée
 *
 * feat/quiz-comme-le-blind-test — comme le blind test : la partie d'abord
 * (QR code, joueurs, manette), puis on choisit un THÈME et un niveau ; ses
 * questions s'ajoutent à la partie. En fin de manche, on choisit un autre
 * thème ou on termine. La partie n'est plus jamais tuée par un choix de thème.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import type { Socket } from 'socket.io-client';
import type {
  CumulativeScore,
  CurrentQuestionState,
  Participant,
  QuestionSetWithQuestions,
  Session,
  SessionWithParticipants,
} from '@tutti/shared';
import {
  ajouterThemeQuiz,
  endSession,
  listerThemesQuiz,
  repriseQuizz,
  getSession,
  pauseQuiz,
  hidePodium,
  nextQuestion,
  playQuestion,
  revealQuestion,
  corrigerReponseQuizz,
  startSession,
} from '../lib/sessions.js';
import { getShareableOrigin } from '../lib/platform.js';
import { QRCode } from '../components/host/QRCode.js';
import { ChoixThemeQuiz } from '../components/quizz/ChoixThemeQuiz.js';
import { useExtraitQuiz } from '../lib/useExtraitQuiz.js';
import { getQuestionSet } from '../lib/questionSets.js';
import { Button, Card, TitleHandwritten, Underline } from '../components/ui/index.js';
import { QuestionConsole } from '../components/host/quizz/QuestionConsole.js';
import { QuizzAnswersList } from '../components/host/quizz/QuizzAnswersList.js';
import { PlayersPanel } from '../components/host/PlayersPanel.js';
import { appliquerPause, type MessagePause } from '../lib/quizPause.js';
import { TvCastButton } from '../components/host/TvCastButton.js';
import { Icone, Rang } from '../components/ui/Icone.js';

interface QuizzReveal {
  question_index: number;
  reveal: { answer: string; answer_alt?: string };
  results: Array<{
    participant_id: string;
    pseudo: string;
    team_id: string | null;
    is_correct: boolean;
    answered_at_ms: number;
    score: number;
    submitted: string;
    corrige?: boolean;
    equipe_deja_marque?: boolean;
  }>;
  /** feat/jeux-de-salon — détail des votes ou des grilles. */
  details?: import('@tutti/shared').DetailsVote | import('@tutti/shared').DetailsBac | null;
}

interface Props {
  session: SessionWithParticipants;
  cumulative: CumulativeScore[];
  socket: Socket | null;
  onSessionUpdate: (s: SessionWithParticipants) => void;
  onCumulativeUpdate: (c: CumulativeScore[]) => void;
  /**
   * true en mode B (sans animateur) : iPad = vue publique festive XL,
   * pas de boutons de pilotage (le master pilote depuis son tel).
   */
  publicView?: boolean;
  /** Badge « qui a la manette » (fourni par HostPage, comme au blind test). */
  enTete?: ReactNode;
  /** Liste des joueurs du lobby avec rôles et équipes (même que le blind test). */
  listeJoueurs?: ReactNode;
  /** Bouton couper / remettre la musique d'attente (tout le quiz). */
  boutonMusique?: ReactNode;
  /** Une question avec son propre son est à l'écran : la musique se tait. */
  onMediaEnCours?: (enCours: boolean) => void;
  /**
   * fix/parcours-sans-impasse — annule la partie et revient au tableau de
   * bord (demande confirmation si des joueurs sont déjà là). La salle
   * d'attente du quiz n'avait aucune sortie, contrairement au blind test.
   */
  onRetourTableauDeBord?: () => void;
}

/**
 * fix/quiz-sur-fond-sombre — LA CONSOLE DU QUIZ EST SOMBRE, COMME LE RESTE.
 * Le blind test, la TV et le téléphone sont sur fond nuit ; seul le quiz
 * restait crème, aveuglant dans un bar. La classe `theme-console` bascule les
 * jetons de couleur (crème ↔ nuit) pour toute la page.
 */
function useFondConsoleSombre(): void {
  useEffect(() => {
    const racine = document.documentElement;
    racine.classList.add('theme-console');
    return () => racine.classList.remove('theme-console');
  }, []);
}

export function HostQuizzView({
  session,
  cumulative,
  socket,
  onSessionUpdate,
  onCumulativeUpdate,
  publicView = false,
  enTete,
  listeJoueurs,
  boutonMusique,
  onMediaEnCours,
  onRetourTableauDeBord,
}: Props): JSX.Element {
  const { t } = useTranslation();
  useFondConsoleSombre();

  const [pack, setPack] = useState<QuestionSetWithQuestions | null>(null);
  const [packError, setPackError] = useState<string | null>(null);
  const [activeQuestion, setActiveQuestion] = useState<CurrentQuestionState | null>(null);
  const [submittedSet, setSubmittedSet] = useState<Set<string>>(new Set());
  const [lastReveal, setLastReveal] = useState<QuizzReveal | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Les questions de la partie : vides tant qu'aucun thème n'est choisi.
  const [setId, setSetId] = useState<string | null>(session.question_set_id ?? null);
  const [versionPack, setVersionPack] = useState(0);
  const [finDeManche, setFinDeManche] = useState(false);
  const [choixOuvert, setChoixOuvert] = useState(false);

  useEffect(() => {
    if (session.question_set_id) setSetId(session.question_set_id);
  }, [session.question_set_id]);

  useEffect(() => {
    if (!setId) return;
    getQuestionSet(setId)
      .then((p) => {
        setPack(p);
        setPackError(null);
      })
      .catch((err: unknown) => setPackError((err as Error).message));
  }, [setId, versionPack]);

  // fix/quiz-classement-console — le classement de la console ne se mettait
  // jamais à jour pendant le quiz (« Aucun score pour l'instant » jusqu'à la
  // fin) : on le relit après chaque révélation.
  // Le parent passe une nouvelle fonction à chaque rendu : on la garde dans
  // une référence pour ne pas relancer la lecture en boucle.
  const majClassementRef = useRef(onCumulativeUpdate);
  majClassementRef.current = onCumulativeUpdate;
  const rafraichirClassement = useCallback((): void => {
    void getSession(session.id)
      .then((r) => majClassementRef.current(r.cumulative))
      .catch(() => undefined);
  }, [session.id]);

  // fix/quiz-console-perdue — une action refusée parce que la partie est
  // terminée (fin décidée ailleurs : téléphone, autre écran) : on relit la
  // partie et la console passe au classement final au lieu de rester bloquée.
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const majSessionRef = useRef(onSessionUpdate);
  majSessionRef.current = onSessionUpdate;
  const verifierFin = useCallback(async (): Promise<boolean> => {
    try {
      const r = await getSession(sessionRef.current.id);
      majClassementRef.current(r.cumulative);
      if (r.session.status === 'ENDED' && sessionRef.current.status !== 'ENDED') {
        majSessionRef.current({
          ...sessionRef.current,
          ...r.session,
          participants: sessionRef.current.participants,
        });
        return true;
      }
    } catch {
      /* réseau : on garde l'écran */
    }
    return false;
  }, []);

  const reprendre = useCallback(async (): Promise<void> => {
    rafraichirClassement();
    void verifierFin();
    try {
      const r = await repriseQuizz(session.id);
      if (!r.state) return;
      setActiveQuestion(r.state);
      if (r.revelation) setLastReveal(r.revelation as QuizzReveal);
    } catch {
      /* réseau absent : le socket reprendra */
    }
  }, [session.id, rafraichirClassement, verifierFin]);

  // feat/blind-test-simple — l'extrait de 30 s d'une question du blind test
  // simple sort de la console, comme la musique du blind test.
  const extrait = useExtraitQuiz(activeQuestion, session.status !== 'ENDED');
  const mediaEnCours =
    extrait.enLecture ||
    (!!activeQuestion &&
      activeQuestion.phase === 'asking' &&
      (activeQuestion.media_type === 'AUDIO' || activeQuestion.media_type === 'VIDEO'));
  const surMediaRef = useRef(onMediaEnCours);
  surMediaRef.current = onMediaEnCours;
  useEffect(() => {
    surMediaRef.current?.(mediaEnCours);
  }, [mediaEnCours]);

  // ── Socket listeners ────────────────────────────────────────────────────
  useEffect(() => {
    if (!socket) return;

    const onQuestionStart = (msg: { state: CurrentQuestionState }): void => {
      setActiveQuestion(msg.state);
      setSubmittedSet(new Set());
      setLastReveal(null);
      setFinDeManche(false);
    };
    // Thème ajouté (depuis la console OU la manette) : on relit les questions.
    const onThemeAdded = (msg: { set_id: string }): void => {
      setSetId(msg.set_id);
      setVersionPack((v) => v + 1);
      setFinDeManche(false);
    };
    const onBlockEnded = (): void => {
      setFinDeManche(true);
      setActiveQuestion(null);
    };
    const onAnswerSubmitted = (msg: { participant_id: string }): void => {
      setSubmittedSet((s) => new Set([...s, msg.participant_id]));
    };
    const onQuestionRevealed = (msg: QuizzReveal): void => {
      rafraichirClassement();
      setLastReveal(msg);
      setActiveQuestion((q) => (q ? { ...q, phase: 'revealed', reveal: msg.reveal } : q));
    };
    const onSessionEnded = (msg: { session: Session; cumulative: CumulativeScore[] }): void => {
      onSessionUpdate({ ...session, ...msg.session, participants: session.participants });
      onCumulativeUpdate(msg.cumulative);
      setActiveQuestion(null);
    };

    socket.on('quizz:question_start', onQuestionStart);
    socket.on('quizz:answer_submitted', onAnswerSubmitted);
    socket.on('quizz:question_revealed', onQuestionRevealed);
    socket.on('session:ended', onSessionEnded);
    socket.on('quizz:theme_added', onThemeAdded);
    socket.on('quizz:block_ended', onBlockEnded);
    socket.on('connect', reprendre);
    const onPause = (m: MessagePause): void => setActiveQuestion((q) => appliquerPause(q, m));
    socket.on('quizz:pause', onPause);

    return () => {
      socket.off('connect', reprendre);
      socket.off('quizz:pause', onPause);
      socket.off('quizz:question_start', onQuestionStart);
      socket.off('quizz:answer_submitted', onAnswerSubmitted);
      socket.off('quizz:question_revealed', onQuestionRevealed);
      socket.off('session:ended', onSessionEnded);
      socket.off('quizz:theme_added', onThemeAdded);
      socket.off('quizz:block_ended', onBlockEnded);
    };
  }, [socket, session, onSessionUpdate, onCumulativeUpdate, reprendre, rafraichirClassement]);

  // fix/quiz-telephone-qui-decroche — la console aussi reprend la question en
  // cours après un rechargement ou une coupure (avant : écran vide jusqu'à la
  // question suivante).
  useEffect(() => {
    void reprendre();
  }, [reprendre]);

  // ── Actions host ────────────────────────────────────────────────────────

  const handleStartSession = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const updated = await startSession(session.id);
      onSessionUpdate({ ...session, ...updated });
      // Lance immédiatement la première question.
      await playQuestion(session.id, 0);
    } catch (e: unknown) {
      if (!(await verifierFin())) setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleNext = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const result = await nextQuestion(session.id);
      if (result.fin_de_manche) {
        // La partie continue : on propose un autre thème.
        setFinDeManche(true);
        setActiveQuestion(null);
      }
      // Sinon le state arrivera via socket onQuestionStart.
    } catch (e: unknown) {
      if (!(await verifierFin())) setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handlePause = async (pause: boolean): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await pauseQuiz(session.id, pause);
      // L'état arrive aussi par socket ; on l'applique tout de suite ici.
      setActiveQuestion((q) => (q ? { ...q, en_pause: pause } : q));
      if (!pause) void reprendre();
    } catch (e: unknown) {
      if (!(await verifierFin())) setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleReveal = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await revealQuestion(session.id);
    } catch (e: unknown) {
      if (!(await verifierFin())) setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleEndSession = async (): Promise<void> => {
    if (!window.confirm(t('hostQuizz.endConfirm'))) return;
    setBusy(true);
    try {
      // fix/quiz-fin-sans-podium — l'API renvoie { session, cumulative } :
      // on étalait l'objet entier dans la session, le statut restait PLAYING,
      // la console ne montrait jamais le classement final (Thomas, 08/11 :
      // quatre appuis sur « Terminer », puis « Cette partie est terminée »).
      const fin = await endSession(session.id);
      onSessionUpdate({ ...session, ...fin.session, participants: session.participants });
      majClassementRef.current(fin.cumulative);
    } catch (err: unknown) {
      // fix/fin-de-quiz-sans-reponse — L'ÉCHEC SE DIT.
      // Sans capture, terminer devant la salle et échouer laissait l'écran
      // identique, sans message : l'animateur recliquait pendant que les
      // joueurs attendaient le podium.
      console.error('[Quiz] fin de session en échec :', err);
      window.alert(`Impossible de terminer : ${(err as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  // ── Render branches ─────────────────────────────────────────────────────

  // fix/quiz-un-theme-choisi — le thème qui sera joué ensuite : les questions
  // pas encore posées (toutes, avant le début).
  const derniereJouee = Math.max(
    activeQuestion?.question_index ?? -1,
    lastReveal?.question_index ?? -1,
  );
  const enAttente = (pack?.questions ?? []).filter((q) => q.position > derniereJouee);
  const themeEnAttente =
    enAttente.length > 0
      ? { nom: enAttente[0]!.category ?? pack?.name ?? '', nombre: enAttente.length }
      : null;

  const choixTheme = (
    <ChoixThemeQuiz
      choisi={themeEnAttente}
      charger={() => listerThemesQuiz(session.id)}
      ajouter={(packId, niveau) => ajouterThemeQuiz(session.id, packId, niveau)}
      onAjoute={(m) => {
        setSetId(m.set_id);
        setVersionPack((v) => v + 1);
        setFinDeManche(false);
        setChoixOuvert(false);
      }}
    />
  );
  // fix/quiz-mise-en-page — Thomas, 08/11 : « des éléments se superposent ».
  // La barre était posée par-dessus la page (fixed) : elle recouvrait le
  // chrono et les boutons. Elle prend maintenant sa place, en haut.
  // La sortie de la salle d'attente (et des écrans d'erreur) : même bouton,
  // même place et même libellé qu'au blind test.
  const boutonRetour = onRetourTableauDeBord && (
    <Button
      variant="secondary"
      size="sm"
      onClick={onRetourTableauDeBord}
      disabled={busy}
      className="mr-auto"
    >
      ← {t('host.backDashboard')}
    </Button>
  );

  const barreHaut = (
    <div className="flex gap-2 items-center justify-end flex-wrap px-4 pt-3">
      {session.status === 'WAITING' && boutonRetour}
      {extrait.bloque && (
        <button
          type="button"
          onClick={extrait.lancer}
          className="rounded-xl border-2 border-[#FF3366] bg-[#FF3366] px-5 py-2.5 font-display text-lg text-white"
        >
          {t('quizTheme.lancerExtrait')}
        </button>
      )}
      {boutonMusique}
      {!publicView && <TvCastButton tvCode={session.tv_code} shortCode={session.short_code} />}
      {enTete}
    </div>
  );

  if (packError) {
    return (
      <div className="max-w-md mx-auto p-6 space-y-4">
        <p role="alert" className="text-raspberry">
          {packError}
        </p>
        {boutonRetour}
      </div>
    );
  }

  if (setId && !pack) {
    return (
      <div className="p-6">
        <p className="font-mono text-ink-soft">{t('common.loading')}</p>
      </div>
    );
  }

  // Session ENDED
  if (session.status === 'ENDED') {
    return (
      <EndedView
        nom={pack?.name ?? 'Quiz'}
        cumulative={cumulative}
        mode={session.mode}
        sessionId={session.id}
        publicView={publicView}
        famille={(session as { famille?: string | null }).famille ?? null}
      />
    );
  }

  // Session WAITING (pas démarrée) : QR code, joueurs, choix du thème.
  if (session.status === 'WAITING') {
    return (
      <>
        {barreHaut}
        <WaitingView
          shortCode={session.short_code}
          nombreQuestions={pack?.questions.length ?? 0}
          participants={session.participants}
          listeJoueurs={listeJoueurs}
          choixTheme={publicView ? null : choixTheme}
          onStart={publicView ? null : () => void handleStartSession()}
          busy={busy}
          error={error}
        />
      </>
    );
  }

  if (!pack) {
    // Partie démarrée sans thème (ne devrait pas arriver) : on en propose un.
    return (
      <div className="max-w-2xl mx-auto p-8 space-y-4">
        {barreHaut}
        <p className="font-editorial italic text-ink-soft">
          {publicView ? t('quizTheme.waitingMaster') : t('quizTheme.noThemeYet')}
        </p>
        {!publicView && choixTheme}
        {/* Sans thème il n'y avait ni console ni bouton de fin : on pouvait
            rester bloqué ici. */}
        {!publicView && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => void handleEndSession()}
            disabled={busy}
            className="w-full"
          >
            {t('hostQuizz.endSession')}
          </Button>
        )}
      </div>
    );
  }

  // Session PLAYING
  return (
    <div className="h-[100dvh] flex flex-col">
      {barreHaut}
      <div className="grid grid-cols-1 lg:grid-cols-[1fr_320px] gap-4 p-4 flex-1 min-h-0">
        <main className="min-w-0 min-h-0 overflow-auto">
          {activeQuestion ? (
            <QuestionConsole
              state={activeQuestion}
              packBilingual={pack.is_bilingual}
              participants={session.participants}
              submittedSet={submittedSet}
              lastReveal={lastReveal}
              busy={busy}
              onReveal={publicView ? null : () => void handleReveal()}
              onNext={publicView ? null : () => void handleNext()}
              onPause={publicView ? null : (p) => void handlePause(p)}
              xl={publicView}
              socket={socket}
              sessionId={session.id}
              onCorriger={
                publicView
                  ? null
                  : (participantId, points) =>
                      corrigerReponseQuizz(session.id, participantId, points)
              }
              nomEquipe={(id) => (session.teams_config ?? []).find((e) => e.id === id)?.name}
              motAnimateur={
                publicView || activeQuestion.type !== 'DRAWING'
                  ? null
                  : (pack.questions.find((q) => q.position === activeQuestion.question_index)
                      ?.answer_lang1 ?? null)
              }
            />
          ) : (
            <NoActiveQuestion
              nom={themeEnAttente?.nom ?? pack.questions[0]?.category ?? pack.name}
              finDeManche={finDeManche}
              publicView={publicView}
              choixTheme={publicView ? null : choixTheme}
              onNext={publicView ? null : () => void handleNext()}
              busy={busy}
              error={error}
            />
          )}
        </main>

        <aside className="space-y-3 min-h-0 overflow-auto">
          {/* fix/quiz-qr-en-jeu — Thomas, 08/11 : « pas de QR code à afficher pour
            les gens qui veulent rejoindre la partie ». Toujours visible. */}
          <Card size="sm" className="flex items-center gap-3">
            <div className="rounded-lg bg-white p-1.5 shrink-0">
              <QRCode
                value={`${getShareableOrigin()}/play?session=${session.short_code}`}
                size={96}
              />
            </div>
            <div className="min-w-0">
              <p className="font-mono text-[11px] uppercase tracking-wider text-ink-soft">
                {t('quizTheme.scanToJoin')}
              </p>
              <p className="font-mono text-xl font-bold tracking-[0.15em]">{session.short_code}</p>
            </div>
          </Card>
          <Card size="sm">
            <p className="font-mono text-xs uppercase tracking-wider text-ink-soft mb-2">
              {t('hostQuizz.leaderboard')}
            </p>
            <ol className="space-y-1">
              {cumulative.slice(0, 8).map((c, idx) => (
                <li
                  key={c.id}
                  className="flex items-center justify-between text-sm border-b border-ink/10 pb-1 last:border-b-0"
                >
                  <span className="font-mono text-xs text-ink-soft w-5">{idx + 1}.</span>
                  <span className="flex-1 truncate">{c.label}</span>
                  <span className="font-mono font-bold">{c.total_points}</span>
                </li>
              ))}
              {cumulative.length === 0 && (
                <li className="font-editorial italic text-xs text-ink-soft">
                  {t('hostQuizz.noScoresYet')}
                </li>
              )}
            </ol>
          </Card>

          {activeQuestion?.phase === 'asking' && (
            <QuizzAnswersList participants={session.participants} submittedSet={submittedSet} />
          )}

          {/* feat/quiz-memes-droits — Thomas, 08/11 : « j'ai besoin des mêmes
            droits et fonctionnalités que pour le blind test ». Même panneau
            qu'au blind test pendant la partie : donner la manette,
            ajuster les points, retirer un joueur. */}
          {!publicView && (
            <PlayersPanel
              sessionId={session.id}
              participants={session.participants.filter((p) => !p.is_kicked)}
              cumulative={cumulative}
              dark
            />
          )}

          {!publicView && activeQuestion && activeQuestion.phase !== 'asking' && (
            <Card size="sm">
              {choixOuvert ? (
                <>
                  {choixTheme}
                  <Button
                    variant="ghost"
                    size="sm"
                    className="w-full mt-2"
                    onClick={() => setChoixOuvert(false)}
                  >
                    {t('quizTheme.hide')}
                  </Button>
                </>
              ) : (
                <Button
                  variant="secondary"
                  size="sm"
                  className="w-full"
                  onClick={() => setChoixOuvert(true)}
                >
                  {t('quizTheme.addTheme')}
                </Button>
              )}
            </Card>
          )}

          {!publicView && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => void handleEndSession()}
              disabled={busy}
              className="w-full"
            >
              {t('hostQuizz.endSession')}
            </Button>
          )}
        </aside>
      </div>
    </div>
  );
}

// ── Vues internes ─────────────────────────────────────────────────────────

function WaitingView({
  shortCode,
  nombreQuestions,
  participants,
  listeJoueurs,
  choixTheme,
  onStart,
  busy,
  error,
}: {
  shortCode: string;
  nombreQuestions: number;
  participants: Participant[];
  listeJoueurs?: ReactNode;
  choixTheme: ReactNode | null;
  onStart: (() => void) | null;
  busy: boolean;
  error: string | null;
}): JSX.Element {
  const { t } = useTranslation();
  const connected = participants.filter((p) => !p.is_kicked);
  const playUrl = `${getShareableOrigin()}/play?session=${shortCode}`;

  return (
    <div className="max-w-5xl mx-auto p-6 grid gap-6 lg:grid-cols-[auto_1fr]">
      <Card size="lg" className="text-center">
        <p className="font-mono text-xs uppercase tracking-wider text-ink-soft mb-3">
          {t('quizTheme.scanToJoin')}
        </p>
        <div className="inline-block rounded-xl bg-white p-3">
          <QRCode value={playUrl} size={240} />
        </div>
        <p className="font-mono text-3xl font-bold tracking-[0.2em] mt-3">{shortCode}</p>
      </Card>

      <div className="space-y-4">
        {/* Rôles et équipes : même liste que le lobby du blind test. */}
        {listeJoueurs && connected.length > 0 ? (
          listeJoueurs
        ) : (
          <Card size="md">
            <p className="font-mono text-xs uppercase tracking-wider text-ink-soft mb-2">
              {t('hostQuizz.connected', { count: connected.length })}
            </p>
            {connected.length === 0 ? (
              <p className="font-editorial italic text-ink-soft">
                {t('hostQuizz.waitingForPlayers')}
              </p>
            ) : (
              <ul className="grid grid-cols-2 md:grid-cols-3 gap-2">
                {connected.map((p) => (
                  <li
                    key={p.id}
                    className="px-3 py-1.5 border-2 border-hairline rounded font-medium text-sm bg-cream truncate"
                  >
                    {p.is_master && <Icone nom="couronne" />}
                    {p.is_master ? ' ' : ''}
                    {p.pseudo}
                  </li>
                ))}
              </ul>
            )}
          </Card>
        )}

        <Card size="md">
          <p className="font-mono text-xs uppercase tracking-wider text-ink-soft mb-2">
            {t('quizTheme.title')}
          </p>
          {choixTheme ?? (
            <p className="font-editorial italic text-ink-soft">{t('quizTheme.waitingMaster')}</p>
          )}
        </Card>

        {error && (
          <p role="alert" className="text-raspberry text-sm">
            {error}
          </p>
        )}

        {onStart && (
          <div className="flex justify-center">
            <Button onClick={onStart} disabled={busy || nombreQuestions === 0} size="lg">
              {busy ? t('common.saving') : t('quizTheme.startQuestions')}
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}

function NoActiveQuestion({
  nom,
  finDeManche,
  publicView,
  choixTheme,
  onNext,
  busy,
  error,
}: {
  nom: string;
  finDeManche: boolean;
  publicView: boolean;
  choixTheme: ReactNode | null;
  onNext: (() => void) | null;
  busy: boolean;
  error: string | null;
}): JSX.Element {
  const { t } = useTranslation();
  return (
    <div className="max-w-2xl mx-auto p-8 text-center space-y-4">
      <TitleHandwritten as="h2" className="text-4xl">
        <Underline>{finDeManche ? t('quizTheme.blockEnded') : nom}</Underline>
      </TitleHandwritten>
      <p className="font-mono text-sm text-ink-soft">
        {finDeManche
          ? publicView
            ? t('quizTheme.waitingMaster')
            : t('quizTheme.blockEndedHint')
          : t('hostQuizz.readyToStart')}
      </p>
      {error && (
        <p role="alert" className="text-raspberry text-sm">
          {error}
        </p>
      )}
      {/* fix/quiz-revenir-au-choix — Thomas, 08/11 : « on ne peut pas sortir
          de l'écran et revenir au choix des quiz ». Le choix du thème reste
          affiché tant qu'aucune question n'est en cours : on peut changer de
          quiz avant de lancer. */}
      {onNext && (
        <button
          type="button"
          onClick={onNext}
          disabled={busy}
          className="rounded-2xl bg-[#FF3366] px-8 py-4 font-display text-2xl text-white shadow-[0_10px_30px_rgba(255,51,102,0.35)] transition active:scale-[0.98] disabled:opacity-50"
        >
          ▶ {finDeManche ? t('quizTheme.continue') : t('hostQuizz.firstQuestion')}
        </button>
      )}
      {choixTheme && <div className="text-left pt-4">{choixTheme}</div>}
    </div>
  );
}

function EndedView({
  nom,
  cumulative,
  mode,
  sessionId,
  publicView,
  famille,
}: {
  nom: string;
  cumulative: CumulativeScore[];
  mode: string;
  sessionId: string;
  publicView: boolean;
  /** La carte du tableau de bord d'où vient la partie (jeux de salon, blind test simple). */
  famille: string | null;
}): JSX.Element {
  const { t } = useTranslation();
  const navigate = useNavigate();
  // fix/quiz-fin-sans-issue — l'écran de fin n'avait aucun bouton : on restait
  // bloqué. Comme au blind test : fermer le classement (TV comprise), ou
  // enchaîner directement sur un nouveau quiz.
  const quitter = (vers: string): void => {
    void hidePodium(sessionId)
      .catch(() => undefined)
      .finally(() => navigate(vers));
  };
  const memeFamille = famille === 'jeux' || famille === 'blind_test' ? famille : null;
  const podium = cumulative.slice(0, 3);
  const rest = cumulative.slice(3);

  const positions = useMemo(
    () => [
      { rank: 1, tone: 'lemon' },
      { rank: 2, tone: 'spritz' },
      { rank: 3, tone: 'plum' },
    ],
    [],
  );

  return (
    <div className="max-w-3xl mx-auto p-8 space-y-6">
      <header className="text-center">
        <TitleHandwritten as="h1" className="text-5xl mb-2">
          <Underline>{t('hostQuizz.endedTitle')}</Underline>
        </TitleHandwritten>
        <p className="font-editorial italic text-ink-soft">{nom}</p>
        <p className="font-mono text-xs text-ink-soft uppercase tracking-wider mt-1">
          {mode === 'TEAMS' ? t('hostQuizz.byTeams') : t('hostQuizz.solo')}
        </p>
      </header>

      <ul className="grid grid-cols-1 md:grid-cols-3 gap-3">
        {podium.map((c, idx) => {
          const meta = positions[idx]!;
          return (
            <li key={c.id}>
              <Card tone={meta.tone as 'lemon' | 'spritz' | 'plum'} size="lg">
                <p className="text-4xl mb-2">
                  <Rang rang={meta.rank} />
                </p>
                <p className="font-display text-2xl mb-1 truncate">{c.label}</p>
                <p className="font-mono text-sm">{c.total_points} pts</p>
              </Card>
            </li>
          );
        })}
      </ul>

      {rest.length > 0 && (
        <Card size="sm">
          <ol className="space-y-1">
            {rest.map((c, idx) => (
              <li key={c.id} className="flex items-center justify-between text-sm">
                <span className="font-mono text-xs text-ink-soft w-6">{idx + 4}.</span>
                <span className="flex-1 truncate">{c.label}</span>
                <span className="font-mono font-bold">{c.total_points}</span>
              </li>
            ))}
          </ol>
        </Card>
      )}

      {!publicView && (
        <div className="flex flex-wrap justify-center gap-3 pt-2">
          <button
            type="button"
            onClick={() =>
              // fix/parcours-sans-impasse — rejouer dans la MÊME famille : après des
              // jeux de salon ou un blind test simple, ce bouton ouvrait un quiz.
              quitter(
                memeFamille
                  ? `/admin/sessions/new?type=quizz&famille=${memeFamille}`
                  : '/admin/sessions/new?type=quizz',
              )
            }
            className="rounded-2xl bg-[#FF3366] px-6 py-3 font-display text-xl text-white"
          >
            ▶ {memeFamille ? t('hostQuizz.nouvellePartie') : t('hostQuizz.nouveauQuiz')}
          </button>
          <button
            type="button"
            onClick={() => quitter('/admin/dashboard?notice=session-ended')}
            className="rounded-2xl border-2 border-white/30 px-6 py-3 font-display text-xl text-white"
          >
            ✕ {t('hostQuizz.fermerClassement')}
          </button>
        </div>
      )}
    </div>
  );
}
