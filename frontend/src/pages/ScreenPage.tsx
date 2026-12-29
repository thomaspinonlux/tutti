/**
 * /screen?workspace=UUID — Écran TV V2 (réécriture from scratch).
 *
 * Source unique de vérité : GET /api/workspace/screen-state(/[:wsId])
 * Polling 2s, no Socket.IO, no cache. Backend calcule l'état from scratch
 * en lisant la DB à chaque appel.
 *
 * États rendus :
 *   IDLE         → page d'attente Tutti animée (vinyles + notes)
 *   LOBBY        → QR code + code session + liste joueurs
 *   PLAYING      → MainScreenView phase rendering
 *   PAUSED       → MainScreenView avec overlay pause
 *   ROUND_PODIUM → podium intermédiaire
 *   FINAL_PODIUM → podium final + QR rejouer
 *
 * WorkspaceId source :
 *   - ?workspace=UUID dans l'URL (priorité — admin partage)
 *   - sinon auto-detect via cookies Supabase (getMe) — same-browser only
 *
 * Polling adaptatif :
 *   - 2s par défaut
 *   - Ralenti à 5s après 10 lectures IDLE consécutives (économie requêtes)
 *
 * NOTE — l'ancienne implémentation socket spectator + snapshot REST est
 * conservée dans ScreenPage.legacy.tsx pour réintégration future comme
 * optimisation au-dessus du polling (V3).
 */

import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useLangueDeLaPartie } from '../lib/useLangueDeLaPartie.js';
import { useNouvelleVersion } from '../lib/useNouvelleVersion.js';
import { getShareableOrigin } from '../lib/platform.js';
import { useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Button, Card, Input, MultiColorBar } from '../components/ui/index.js';
import { QRCode } from '../components/host/QRCode.js';
import { useAnnoncerPartie } from '../stores/minuit.js';
import { getScreenState, type ScreenState } from '../lib/screenState.js';
import type { RoundRankingEntry, RoundPlayerEntry, FastestPlayer } from '../lib/sessions.js';
import { getMe } from '../lib/me.js';
import { connectAsSpectator } from '../lib/socket.js';
import type { Socket } from 'socket.io-client';
import { fetchCurrentLyrics, type LrcLine } from '../lib/lyrics.js';
import { TvScreenView } from './screen/TvScreenView.js';
import { screenStateToMainScreenProps } from './screen/adapters/screenStateToMainScreenProps.js';
import {
  getPublicCatalog,
  type LibraryCategoryWithPlaylists,
  type LibraryPlaylistSummary,
  libraryCoverUrl,
} from '../lib/library.js';
import { buildThemeSections, flattenThemes } from '../lib/officialThemes.js';
import { JoinQrCorner } from '../components/host/JoinQrCorner.js';
import { classesNom } from '../components/game/ClassementDuTitre.js';
import { AutoScrollList } from '../components/screen/AutoScrollList.js';
import type { CurrentQuestionState } from '@tutti/shared';
import { ScreenQuizView, type QuizTvReveal } from '../components/screen/ScreenQuizView.js';
import { repriseQuizz } from '../lib/sessions.js';
import { appliquerPause, type MessagePause } from '../lib/quizPause.js';
import { Rang } from '../components/ui/Icone.js';

// fix/tv-1s-poll — 1 s en partie : l'écran ne peut jamais avoir plus d'une
// seconde de retard sur le serveur, même si le canal temps réel est mort.
const POLL_FAST_MS = 1000;
const POLL_SLOW_MS = 5000;
const SLOW_THRESHOLD_IDLE_TICKS = 10;

export function ScreenPage(): JSX.Element {
  const { t, i18n } = useTranslation();
  const [params, setParams] = useSearchParams();
  const workspaceParam = params.get('workspace') ?? '';
  const [autoWorkspaceId, setAutoWorkspaceId] = useState<string | null>(null);
  const [codeInput, setCodeInput] = useState('');
  const [screenState, setScreenState] = useState<ScreenState | null>(null);
  // fix/app-qui-tourne-avec-un-vieux-code — la TV se recharge seule quand une
  // nouvelle version est en ligne, jamais pendant un morceau ni une pause.
  // fix/pas-de-rechargement-pendant-une-partie (06/11) — la TV ne se recharge
  // plus que quand aucune partie n'est en cours (écran de repos).
  useNouvelleVersion(!screenState || screenState.state === 'IDLE', 'tv');
  // feat/partie-en-anglais — une partie en anglais met cet écran en anglais.
  useLangueDeLaPartie(screenState && 'langue' in screenState ? screenState.langue : null);
  const [error, setError] = useState<string | null>(null);
  const idleStreakRef = useRef(0);
  // feat/quiz-comme-le-blind-test — le quiz sur la TV, piloté par socket.
  const [quizTv, setQuizTv] = useState<{
    question: CurrentQuestionState | null;
    reveal: QuizTvReveal | null;
    finDeManche: boolean;
  } | null>(null);
  // feat/dessin-a-deviner — la scène du dessin lit les traits sur ce socket.
  const [socketTv, setSocketTv] = useState<Socket | null>(null);
  const [repriseTv, setRepriseTv] = useState(0);

  // Auto-detect workspaceId via cookies Supabase si pas en param URL
  // fix/tv-freeze — BATTEMENT DE COEUR pour le chien de garde NATIF.
  // La page publie window.__tuttiBeat = Date.now() chaque seconde. Le plugin
  // natif (iPad) le lit toutes les 4 s : battement arrêté ~8 s → il détruit et
  // reconstruit la fenêtre TV. Détecte les gels que rien d'autre ne voit
  // (timers suspendus par iOS, deadlock JS, boucle de rechargement).
  useEffect(() => {
    const w = window as unknown as { __tuttiBeat?: number };
    w.__tuttiBeat = Date.now();
    const beat = window.setInterval(() => {
      w.__tuttiBeat = Date.now();
    }, 1_000);
    return () => window.clearInterval(beat);
  }, []);

  // fix/tv-morte-au-demarrage — ON RÉESSAIE. Si cette lecture échouait une
  // seule fois — cas courant quand la TV s'allume en même temps que la box du
  // bar —, plus rien ne repartait : ni interrogation du serveur, ni chien de
  // garde. L'écran restait sur la saisie du code toute la soirée, jusqu'à ce
  // qu'un humain recharge la page.
  useEffect(() => {
    if (workspaceParam) return;
    let annule = false;
    let tentative = 0;
    let minuteur: number | null = null;
    const essayer = (): void => {
      void getMe()
        .then((me) => {
          if (annule) return;
          if (me.workspace?.id) {
            setAutoWorkspaceId(me.workspace.id);
            return;
          }
          reprogrammer();
        })
        .catch(() => {
          if (!annule) reprogrammer();
        });
    };
    const reprogrammer = (): void => {
      // 3 s, 6 s, 12 s… plafonné à 60 s. Six tentatives suffisent largement à
      // couvrir le démarrage d'une box ; au-delà, la saisie manuelle prend le
      // relais sans que l'écran ait rien tenté de coûteux.
      if (tentative >= 6) return;
      const attente = Math.min(3_000 * Math.pow(2, tentative), 60_000);
      tentative += 1;
      minuteur = window.setTimeout(essayer, attente);
    };
    essayer();
    return () => {
      annule = true;
      if (minuteur !== null) window.clearTimeout(minuteur);
    };
  }, [workspaceParam]);

  const workspaceId = workspaceParam || autoWorkspaceId;

  // Trigger ref : permet aux events socket de demander un re-poll immédiat
  // (cf. useEffect socket plus bas). Le polling 2s reste actif en parallèle
  // comme filet de sécurité si le socket meurt.
  const triggerPollRef = useRef<(() => void) | null>(null);
  // feat/synced-lyrics — Mode A : la TV n'a PAS le son (il sort de la console).
  // On suit donc la position via track:progress (émis 1×/s par la console) et
  // on interpole entre deux messages, sinon les paroles avanceraient par à-coups.
  const progressRef = useRef<{ position_ms: number; at: number; is_paused: boolean } | null>(null);
  const [lyricsLines, setLyricsLines] = useState<LrcLine[] | null>(null);
  // fix/tv-watchdog — horodatage du dernier poll RÉUSSI. La TV interroge le
  // serveur toutes les 1 s ; si elle reste 6 s sans réponse (boucle morte,
  // réseau tombé, onglet gelé par le navigateur TV), on recharge la page :
  // une TV de bar doit se rattraper TOUTE SEULE, jamais rester figée sur
  // Pause ou sur une erreur. 6 s = 6 polls manqués d'affilée — jamais un
  // simple ralentissement, toujours une vraie panne.
  const lastPollOkRef = useRef<number>(Date.now());

  // Polling state machine
  useEffect(() => {
    if (!workspaceId) return;
    let cancelled = false;
    let timeoutId: number | null = null;
    let inFlight = false;
    // fix/tv-mirror — un trigger (event socket) arrivé pendant un poll in-flight
    // était DROPPÉ sans rejouer → en plein scroll-sync, la TV ne se mettait à
    // jour qu'au tick 2s au lieu de chaque POST scroll (~100ms) = "scroll suit
    // pas". On mémorise le trigger et on re-poll immédiatement au finally.
    let pendingTrigger = false;

    const poll = async (): Promise<void> => {
      if (inFlight) {
        pendingTrigger = true; // sera consommé au finally du poll en cours
        return;
      }
      inFlight = true;
      try {
        const next = await getScreenState(workspaceId);
        if (cancelled) return;
        setScreenState(next);
        setError(null);
        lastPollOkRef.current = Date.now();
        // Polling adaptatif : ralenti après 10 IDLE consécutifs
        idleStreakRef.current = next.state === 'IDLE' ? idleStreakRef.current + 1 : 0;
      } catch (err) {
        if (cancelled) return;
        setError((err as Error).message);
      } finally {
        inFlight = false;
        if (!cancelled) {
          if (timeoutId !== null) window.clearTimeout(timeoutId);
          if (pendingTrigger) {
            // Un event est arrivé pendant le fetch → re-poll tout de suite pour
            // récupérer le dernier scroll_ratio (latence ≈ 1 RTT, pas 2s).
            pendingTrigger = false;
            timeoutId = null;
            void poll();
          } else {
            const interval =
              idleStreakRef.current >= SLOW_THRESHOLD_IDLE_TICKS ? POLL_SLOW_MS : POLL_FAST_MS;
            timeoutId = window.setTimeout(() => void poll(), interval);
          }
        }
      }
    };

    // fix/rafale-de-requetes — UN DÉLAI MINIMUM ENTRE DEUX INTERROGATIONS.
    // Chaque message reçu (buzz, bonne réponse, phase) demandait une lecture
    // immédiate : quand cinq joueurs buzzent en même temps, la TV lançait cinq
    // requêtes dans la même seconde, et c'est exactement à ce moment-là que
    // l'image se figeait. On garde la réactivité (80 ms) sans la rafale.
    const ECART_MINIMUM_MS = 80;
    let dernierDeclenchement = 0;
    let declenchementDiffere: number | null = null;
    triggerPollRef.current = () => {
      const attendu = Date.now() - dernierDeclenchement;
      if (attendu < ECART_MINIMUM_MS) {
        if (declenchementDiffere !== null) return;
        declenchementDiffere = window.setTimeout(() => {
          declenchementDiffere = null;
          triggerPollRef.current?.();
        }, ECART_MINIMUM_MS - attendu);
        return;
      }
      dernierDeclenchement = Date.now();
      // Annule le timeout en cours et déclenche un poll immédiat. Si un poll est
      // déjà in-flight, poll() mémorise pendingTrigger et rejoue au finally.
      if (timeoutId !== null) {
        window.clearTimeout(timeoutId);
        timeoutId = null;
      }
      void poll();
    };

    void poll();

    // fix/tv-watchdog — filet ultime : 6 s sans poll réussi → reload complet
    // (le reload lui-même prend ~2 s). Couvre TOUS les cas de blocage (Pause
    // figée, socket mort + boucle morte, navigateur TV qui a gelé les timers)
    // sans intervention humaine.
    // fix/tv-boucle-de-rechargement — LE RECHARGEMENT NE BOUCLE PLUS HORS RÉSEAU.
    // Recharger alors que le réseau est coupé donnait une page d'erreur du
    // navigateur : plus de code, donc plus de battement de cœur, donc le chien
    // de garde natif reconstruisait la fenêtre, qui échouait à son tour. Trois
    // superviseurs s'emballaient ensemble et la TV clignotait sans revenir.
    // Désormais : on ne recharge que si l'appareil se dit connecté, et on
    // espace les tentatives (6 s, 12 s, 24 s, puis 60 s au plus).
    // fix/tv-qui-se-recharge-en-boucle — L'ESPACEMENT DOIT SURVIVRE AU
    // RECHARGEMENT. Ce compteur était une variable locale : recharger la page
    // détruit tout le contexte, il repartait donc à zéro et le seuil ne
    // dépassait jamais 6 s. Serveur injoignable = TV qui clignote toutes les
    // 6 secondes devant la salle, en perdant sa dernière image à chaque fois.
    // On le range dans la mémoire de session du navigateur, qui, elle, survit.
    const lireEchecs = (): number => {
      try {
        return Number(window.sessionStorage.getItem('tutti.tv.echecs') ?? '0') || 0;
      } catch {
        return 0;
      }
    };
    const ecrireEchecs = (n: number): void => {
      try {
        window.sessionStorage.setItem('tutti.tv.echecs', String(n));
      } catch {
        /* navigation privée : on se contente du comportement d'origine */
      }
    };
    let echecsConsecutifs = lireEchecs();
    const watchdogId = window.setInterval(() => {
      const silence = Date.now() - lastPollOkRef.current;
      const seuil = Math.min(15_000 * Math.pow(2, echecsConsecutifs), 120_000);
      if (silence <= seuil) {
        if (echecsConsecutifs !== 0) {
          echecsConsecutifs = 0;
          ecrireEchecs(0);
        }
        return;
      }
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        console.warn("[Écran TV] appareil hors réseau — on garde l'image et on attend");
        return;
      }
      echecsConsecutifs += 1;
      ecrireEchecs(echecsConsecutifs);
      console.warn(
        `[Écran TV] ${Math.round(silence / 1000)} s sans réponse du serveur → rechargement ` +
          `(tentative ${echecsConsecutifs})`,
      );
      lastPollOkRef.current = Date.now();
      window.location.reload();
    }, 1_000);
    // Retour réseau / onglet redevenu visible → re-poll immédiat.
    const kick = (): void => triggerPollRef.current?.();
    window.addEventListener('online', kick);
    document.addEventListener('visibilitychange', kick);

    return () => {
      cancelled = true;
      triggerPollRef.current = null;
      if (declenchementDiffere !== null) window.clearTimeout(declenchementDiffere);
      if (timeoutId !== null) window.clearTimeout(timeoutId);
      window.clearInterval(watchdogId);
      window.removeEventListener('online', kick);
      document.removeEventListener('visibilitychange', kick);
    };
  }, [workspaceId]);

  // feat/synced-lyrics — charge le TEXTE quand l'animateur active l'overlay.
  // Le serveur refuse tant que le morceau n'est pas révélé : fetchCurrentLyrics
  // renvoie alors null et rien ne s'affiche. Rechargé à chaque changement de
  // morceau (track_id) pour ne jamais afficher les paroles du précédent.
  const lyricsOn =
    screenState && 'lyrics_overlay' in screenState ? screenState.lyrics_overlay : false;
  const lyricsTrackId =
    screenState && 'currentTrack' in screenState
      ? (screenState.currentTrack?.track_id ?? null)
      : null;
  const lyricsJoinCode = screenState && 'joinCode' in screenState ? screenState.joinCode : null;

  useEffect(() => {
    if (!lyricsOn || !lyricsJoinCode || !lyricsTrackId) {
      setLyricsLines(null);
      return;
    }
    let cancelled = false;
    void fetchCurrentLyrics(lyricsJoinCode).then((lines) => {
      if (!cancelled) setLyricsLines(lines);
    });
    return () => {
      cancelled = true;
    };
  }, [lyricsOn, lyricsJoinCode, lyricsTrackId]);

  // Position audio pour la synchro : la TV n'a pas le son, on interpole depuis
  // le dernier track:progress reçu. Repli sur l'estimation started_at si aucun
  // message depuis 5 s (console déconnectée ou socket mort).
  // fix/paroles-saccadees — CETTE FONCTION NE DOIT JAMAIS CHANGER D'IDENTITÉ.
  // Elle était reconstruite à chaque état reçu, soit une fois par seconde ;
  // l'affichage des paroles repartait de zéro à chaque fois, d'où le
  // scintillement et le défilement heurté sur la TV. On lit l'état par une
  // référence pour que la fonction reste la même pendant toute la manche.
  const etatEcranRef = useRef(screenState);
  etatEcranRef.current = screenState;
  const getLyricsPositionMs = useMemo(() => {
    return (): number => {
      const p = progressRef.current;
      if (p && Date.now() - p.at < 5000) {
        return p.position_ms + (p.is_paused ? 0 : Date.now() - p.at);
      }
      const etat = etatEcranRef.current;
      if (etat && 'currentTrack' in etat && etat.currentTrack?.started_at) {
        const ms = Date.now() - new Date(etat.currentTrack.started_at).getTime();
        return Number.isFinite(ms) && ms > 0 ? ms : 0;
      }
      return 0;
    };
  }, []);

  // Socket spectator : trigger re-poll immédiat sur events critiques.
  // Best-effort overlay au-dessus du polling 2s (qui reste source de vérité).
  // Si le socket meurt → polling rattrape au prochain tick.
  const joinCode = screenState && 'joinCode' in screenState ? screenState.joinCode : null;
  useEffect(() => {
    if (!joinCode) return;
    const socket = connectAsSpectator(joinCode);
    setSocketTv(socket);
    const trigger = (): void => {
      console.info('[Screen socket] event reçu → re-poll immédiat');
      triggerPollRef.current?.();
    };
    // fix/tv-socket-event-names — CES NOMS DOIVENT correspondre EXACTEMENT aux
    // events réellement émis par le backend (broadcastToSession). Avant ce fix,
    // 'track:phase' et 'track:reveal' ne matchaient RIEN (le backend émet
    // 'track:phase_changed' et 'track:revealed') → la révélation et les
    // changements de phase ne déclenchaient PAS de re-poll immédiat, et la TV
    // n'affichait la réponse qu'au tick de polling suivant (jusqu'à 2 s de
    // retard). Ajout aussi de buzz:received (surbrillance buzzer) et
    // scores:invalidated (corrections de score) pour un rafraîchissement
    // immédiat.
    const events = [
      'session:paused',
      'session:resumed',
      'session:ended',
      'session:started',
      'track:start',
      'track:phase_changed',
      'track:correct_answer',
      'track:revealed',
      'buzz:received',
      'scores:invalidated',
      'round:created',
      'round:started',
      'round:ended',
      // feat/equipes-en-cours-de-partie — équipe ajoutée, joueur changé d'équipe.
      'session:teams',
      'participant:moved_team',
      // feat/tv-playlist-selection-sync — re-poll quand l'host change la
      // playlist focused dans le carrousel.
      'screen-state:focus-changed',
      // feat/synced-lyrics — l'animateur a (dé)clenché l'affichage des paroles.
      'lyrics:overlay',
    ];
    events.forEach((ev) => socket.on(ev, trigger));

    // fix/tv-timeline-reset — nouveau morceau : on jette la position du
    // précédent. Sans ça, la barre/paroles continuaient sur l'ancienne
    // position jusqu'au premier track:progress du nouveau titre (~1-2 s).
    const onTrackStart = (): void => {
      progressRef.current = null;
    };
    socket.on('track:start', onTrackStart);

    // feat/synced-lyrics — position audio réelle diffusée par la console.
    // Mémorisée avec son horodatage local pour interpoler entre deux messages.
    const onProgress = (p: { position_ms: number; is_paused?: boolean }): void => {
      progressRef.current = {
        position_ms: p.position_ms,
        at: Date.now(),
        is_paused: p.is_paused ?? false,
      };
    };
    socket.on('track:progress', onProgress);

    // feat/quiz-comme-le-blind-test — le quiz s'affiche sur la TV.
    const onQuizStart = (m: { state: CurrentQuestionState }): void =>
      setQuizTv({ question: m.state, reveal: null, finDeManche: false });
    const onQuizReveal = (m: QuizTvReveal): void => setQuizTv((q) => (q ? { ...q, reveal: m } : q));
    const onQuizFinManche = (): void =>
      setQuizTv({ question: null, reveal: null, finDeManche: true });
    const onFinPartie = (): void => setQuizTv(null);
    // fix/tv-quiz — TV rallumée ou reconnectée en plein quiz : on redemande la
    // question en cours au lieu d'attendre la suivante.
    const onReconnexion = (): void => setRepriseTv((n) => n + 1);
    socket.on('connect', onReconnexion);
    const onQuizPause = (m: MessagePause): void =>
      setQuizTv((q) => (q ? { ...q, question: appliquerPause(q.question, m) } : q));
    socket.on('quizz:pause', onQuizPause);
    socket.on('quizz:question_start', onQuizStart);
    socket.on('quizz:question_revealed', onQuizReveal);
    socket.on('quizz:block_ended', onQuizFinManche);
    socket.on('session:ended', onFinPartie);

    return () => {
      socket.off('quizz:question_start', onQuizStart);
      socket.off('quizz:question_revealed', onQuizReveal);
      socket.off('quizz:block_ended', onQuizFinManche);
      socket.off('session:ended', onFinPartie);
      socket.off('connect', onReconnexion);
      socket.off('quizz:pause', onQuizPause);
      setSocketTv(null);
      events.forEach((ev) => socket.off(ev, trigger));
      socket.off('track:start', onTrackStart);
      socket.off('track:progress', onProgress);
      socket.disconnect();
    };
  }, [joinCode]);

  // feat/decompte-nouvel-an — le décompte de minuit par-dessus la partie.
  useAnnoncerPartie(
    screenState && 'sessionId' in screenState ? screenState.sessionId : null,
    socketTv,
    'ecran',
    { anglais: i18n.language?.startsWith('en') },
  );

  // fix/tv-quiz — reprise du quiz en cours (TV rechargée, rallumée ou
  // reconnectée) : sans elle, la TV restait sur la salle d'attente jusqu'à la
  // question suivante.
  const quizSessionId =
    screenState?.state === 'LOBBY' && screenState.gameType === 'QUIZZ'
      ? screenState.sessionId
      : null;
  useEffect(() => {
    if (!quizSessionId) return;
    let vivant = true;
    void repriseQuizz(quizSessionId)
      .then((r) => {
        if (!vivant || !r.state) return;
        const etat = r.state;
        setQuizTv((avant) =>
          avant?.question?.question_index === etat.question_index && avant.reveal
            ? avant
            : {
                question: etat,
                reveal: (r.revelation as QuizTvReveal | null) ?? null,
                finDeManche: false,
              },
        );
      })
      .catch(() => undefined);
    return () => {
      vivant = false;
    };
  }, [quizSessionId, repriseTv]);

  // ── Pas de workspaceId encore : saisie manuelle code ou loading auto ────
  if (!workspaceId) {
    const submit = (e: FormEvent): void => {
      e.preventDefault();
      const v = codeInput.trim();
      if (!v) return;
      // Le code session ne donne pas le workspaceId direct — fallback : on
      // utilise la legacy route (snapshot par code) en passant ?session=CODE
      setParams({ session: v.toUpperCase() });
    };
    return (
      <div className="min-h-screen flex flex-col bg-gradient-to-b from-[#0E0D17] to-[#181628] text-white relative overflow-hidden">
        <MultiColorBar height="md" />
        <main className="flex-1 flex items-center justify-center p-8 relative z-10">
          <div className="max-w-2xl w-full text-center">
            <p className="font-mono text-sm uppercase tracking-[0.3em] mb-4 text-[#FF3366]">
              {t('common.brand')}
            </p>
            <h1 className="font-display text-7xl lg:text-8xl leading-none mb-4 text-white">
              {t('screen.castTitle')}
            </h1>
            <p className="font-editorial italic text-2xl text-[#A5A1B8] mb-12">
              {t('screen.taglineWaiting')}
            </p>
            <Card size="md" tone="cream" className="max-w-md mx-auto">
              <p className="font-editorial italic text-ink-soft mb-3 text-sm">
                {t('screen.castSubtitle')}
              </p>
              <form onSubmit={submit} className="space-y-3">
                <Input
                  label={t('screen.codeLabel')}
                  value={codeInput}
                  onChange={(e) => setCodeInput(e.target.value)}
                  placeholder="KOMP-XXXX"
                  autoFocus
                  maxLength={20}
                  className="text-center font-mono uppercase tracking-widest"
                />
                <Button type="submit" size="lg" className="w-full" disabled={!codeInput.trim()}>
                  {t('screen.castButton')}
                </Button>
              </form>
            </Card>
          </div>
        </main>
        <MultiColorBar height="md" />
      </div>
    );
  }

  // fix/ecran-tv-efface — UNE REQUÊTE RATÉE N'EFFACE PLUS LE JEU.
  // La carte d'erreur passait AVANT l'état affiché : un seul 500 passager, ou
  // un paquet perdu, remplaçait tout l'écran par une carte vide devant la
  // salle. On ne montre désormais cette carte que si l'on n'a JAMAIS reçu
  // d'état ; sinon on garde la dernière image et on signale discrètement la
  // reconnexion en cours.
  if (error && !screenState) {
    return (
      <div className="min-h-screen flex items-center justify-center p-8">
        <Card size="lg" className="max-w-md text-center">
          <p className="text-raspberry font-medium mb-3">{error}</p>
        </Card>
      </div>
    );
  }

  if (!screenState) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <p className="font-mono text-ink-soft">{t('common.loading')}</p>
      </div>
    );
  }

  // Quiz en cours : la partie n'a pas de manche musicale, l'état serveur
  // reste LOBBY — la question vient des événements du quiz.
  if (quizTv && screenState.state === 'LOBBY') {
    return (
      <ScreenQuizView
        socket={socketTv}
        sessionId={screenState.sessionId}
        joinCode={screenState.joinCode}
        question={quizTv.question}
        reveal={quizTv.reveal}
        finDeManche={quizTv.finDeManche}
      />
    );
  }

  // ── Switch render selon state ───────────────────────────────────────────
  switch (screenState.state) {
    case 'IDLE':
      return <ScreenIdleView />;
    case 'LOBBY':
      return (
        <ScreenLobbyView
          joinCode={screenState.joinCode}
          sessionName={screenState.sessionName}
          players={screenState.players}
          quiz={screenState.gameType === 'QUIZZ'}
        />
      );
    case 'PLAYING':
      // Rebranchement MainScreenView via adapter — récupère confettis,
      // countdown phase 2, vinyl rotation, dance pulse, reveal cover, phase
      // eyebrow, toasts firstFound, etc. (cf. PR fix/tv-screen-regressions).
      // feat/tv-join-qr-codes (D) — overlay QR géant si l'animateur l'a toggle.
      return (
        <ScreenWithQrOverlay joinCode={screenState.joinCode} show={screenState.qr_overlay}>
          <TvScreenView
            {...screenStateToMainScreenProps(screenState)}
            lyrics={
              lyricsLines
                ? {
                    lines: lyricsLines,
                    getPositionMs: getLyricsPositionMs,
                    paused: progressRef.current?.is_paused ?? false,
                  }
                : undefined
            }
          />
        </ScreenWithQrOverlay>
      );
    case 'PAUSED':
      return (
        <ScreenWithQrOverlay joinCode={screenState.joinCode} show={screenState.qr_overlay}>
          <TvScreenView
            {...screenStateToMainScreenProps(screenState)}
            lyrics={
              lyricsLines
                ? {
                    lines: lyricsLines,
                    getPositionMs: getLyricsPositionMs,
                    paused: progressRef.current?.is_paused ?? false,
                  }
                : undefined
            }
          />
        </ScreenWithQrOverlay>
      );
    case 'ROUND_PODIUM':
      return (
        <ScreenRoundPodiumView
          joinCode={screenState.joinCode}
          cumulative={screenState.cumulative}
          roundRanking={screenState.roundRanking}
          joueurs={screenState.roundRankingJoueurs ?? null}
          fastest={screenState.fastestPlayer}
          roundPosition={screenState.lastEndedRoundPosition}
        />
      );
    case 'FINAL_PODIUM':
      return (
        <ScreenFinalPodiumView
          joinCode={screenState.joinCode}
          finalScores={screenState.finalScores}
        />
      );
    case 'PLAYLIST_SELECTION':
      return (
        <ScreenPlaylistGridView
          focusedId={screenState.focused_playlist_id}
          selectedThemeKey={screenState.selected_theme_key}
          joinCode={screenState.joinCode}
        />
      );
    default:
      return <ScreenIdleView />;
  }
}

// ── Views par état ────────────────────────────────────────────────────────

function ScreenIdleView(): JSX.Element {
  const { t } = useTranslation();
  return (
    <div className="min-h-screen flex flex-col bg-gradient-to-b from-[#0E0D17] to-[#181628] text-white relative overflow-hidden">
      <MultiColorBar height="md" />
      <div aria-hidden className="absolute inset-0 pointer-events-none overflow-hidden opacity-70">
        <FloatingVinyl size={140} top="12%" left="8%" delay="0s" />
        <FloatingVinyl size={100} top="65%" left="6%" delay="2s" />
        <FloatingVinyl size={120} top="20%" right="10%" delay="1s" />
        <FloatingVinyl size={90} top="70%" right="14%" delay="3s" />
        <FloatingNote size={48} top="35%" left="20%" delay="0.5s">
          ♪
        </FloatingNote>
        <FloatingNote size={56} top="50%" right="22%" delay="2.5s">
          ♫
        </FloatingNote>
        <FloatingNote size={40} top="78%" left="40%" delay="1.5s">
          ♩
        </FloatingNote>
      </div>
      <main className="flex-1 flex items-center justify-center p-8 relative z-10">
        <div className="max-w-2xl w-full text-center">
          <p className="font-mono text-sm uppercase tracking-[0.3em] mb-4 text-[#FF3366]">
            {t('common.brand')}
          </p>
          <h1 className="font-display text-7xl lg:text-8xl leading-none mb-5 text-white">
            {t('screen.castTitle')}
          </h1>
          <p className="font-editorial italic text-2xl text-[#A5A1B8]">
            {t('screen.taglineWaiting')}
          </p>
        </div>
      </main>
      <MultiColorBar height="md" />
    </div>
  );
}

/** Taille de la fenêtre, suivie au redimensionnement (rotation, plein écran). */
function useTailleEcran(): { l: number; h: number } {
  const [taille, setTaille] = useState(() => ({ l: window.innerWidth, h: window.innerHeight }));
  useEffect(() => {
    const maj = (): void => setTaille({ l: window.innerWidth, h: window.innerHeight });
    window.addEventListener('resize', maj);
    return () => window.removeEventListener('resize', maj);
  }, []);
  return taille;
}

/**
 * fix/qr-trop-bas-salle-pleine — la liste des joueurs s'adapte à leur nombre.
 * Plus il y a de monde, plus il y a de colonnes et plus les étiquettes sont
 * compactes : cinquante prénoms tiennent sur un écran sans rien pousser.
 */
function grilleJoueurs(n: number): { colonnes: string; puce: string; pastille: string | null } {
  if (n <= 10) {
    return {
      colonnes: 'grid-cols-2',
      puce: 'px-4 py-3 text-xl lg:text-2xl gap-3',
      pastille: 'w-9 h-9 text-base',
    };
  }
  if (n <= 24) {
    return {
      colonnes: 'grid-cols-2 lg:grid-cols-3',
      puce: 'px-3 py-2.5 text-lg lg:text-xl gap-2.5',
      pastille: 'w-8 h-8 text-sm',
    };
  }
  // Salle pleine : la pastille décorative cède sa place au prénom.
  return {
    colonnes: 'grid-cols-3 lg:grid-cols-4',
    puce: `px-3 ${n <= 40 ? 'py-1.5' : 'py-1'} text-base lg:text-lg`,
    pastille: null,
  };
}

function ScreenLobbyView({
  joinCode,
  sessionName,
  players,
  quiz = false,
}: {
  joinCode: string;
  sessionName: string | null;
  players: Array<{ id: string; pseudo: string; team_id: string | null }>;
  /** fix/tv-quiz — salle d'attente du quiz : pas de playlists. */
  quiz?: boolean;
}): JSX.Element {
  const { t } = useTranslation();
  const url = `${getShareableOrigin()}/play?session=${joinCode}`;
  const { l, h } = useTailleEcran();
  // fix/qr-trop-bas-salle-pleine — LE QR CODE NE BOUGE PLUS.
  // L'écran avait une hauteur libre : cinquante joueurs allongeaient la page
  // bien au-delà de la TV, et le QR code, centré dans cette page trop haute,
  // partait sous le bord de l'écran — plus personne ne pouvait rejoindre.
  // L'écran est maintenant borné à la hauteur de la TV : le QR code garde sa
  // place quel que soit le nombre de joueurs, et c'est la liste qui s'adapte
  // (colonnes, puis défilement automatique si elle dépasse encore).
  const cote = l >= 1024;
  const tailleQr = Math.round(Math.max(120, Math.min(320, h * (cote ? 0.29 : 0.17))));
  const grille = grilleJoueurs(players.length);
  return (
    <div
      data-testid="tv-lobby"
      className="h-screen overflow-hidden flex flex-col bg-gradient-to-b from-[#0E0D17] to-[#181628] text-white"
    >
      <MultiColorBar height="md" />
      <main className="flex-1 min-h-0 flex flex-col lg:flex-row gap-5 lg:gap-10 px-6 lg:px-10 py-4 lg:py-6 max-w-[1700px] mx-auto w-full">
        <section className="shrink-0 lg:w-[36%] flex flex-col items-center justify-center text-center">
          <p className="font-mono text-sm uppercase tracking-[0.3em] mb-2 text-[#FF3366]">
            {quiz ? t('screen.lobbyEyebrowQuiz') : t('screen.lobbyEyebrow')}
          </p>
          <h1 className="font-display text-[clamp(1.9rem,6.5vh,4.5rem)] leading-none mb-[2.2vh] text-white line-clamp-2 [text-wrap:balance]">
            {sessionName ?? t('common.brand')}
          </h1>
          <div
            data-testid="tv-lobby-qr"
            className="inline-block rounded-3xl bg-[#1C1C26] border border-white/10 px-5 py-4 shadow-[0_20px_60px_rgba(0,0,0,0.5)]"
          >
            <p className="font-mono text-xs uppercase tracking-[0.25em] text-[#A5A1B8] mb-2">
              {t('screen.scanToJoin')}
            </p>
            <div className="rounded-2xl bg-white p-2 inline-block leading-[0]">
              <QRCode value={url} size={tailleQr} className="!p-0 !border-0 !shadow-none" />
            </div>
            <p className="font-mono text-[clamp(1.4rem,3.6vh,2.25rem)] font-bold tracking-[0.3em] text-white mt-2 leading-tight">
              {joinCode}
            </p>
          </div>
        </section>
        <section className="flex-1 min-h-0 min-w-0 flex flex-col text-center lg:justify-center">
          <p className="shrink-0 font-mono text-sm lg:text-base uppercase tracking-[0.25em] text-[#A5A1B8] mb-3">
            {t('screen.playersConnected', { count: players.length })}
          </p>
          {players.length === 0 ? (
            <p className="font-editorial italic text-2xl text-[#A5A1B8]/80">
              {quiz ? t('screen.lobbyWaitingQuiz') : t('screen.lobbyWaiting')}
            </p>
          ) : (
            <AutoScrollList className="min-h-0">
              <ul data-testid="tv-lobby-joueurs" className={`grid ${grille.colonnes} gap-2 lg:gap-2.5`}>
                {players.map((p) => (
                  <li
                    key={p.id}
                    className={`${grille.puce} min-w-0 rounded-2xl bg-white/[0.06] border border-white/10 font-bold text-white animate-pop-in flex items-center`}
                  >
                    {grille.pastille && (
                      <span
                        aria-hidden
                        className={`${grille.pastille} rounded-full flex items-center justify-center font-display shrink-0 text-[#0E0D17]`}
                        style={{ backgroundColor: '#FF3366' }}
                      >
                        {p.pseudo.charAt(0).toUpperCase()}
                      </span>
                    )}
                    <span
                      className={
                        grille.pastille
                          ? 'min-w-0 break-words line-clamp-2 text-left'
                          : 'min-w-0 flex-1 break-words line-clamp-2 leading-tight'
                      }
                    >
                      {p.pseudo}
                    </span>
                  </li>
                ))}
              </ul>
            </AutoScrollList>
          )}
        </section>
      </main>
      {/* feat/tv-playlist-carousel — carrousel des playlists disponibles
          en lobby. Fait découvrir le catalogue aux joueurs avant le
          lancement. Charge via session.short_code (public, pas d'auth
          requise). */}
      {!quiz && <LobbyPlaylistCarousel shortCode={joinCode} largeur={l} />}
      <MultiColorBar height="md" />
    </div>
  );
}

// ScreenPlayingView et ScreenPausedView inline retirés — remplacés par
// MainScreenView via screenStateToMainScreenProps adapter (cf. switch render
// + import en haut). Récupère vinyl rotation, confettis, countdown 15s,
// dance pulse, reveal cover, phase eyebrow, etc. d'un coup.

/**
 * Pochette d'une playlist : mosaïque servie par le backend, avec les mêmes
 * replis que les cartes de l'animateur (cover de secours, puis vignette
 * YouTube). Une seule source de vérité visuelle entre les deux écrans.
 */
function coverUrlFor(p: LibraryPlaylistSummary): string | null {
  // fix/pochettes-absentes-sur-la-tv — adresse absolue vers l'API (cf. libraryCoverUrl).
  if (p.slug) return libraryCoverUrl(p.slug);
  if (p.cover_fallback_url) return p.cover_fallback_url;
  if (p.cover_fallback_youtube_id) {
    return `https://img.youtube.com/vi/${p.cover_fallback_youtube_id}/hqdefault.jpg`;
  }
  return null;
}

/** Espace entre deux cartes du bandeau TV (px). */
const RAIL_GAP = 26;
/** Corail de l'identité écran (identique à TvScreenView). */
const TV_CORAL = '#FF3366';
/** Libellés des cinq niveaux, tels qu'affichés côté animateur. */
const LEVEL_LABELS: Record<string, string> = {
  easy: 'Facile',
  medium: 'Moyen',
  hard: 'Difficile',
  mix_em: 'Mix Facile/Moyen',
  mix: 'Mix complet',
};

/**
 * feat/tv-rail-selection — VUE TV PENDANT LA SÉLECTION DE PLAYLIST.
 *
 * Remplace le miroir de grille verticale par un BANDEAU HORIZONTAL qui amène
 * la playlist sélectionnée AU CENTRE. Raison : la console et la télécommande
 * défilent verticalement (on les tient en main), la TV est un rectangle large
 * regardé de loin. Recopier une position de défilement verticale sur un écran
 * horizontal n'a aucune traduction fidèle — c'était la source du décalage.
 *
 * Ici on ne synchronise plus un DÉFILEMENT mais une SÉLECTION : l'identifiant
 * de la carte centrée côté animateur suffit. La TV calcule elle-même le
 * mouvement, en glissant vers la cible image par image (amorti). Un message en
 * retard n'induit donc aucune erreur : la carte arrive au centre un instant
 * plus tard, à la bonne place.
 *
 * `scrollRatio` / `hRatios` restent acceptés pour compatibilité avec les
 * consoles pas encore mises à jour, mais ne sont plus utilisés.
 */
function ScreenPlaylistGridView({
  focusedId,
  selectedThemeKey,
  joinCode,
}: {
  focusedId: string;
  scrollRatio?: number;
  hRatios?: Record<string, number>;
  selectedThemeKey: string | null;
  joinCode: string;
}): JSX.Element {
  const { t } = useTranslation();
  const [categories, setCategories] = useState<LibraryCategoryWithPlaylists[] | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const posRef = useRef(0);
  const targetRef = useRef(0);

  // fix/bandeau-vide-sans-explication — ON RÉESSAIE.
  // Un seul échec transformait le catalogue en liste vide et l'effet n'était
  // plus jamais rejoué : pendant toute la sélection, la TV affichait un bandeau
  // vide, sans message ni indicateur. Ça arrivait typiquement quand la TV
  // demandait le catalogue pendant un redéploiement du serveur.
  const [tentativeCatalogue, setTentativeCatalogue] = useState(0);
  useEffect(() => {
    let cancelled = false;
    let relance: number | null = null;
    void getPublicCatalog()
      .then((cats) => {
        if (!cancelled) setCategories(cats);
      })
      .catch((err: unknown) => {
        console.warn('[Écran TV] catalogue indisponible — nouvelle tentative :', err);
        if (cancelled || tentativeCatalogue >= 5) return;
        relance = window.setTimeout(() => setTentativeCatalogue((n) => n + 1), 4_000);
      });
    return () => {
      cancelled = true;
      if (relance !== null) window.clearTimeout(relance);
    };
  }, [tentativeCatalogue]);

  const sections = useMemo(() => buildThemeSections(categories ?? []), [categories]);
  const selectedTheme = useMemo(
    () => (selectedThemeKey ? (flattenThemes(sections).get(selectedThemeKey) ?? null) : null),
    [sections, selectedThemeKey],
  );

  /** Liste plate des cartes affichées, dans l'ordre du catalogue animateur. */
  const items = useMemo(() => {
    if (selectedTheme) {
      return selectedTheme.variants.map((v) => ({
        id: v.variantId,
        name: selectedTheme.name,
        levelLabel: LEVEL_LABELS[v.level ?? 'mix'] ?? null,
        count: v.count ?? v.playlist.track_count,
        cover: coverUrlFor(v.playlist),
        section: selectedTheme.name,
      }));
    }
    const flat: {
      id: string;
      name: string;
      levelLabel: string | null;
      count: number;
      cover: string | null;
      section: string;
    }[] = [];
    for (const sec of sections) {
      for (const theme of sec.themes) {
        flat.push({
          id: theme.variants[0]?.variantId ?? theme.cover.id,
          name: theme.name,
          levelLabel: theme.variants.length > 1 ? `${theme.variants.length} niveaux` : null,
          count: theme.cover.track_count,
          cover: coverUrlFor(theme.cover),
          section: sec.label_fr,
        });
      }
    }
    return flat;
  }, [sections, selectedTheme]);

  /** Index de la carte désignée par l'animateur (id de variante OU de playlist). */
  const focusIndex = useMemo(() => {
    if (!focusedId) return 0;
    const exact = items.findIndex((it) => it.id === focusedId);
    if (exact >= 0) return exact;
    // Repli : l'animateur a envoyé un id de playlist, nos cartes portent un
    // variantId `${playlistId}::niveau` — on retrouve la carte par préfixe.
    const base = focusedId.split('::')[0]!;
    const loose = items.findIndex((it) => it.id.split('::')[0] === base);
    return loose >= 0 ? loose : 0;
  }, [items, focusedId]);

  /** Glissade amortie : 18 % de la distance restante à chaque image. */
  useEffect(() => {
    let raf = 0;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    // fix/tv-qui-tourne-a-vide — LA GLISSADE S'ARRÊTE UNE FOIS ARRIVÉE.
    // La boucle se replanifiait sans condition et mesurait la largeur d'une
    // carte — donc forçait un recalcul de mise en page — soixante fois par
    // seconde, même quand l'image était strictement immobile. L'animateur qui
    // ouvre l'écran de sélection puis part servir au bar laissait la TV
    // chauffer dix minutes pour rien.
    const step = (): void => {
      const el = trackRef.current;
      let arrive = true;
      if (el) {
        const card = el.firstElementChild as HTMLElement | null;
        if (card) {
          // fix/playlists-trop-basses — ON LIT LA POSITION DE LA CARTE VISÉE.
          // L'ancien calcul multipliait le rang par une largeur ARRONDIE au
          // pixel : l'erreur s'ajoutait carte après carte, et la centième
          // playlist du catalogue arrivait décalée de plusieurs dizaines de
          // pixels. La position réelle de la carte, elle, ne dérive pas.
          const cible = (el.children[focusIndex] as HTMLElement | undefined) ?? card;
          targetRef.current = -(cible.offsetLeft + cible.offsetWidth / 2);
          posRef.current += (targetRef.current - posRef.current) * (reduce ? 1 : 0.18);
          if (Math.abs(targetRef.current - posRef.current) < 0.4) {
            posRef.current = targetRef.current;
          } else {
            arrive = false;
          }
          el.style.transform = `translateX(${posRef.current}px)`;
        } else {
          arrive = false; // pas encore rendu : on retente à l'image suivante
        }
      } else {
        arrive = false;
      }
      if (arrive) {
        raf = 0;
        return;
      }
      raf = window.requestAnimationFrame(step);
    };
    raf = window.requestAnimationFrame(step);
    return () => {
      if (raf) window.cancelAnimationFrame(raf);
    };
  }, [focusIndex, items.length]);

  const current = items[focusIndex] ?? null;

  return (
    <div
      data-testid="tv-selection"
      className="relative flex h-screen flex-col overflow-hidden bg-[#0E0D17] text-white"
    >
      <MultiColorBar height="md" />
      {/* fix/playlists-trop-basses — UNE SEULE LIGNE D'ENTÊTE.
          Le nom de la playlist était écrit deux fois (en titre, puis sous la
          pochette) et le titre prenait le haut de l'écran. Il vit désormais
          dans la carte, en grand, sous sa pochette : toute la hauteur revient
          à la playlist présentée. */}
      <header className="flex shrink-0 items-baseline justify-between gap-6 px-8 pb-1 pt-3 lg:px-12">
        <p
          className="font-mono text-[clamp(12px,1.7vh,17px)] uppercase tracking-[0.3em]"
          style={{ color: TV_CORAL }}
        >
          {t('screen.playlistSelection.eyebrow')}
        </p>
        {current && (
          <span className="truncate font-mono text-[clamp(12px,1.7vh,17px)] uppercase tracking-[0.28em] text-white/55">
            {current.section}
          </span>
        )}
      </header>

      <div className="relative min-h-0 flex-1 overflow-hidden">
        {categories === null ? (
          <p className="px-12 font-mono text-white/45">{t('common.loading')}</p>
        ) : (
          /* fix/playlists-trop-basses — LE BANDEAU N'ÉTAIT PAS CENTRÉ.
             La glissade écrit `transform: translateX(…)` sur ce bloc, ce qui
             effaçait le décalage vertical posé par la classe de centrage : le
             HAUT des cartes se retrouvait au milieu de l'écran, tout
             l'ensemble dans la moitié basse, le bas rogné. Le centrage
             vertical passe par la mise en page (hauteur pleine + alignement),
             que la glissade ne touche pas. */
          <div
            ref={trackRef}
            className="absolute left-1/2 top-0 flex h-full items-center pb-[1.5vh]"
            style={{ gap: RAIL_GAP }}
          >
            {items.map((it, i) => {
              const on = i === focusIndex;
              return (
                <article
                  key={it.id}
                  data-testid={on ? 'tv-carte-active' : undefined}
                  /* fix/playlists-trop-basses — carte bornée par la largeur ET
                     la hauteur de l'écran : la pochette occupe la moitié de
                     la hauteur sans que le texte sorte par le bas. Toutes les
                     cartes ont la même hauteur (deux lignes de nom réservées) :
                     rien ne saute quand on passe de l'une à l'autre. */
                  className="flex w-[min(38vw,57vh)] min-w-[220px] shrink-0 flex-col rounded-[26px] border p-[clamp(12px,2vh,22px)] transition-[opacity,background-color,border-color,transform,box-shadow] duration-[420ms] portrait:w-[min(64vw,44vh)]"
                  style={{
                    opacity: on ? 1 : 0.4,
                    transform: on ? 'scale(1.04)' : 'scale(0.86)',
                    backgroundColor: on ? 'rgba(255,51,102,0.14)' : 'rgba(245,239,224,0.05)',
                    borderColor: on ? 'rgba(255,51,102,0.60)' : 'rgba(245,239,224,0.10)',
                    boxShadow: on ? '0 30px 90px rgba(255,51,102,0.22)' : 'none',
                  }}
                >
                  <div
                    className="aspect-square w-full overflow-hidden rounded-[16px] ring-1 ring-white/10"
                    style={{
                      backgroundColor: '#181628',
                      backgroundImage: it.cover ? `url(${it.cover})` : undefined,
                      backgroundSize: 'cover',
                      backgroundPosition: 'center',
                    }}
                  />
                  <p className="mt-[1.6vh] line-clamp-2 min-h-[2.24em] font-display text-[clamp(1.6rem,4.3vh,3.25rem)] leading-[1.12] text-white [text-wrap:balance]">
                    {it.name}
                  </p>
                  <p className="mt-[1vh] truncate font-mono text-[clamp(13px,1.9vh,20px)] uppercase tracking-[0.16em] text-white/65">
                    {t('screen.playlistSelection.tracks', { n: it.count })}
                    {it.levelLabel ? ` · ${it.levelLabel}` : ''}
                  </p>
                </article>
              );
            })}
          </div>
        )}
      </div>

      {/* Repère de position. Un point par carte tant qu'ils tiennent à
          l'écran ; au-delà (le catalogue entier), une jauge. */}
      <div className="flex h-7 shrink-0 items-center justify-center gap-3 px-12 pb-3">
        {items.length <= 20 ? (
          items.map((it, i) => (
            <span
              key={it.id}
              aria-hidden
              className="h-1.5 rounded-full transition-all duration-300"
              style={{
                width: i === focusIndex ? 26 : 6,
                backgroundColor: i === focusIndex ? TV_CORAL : 'rgba(245,239,224,0.22)',
              }}
            />
          ))
        ) : (
          <span aria-hidden className="block h-1.5 w-[min(40vw,420px)] overflow-hidden rounded-full bg-white/15">
            <span
              className="block h-full rounded-full transition-[width] duration-300"
              style={{
                width: `${((focusIndex + 1) / items.length) * 100}%`,
                backgroundColor: TV_CORAL,
              }}
            />
          </span>
        )}
      </div>

      <MultiColorBar height="md" />
      <JoinQrCorner joinCode={joinCode} />
    </div>
  );
}

/**
 * feat/tv-join-qr-codes (D) — wrappe l'écran de jeu et affiche, par-dessus, le
 * QR de rejoindre EN GRAND centré quand l'animateur l'a togglé (`show`). TV
 * read-only : c'est l'animateur qui pilote le flag via screen-state.
 */
function ScreenWithQrOverlay({
  joinCode,
  show,
  children,
}: {
  joinCode: string;
  show: boolean;
  children: React.ReactNode;
}): JSX.Element {
  const { t } = useTranslation();
  const url = `${getShareableOrigin()}/play?session=${joinCode}`;
  return (
    <div className="relative">
      {children}
      {show && (
        <div className="fixed inset-0 z-50 flex flex-col items-center justify-center gap-6 bg-black/85 backdrop-blur-sm animate-fade-in">
          <p className="font-mono text-base uppercase tracking-[0.3em] text-white">
            {t('screen.joinTitle')}
          </p>
          <QRCode value={url} size={440} />
          <p className="font-mono text-5xl font-bold tracking-[0.3em] text-white">{joinCode}</p>
          <p className="font-editorial italic text-2xl text-white/80">{t('screen.joinHint')}</p>
        </div>
      )}
    </div>
  );
}

// feat/tv-round-results — les deux classements défilent tout seuls quand ils
// débordent (AutoScrollList, composant partagé avec TvScreenView).
function ScreenRoundPodiumView({
  joinCode,
  cumulative,
  roundRanking,
  joueurs,
  fastest,
  roundPosition,
}: {
  joinCode: string;
  cumulative: import('@tutti/shared').CumulativeScore[];
  roundRanking: RoundRankingEntry[];
  /** Mode équipes : les joueurs, sous les équipes. */
  joueurs: RoundPlayerEntry[] | null;
  fastest: FastestPlayer | null;
  roundPosition: number;
}): JSX.Element {
  const { t } = useTranslation();
  // fix/tv-podium-legibility — la liste défile (AutoScrollList) : on affiche
  // TOUT le classement, pas seulement le top 10.
  const cumulTop = cumulative;
  const fastestAvgSec =
    fastest && typeof fastest.avg_buzz_ms === 'number'
      ? (fastest.avg_buzz_ms / 1000).toFixed(2)
      : '—';
  return (
    // fix/podium-tv-qui-ne-defile-pas (03/12) — L'ÉCRAN FAIT LA HAUTEUR DE LA
    // TV, PAS PLUS. Avec `min-h-screen` la page grandissait avec le classement :
    // les listes n'avaient jamais « trop » de contenu, donc ne défilaient jamais,
    // et tout ce qui passait sous le bas de l'écran (à partir de la 11e équipe,
    // et le classement par joueur) restait invisible — une TV ne se déroule pas.
    // Mesuré avec 18 équipes : 2 210 px de contenu pour 1 080 px d'écran, aucun
    // défilement. Hauteur fixe + rangée de grille bornée : les deux listes
    // défilent toutes seules, comme prévu.
    <div className="h-screen overflow-hidden flex flex-col bg-gradient-to-b from-[#0E0D17] to-[#181628] text-white">
      <MultiColorBar height="md" />
      <main className="flex-1 min-h-0 flex flex-col items-center px-8 py-6 overflow-hidden">
        <p className="font-mono text-xs uppercase tracking-[0.3em] mb-1 text-[#FF3366]">
          {t('screen.roundPodiumEyebrow', { n: roundPosition })}
        </p>
        <h1 className="font-display text-5xl lg:text-6xl mb-5 text-white">
          {t('screen.roundPodiumTitle')}
        </h1>

        <div className="grid grid-cols-1 grid-rows-[minmax(0,3fr)_minmax(0,2fr)] lg:grid-rows-[minmax(0,1fr)] lg:grid-cols-[3fr_2fr] gap-6 w-full max-w-6xl flex-1 min-h-0">
          {/* Classement COMPLET de la manche — auto-scroll si débordement */}
          <section className="flex flex-col min-h-0">
            <p className="font-mono text-xs uppercase tracking-[0.25em] mb-3 text-[#FF3366]">
              {t('screen.roundRankingTitle')}
            </p>
            {roundRanking.length === 0 ? (
              <p className="font-editorial italic text-[#A5A1B8]/70">
                {t('host.intermission.noPoints')}
              </p>
            ) : (
              <AutoScrollList className="flex-1 min-h-0">
                <ol className="space-y-2 pr-1">
                  {roundRanking.map((e, idx) => (
                    <li
                      key={e.participant_id}
                      className="flex items-center gap-5 px-6 py-4 rounded-2xl"
                      style={{
                        backgroundColor: idx === 0 ? '#FF33661f' : '#ffffff08',
                        border: `1px solid ${idx === 0 ? '#FF336666' : '#ffffff12'}`,
                      }}
                    >
                      <span aria-hidden className="text-4xl w-14 text-center">
                        {idx < 3 ? (
                          <Rang rang={idx + 1} />
                        ) : (
                          <span className="font-mono text-2xl text-[#A5A1B8]">{idx + 1}</span>
                        )}
                      </span>
                      <span
                        className={`font-display flex-1 text-white ${classesNom(e.pseudo, 'podium')}`}
                      >
                        {e.pseudo}
                      </span>
                      <span className="font-mono text-4xl lg:text-5xl font-bold tabular-nums text-white">
                        +{e.points}
                      </span>
                    </li>
                  ))}
                </ol>
                {/* fix/podium-par-equipe — les équipes d'abord, les joueurs
                    ensuite, plus petits : le podium reste celui des équipes. */}
                {joueurs && joueurs.length > 0 && (
                  <>
                    <p className="font-mono text-xs uppercase tracking-[0.25em] mt-6 mb-3 text-[#A5A1B8]">
                      {t('host.intermission.parJoueur')}
                    </p>
                    <ol className="space-y-1.5 pr-1">
                      {joueurs.map((j) => (
                        <li
                          key={j.participant_id}
                          className="flex items-center gap-4 px-5 py-2.5 rounded-xl"
                          style={{ backgroundColor: '#ffffff08', border: '1px solid #ffffff10' }}
                        >
                          <span className="font-mono text-xl w-10 text-[#A5A1B8]">{j.rank}.</span>
                          <span className="flex-1 min-w-0">
                            <span
                              className={`font-display text-white ${classesNom(j.pseudo, 'liste')}`}
                            >
                              {j.pseudo}
                            </span>
                            {j.equipe && (
                              <span className="block font-mono text-sm uppercase tracking-wider text-[#A5A1B8]">
                                {j.equipe}
                              </span>
                            )}
                          </span>
                          <span className="font-mono text-2xl lg:text-3xl font-bold tabular-nums text-white">
                            +{j.points}
                          </span>
                        </li>
                      ))}
                    </ol>
                  </>
                )}
              </AutoScrollList>
            )}
          </section>

          {/* Plus rapide + classement général (cumul) */}
          <section className="flex flex-col min-h-0 gap-4">
            <div
              className="rounded-2xl px-4 py-4 text-center shrink-0"
              style={{ backgroundColor: '#FF336614', border: '1px solid #FF336655' }}
            >
              <p
                className="font-mono text-xs uppercase tracking-[0.2em] mb-2"
                style={{ color: '#FF3366' }}
              >
                {t('host.intermission.fastest')}
              </p>
              {fastest ? (
                <>
                  <p className="font-display text-3xl mb-1 text-white">{fastest.pseudo}</p>
                  <p className="font-mono text-sm text-[#A5A1B8]">
                    {t('host.intermission.avgBuzz', { ms: fastestAvgSec })}
                  </p>
                </>
              ) : (
                <p className="font-editorial italic text-[#A5A1B8]/70">
                  {t('host.intermission.noBuzz')}
                </p>
              )}
            </div>
            <div className="flex flex-col min-h-0">
              <p className="font-mono text-xs uppercase tracking-[0.2em] text-[#A5A1B8] mb-3">
                {t('screen.generalRankingTitle')}
              </p>
              <AutoScrollList className="flex-1 min-h-0">
                <ol className="space-y-1.5 pr-1">
                  {cumulTop.map((e, idx) => (
                    <li
                      key={e.id}
                      className="flex items-center gap-4 px-5 py-3 rounded-xl"
                      style={{
                        backgroundColor: idx === 0 ? '#FF33661a' : '#ffffff08',
                        border: `1px solid ${idx === 0 ? '#FF336655' : '#ffffff10'}`,
                      }}
                    >
                      <span className="font-mono text-xl w-10 text-[#A5A1B8]">{idx + 1}.</span>
                      <span
                        className={`font-display flex-1 text-white ${classesNom(e.label, 'podium')}`}
                      >
                        {e.label}
                      </span>
                      <span className="font-mono text-3xl lg:text-4xl font-bold tabular-nums text-white">
                        {e.total_points}
                      </span>
                    </li>
                  ))}
                </ol>
              </AutoScrollList>
            </div>
          </section>
        </div>

        <p className="font-mono text-sm tracking-[0.3em] text-[#A5A1B8] mt-4 shrink-0">
          {joinCode}
        </p>
      </main>
      <MultiColorBar height="md" />
    </div>
  );
}

function ScreenFinalPodiumView({
  joinCode,
  finalScores,
}: {
  joinCode: string;
  finalScores: import('@tutti/shared').CumulativeScore[];
}): JSX.Element {
  const { t } = useTranslation();
  const [first, second, third, ...rest] = finalScores;
  const winnerName = first?.label ?? '';
  const url = `${getShareableOrigin()}/play?session=${joinCode}`;
  return (
    // fix/podium-tv-qui-ne-defile-pas (03/12) — même règle que le podium de
    // manche : l'écran fait la hauteur de la TV. Depuis que le nombre d'équipes
    // n'est plus plafonné, la suite du classement (4e et au-delà) peut dépasser :
    // elle défile toute seule au lieu de pousser le QR code hors de l'écran.
    <div className="h-screen overflow-hidden flex flex-col bg-gradient-to-b from-[#0E0D17] to-[#181628] text-white">
      <MultiColorBar height="md" />
      <main className="flex-1 min-h-0 flex flex-col items-center justify-center p-8">
        <p className="font-mono text-sm uppercase tracking-[0.3em] mb-3 text-[#FF3366]">
          {t('screen.endedEyebrow')}
        </p>
        {/* Écran bas (moins de 900 px de haut) : titre et marges resserrés pour
            laisser de la place à la suite du classement. Sans effet en 1080p. */}
        <h1 className="font-display text-7xl lg:text-8xl [@media(max-height:900px)]:text-5xl mb-2 text-center text-white">
          {t('screen.endedTitle')}
        </h1>
        {winnerName && (
          <p
            className="font-editorial italic text-3xl mb-8 [@media(max-height:900px)]:text-2xl [@media(max-height:900px)]:mb-3"
            style={{ color: '#FF3366' }}
          >
            {t('screen.endedWinner', { name: winnerName })}
          </p>
        )}
        {finalScores.length > 0 && (
          <ol className="flex min-h-0 flex-col gap-3 max-w-2xl w-full mb-8 [@media(max-height:900px)]:gap-2 [@media(max-height:900px)]:mb-4">
            {[first, second, third].filter(Boolean).map((entry, idx) => (
              <li
                key={entry!.id}
                className="flex shrink-0 items-center gap-4 px-5 py-4 [@media(max-height:900px)]:py-2 rounded-2xl"
                style={{
                  backgroundColor: idx === 0 ? '#FF33661f' : '#ffffff08',
                  border: `1px solid ${idx === 0 ? '#FF336666' : '#ffffff12'}`,
                }}
              >
                <span aria-hidden className="text-4xl">
                  <Rang rang={idx + 1} />
                </span>
                <span
                  className={`font-display flex-1 text-white ${classesNom(entry!.label, 'podium')}`}
                >
                  {entry!.label}
                </span>
                <span className="font-mono text-2xl font-bold tabular-nums text-white">
                  {entry!.total_points}
                </span>
              </li>
            ))}
            {rest.length > 0 && (
              <li className="flex min-h-[6.5rem] flex-col px-5 py-3 rounded-2xl bg-white/[0.04] border border-white/10">
                <AutoScrollList className="min-h-0">
                  <ul className="space-y-1">
                    {rest.map((entry, idx) => (
                      <li
                        key={entry.id}
                        className="flex items-center gap-3 font-mono text-sm text-[#A5A1B8]"
                      >
                        <span className="w-6 text-right">{idx + 4}.</span>
                        <span className="flex-1 break-words line-clamp-2">{entry.label}</span>
                        <span className="tabular-nums">{entry.total_points}</span>
                      </li>
                    ))}
                  </ul>
                </AutoScrollList>
              </li>
            )}
          </ol>
        )}
        <div className="shrink-0 text-center">
          <p className="font-mono text-xs uppercase tracking-[0.2em] text-[#A5A1B8] mb-2">
            {t('screen.endedRematch')}
          </p>
          <div className="inline-block rounded-2xl bg-white p-2.5">
            <QRCode value={url} size={132} />
          </div>
          <p className="font-mono text-lg font-bold tracking-[0.2em] text-white mt-2">{joinCode}</p>
        </div>
      </main>
      <MultiColorBar height="md" />
    </div>
  );
}

// ── Visuel d'attente IDLE ────────────────────────────────────────────────

function FloatingVinyl({
  size,
  top,
  left,
  right,
  delay,
}: {
  size: number;
  top: string;
  left?: string;
  right?: string;
  delay: string;
}): JSX.Element {
  return (
    <div
      className="absolute opacity-30 animate-float-question"
      style={{
        top,
        left,
        right,
        width: size,
        height: size,
        animationDelay: delay,
        animationDuration: '6s',
      }}
    >
      <svg
        viewBox="0 0 120 120"
        className="w-full h-full animate-spin"
        style={{ animationDuration: '8s' }}
      >
        <circle cx="60" cy="60" r="56" fill="#1a1410" />
        <circle cx="60" cy="60" r="42" fill="none" stroke="#3d2f24" strokeWidth="0.5" />
        <circle cx="60" cy="60" r="34" fill="none" stroke="#3d2f24" strokeWidth="0.5" />
        <circle cx="60" cy="60" r="26" fill="none" stroke="#3d2f24" strokeWidth="0.5" />
        <circle cx="60" cy="60" r="18" fill="#00f0ff" stroke="#1a1410" strokeWidth="2" />
        <circle cx="60" cy="60" r="3" fill="#1a1410" />
      </svg>
    </div>
  );
}

function FloatingNote({
  size,
  top,
  left,
  right,
  delay,
  children,
}: {
  size: number;
  top: string;
  left?: string;
  right?: string;
  delay: string;
  children: React.ReactNode;
}): JSX.Element {
  return (
    <span
      aria-hidden
      className="absolute font-display text-raspberry/40 animate-pulse-buzz"
      style={{
        top,
        left,
        right,
        fontSize: size,
        animationDelay: delay,
      }}
    >
      {children}
    </span>
  );
}

/**
 * feat/tv-playlist-carousel — carrousel auto-rotation des playlists
 * officielles dispos. Charge le catalogue public scoped par session, affiche
 * deux à quatre playlists côte à côte et change de page toutes les 6s.
 *
 * Pas de navigation manuelle V1 — c'est purement décoratif/informatif sur la TV.
 * Les joueurs choisissent via leur smartphone (PlayPage ProposePlaylistButton).
 */
function LobbyPlaylistCarousel(props: {
  shortCode: string;
  /** Largeur de l'écran : fixe le nombre de playlists montrées à la fois. */
  largeur: number;
}): JSX.Element | null {
  const { i18n } = useTranslation();
  const [playlists, setPlaylists] = useState<
    Array<{
      id: string;
      name: string;
      description: string | null;
      theme: string | null;
      track_count: number;
      cover_url: string | null;
    }>
  >([]);
  const [idx, setIdx] = useState(0);
  // feat/tv-carousel-polish — résout URL absolue à partir du chemin retourné
  // par le backend (cover_url peut être relatif /api/library-cover/... ou
  // déjà absolu si fixé manuellement).
  const apiBase = (import.meta.env.VITE_API_URL as string | undefined) ?? 'http://localhost:3001';
  const resolveCover = (url: string | null | undefined): string | null => {
    if (!url) return null;
    if (url.startsWith('http://') || url.startsWith('https://')) return url;
    if (url.startsWith('/')) return apiBase.replace(/\/+$/, '') + url;
    return url;
  };

  useEffect(() => {
    let cancelled = false;
    void import('../lib/playlistProposals.js')
      .then(({ getLibraryCatalogForSession }) => getLibraryCatalogForSession(props.shortCode))
      .then((rows) => {
        if (cancelled) return;
        const isFr = i18n.language?.toLowerCase().startsWith('fr');
        setPlaylists(
          rows.slice(0, 15).map((p) => ({
            id: p.id,
            name: isFr ? p.name_fr : p.name_en,
            description: isFr ? p.description_fr : p.description_en,
            theme: p.theme,
            track_count: p.track_count,
            cover_url: resolveCover(p.cover_url),
          })),
        );
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.shortCode, i18n.language]);

  // feat/playlists-bien-visibles — PLUSIEURS PLAYLISTS À LA FOIS, EN GRAND.
  // Le bandeau n'en montrait qu'une, avec une petite pochette et beaucoup de
  // vide autour : de la salle, on ne lisait rien. Il en présente maintenant
  // deux à quatre côte à côte selon la largeur de l'écran, pochette et nom en
  // grand, et tourne par pages.
  const parPage = props.largeur >= 1700 ? 4 : props.largeur >= 1000 ? 3 : 2;
  const pages = Math.ceil(playlists.length / parPage);
  useEffect(() => {
    if (pages < 2) return;
    const id = window.setInterval(() => setIdx((i) => i + 1), 6000);
    return () => window.clearInterval(id);
  }, [pages]);

  if (playlists.length === 0) return null;
  const page = idx % pages;
  // La dernière page est complétée par le début de la liste : jamais de trou.
  const visibles = Array.from(
    { length: Math.min(parPage, playlists.length) },
    (_, k) => playlists[(page * parPage + k) % playlists.length]!,
  );

  return (
    <section
      data-testid="tv-lobby-playlists"
      className="shrink-0 border-t border-white/10 bg-[#12111d] px-6 pb-[1.6vh] pt-[1.4vh] lg:px-10"
    >
      <div className="mb-[1.2vh] flex items-center justify-between gap-4">
        <p
          className="font-mono text-[clamp(11px,1.6vh,15px)] uppercase tracking-[0.3em]"
          style={{ color: '#FF3366' }}
        >
          Playlists disponibles
        </p>
        <div className="flex gap-1.5" aria-hidden>
          {Array.from({ length: pages }, (_, i) => (
            <span
              key={i}
              className="h-1.5 rounded transition-all"
              style={{
                width: i === page ? '1.5rem' : '0.375rem',
                backgroundColor: i === page ? '#FF3366' : '#ffffff30',
              }}
            />
          ))}
        </div>
      </div>
      <ul
        key={page}
        className="grid animate-fade-in gap-4 lg:gap-6"
        style={{ gridTemplateColumns: `repeat(${visibles.length}, minmax(0, 1fr))` }}
      >
        {visibles.map((pl) => (
          <li
            key={pl.id}
            className="flex min-w-0 items-center gap-4 rounded-2xl border border-white/10 bg-white/[0.05] p-[clamp(8px,1.2vh,12px)]"
          >
            {/* Pochette mosaïque si disponible ; sinon le nom seul. */}
            {pl.cover_url && (
              <img
                src={pl.cover_url}
                alt=""
                aria-hidden
                className="aspect-square h-[clamp(72px,13.5vh,150px)] shrink-0 rounded-xl object-cover ring-1 ring-white/10"
                onError={(e) => {
                  // 404 NO_COVERS → masque l'image, garde le nom
                  (e.currentTarget as HTMLImageElement).style.display = 'none';
                }}
              />
            )}
            <div className="min-w-0 flex-1 text-left">
              <p className="line-clamp-2 font-display text-[clamp(1.15rem,3vh,2rem)] leading-[1.12] text-white">
                {pl.name}
              </p>
              <p className="mt-1.5 truncate font-mono text-[clamp(11px,1.5vh,15px)] uppercase tracking-[0.14em] text-[#A5A1B8]">
                {pl.track_count} morceaux
              </p>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
