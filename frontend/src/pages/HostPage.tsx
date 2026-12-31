/**
 * /host?session=CODE — host iPad / laptop, refonte multi-round (étape 9.5+).
 *
 * Machine à états :
 *   - waiting        : salle d'attente (joueurs rejoignent, host attend)
 *   - roundSelection : pas de round PLAYING, host choisit la prochaine playlist
 *   - roundPlaying   : un round est PLAYING (étape 10 : la mécanique de jeu)
 *   - intermission   : un round vient de se terminer, mini-podium
 *   - ended          : session terminée, podium final cumulé
 */

import {
  Component,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { Socket } from 'socket.io-client';
import type {
  BuzzResult,
  CorrectAnswerEntry,
  CumulativeScore,
  CurrentTrackState,
  Participant,
  ParticipantRole,
  Playlist,
  PointsJoueurEquipe,
  Session,
  SessionRoundWithPlaylist,
  SessionWithParticipants,
  Team,
} from '@tutti/shared';
import { DEFAULT_SESSION_SIZE, isAnimatorRole } from '@tutti/shared';
import {
  ajouterEquipe,
  changerEquipeJoueur,
  createRound,
  endRound,
  endSession,
  setPiloteAuto,
  getPointsJoueurs,
  getPublicSession,
  getSession,
  giveAnswer,
  hostPauseSession,
  hostResumeSession,
  hostRestartTrack,
  kickParticipant,
  moveParticipantTeam,
  nextTrack,
  playTrack,
  setParticipantRole,
  skipTrack,
  startRound,
  startSession,
  toggleParticipantMaster,
  hidePodium,
} from '../lib/sessions.js';
import { ApiError } from '../lib/api.js';
import {
  abandonSession,
  postQrOverlay,
  postLyricsOverlay,
  postRejectLyrics,
} from '../lib/screenState.js';
import { JoinQrCorner } from '../components/host/JoinQrCorner.js';
import { fetchCurrentLyrics, type LrcLine } from '../lib/lyrics.js';
import { connectAsHost } from '../lib/socket.js';
import { getMe } from '../lib/me.js';
import { useSpotifyPlayer } from '../lib/useSpotifyPlayer.js';
import { useSpotifyAudioSync } from '../lib/useSpotifyAudioSync.js';
import { useYouTubePlayer } from '../lib/useYouTubePlayer.js';
import { useYouTubeAudioSync } from '../lib/useYouTubeAudioSync.js';
import { useAppleMusicPlayer } from '../lib/useAppleMusicPlayer.js';
import { useChansonMinuitApple } from '../lib/useChansonMinuitApple.js';
import { useAppleMusicAudioSync } from '../lib/useAppleMusicAudioSync.js';
import { useExternalPlayerScreen, USE_NATIVE_TV } from '../lib/useExternalPlayerScreen.js';
import { externalScreen } from '../lib/externalScreen.js';
import { remoteLog, installRemoteErrorCapture } from '../lib/remoteLog.js';
import { useLangueDeLaPartie } from '../lib/useLangueDeLaPartie.js';
import { useNouvelleVersion } from '../lib/useNouvelleVersion.js';
import { useLobbyAmbiance } from '../lib/useLobbyAmbiance.js';
import { BoutonMinuit } from '../components/minuit/BoutonMinuit.js';
import { useAnnoncerPartie, useMinuitStore } from '../stores/minuit.js';
import { getReglageAmbiance, type ReglageAmbiance } from '../lib/ambiance.js';
import {
  isCapacitorNative,
  getShareableOrigin,
  supportsNativeAppleMusic,
} from '../lib/platform.js';
import { nativeMusicKit } from '../lib/nativeMusicKit.js';
import { setAppleSeul } from '../lib/sonNatif.js';
import { getAppleMusicStatus, getApplePublicTokens } from '../lib/appleMusic.js';
import { unlockAudioSync } from '../lib/audioUnlock.js';
import { usePwa } from '../lib/usePwa.js';
import { ContentBlockerWarning } from '../components/ContentBlockerWarning.js';
// MinScreen retiré — console animateur utilisable depuis tout écran (iPhone inclus).
import {
  Badge,
  Button,
  Card,
  Modal,
  MultiColorBar,
  TitleHandwritten,
  Underline,
} from '../components/ui/index.js';
import { QRCode } from '../components/host/QRCode.js';
import { RoundSelectionScreen } from '../components/host/RoundSelectionScreen.js';
import { NoProviderModal } from '../components/host/library/NoProviderModal.js';
import { PreviewModal } from '../components/host/library/PreviewModal.js';
import {
  getLibraryPlaylist,
  launchLibraryPlaylist,
  type LibraryPlaylistDetail,
  type LibraryPlaylistSummary,
  type PreferProvider,
} from '../lib/library.js';
import { PreGameStartScreen } from './host/PreGameStartScreen.js';
import {
  computePlayability,
  type HostProviders,
  type PlayabilityReport,
} from '../lib/providerSelection.js';
import {
  getSpotifyStatus,
  getYouTubeStatus,
  startSpotifyConnect,
  startYouTubeConnect,
} from '../lib/music.js';
import { RoundIntermissionScreen } from '../components/host/RoundIntermissionScreen.js';
import { ExpressPlaylistModal } from '../components/host/ExpressPlaylistModal.js';
import { RoundProgramPanel } from '../components/host/RoundProgramPanel.js';
// fix/restrict-banners-to-host-pages — bandeau Safari déplacé d'AdminLayout
// vers HostPage. Justification : Safari bloque la lecture audio en HostPage
// (Spotify SDK / YouTube IFrame), mais pas en admin dashboard où aucun
// média ne joue. Ne pas effrayer les visiteurs en /admin/* avec un message
// technique qui ne les concerne pas.
import { SafariMediaBanner } from '../components/admin/SafariMediaBanner.js';
import { PlayersPanel } from '../components/host/PlayersPanel.js';
import {
  ParticipantsList,
  TeamsView,
  type GestionEquipes,
} from '../components/host/ListesJoueurs.js';
import { PlayerControls } from '../components/host/PlayerControls.js';
import { SeekBar } from '../components/host/SeekBar.js';
import { MainScreenView } from './screen/MainScreenView.js';
import { HostQuizzView } from './HostQuizzView.js';
import { TvCastButton } from '../components/host/TvCastButton.js';
import { BadgeAppleMusic } from '../components/host/BadgeAppleMusic.js';
import { BadgeManches } from '../components/host/BadgeManches.js';
import { PwaSafetyControls } from '../components/host/PwaSafetyControls.js';
import { compterManchesCompletes } from '../lib/manches.js';
import { Icone } from '../components/ui/Icone.js';

interface Toast {
  id: string;
  text: string;
  tone: 'spritz' | 'basil' | 'raspberry';
}

// Bug v2 (fix/end-round-blank-page-v2) — ErrorBoundary autour du contenu
// dynamique pour éviter qu'un crash dans RoundIntermissionScreen /
// RoundPlayingScreen / RoundSelectionScreen ne fasse unmount tout le
// HostPage en silence (= page vide). Au lieu de ça : on log l'erreur +
// affiche un fallback avec bouton "Continuer" pour reset le boundary.
interface HostContentBoundaryState {
  error: Error | null;
}
class HostContentBoundary extends Component<
  { children: ReactNode; fallback: ReactNode },
  HostContentBoundaryState
> {
  state: HostContentBoundaryState = { error: null };
  static getDerivedStateFromError(error: Error): HostContentBoundaryState {
    return { error };
  }
  componentDidCatch(error: Error, info: { componentStack?: string | null }): void {
    // fix/tv-cast-desktop-guard-and-boundary-capture — log TAGGÉ (capturé par
    // DebugOverlay 🐛 sur iPad) avec message + stack complète + component stack
    // React, pour diagnostiquer le crash host à distance (pas d'accès console).
    const msg = error instanceof Error ? error.message : String(error);
    const stack = error instanceof Error ? (error.stack ?? '(no stack)') : '';
    console.error(
      `[HostContentBoundary] Caught render error | message=${msg}\nstack=${stack}\ncomponentStack=${info.componentStack ?? '(none)'}`,
    );
  }
  render(): ReactNode {
    if (this.state.error) {
      console.warn(
        '[HostContentBoundary] Rendering fallback (error=' + String(this.state.error) + ')',
      );
      return this.props.fallback;
    }
    return this.props.children;
  }
}

export function HostPage(): JSX.Element {
  // Console animateur accessible TOUTES tailles (iPhone 375px inclus).
  // Plus de wrap MinScreen — le layout interne s'adapte responsive.
  //
  // fix/eliminate-blank-pages-state-recovery — ErrorBoundary niveau racine
  // pour garantir qu'aucun crash de composant (header, banner, sidebar, etc.)
  // ne produit une page blanche. Le boundary intérieur (autour du content
  // dynamique seul) gère les crashes de phase, celui-ci gère TOUT le reste.
  return (
    <HostContentBoundary fallback={<HostPageTopLevelFallback />}>
      <HostPageInner />
    </HostContentBoundary>
  );
}

/**
 * Fallback affiché si HostPageInner crash AVANT d'avoir pu monter quoi que ce
 * soit (cas extrême : crash dans useState/useEffect au boot, broken import,
 * etc.). Layout minimaliste hardcodé (pas de t()/components qui pourraient
 * eux-mêmes throw) pour garantir une UI lisible quoi qu'il arrive.
 */
function HostPageTopLevelFallback(): JSX.Element {
  // fix/tv-cast-desktop-guard-and-boundary-capture — marqueur taggé capturé par
  // le DebugOverlay 🐛 : confirme que c'est le boundary TOP-LEVEL qui a rendu
  // (vs le boundary de contenu interne). À lire avec le log
  // [HostContentBoundary] message+stack émis juste avant.
  console.error('[HostPageTopLevel] Fallback rendu — crash hors phase (corps HostPage / hook)');
  return (
    <main className="min-h-screen flex items-center justify-center bg-cream p-6">
      <div className="max-w-lg text-center border-2 border-hairline rounded-2xl bg-panel p-6">
        <p className="text-3xl mb-2" aria-hidden>
          <Icone nom="alerte" />
        </p>
        <h1 className="font-display text-2xl mb-2">Erreur d'affichage</h1>
        <p className="text-sm text-ink-2 mb-4">
          La page host a rencontré un problème inattendu. Aucune donnée n'a été perdue côté serveur
          — recharge la page pour reprendre où tu en étais.
        </p>
        <div className="flex flex-wrap gap-2 justify-center">
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="px-4 py-2 bg-spritz-deep text-cream font-medium rounded border-2 border-hairline"
          >
            Recharger
          </button>
          <a
            href="/admin"
            className="px-4 py-2 bg-cream-2 text-ink font-medium rounded border-2 border-hairline"
          >
            Dashboard
          </a>
        </div>
      </div>
    </main>
  );
}

function HostPageInner(): JSX.Element {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const shortCode = params.get('session');

  const [session, setSession] = useState<SessionWithParticipants | null>(null);
  const [cumulative, setCumulative] = useState<CumulativeScore[]>([]);
  const [hostSocket, setHostSocket] = useState<Socket | null>(null);
  const [error, setError] = useState<string | null>(null);
  /**
   * fix/apple-ne-repond-plus — le lecteur Apple de l'iPad refuse TOUT.
   * Soirée du 06/11, 23:10 → 23:13 : sept morceaux différents refusés en 3 à
   * 5 ms avec la même erreur (MPMusicPlayerControllerErrorDomain 1), la
   * console sautant de l'un à l'autre ; relancer l'app a tout réparé (même
   * morceau joué une minute après). Recharger la console ne suffit pas : le
   * lecteur Apple vit dans l'app, pas dans la page. Dès que deux morceaux
   * DIFFÉRENTS sont refusés coup sur coup, on arrête de sauter et on dit le
   * seul geste qui marche.
   */
  const [appleBloque, setAppleBloque] = useState(false);
  const [toasts, setToasts] = useState<Toast[]>([]);

  // ── feat/equipes-en-cours-de-partie (Thomas, 03/12) ──────────────────────
  // Pendant une partie en équipes : ajouter une équipe et la nommer, voir les
  // points de chaque joueur dans chaque équipe, changer un joueur d'équipe
  // avec ou sans ses points. Les fiches d'équipe (accueil, fenêtre « Gestion
  // des joueurs », quiz) reçoivent toutes le même objet `gestionEquipes`.
  const [pointsJoueurs, setPointsJoueurs] = useState<PointsJoueurEquipe[]>([]);
  const idPartie = session?.id ?? null;
  const enEquipes = session?.mode === 'TEAMS';
  // Qui est dans quelle équipe : un changement d'équipe fait relire les points.
  const repartition = (session?.participants ?? []).map((p) => `${p.id}:${p.team_id}`).join('|');
  useEffect(() => {
    if (!idPartie || !enEquipes) {
      setPointsJoueurs([]);
      return;
    }
    let vivant = true;
    void getPointsJoueurs(idPartie)
      .then((points) => {
        if (vivant) setPointsJoueurs(points);
      })
      .catch((err: unknown) => console.warn('[Équipes] points par joueur non lus :', err));
    return () => {
      vivant = false;
    };
    // `cumulative` change à chaque point marqué ou corrigé : on relit alors.
  }, [idPartie, enEquipes, cumulative, repartition]);
  const sessionPourEquipes = useRef(session);
  sessionPourEquipes.current = session;
  const gestionEquipes = useMemo<GestionEquipes | undefined>(() => {
    if (!idPartie || !enEquipes) return undefined;
    const nomDe = (pid: string): string =>
      sessionPourEquipes.current?.participants.find((p) => p.id === pid)?.pseudo ?? '';
    const equipeDe = (tid: string): string =>
      ((sessionPourEquipes.current?.teams_config as Team[] | null) ?? []).find((e) => e.id === tid)
        ?.name ?? '';
    return {
      points: pointsJoueurs,
      ajouterEquipe: async (nom) => {
        try {
          const equipes = await ajouterEquipe(idPartie, nom);
          setSession((prev) => (prev ? { ...prev, teams_config: equipes } : prev));
          return null;
        } catch (err: unknown) {
          console.error('[Équipes] ajout en échec :', err);
          // Le serveur dit pourquoi (nom déjà pris, partie terminée…).
          return err instanceof ApiError && err.status < 500
            ? err.message
            : t('host.equipeAjoutEchec');
        }
      },
      deplacer: async (pid, tid, avecPoints) => {
        try {
          const bilan = await changerEquipeJoueur(idPartie, pid, tid, avecPoints);
          const qui = { pseudo: nomDe(pid), equipe: equipeDe(tid) };
          // Sans ses points : la fiche change d'équipe sous les yeux, rien à ajouter.
          if (!bilan) return;
          const morceaux = [t('host.equipeBilan', { ...qui, transferes: bilan.transferes })];
          if (bilan.non_cumules > 0) {
            morceaux.push(t('host.equipeBilanNonCumules', { points: bilan.non_cumules }));
          }
          if (bilan.remplaces > 0) {
            morceaux.push(t('host.equipeBilanRemplaces', { points: bilan.remplaces }));
          }
          pushToast(setToasts, morceaux.join(' · '), 'basil');
        } catch (err: unknown) {
          console.error('[Équipes] changement en échec :', err);
          pushToast(setToasts, t('host.equipeDeplacementEchec'), 'raspberry');
        }
      },
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [idPartie, enEquipes, pointsJoueurs]);
  const [busy, setBusy] = useState(false);
  /** feat/pilote-automatique — `busy` lisible depuis un minuteur sans re-rendu. */
  const busyRef = useRef(false);
  const [expressModalOpen, setExpressModalOpen] = useState(false);
  const [forcedSelection, setForcedSelection] = useState(false);
  const [currentTrack, setCurrentTrack] = useState<CurrentTrackState | null>(null);
  // feat/next-track-preload — morceau SUIVANT du tirage (canal privilégié) :
  // préchargé dans le lecteur pendant le morceau courant → « Suivant » instantané.
  const [nextPreload, setNextPreload] = useState<{
    provider: string;
    provider_track_id: string;
  } | null>(null);
  // recentBuzzes : conservé pour l'ancien BuzzFeed du mode A. Il sera
  // alimenté par track:correct_answer (mappé en BuzzResult-like) en commit
  // ultérieur — pour l'instant vide, le BuzzFeed restera "Pas encore de buzz".
  const [recentBuzzes] = useState<BuzzResult[]>([]);
  const [correctAnswers, setCorrectAnswers] = useState<CorrectAnswerEntry[]>([]);
  const [phase2StartedAt, setPhase2StartedAt] = useState<string | null>(null);
  const [lastReveal, setLastReveal] = useState<{
    artist: string;
    title: string;
    song_title?: string | null;
  } | null>(null);
  // Set des participants avec un buzz ouvert (mic en cours d'enregistrement).
  // Sert au compteur "X joueurs ont buzzé" en phase 1 (maquette 06).
  const [activeBuzzers, setActiveBuzzers] = useState<Set<string>>(new Set());

  // feat/tv-carousel-polish — propositions playlists reçues en lobby.
  // Alimenté par socket event 'proposal:received'. Chip + modale d'agrégation.
  interface ProposalEvent {
    official_playlist_id: string;
    playlist_name: string;
    participant_pseudo: string;
  }
  const [proposals, setProposals] = useState<ProposalEvent[]>([]);

  // fix/eliminate-blank-pages-state-recovery — état socket pour bandeau
  // "Reconnexion..." discret en cas de coupure réseau. Connecté par défaut
  // (optimiste) pour éviter le flash au boot avant que socket.io ait acked.
  const [socketConnected, setSocketConnected] = useState(true);
  // fix/minuteurs-de-buzz-qui-s-accumulent — annulés au démontage.
  const minuteursBuzzRef = useRef<Set<number>>(new Set());

  // ── Bootstrap : socket + state initial ─────────────────────────────────
  useEffect(() => {
    if (!shortCode) {
      setError(t('host.missingCode'));
      return;
    }
    let cancelled = false;
    let socket: Socket | null = null;

    const init = async (): Promise<void> => {
      try {
        const publicView = await getPublicSession(shortCode);
        if (cancelled) return;
        socket = await connectAsHost();
        setHostSocket(socket);
        // fix/console-remplacee-par-une-erreur — UNE COUPURE RÉSEAU NE DOIT PAS
        // EFFACER LA CONSOLE. Ce message est émis à CHAQUE tentative de
        // reconnexion, et le moindre échec remplaçait tout l'écran de contrôle
        // par une page d'erreur dont le seul bouton met fin à la soirée. Le
        // socket se reconnecte pourtant tout seul, indéfiniment. On se contente
        // donc de le noter et d'allumer un témoin discret.
        socket.on('connect_error', (err) => {
          if (cancelled) return;
          console.warn('[Socket] connexion refusée ou perdue :', err.message);
        });
        // fix/eliminate-blank-pages-state-recovery — tracking de l'état
        // socket pour bandeau "Reconnexion..." + re-sync auto au reconnect.
        socket.on('disconnect', (reason) => {
          if (cancelled) return;
          console.warn(`[HostPage] Socket disconnect reason=${reason}`);
          setSocketConnected(false);
        });
        socket.on('connect', () => {
          if (cancelled) return;
          console.info('[HostPage] Socket connect (initial or reconnect)');
          setSocketConnected(true);
        });
        // socket.io fire 'reconnect' après reconnexions auto réussies (config
        // reconnection: true, attempts: Infinity dans lib/socket.ts). Au
        // reconnect, on re-emit join_by_code pour resync session + active_track
        // depuis le serveur (source de vérité), évitant tout drift d'état
        // pendant la déconnexion (track terminé, round changé, etc.).
        socket.io.on('reconnect', () => {
          if (cancelled || !socket) return;
          console.info('[HostPage] Socket reconnected → re-syncing state');
          setSocketConnected(true);
          // Re-emit join_by_code → re-fetch full session + active_track via
          // callback (même payload qu'au bootstrap initial).
          socket.emit(
            'session:join_by_code',
            { shortCode: publicView.short_code },
            (resp: {
              ok: boolean;
              session?: SessionWithParticipants;
              active_track?: CurrentTrackState | null;
              error?: string;
            }) => {
              if (cancelled) return;
              if (resp.ok && resp.session) {
                console.info('[HostPage] Reconnect re-sync OK');
                setSession(resp.session);
                setCurrentTrack(resp.active_track ?? null);
                if (resp.active_track) {
                  setCorrectAnswers(resp.active_track.correct_answers);
                  setPhase2StartedAt(resp.active_track.phase2_started_at);
                }
                void getSession(resp.session.id)
                  .then((r) => {
                    if (!cancelled) setCumulative(r.cumulative);
                  })
                  .catch(() => {});
              } else {
                console.warn('[HostPage] Reconnect re-sync FAILED', resp.error);
              }
            },
          );
        });

        // ⚠️ Listeners attachés AVANT l'emit join_by_code — si on les
        // attache dans le callback, on rate les broadcasts émis pendant
        // la latence callback (race condition).
        const sessionIdRef: { current: string | null } = { current: null };
        socket.on('participant:joined', ({ participant }: { participant: Participant }) => {
          setSession((s) => (s ? { ...s, participants: [...s.participants, participant] } : s));
          pushToast(setToasts, t('host.toastJoined', { pseudo: participant.pseudo }), 'spritz');
        });
        socket.on('participant:moved_team', ({ participant }: { participant: Participant }) => {
          setSession((s) =>
            s
              ? {
                  ...s,
                  participants: s.participants.map((p) =>
                    p.id === participant.id ? participant : p,
                  ),
                }
              : s,
          );
        });
        // feat/equipes-en-cours-de-partie — une équipe ajoutée (ici, sur une
        // autre console ou depuis le téléphone de l'animateur).
        socket.on('session:teams', ({ teams_config }: { teams_config: Team[] }) => {
          setSession((s) => (s ? { ...s, teams_config } : s));
        });
        socket.on('participant:kicked', ({ participant }: { participant: Participant }) => {
          setSession((s) =>
            s ? { ...s, participants: s.participants.filter((p) => p.id !== participant.id) } : s,
          );
          pushToast(setToasts, t('host.toastKicked', { pseudo: participant.pseudo }), 'raspberry');
        });
        socket.on(
          'participant:master_changed',
          ({ participant, is_master }: { participant: Participant; is_master: boolean }) => {
            setSession((s) =>
              s
                ? {
                    ...s,
                    participants: s.participants.map((p) =>
                      p.id === participant.id
                        ? { ...p, is_master, role: participant.role }
                        : { ...p, is_master: false, role: 'PLAYER' },
                    ),
                  }
                : s,
            );
          },
        );
        // feat/multi-animator-roles — attribution MULTI-animateurs (n'affecte
        // que la cible, contrairement au master toggle single-master ci-dessus).
        socket.on('participant:role_changed', ({ participant }: { participant: Participant }) => {
          setSession((s) =>
            s
              ? {
                  ...s,
                  participants: s.participants.map((p) =>
                    p.id === participant.id
                      ? { ...p, role: participant.role, is_master: participant.is_master }
                      : p,
                  ),
                }
              : s,
          );
        });
        socket.on('session:started', ({ session: s }: { session: Session }) => {
          setSession((prev) => (prev ? { ...prev, ...s } : prev));
          pushToast(setToasts, t('host.toastStarted'), 'basil');
        });
        socket.on(
          'session:ended',
          ({ session: s, cumulative: c }: { session: Session; cumulative: CumulativeScore[] }) => {
            console.info(
              `[HostPage] Socket event session:ended at ${Date.now()} status=${s.status} cumulative.count=${c.length}`,
            );
            setSession((prev) => (prev ? { ...prev, ...s } : prev));
            setCumulative(c);
            // Cleanup défensif : si le socket arrive AVANT la résolution du
            // POST /end (cas mode B où master termine via /play, host reçoit
            // l'event mais n'a pas appelé endSession lui-même), on s'assure
            // que le state local est cohérent.
            setCurrentTrack(null);
            setActiveBuzzers(new Set());
          },
        );
        // fix/lobby-ferme-avant-lancement — la soirée vient d'être fermée
        // automatiquement par le serveur. Sans ça, la console gardait le QR
        // affiché et ne l'apprenait qu'au clic « Lancer ».
        socket.on(
          'session:auto_closed',
          ({ inactiviteMinutes }: { inactiviteMinutes?: number }) => {
            if (cancelled) return;
            const heures = Math.max(1, Math.round((inactiviteMinutes ?? 120) / 60));
            console.warn('[HostPage] soiree fermee automatiquement (inactivite)');
            setError(
              `Cette partie a été fermée automatiquement après ${heures} h sans activité. ` +
                'Crée une nouvelle partie depuis le tableau de bord — les joueurs devront rescanner le QR.',
            );
          },
        );
        // feat/classement-final-persistant — fermé depuis le téléphone ou l'iPad.
        socket.on('session:podium_hidden', () => {
          if (cancelled) return;
          console.info('[HostPage] podium final fermé → tableau de bord');
          navigate('/admin/dashboard?notice=session-ended');
        });
        socket.on('round:created', ({ round }: { round: SessionRoundWithPlaylist }) => {
          setSession((prev) => (prev ? { ...prev, rounds: [...prev.rounds, round] } : prev));
        });
        socket.on('round:started', ({ round }: { round: SessionRoundWithPlaylist }) => {
          setSession((prev) =>
            prev
              ? {
                  ...prev,
                  rounds: prev.rounds.map((r) =>
                    r.id === round.id
                      ? round
                      : r.status === 'PLAYING'
                        ? { ...r, status: 'ENDED' }
                        : r,
                  ),
                }
              : prev,
          );
        });
        // feat/relancer-le-son-telecommande — l'animateur au téléphone demande
        // une relance du son : la console relance le morceau sur SON lecteur.
        socket.on('audio:kick', () => {
          console.info('[HostPage] audio:kick reçu → relance du son');
          audioUnlockRef.current();
        });

        socket.on('round:ended', ({ round }: { round: SessionRoundWithPlaylist }) => {
          console.info(
            `[HostPage] Socket event round:ended at ${Date.now()} roundId=${round.id} position=${round.position} status=${round.status}`,
          );
          setSession((prev) =>
            prev
              ? { ...prev, rounds: prev.rounds.map((r) => (r.id === round.id ? round : r)) }
              : prev,
          );
          setCurrentTrack(null);
        });
        socket.on('track:start', ({ state }: { state: CurrentTrackState }) => {
          // fix/ancien-morceau-qui-continue — OUBLIER LE PRÉCHARGÉ.
          // Le serveur émet `track:start` AVANT `track:answer` : entre les
          // deux, le morceau courant est déjà N+1 alors que `nextPreload`
          // désigne encore N+1. Sans cette remise à zéro, on préparait le
          // morceau EN COURS comme « suivant » : la file recevait un doublon,
          // et au changement la salle entendait le morceau précédent pendant
          // que l'écran affichait déjà le nouveau.
          setNextPreload(null);
          setCurrentTrack(state);
          setCorrectAnswers([]);
          setPhase2StartedAt(null);
          setLastReveal(null);
          setActiveBuzzers(new Set());
        });
        // feat/multi-animator-roles — canal PRIVILÉGIÉ. Le host (toujours dans
        // la room answers:{id}) reçoit ici la réponse caviardée du track:start
        // et la fusionne dans currentTrack pour l'afficher sur la console.
        socket.on(
          'track:answer',
          (a: {
            round_id: string;
            track_index: number;
            phase: CurrentTrackState['phase'];
            artist: string;
            title: string;
            album: string | null;
            year: number | null;
            cover_url: string | null;
            /** feat/next-track-preload — morceau suivant du tirage (privilégié). */
            next_preload?: { provider: string; provider_track_id: string } | null;
          }) => {
            setNextPreload(a.next_preload ?? null);
            setCurrentTrack((prev) =>
              prev && prev.round_id === a.round_id && prev.track_index === a.track_index
                ? {
                    ...prev,
                    artist: a.artist,
                    title: a.title,
                    album: a.album,
                    year: a.year,
                    cover_url: a.cover_url,
                  }
                : prev,
            );
          },
        );
        socket.on(
          'buzz:received',
          (payload: {
            round_id: string;
            participant_id: string;
            participant_pseudo: string;
            buzzed_at_ms: number;
            expires_at_ms: number;
          }) => {
            setActiveBuzzers((prev) => {
              const next = new Set(prev);
              next.add(payload.participant_id);
              return next;
            });
            const remainingMs = Math.max(0, payload.expires_at_ms - Date.now());
            // fix/minuteurs-de-buzz-qui-s-accumulent — ILS SONT MÉMORISÉS ET
            // ANNULÉS. Un minuteur était créé à chaque buzz et jamais nettoyé :
            // sur une manche à quarante joueurs, plusieurs centaines vivaient
            // en parallèle, chacun retenant sa charge utile, et ils tiraient
            // encore après la fin de la partie.
            const idMinuteur = window.setTimeout(() => {
              minuteursBuzzRef.current.delete(idMinuteur);
              setActiveBuzzers((prev) => {
                if (!prev.has(payload.participant_id)) return prev;
                const next = new Set(prev);
                next.delete(payload.participant_id);
                return next;
              });
            }, remainingMs);
            minuteursBuzzRef.current.add(idMinuteur);
          },
        );
        socket.on('track:correct_answer', (entry: CorrectAnswerEntry) => {
          setCorrectAnswers((prev) => [...prev, entry]);
          const sid = sessionIdRef.current;
          if (sid) {
            void getSession(sid)
              .then((res) => setCumulative(res.cumulative))
              .catch(() => {});
          }
        });
        // feat/pilote-automatique — l'état arrive par socket pour que la TV et le
        // téléphone master sachent que la partie tourne seule.
        socket.on('session:pilote_auto', ({ pilote_auto }: { pilote_auto: boolean }) => {
          setSession((prev) => (prev ? { ...prev, pilote_auto } : prev));
        });
        socket.on(
          'track:phase_changed',
          (payload: {
            round_id: string;
            track_index?: number;
            phase: CurrentTrackState['phase'];
            phase2_started_at?: string;
            artist?: string;
            title?: string;
            song_title?: string | null;
          }) => {
            // fix/buzzers-coupes-a-tort — ON ÉCARTE UN MESSAGE PÉRIMÉ.
            // Un changement de phase destiné à un AUTRE morceau (minuteur
            // d'une manche précédente, message arrivé en retard) coupait les
            // buzzers du morceau en cours. On ne l'applique que s'il désigne
            // bien la manche ET le morceau affichés.
            let perime = false;
            setCurrentTrack((prev) => {
              if (!prev) return prev;
              if (
                payload.round_id !== prev.round_id ||
                (payload.track_index !== undefined && payload.track_index !== prev.track_index)
              ) {
                perime = true;
                return prev;
              }
              return { ...prev, phase: payload.phase };
            });
            if (perime) {
              console.info('[Socket] changement de phase périmé — ignoré');
              return;
            }
            if (payload.phase === 'phase2' && payload.phase2_started_at) {
              setPhase2StartedAt(payload.phase2_started_at);
            }
            if (payload.phase === 'phase3-revealed' && payload.artist && payload.title) {
              setLastReveal({
                artist: payload.artist,
                title: payload.title,
                song_title: payload.song_title ?? null,
              });
            }
          },
        );
        socket.on(
          'track:revealed',
          (payload: {
            round_id: string;
            artist: string;
            title: string;
            song_title?: string | null;
          }) => {
            setLastReveal({
              artist: payload.artist,
              title: payload.title,
              song_title: payload.song_title ?? null,
            });
          },
        );
        socket.on('session:paused', () => {
          console.info('[Socket] session:paused received');
          setSession((prev) => (prev ? { ...prev, is_paused: true } : prev));
        });
        // feat/tv-carousel-polish — proposition playlist reçue d'un joueur
        // pendant le lobby. Append + dedup (même playlist, même pseudo).
        socket.on(
          'proposal:received',
          (evt: {
            official_playlist_id: string;
            playlist_name: string;
            participant_pseudo: string;
          }) => {
            console.info('[Socket] proposal:received', evt);
            setProposals((prev) => {
              const dup = prev.some(
                (p) =>
                  p.official_playlist_id === evt.official_playlist_id &&
                  p.participant_pseudo === evt.participant_pseudo,
              );
              if (dup) return prev;
              return [
                ...prev,
                {
                  official_playlist_id: evt.official_playlist_id,
                  playlist_name: evt.playlist_name,
                  participant_pseudo: evt.participant_pseudo,
                },
              ];
            });
          },
        );
        socket.on('session:resumed', () => {
          console.info('[Socket] session:resumed received');
          setSession((prev) => (prev ? { ...prev, is_paused: false } : prev));
        });
        // feat/sans-animateur — la télécommande (master) a demandé un seek → la
        // CONSOLE applique sur SON lecteur (cf. effet pendingSeek plus bas).
        // On passe par un state (pas d'appel direct) pour éviter la closure
        // périmée : l'effet lit le lecteur/provider courants.
        socket.on('track:seek', ({ position_ms }: { position_ms: number }) => {
          console.info('[Socket] track:seek received →', position_ms, 'ms');
          setPendingSeek({ ms: position_ms, at: Date.now() });
        });
        // feat/master-volume — la manette a réglé le volume → la CONSOLE applique
        // sur SON lecteur (cf. effet pendingVolume plus bas). Même logique que le
        // seek : state + effet pour lire le lecteur courant (pas de closure périmée).
        // feat/synced-lyrics — le serveur fait autorité sur l'affichage des
        // paroles (bouton console OU télécommande). `available: false` arrive
        // après un rejet « Paroles fausses » → le bouton doit disparaître.
        socket.on('lyrics:overlay', ({ on, available }: { on: boolean; available?: boolean }) => {
          setLyricsOn(on);
          if (available === false) setLyricsRejected(true);
        });
        socket.on('track:volume', ({ volume }: { volume: number }) => {
          console.info('[Socket] track:volume received →', Math.round(volume * 100), '%');
          setPendingVolume({ v: volume, at: Date.now() });
        });
        socket.on('scores:invalidated', () => {
          const sid = sessionIdRef.current;
          if (sid) {
            void getSession(sid)
              .then((res) => setCumulative(res.cumulative))
              .catch(() => {});
          }
        });

        // fix/chargement-sans-fin — LA RÉPONSE DU SERVEUR EST ATTENDUE, PAS
        // ESPÉRÉE. Si l'accusé de réception n'arrivait jamais (gestionnaire
        // serveur bloqué sur une requête base), la console restait sur
        // « Chargement… » pour toujours, sans même un bouton pour recharger :
        // il fallait fermer l'application. Dix secondes, puis on le dit.
        const minuteurAccuse = window.setTimeout(() => {
          if (cancelled) return;
          setError('Le serveur ne répond pas au démarrage de la console. Recharge la page.');
        }, 10_000);

        // Maintenant on emit le join — listeners déjà en place.
        socket.emit(
          'session:join_by_code',
          { shortCode: publicView.short_code },
          (resp: {
            ok: boolean;
            session?: SessionWithParticipants;
            active_track?: CurrentTrackState | null;
            error?: string;
          }) => {
            window.clearTimeout(minuteurAccuse);
            if (cancelled) return;
            if (!resp.ok || !resp.session) {
              setError(resp.error ?? t('host.notFound'));
              return;
            }
            sessionIdRef.current = resp.session.id;
            setSession(resp.session);
            // Phase 2.3 : restore activeTrack au reload — si un round est
            // PLAYING et qu'on a un snapshot mémoire, on rehydrate currentTrack
            // sans attendre un nouveau track:start.
            if (resp.active_track) {
              setCurrentTrack(resp.active_track);
              setCorrectAnswers(resp.active_track.correct_answers);
              setPhase2StartedAt(resp.active_track.phase2_started_at);
            }
            void getSession(resp.session.id)
              .then((res) => {
                if (!cancelled) setCumulative(res.cumulative);
              })
              .catch(() => {});
          },
        );
      } catch (err: unknown) {
        if (!cancelled) setError((err as Error).message);
      }
    };

    void init();
    return () => {
      cancelled = true;
      minuteursBuzzRef.current.forEach((id) => window.clearTimeout(id));
      minuteursBuzzRef.current.clear();
      socket?.disconnect();
      setHostSocket(null);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shortCode]);

  // ── État dérivé ────────────────────────────────────────────────────────
  type Phase = 'waiting' | 'roundSelection' | 'roundPlaying' | 'intermission' | 'ended';
  const phase: Phase = useMemo(() => {
    if (!session) return 'waiting';
    if (session.status === 'ENDED') return 'ended';
    if (session.status === 'WAITING') return 'waiting';
    const playing = session.rounds.find((r) => r.status === 'PLAYING');
    if (playing) return 'roundPlaying';
    const lastEnded = [...session.rounds].reverse().find((r) => r.status === 'ENDED');
    if (lastEnded) return 'intermission';
    return 'roundSelection';
  }, [session]);

  useEffect(() => {
    if (phase === 'roundPlaying' || phase === 'ended') setForcedSelection(false);
  }, [phase]);

  const effectivePhase: Phase =
    forcedSelection && phase === 'intermission' ? 'roundSelection' : phase;

  // feat/attente-musique-intermission — la musique d'attente joue dès que
  // l'animateur clique "Terminer la manche" (mini-podium) ET pendant la grille
  // de sélection, en continu, sans coupure entre les deux écrans. Elle
  // s'arrête au lancement d'un morceau (phase roundPlaying). Le hook vivait
  // dans RoundSelectionScreen (sélection uniquement) → remonté ici.
  //
  // feat/ambiance-salon — la phase 'waiting' y a été ajoutée : c'est l'écran du
  // QR code, pendant que les joueurs se connectent. Sans elle la salle était
  // silencieuse et il fallait rebasculer l'iPad sur une autre appli de musique
  // puis revenir — ce qui suspend le contexte audio de l'app
  // (cf. lib/audioUnlock.ts) et met en péril le lancement du premier morceau.
  //
  // Le hook lui-même est appelé plus bas : il a besoin de `appleConnected`,
  // déclaré avec le reste de la couche audio.

  // feat/tv-join-qr-codes (D) — toggle overlay QR géant sur la TV pendant la
  // partie. Flag piloté par l'animateur, lu par la TV via screen-state.
  const [qrBig, setQrBig] = useState(false);
  // feat/gestion-joueurs-en-partie — Thomas, 20/11 : bouton « Gestion des
  // joueurs » dans l'en-tête de la console, entre Écran Joueurs et Terminer
  // le blind test, pour changer les rôles (joueur, animateur joueur,
  // animateur seul) une fois la partie commencée.
  const [gestionJoueursOuverte, setGestionJoueursOuverte] = useState(false);
  const toggleQrBig = (): void => {
    setQrBig((prev) => {
      const next = !prev;
      void postQrOverlay(next).catch(() => undefined);
      return next;
    });
  };
  // ── feat/synced-lyrics — overlay paroles (affichage MANUEL) ─────────────
  // `lyricsOn` suit l'événement serveur `lyrics:overlay`, jamais un état
  // optimiste : le serveur est la source de vérité (il refuse si le morceau
  // n'est pas révélé ou si aucune parole vérifiée n'existe).
  const [lyricsOn, setLyricsOn] = useState(false);
  const [lyricsLines, setLyricsLines] = useState<LrcLine[] | null>(null);
  const [lyricsRejected, setLyricsRejected] = useState(false);

  // Le bouton n'existe que si des paroles vérifiées existent ET que le morceau
  // est révélé (les paroles trahissent la réponse).
  const lyricsPhaseOk =
    currentTrack?.phase === 'phase3' || currentTrack?.phase === 'phase3-revealed';
  const canShowLyrics = !!currentTrack?.lyrics_available && lyricsPhaseOk && !lyricsRejected;

  const toggleLyrics = (): void => {
    if (!session) return;
    const next = !lyricsOn;
    void postLyricsOverlay(session.id, next).catch(() => undefined);
  };

  const rejectLyrics = (): void => {
    if (!session) return;
    setLyricsRejected(true);
    void postRejectLyrics(session.id).catch(() => undefined);
  };

  // Nouveau morceau → on repart d'un état propre (le serveur éteint déjà
  // l'overlay, on remet aussi le drapeau de rejet local à zéro).
  useEffect(() => {
    setLyricsRejected(false);
    setLyricsLines(null);
  }, [currentTrack?.track_id]);

  // Mode B : la console AFFICHE elle-même les paroles, il lui faut le texte.
  // (On relit session.has_animator ici : `isModeB` est défini plus bas.)
  useEffect(() => {
    const modeB = session ? !session.has_animator : false;
    if (!modeB || !lyricsOn || !session?.short_code) {
      setLyricsLines(null);
      return;
    }
    let cancelled = false;
    void fetchCurrentLyrics(session.short_code).then((lines) => {
      if (!cancelled) setLyricsLines(lines);
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session, lyricsOn, currentTrack?.track_id]);

  // Sort de la partie (ou changement de phase) → on coupe l'overlay pour ne
  // pas le laisser collé sur l'écran de sélection / podium.
  useEffect(() => {
    if (effectivePhase !== 'roundPlaying' && qrBig) {
      setQrBig(false);
      void postQrOverlay(false).catch(() => undefined);
    }
  }, [effectivePhase, qrBig]);

  const playingRound = session?.rounds.find((r) => r.status === 'PLAYING') ?? null;
  // fix/app-qui-tourne-avec-un-vieux-code — recharge seule quand une nouvelle
  // version est en ligne, uniquement hors morceau (sélection, salle d'attente,
  // entracte, podium). Jamais pendant un titre.
  // fix/lobby-ferme-avant-lancement — `!currentTrack` seul n'est PAS un
  // moment sûr : il reste vrai pendant TOUTE la chaîne de lancement.
  // Un rechargement pile à cet instant rendait une page sans geste
  // utilisateur alors qu'une manche venait de démarrer : le son ne
  // partait pas. `busy` couvre les deux handlers de lancement.
  // fix/pas-de-rechargement-pendant-une-partie (06/11) — deux mises en ligne
  // ont rechargé la console en pleine salle d'attente (17:18 et 17:20) et
  // coupé la musique d'ambiance. Décision de Thomas : plus AUCUN rechargement
  // automatique tant qu'une partie existe (attente, manches, entracte). Seulement
  // hors partie ou une fois la partie terminée.
  const horsPartie = !session || session.status === 'ENDED';
  useNouvelleVersion(horsPartie && !currentTrack && !busy, 'console');
  // feat/partie-en-anglais — une partie en anglais met la console en anglais.
  useLangueDeLaPartie(session?.language);
  const lastEndedRound = session
    ? [...session.rounds].reverse().find((r) => r.status === 'ENDED')
    : null;
  const pendingRound = session?.rounds.find((r) => r.status === 'PENDING') ?? null;
  const playingRoundsCount = session?.rounds.filter((r) => r.status !== 'PENDING').length ?? 0;
  // feat/compteur-manches-completes — seules les manches jouées jusqu'au bout.
  const manchesCompletes = compterManchesCompletes(session?.rounds);
  const libelleManches = `${t('host.eyebrowPlaying', { round: playingRoundsCount })} · ${t('host.manchesCompletes', { count: manchesCompletes })}`;
  const currentMaster = session?.participants.find((p) => p.is_master) ?? null;

  // ── Audio playback ─────────────────────────────────────────────────────
  // YouTube SDK : chargé pour tous les users (provider principal post-pivot).
  // Spotify SDK : chargé UNIQUEMENT pour les users allowlistés (Thomas + 4
  // testeurs, gating fix/disable-spotify-sdk-non-allowlist). Évite les
  // NotFoundError cascade DOM cleanup en transition end-round/end-session
  // pour les users normaux + élimine bruit console [Spotify SDK].
  const [spotifyAllowlisted, setSpotifyAllowlisted] = useState(false);
  // fix/provider-master-manette (BUG 1) — SOURCE audio ACTIVE de la session.
  // Défaut = YouTube (pivot). Le SDK Spotify, sa synchro ET l'indicateur
  // « Spotify: ready » sont gatés STRICTEMENT dessus : en mode YouTube, Spotify
  // n'est JAMAIS initialisé. Positionné au launch (source choisie) puis
  // re-synchronisé sur le provider RÉEL du morceau courant (autoritatif serveur,
  // clone étanche) — cf. effet plus bas.
  const [audioProvider, setAudioProvider] = useState<'youtube' | 'spotify' | 'apple_music'>(
    'youtube',
  );
  // feat/apple-music — compte Apple Music connecté (gate le SDK MusicKit + le
  // 3e onglet source). Chargé au mount + re-synchronisé par fetchHostProviders.
  const [appleConnected, setAppleConnected] = useState(false);
  // BONUS — Music User Token du host, injecté dans MusicKit pour AUTORISER la
  // lecture full-track (sinon MusicKit tombe en preview 30 s). Le token vit en
  // base (music_provider_credentials) ; on le récupère via l'endpoint public
  // (gated session active) et on le passe au hook Apple.
  // (l'état `appleUserToken` est déclaré plus bas, avec la musique d'accueil)
  const [workspaceId, setWorkspaceId] = useState<string | null>(null);
  // BUG 2/3 — true dès que le statut Apple est connu (succès OU échec), pour ne
  // pas présélectionner YouTube par défaut avant d'avoir la réponse.
  const [appleStatusLoaded, setAppleStatusLoaded] = useState(false);
  useEffect(() => {
    void getAppleMusicStatus()
      .then((s) => setAppleConnected(s.connected))
      .catch(() => {
        /* statut non critique */
      })
      .finally(() => setAppleStatusLoaded(true));
  }, []);

  // feat/ambiance-salon — musique de salle pendant que les joueurs se
  // connectent (cf. le commentaire sur effectivePhase plus haut). Playlist
  // Apple Music si l'établissement en a réglé une, sinon la boucle intégrée.
  const [ambiance, setAmbiance] = useState<ReglageAmbiance>({
    playlistId: null,
    aleatoire: true,
  });
  // fix/un-seul-lecteur — l'ambiance attend son réglage ET le statut Apple :
  // démarrer la boucle MP3 « en attendant » puis basculer sur Apple recréait
  // exactement le passage de relais qui coupait la musique.
  const [ambianceChargee, setAmbianceChargee] = useState(false);
  useEffect(() => {
    void getReglageAmbiance().then((r) => {
      setAmbiance(r);
      setAmbianceChargee(true);
    });
  }, []);
  // (déplacé ici depuis plus bas : lu par le calcul `appleSeul` ci-dessous)
  const [pendingFirstPlay, setPendingFirstPlay] = useState<PendingFirstPlay | null>(null);
  // fix/un-seul-lecteur — UN SEUL LECTEUR POUR TOUT LE SON (cf. lib/sonNatif.ts).
  // iPad natif + compte Apple + blind test + source Apple (ou pas encore
  // choisie) : la page ne joue plus aucun son, l'ambiance passe par Apple.
  const sourceDuJeu: string | null =
    currentTrack?.provider ?? (pendingFirstPlay ? audioProvider : null);
  const appleSeul =
    supportsNativeAppleMusic() &&
    nativeMusicKit.isAvailable() &&
    nativeMusicKit.gereUnSeulLecteur() &&
    appleConnected &&
    session?.game_type !== 'QUIZZ' &&
    (sourceDuJeu === null || sourceDuJeu === 'apple_music');
  setAppleSeul(appleSeul);
  // feat/decompte-nouvel-an — même règle pour le décompte de minuit, sans
  // attendre de savoir si le compte Apple est relié : dans le doute, la page
  // se tait (un son de la page casse le morceau Apple qui suit).
  const pageMuette =
    supportsNativeAppleMusic() &&
    session?.game_type !== 'QUIZZ' &&
    (sourceDuJeu === null || sourceDuJeu === 'apple_music');
  // fix/quiz-musique-avec-bouton — Thomas, 08/11 : au quiz, la musique
  // d'attente joue pendant TOUT le quiz (salle d'attente et questions), avec
  // un bouton toujours visible en haut de la console pour la couper ou la
  // remettre. Elle se coupe seule pendant une question qui a son propre son
  // (extrait audio ou vidéo), puis reprend.
  const [musiqueQuizCoupee, setMusiqueQuizCoupee] = useState(false);
  const [quizMediaEnCours, setQuizMediaEnCours] = useState(false);
  // feat/accueil-apple-sur-le-web — Thomas, 29/11 : « sur le web, la musique
  // d'accueil, c'est l'ancienne ». Sur la console web, la playlist d'accueil
  // passe par le lecteur Apple du jeu dès qu'un compte a été obtenu pour cette
  // partie (parc ou compte de l'espace). Mêmes conditions que dans l'app : pas
  // au quiz, pas quand la manche se joue sur une autre source.
  const [appleUserToken, setAppleUserToken] = useState<string | null>(null);
  // true dès que la demande de compte Apple pour cette partie a répondu (oui
  // ou non). Avant, la musique d'accueil attend : démarrer la boucle intégrée
  // pour la couper deux secondes plus tard s'entendrait dans la salle.
  const [jetonAppleRegle, setJetonAppleRegle] = useState(false);
  useEffect(() => {
    if (!appleStatusLoaded || !appleConnected || jetonAppleRegle) return;
    // La réponse peut ne jamais venir (réseau) : on n'attend pas plus de 8 s.
    const minuteur = window.setTimeout(() => setJetonAppleRegle(true), 8000);
    return () => window.clearTimeout(minuteur);
  }, [appleStatusLoaded, appleConnected, jetonAppleRegle]);
  const ambianceAppleWeb =
    !isCapacitorNative() &&
    appleConnected &&
    appleUserToken !== null &&
    ambianceChargee &&
    !!ambiance.playlistId &&
    !!session &&
    session.status !== 'ENDED' &&
    session.game_type !== 'QUIZZ' &&
    (sourceDuJeu === null || sourceDuJeu === 'apple_music');
  // BONUS — récupère le Music User Token dès qu'Apple est connecté + workspace
  // connu (session active requise côté backend). Best-effort : un échec laisse
  // le token null → le hook remontera APPLE_NOT_AUTHORIZED au lieu de jouer des
  // extraits 30 s.
  useEffect(() => {
    if (!appleConnected || !workspaceId) return;
    let cancelled = false;
    void getApplePublicTokens(workspaceId)
      .then((tk) => {
        if (cancelled) return;
        setAppleUserToken(tk.music_user_token ?? null);
        setJetonAppleRegle(true);
      })
      .catch(() => {
        if (cancelled) return;
        setAppleUserToken(null);
        setJetonAppleRegle(true);
      });
    return () => {
      cancelled = true;
    };
  }, [appleConnected, workspaceId]);
  // feat/quiz-launch-host-ui — flag pour afficher le sub-onglet "Quizz"
  // dans la bibliothèque officielle. Reflète WorkspaceMember.can_use_quizz.
  //
  // fix/quiz-library-host-access — défaut TRUE (au lieu de false) pour éviter
  // la race condition pendant le fetch /api/me : avec false par défaut, le
  // sub-onglet Quizz était caché pendant ~200ms au mount du HostPage, ce qui
  // donnait l'impression que la feature était cassée. Le défaut DB de
  // can_use_quizz est true (migration 20260508160000) donc cohérent. Si
  // /api/me retourne false explicitement → on cache. Backend POST /launch
  // reste la vraie sécurité (403 QUIZZ_NOT_ALLOWED).
  const [, setCanUseQuizz] = useState(true);
  useEffect(() => {
    let cancelled = false;
    void getMe()
      .then((me) => {
        if (cancelled) return;
        setSpotifyAllowlisted(me.spotify_allowlist === true);
        setCanUseQuizz(me.can_use_quizz !== false);
        // feat/audio-auto-routing — SENTINELLE "je suis la console" : on écrit
        // le workspaceId (même source que ScreenPage : me.workspace.id) dans
        // localStorage. Une 2e fenêtre /screen ouverte sur CETTE machine lira
        // ce marqueur, verra qu'elle est sur la même console que le host, et
        // refusera d'armer l'audio (évite le double son console+2e-fenêtre).
        // Un vrai écran TV externe est une autre machine → localStorage vide
        // ou workspaceId différent → il arme normalement.
        if (me.workspace?.id) {
          setWorkspaceId(me.workspace.id);
          try {
            window.localStorage.setItem('tutti-console-ws', me.workspace.id);
          } catch {
            /* localStorage indispo (mode privé strict) — non bloquant */
          }
        }
        console.info(
          `[HostPage] /api/me OK · spotify_allowlist=${me.spotify_allowlist === true ? 'ON' : 'OFF'} · can_use_quizz=${me.can_use_quizz !== false ? 'ON' : 'OFF'}`,
        );
      })
      .catch((err: unknown) => {
        // Si /api/me fail → on garde le défaut optimiste (canUseQuizz=true) +
        // spotify reste OFF (sécurité). Backend filtre les 2 cas.
        console.warn('[HostPage] /api/me failed, falling back to defaults', err);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // fix/ipad-pwa-audio-persistent-player — le YT.Player reste VIVANT pendant
  // tout le gameplay (roundPlaying + intermission + roundSelection). Avant :
  // `enabled: phase === 'roundPlaying'` → destroy() à chaque intermission →
  // nouvelle iframe à la manche suivante créée dans un useEffect (hors
  // gesture user) → iOS PWA standalone refuse le claim audio → musique gelée
  // à ~11s (buffer chargé, décode audio bloquée) sur la manche 2+.
  // Le container DOM est déjà persistant sur inGameplay (PR #69) — garder
  // l'iframe vivante évite aussi le path destroy/recreate du NotFoundError.
  const playerAlive =
    phase === 'roundPlaying' || phase === 'intermission' || phase === 'roundSelection';
  const spotify = useSpotifyPlayer({
    // BUG 1 — Spotify n'est initialisé QUE si la source active est Spotify
    // (+ allowlist). Mode YouTube → SDK jamais chargé → pas d'« Spotify: ready ».
    enabled: spotifyAllowlisted && playerAlive && audioProvider === 'spotify',
  });
  const youtube = useYouTubePlayer({ enabled: playerAlive });
  // feat/apple-music — MusicKit initialisé UNIQUEMENT si la source active est
  // Apple + compte connecté (comme Spotify). Sinon SDK jamais chargé.
  const apple = useAppleMusicPlayer({
    // feat/accueil-apple-sur-le-web — sur le web, le lecteur est aussi chargé
    // dès l'accueil quand il doit jouer la playlist d'attente.
    enabled:
      appleConnected && ((playerAlive && audioProvider === 'apple_music') || ambianceAppleWeb),
    // BONUS — injecte le Music User Token du host → MusicKit autorisé →
    // lecture full-track (au lieu de preview 30 s).
    musicUserToken: appleUserToken,
  });
  // Musique d'accueil — déclarée après le lecteur Apple, dont le web a besoin.
  // feat/decompte-nouvel-an — le décompte de minuit a son propre son.
  useAnnoncerPartie(
    session && session.status !== 'ENDED' ? session.id : null,
    hostSocket,
    'console',
    { muette: pageMuette },
  );
  const decompteAffiche = useMinuitStore((s) => s.affiche);
  const feteMinuit = useMinuitStore((s) => s.fete);
  const decompteAvant = useMinuitStore((s) => s.avant);
  const { fileRemplacee, repriseA } = useChansonMinuitApple({
    apple,
    fond: decompteAvant && appleSeul,
    fete: feteMinuit && pageMuette && appleConnected,
    enManche: phase === 'roundPlaying',
    enPause: session?.is_paused ?? false,
    morceauJeu: currentTrack?.provider === 'apple_music' ? currentTrack.provider_track_id : null,
  });
  const salon = useLobbyAmbiance({
    enabled:
      ambianceChargee &&
      appleStatusLoaded &&
      // Web : on attend de connaître la partie (quiz ou blind test) et, au blind
      // test, de savoir si un compte Apple a été obtenu. Sinon l'ancienne
      // boucle partait une seconde avant d'être coupée par la playlist.
      (isCapacitorNative() ||
        (!!session && (!appleConnected || jetonAppleRegle || session.game_type === 'QUIZZ'))) &&
      // feat/decompte-nouvel-an — pendant le décompte, la musique d'attente
      // sert de fond jusqu'à minuit (31/12 : « qu'on n'ait pas le décompte dans
      // le vide »), puis se tait pour la chanson de minuit.
      (decompteAvant ||
        (!decompteAffiche &&
          (session?.game_type === 'QUIZZ'
            ? session.status !== 'ENDED' && !musiqueQuizCoupee && !quizMediaEnCours
            : effectivePhase === 'waiting' ||
              effectivePhase === 'intermission' ||
              effectivePhase === 'roundSelection'))),
    playlistId: ambiance.playlistId,
    aleatoire: ambiance.aleatoire,
    appleSeul,
    sortieVersJeu: appleSeul && (effectivePhase === 'roundPlaying' || feteMinuit),
    pauseSiEchec: appleSeul && effectivePhase !== 'waiting',
    // Sur le web, le fond du décompte est la boucle intégrée : la playlist
    // Apple prendrait la file du morceau en pause.
    web:
      ambianceAppleWeb && !decompteAffiche
        ? {
            pret: apple.status === 'ready' && apple.isAuthorized,
            enEchec: apple.status === 'error' || (apple.status === 'ready' && !apple.isAuthorized),
            jouer: apple.playAmbiance,
            arreter: apple.stopAmbiance,
          }
        : null,
  });
  // feat/detect-content-blocker-youtube — lit isStandalone pour adapter
  // les instructions du ContentBlockerWarning (PWA vs Safari classique).
  const { isStandalone } = usePwa();

  // ── Audio — la CONSOLE joue TOUJOURS le son ───────────────────────────
  // feat/sans-animateur — plus AUCUN routing audio vers un autre appareil
  // (l'ancien #131 causait les doubles sons / bugs). Le lecteur vit sur la
  // console ; le 2e onglet /screen est VISUEL uniquement. Un master/télécommande
  // distant pilote via des broadcasts serveur (session:paused, session:resumed,
  // track:start, track:seek) que le host applique sur SON lecteur (cf. sync hooks
  // + listener track:seek plus bas). Aucun son ne sort jamais d'un autre appareil.
  useSpotifyAudioSync({
    spotify,
    currentTrack,
    isPaused: session?.is_paused ?? false,
    enabled: spotifyAllowlisted && audioProvider === 'spotify' && phase === 'roundPlaying',
  });
  useYouTubeAudioSync({
    youtube,
    currentTrack,
    isPaused: session?.is_paused ?? false,
    enabled: phase === 'roundPlaying',
  });
  // fix/paroles-saccadees-cote-animateur — lue par la couche paroles ; on passe
  // par des références pour que son identité ne change jamais.
  const lecteursParolesRef = useRef({ audioProvider, apple, youtube });
  lecteursParolesRef.current = { audioProvider, apple, youtube };
  const lirePositionParoles = useCallback((): number => {
    const { audioProvider: source, apple: a, youtube: y } = lecteursParolesRef.current;
    return source === 'apple_music' ? a.readPositionMs() : y.readPositionMs();
  }, []);

  useAppleMusicAudioSync({
    apple,
    currentTrack,
    isPaused: session?.is_paused ?? false,
    enabled: appleConnected && audioProvider === 'apple_music' && phase === 'roundPlaying',
    // feat/next-track-preload — uniquement si le suivant est aussi un titre
    // Apple (pas de préchargement croisé Apple↔YouTube).
    nextPreloadId: nextPreload?.provider === 'apple_music' ? nextPreload.provider_track_id : null,
    fileRemplacee,
    repriseA,
  });

  // feat/native (phase 2) — sur iPad natif uniquement, pousse l'écran joueurs
  // (/screen) sur un affichage externe branché à la tablette. No-op total sur
  // web/desktop (supportsExternalPlayerScreen() y est faux).
  useExternalPlayerScreen({
    // Écran externe = 2ᵉ WebView autonome : en natif elle ne sait pas servir
    // capacitor://localhost → on lui donne l'URL web hébergée (cf.
    // getShareableOrigin). Sur web, c'est l'origine courante.
    webOrigin: getShareableOrigin(),
    workspaceId,
    active: !!session && session.status !== 'ENDED',
  });

  // BUG 1 — le provider RÉEL du morceau courant (décidé serveur au clone, étanche)
  // fait AUTORITÉ : re-synchronise `audioProvider` dessus. Corrige aussi la
  // reprise (reload en cours de session) où le choix initial est perdu.
  useEffect(() => {
    const p = currentTrack?.provider;
    if (p === 'spotify' || p === 'youtube' || p === 'apple_music') setAudioProvider(p);
  }, [currentTrack?.provider]);

  // fix/ipad-pwa-audio-persistent-player — le player survit à l'intermission
  // (plus de destroy entre manches) : pause explicite en quittant roundPlaying,
  // sinon la musique continue sur le mini-podium.
  const prevPhaseRef = useRef<Phase | null>(null);
  useEffect(() => {
    if (prevPhaseRef.current === 'roundPlaying' && phase !== 'roundPlaying') {
      youtube.pause();
      void spotify.pause();
      // fix/un-seul-lecteur — entre deux manches, la musique d'attente Apple
      // remplace le morceau par insertion + saut : pas de pause du lecteur
      // (une pause arrivée après le départ de l'ambiance la couperait). Si
      // l'ambiance ne démarre pas, useLobbyAmbiance met le lecteur en pause.
      const ambianceApplePrendLaSuite =
        appleSeul && (phase === 'intermission' || phase === 'roundSelection');
      if (!ambianceApplePrendLaSuite) void apple.pause();
    }
    prevPhaseRef.current = phase;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase]);

  // feat/next-track-preload — GARDE-FOU : un titre préchargé en file ferait
  // enchaîner le lecteur TOUT SEUL à la fin naturelle du morceau courant (le
  // son de la prochaine réponse fuirait). On met en pause ~500 ms avant la fin.
  const endGuardTrackRef = useRef<string | null>(null);
  const appleTrackChangedAtRef = useRef<number>(0);
  const appleGuardTrackRef = useRef<string | null>(null);
  useEffect(() => {
    if (!currentTrack || currentTrack.provider !== 'apple_music') return;
    // fix/un-seul-lecteur — hors manche, le lecteur joue la musique d'attente :
    // le garde de fin (fait pour le morceau du jeu) la couperait.
    if (phase !== 'roundPlaying') return;
    // Pendant le décompte, le lecteur joue le fond puis la chanson de minuit.
    if (decompteAffiche) return;
    // Changement de morceau : réarme la période de grâce (le lecteur met
    // 1-2 s à refléter le nouveau titre — aucun garde pendant ce temps).
    if (appleGuardTrackRef.current !== currentTrack.track_id) {
      appleGuardTrackRef.current = currentTrack.track_id;
      appleTrackChangedAtRef.current = Date.now();
      return;
    }
    if (Date.now() - appleTrackChangedAtRef.current < 4000) return;
    const dur = apple.durationMs;
    const pos = apple.positionMs;
    if (!dur || dur < 2000) return;
    // Garde de fin : un titre préchargé en file ferait enchaîner le lecteur
    // TOUT SEUL à la fin naturelle → pause ~900 ms avant la fin.
    if (pos >= dur - 900 && endGuardTrackRef.current !== currentTrack.track_id) {
      endGuardTrackRef.current = currentTrack.track_id;
      void apple.pause();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    apple.positionMs,
    apple.durationMs,
    currentTrack?.track_id,
    currentTrack?.provider,
    phase,
    decompteAffiche,
  ]);

  // fix/live-sync-check — CONTRÔLE PERMANENT DE SYNCHRO (toutes les 2 s) :
  // compare l'identité du morceau RÉELLEMENT en lecture (sonde du lecteur)
  // avec le morceau attendu par le jeu (titre/artiste/film/paroles affichés).
  // Divergence = le lecteur joue autre chose que ce que l'écran raconte →
  // RESYNCHRONISATION AUTOMATIQUE : on relance le bon morceau, sans attendre
  // une intervention humaine. C'est le filet qui rend impossible le
  // « décalage d'une chanson » entre musique, titre et paroles.
  const resyncCountRef = useRef(0);
  /** fix/relance-en-boucle — nombre de relances déjà tentées pour ce morceau. */
  const relancesRef = useRef(0);
  /** fix/meme-morceau-en-boucle — instant de la dernière relance (espacement). */
  const derniereRelanceRef = useRef(0);
  /** Espacement minimal entre deux relances : le temps que le pont vérifie et
   *  que la file d'Apple bascule (grâce native de 4 s). Journal du 09/09 :
   *  trois relances en trois secondes avaient empilé quatre copies du même
   *  morceau dans la file. */
  const ESPACEMENT_RELANCE_MS = 5000;
  // fix/skip-sans-fuite-audio — mémorise le titre PRÉCÉDENT : si la sonde
  // détecte que le lecteur joue encore l'ANCIEN morceau (le cas exact vu en
  // soirée), on resynchronise dès le 1er constat au lieu d'attendre deux.
  const prevAppleTrackRef = useRef<string>('');
  useEffect(() => {
    return () => {
      if (currentTrack?.provider === 'apple_music') {
        prevAppleTrackRef.current = currentTrack.provider_track_id;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentTrack?.provider_track_id]);
  useEffect(() => {
    if (!currentTrack || currentTrack.provider !== 'apple_music') return;
    const expected = currentTrack.provider_track_id;
    relancesRef.current = 0;
    derniereRelanceRef.current = 0;
    const id = window.setInterval(() => {
      if (Date.now() - appleTrackChangedAtRef.current < 3000) return; // grâce
      // fix/chien-de-garde-aveugle-au-son — même défaut que le chien de garde :
      // `apple` est capturé au montage de l'effet, `appleRef` est vivant.
      if (!appleRef.current.isPlaying) return; // pause volontaire : rien à corriger
      const actual = appleRef.current.readNowPlayingId();
      if (!actual || actual === expected) {
        resyncCountRef.current = 0;
        return;
      }
      // fix/morceau-qui-begaye — ON NE RELANCE QUE SI LE LECTEUR JOUE L'ANCIEN
      // TITRE. Apple Music substitue couramment un identifiant équivalent
      // (autre édition, autre pays, remasterisation) : l'identifiant joué peut
      // légitimement différer de celui demandé. L'ancienne règle « tout écart
      // = relance » redémarrait alors le morceau toutes les 2 secondes, et il
      // n'atteignait jamais le refrain. Un écart non identifié est désormais
      // seulement journalisé.
      const isStaleOldTrack = !!prevAppleTrackRef.current && actual === prevAppleTrackRef.current;
      if (isStaleOldTrack) {
        // fix/relance-en-boucle — TROIS ESSAIS, PAS L'INFINI.
        // Quand la lecture échoue côté Apple, l'ancien titre reste affiché
        // comme « en cours » : cette relance repartait chaque seconde, sans
        // fin et sans que l'animateur en sache rien. Au-delà de trois essais
        // on arrête et on le DIT.
        if (relancesRef.current >= 3) {
          if (relancesRef.current === 3) {
            relancesRef.current = 4;
            remoteLog('lancement', 'RELANCE ABANDONNÉE — 3 essais sans succès', {
              attendu: expected,
              joue: actual,
            });
            setError(
              'Apple Music ne repart pas sur ce morceau. Passe au suivant, ou appuie sur « Relancer le son ».',
            );
          }
          return;
        }
        if (Date.now() - derniereRelanceRef.current < ESPACEMENT_RELANCE_MS) return;
        relancesRef.current += 1;
        derniereRelanceRef.current = Date.now();
        // La relance est une nouvelle commande : la grâce repart avec elle.
        appleTrackChangedAtRef.current = Date.now();
        console.warn(
          `[Synchro] le lecteur joue encore l'ancien titre → relance ${relancesRef.current}/3 de ${expected}`,
        );
        remoteLog(
          'lancement',
          `relance ${relancesRef.current}/3 — le lecteur annonce encore l'ancien titre`,
          {
            attendu: expected,
            joue: actual,
          },
          'warn',
        );
        resyncCountRef.current = 0;
        void apple.play(expected);
      } else if (resyncCountRef.current === 3) {
        console.info(
          `[Synchro] identifiant joué (${actual}) différent de celui demandé (${expected}) — ` +
            `édition équivalente, aucune action`,
        );
      }
    }, 1000);
    return () => {
      window.clearInterval(id);
      resyncCountRef.current = 0;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentTrack?.provider_track_id, currentTrack?.provider, apple.isPlaying]);

  // fix/retour-ecran-web — DÉTECTEUR AUTOMATIQUE SUPPRIMÉ. Il se déclenchait
  // sur des lectures parfaitement normales et affichait un bouton bloquant en
  // plein écran. La relance du son reste possible, mais UNIQUEMENT à la
  // demande explicite de l'animateur (bouton de la télécommande).
  // fix/diagnostic-blocage — toute erreur non gérée de la console part au
  // serveur : on saura ENFIN où ça casse quand l'iPad se fige.
  useEffect(() => {
    installRemoteErrorCapture();
  }, []);

  const audioUnlockRef = useRef<() => void>(() => undefined);
  // fix/boutons-identiques — ±10 s depuis la console, via le MÊME mécanisme
  // que la télécommande (pendingSeek → lecteur local). Aucun nouveau chemin.
  const handleConsoleSeek = (deltaMs: number): void => {
    const target = Math.max(0, (audioPositionRef.current || 0) + deltaMs);
    setPendingSeek({ ms: target, at: Date.now() });
  };

  const handleAudioUnlockTap = (): void => {
    // fix/relance-du-son-sans-effet — TOUS LES FOURNISSEURS.
    // La relance demandée depuis la télécommande n'agissait qu'en Apple Music :
    // sur une manche YouTube ou Spotify, l'animateur appuyait et rien ne se
    // passait, il devait revenir physiquement à l'iPad.
    const provider = currentTrack?.provider;
    if (provider === 'apple_music' && currentTrack) {
      void apple.play(currentTrack.provider_track_id);
    } else if (provider === 'youtube') {
      void youtube.tapToStart();
    } else if (provider === 'spotify') {
      void spotify.unblockAudio();
    }
  };
  audioUnlockRef.current = handleAudioUnlockTap;

  // feat/tv-native — VÉRITÉ DU LECTEUR poussée à la TV native, 5×/s, sans
  // réseau (même app, même processus).
  //
  // Règle anti-décalage : on ne déclare un morceau à la TV que lorsque le
  // LECTEUR confirme le jouer — identité vérifiée pour Apple Music
  // (readNowPlayingId), position > 0 pour YouTube. Tant que la confirmation
  // n'arrive pas, la TV reste sur le morceau précédent : elle ne peut donc
  // jamais afficher un titre que la salle n'entend pas encore.
  //
  // Soupape : au-delà de 3 s sans confirmation (lecteur muet, source exotique)
  // on laisse passer l'état serveur, pour qu'une TV ne reste jamais bloquée.
  const currentTrackRef = useRef<CurrentTrackState | null>(null);
  const appleRef = useRef(apple);
  const audioPositionRef = useRef(0);
  const audioDurationRef = useRef(0);
  const audioPausedRef = useRef(true);
  const confirmedTvTrackRef = useRef<string>('');
  useEffect(() => {
    // fix/console-figee — GARDE CAPITALE. Sans `USE_NATIVE_TV`, cette boucle
    // envoyait 5 messages par seconde au code natif sur tout iPad dont le
    // binaire connaît la TV native — alors même que la TV native est ÉTEINTE.
    // Sur l'écran de sélection (des centaines de vignettes déjà lourdes), ce
    // flux saturait le pont JS↔natif et figeait la console : impossible de
    // lancer une playlist. La boucle ne tourne désormais QUE si la TV native
    // est réellement active.
    if (!USE_NATIVE_TV) return;
    if (!externalScreen.isAvailable() || !externalScreen.supportsNative()) return;
    const id = window.setInterval(() => {
      const track = currentTrackRef.current;
      if (!track) {
        void externalScreen.updatePlayback({
          trackId: '',
          positionMs: 0,
          durationMs: 0,
          isPaused: true,
        });
        return;
      }
      let confirmed = false;
      if (track.provider === 'apple_music') {
        confirmed = appleRef.current.readNowPlayingId() === track.provider_track_id;
      } else {
        confirmed = audioPositionRef.current > 0;
      }
      const graceExpired = Date.now() - appleTrackChangedAtRef.current > 3000;
      if (confirmed || graceExpired) {
        confirmedTvTrackRef.current = track.track_id;
      }
      void externalScreen.updatePlayback({
        trackId: confirmedTvTrackRef.current,
        positionMs: audioPositionRef.current,
        durationMs: audioDurationRef.current,
        isPaused: audioPausedRef.current,
      });
    }, 200);
    return () => window.clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Position/durée = lecteur LOCAL de la console (elle joue toujours le son).
  const isYouTubeTrack = currentTrack?.provider === 'youtube';
  const isAppleTrack = currentTrack?.provider === 'apple_music';
  const audioPositionMs = isYouTubeTrack
    ? youtube.positionMs
    : isAppleTrack
      ? apple.positionMs
      : spotify.positionMs;
  const audioDurationMs = isYouTubeTrack
    ? youtube.durationMs
    : isAppleTrack
      ? apple.durationMs
      : spotify.durationMs;

  // feat/tv-native — tient à jour les refs lues par la boucle de poussée TV.
  useEffect(() => {
    busyRef.current = busy;
  }, [busy]);
  useEffect(() => {
    currentTrackRef.current = currentTrack;
    appleRef.current = apple;
    audioPositionRef.current = audioPositionMs;
    audioDurationRef.current = audioDurationMs;
    audioPausedRef.current = session?.is_paused ?? false;
  });

  // feat/sans-animateur — seek demandé par la télécommande (broadcast track:seek).
  // Appliqué sur le lecteur LOCAL de la console (seule à émettre du son). State +
  // effet (pas d'appel direct dans le handler socket) → lit le lecteur courant.
  const [pendingSeek, setPendingSeek] = useState<{ ms: number; at: number } | null>(null);
  useEffect(() => {
    if (!pendingSeek) return;
    if (isYouTubeTrack) youtube.seek(pendingSeek.ms);
    else if (isAppleTrack) void apple.seek(pendingSeek.ms);
    else void spotify.seek(pendingSeek.ms);
    // ONE-SHOT : sans ce reset, `youtube`/`spotify` changent d'identité à chaque
    // poll de position → l'effet rejoue → ré-applique le MÊME seek ~1×/s → la
    // musique boucle sur ~1s et n'avance jamais (bug −10/+10s). On consomme le
    // seek une seule fois. started_at (ancre buzz/scoring) n'est jamais touché.
    setPendingSeek(null);
  }, [pendingSeek, isYouTubeTrack, isAppleTrack, youtube, spotify, apple]);

  // feat/master-volume — volume réglé par la manette (broadcast track:volume).
  // Appliqué sur les DEUX lecteurs de la console : l'inactif l'ignore sans effet
  // de bord, et le volume persiste si on change de provider en cours de session.
  // One-shot (même raison que pendingSeek : évite les ré-applications au poll).
  const [pendingVolume, setPendingVolume] = useState<{ v: number; at: number } | null>(null);
  useEffect(() => {
    if (!pendingVolume) return;
    youtube.setVolume(pendingVolume.v);
    void spotify.setVolume(pendingVolume.v);
    void apple.setVolume(pendingVolume.v);
    setPendingVolume(null);
  }, [pendingVolume, youtube, spotify, apple]);

  // feat/manette-console-master — la CONSOLE diffuse sa position de lecture à la
  // room (~1/s) pour que la télécommande affiche une timeline EXACTE + un scrub
  // tactile. Pur métadonnée (aucun son routé). Ref pour lire les valeurs
  // courantes sans recréer l'interval à chaque poll de position des lecteurs.
  const progressRef = useRef<{
    isYouTubeTrack: boolean;
    isAppleTrack: boolean;
    youtube: typeof youtube;
    spotify: typeof spotify;
    apple: typeof apple;
    sessionId: string | null;
    isPaused: boolean;
    hasTrack: boolean;
  }>({
    isYouTubeTrack,
    isAppleTrack,
    youtube,
    spotify,
    apple,
    sessionId: session?.id ?? null,
    isPaused: session?.is_paused ?? false,
    hasTrack: !!currentTrack,
  });
  progressRef.current = {
    isYouTubeTrack,
    isAppleTrack,
    youtube,
    spotify,
    apple,
    sessionId: session?.id ?? null,
    isPaused: session?.is_paused ?? false,
    hasTrack: !!currentTrack,
  };
  useEffect(() => {
    if (!hostSocket) return;
    const emit = (): void => {
      const p = progressRef.current;
      if (!p.sessionId || !p.hasTrack) return;
      const position_ms = p.isYouTubeTrack
        ? p.youtube.positionMs
        : p.isAppleTrack
          ? p.apple.positionMs
          : p.spotify.positionMs;
      const duration_ms =
        (p.isYouTubeTrack
          ? p.youtube.durationMs
          : p.isAppleTrack
            ? p.apple.durationMs
            : p.spotify.durationMs) || null;
      hostSocket.emit('console:progress', {
        session_id: p.sessionId,
        position_ms,
        duration_ms,
        is_paused: p.isPaused,
      });
    };
    emit();
    const id = window.setInterval(emit, 1000);
    return () => window.clearInterval(id);
  }, [hostSocket]);

  // ── Actions ────────────────────────────────────────────────────────────
  const refreshCumulative = async (sid: string): Promise<void> => {
    try {
      const res = await getSession(sid);
      setCumulative(res.cumulative);
      setSession(res.session);
    } catch {
      /* ignore */
    }
  };

  const handleStartSession = async (): Promise<void> => {
    if (!session) return;
    // fix/pwa-safari-audio-unlock — débloque l'audio SYNC depuis le gesture
    // du clic "Lancer la partie". Crucial en PWA standalone Safari où le
    // moindre await avant l'unlock invalide le user gesture. À placer en
    // PREMIÈRE instruction, avant tout async.
    unlockAudioSync('start-session-button');
    // fix/pwa-player-trigger-after-unlock — IMPORTANT en PWA Safari : le
    // unlock AudioContext seul ne suffit pas pour YouTube IFrame Player.
    // Il faut aussi déclencher playVideo() dans le tick du gesture pour
    // que l'iframe hérite de la permission. warmupSync = playVideo() +
    // pauseVideo() 50ms après → marque le player "user-engaged" sans
    // démarrer une vraie lecture parasite (la vraie lecture viendra du
    // playTrack ci-dessous via track:start broadcast).
    youtube.warmupSync();
    // fix/robust-autoplay-no-refresh (Apple) — déverrouille MusicKit DANS le
    // geste du clic (authorize + claim audio). No-op sûr si Apple n'est pas la
    // source active. L'état persiste pour toute la session (instance MusicKit
    // non recréée entre les morceaux).
    void apple.activate();
    // feat/ambiance-salon — RENDRE LE LECTEUR AVANT DE JOUER.
    // La playlist d'ambiance occupe la même file qu'ApplicationMusicPlayer :
    // on la vide ici, pas au démontage du hook, qui arriverait après le
    // premier morceau. Sans playlist d'ambiance, c'est un no-op.
    // fix/un-seul-lecteur — ce bouton fait passer de l'accueil au choix des
    // playlists, il ne lance aucun morceau. En mode lecteur Apple seul, la
    // musique d'attente continue donc pendant la présentation des playlists ;
    // c'est le premier morceau qui la remplacera. Essai du 17/11 : l'arrêter
    // ici laissait la salle sans musique jusqu'au premier morceau.
    if (!appleSeul) void salon.arreter();
    setBusy(true);
    try {
      // fix/ipad-pwa-audio-persistent-player — n'active le pipeline Spotify
      // que pour les users allowlistés. Pour les autres (pivot YouTube-only),
      // activer le HTMLMediaElement Spotify crée une contention d'audio
      // session iOS avec l'iframe YT.
      if (spotifyAllowlisted) {
        await spotify.activate();
      }
      await startSession(session.id);
      if (pendingRound) {
        await startRound(session.id, pendingRound.id);
        // Démarre auto le 1ᵉʳ track
        await playTrack(session.id, pendingRound.id);
      }
    } catch (err: unknown) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  // Pas d'optimistic update : on attend le broadcast socket session:paused/
  // session:resumed qui set session.is_paused. useSpotifyAudioSync pilote
  // Spotify automatiquement quand le state change. Single source of truth.
  // fix/boutons-sans-reaction — LES TROIS COMMANDES AUDIO SE VERROUILLENT ET
  // PARLENT. Elles ne posaient pas l'indicateur « en cours » : le bouton restait
  // actif et strictement inchangé pendant tout l'aller-retour serveur, donc
  // l'animateur appuyait plusieurs fois (jusqu'à quatre demandes de pause pour
  // un seul geste), et un échec réseau ne disait rien du tout — la musique
  // continuait, le bouton avait l'air mort.
  const commandeAudio = async (
    etiquette: string,
    action: () => Promise<unknown>,
    messageErreur: string,
  ): Promise<void> => {
    if (!session || !playingRound || busy) return;
    setBusy(true);
    console.info(`[${etiquette}] envoi`);
    try {
      await action();
    } catch (err: unknown) {
      console.error(`[${etiquette}] échec :`, err);
      pushToast(setToasts, messageErreur, 'raspberry');
    } finally {
      setBusy(false);
    }
  };

  const handlePauseAudio = async (): Promise<void> =>
    commandeAudio(
      'Session Pause',
      () => hostPauseSession(session!.id, playingRound!.id),
      'Pause non prise en compte — réessaie',
    );

  const handleResumeAudio = async (): Promise<void> =>
    commandeAudio(
      'Session Resume',
      () => hostResumeSession(session!.id, playingRound!.id),
      'Reprise non prise en compte — réessaie',
    );

  const handleRestartTrack = async (): Promise<void> =>
    commandeAudio(
      'Restart Track',
      // Le serveur rediffuse track:start avec un nouveau départ ; la
      // synchronisation audio repositionne et relance toute seule.
      () => hostRestartTrack(session!.id, playingRound!.id),
      'Relance non prise en compte — réessaie',
    );

  // Bug 3 (fix/critical-bugs-v3) — pré-game state. Le clic sur une playlist
  // ne lance plus la création/play directement : on stage les infos puis on
  // affiche <PreGameStartScreen>. Le clic "▶ Démarrer" sur cet écran fournit
  // un user gesture frais qui débloque l'autoplay policy navigateur.
  type PendingFirstPlay =
    | { source: 'perso'; playlistId: string; name: string; trackCount: number }
    | {
        source: 'official';
        previewPlaylist: LibraryPlaylistDetail;
        prefer: PreferProvider;
        trackCount: number;
        // feat/thematic-level-filter — niveau choisi sur une thématique éclatée
        // (clone-filtré au launch). undefined = tous niveaux (Mix / décennies).
        // fix/mix-em-types — inclut 'MIX_EM' (mix Facile/Moyen), cf. LaunchLevel.
        difficulty?: 'EASY' | 'MEDIUM' | 'EXPERT' | 'MIX_EM';
      };
  /**
   * feat/vocal-par-manche — mode de réponse CHOISI POUR LA MANCHE À VENIR.
   *
   * Thomas : « le choix fait au début de session reste le choix par défaut pour
   * toutes les playlists […] si on change sur une playlist alors cela ne se
   * fait que sur une playlist ». null = on suit le défaut de la partie. Une
   * valeur = choix volontaire, envoyé au lancement, valable pour cette manche
   * seulement — remis à null dès la manche suivante.
   */
  const [vocalManche, setVocalManche] = useState<boolean | null>(null);

  const handlePickPlaylist = (playlist: Playlist): void => {
    if (!session) return;
    // feat/spotify-decouple-default — le défaut reste TOUJOURS YouTube, même
    // pour un host allowlisté : débloquer Spotify ne doit pas basculer la source
    // par défaut. Le provider réel du morceau corrige ensuite (effet de synchro
    // `currentTrack.provider` plus haut, qui fait autorité) → une playlist perso
    // Spotify passe bien en Spotify une fois le 1ᵉʳ morceau démarré.
    setAudioProvider('youtube');
    setPendingFirstPlay({
      source: 'perso',
      playlistId: playlist.id,
      name: playlist.name,
      // BUG3 — annonce la taille EFFECTIVE de la manche (capée), pas le pool.
      trackCount: Math.min(
        playlist.tracks_count ?? 0,
        playlist.default_session_size ?? DEFAULT_SESSION_SIZE,
      ),
    });
  };

  const handlePickExpress = (info: { id: string; name: string; tracks_count: number }): void => {
    if (!session) return;
    setAudioProvider('youtube'); // feat/spotify-decouple-default — défaut YouTube (cf. handlePickPlaylist)
    setPendingFirstPlay({
      source: 'perso',
      playlistId: info.id,
      name: info.name,
      // BUG3 — l'express modal ne porte que le pool ; cape à la taille de manche.
      trackCount: Math.min(info.tracks_count, DEFAULT_SESSION_SIZE),
    });
  };

  // ── Bibliothèque officielle Tutti — flow lancement ───────────────────────
  const [hostProviders, setHostProviders] = useState<HostProviders | null>(null);
  const [noProviderOpen, setNoProviderOpen] = useState(false);
  const [previewPlaylist, setPreviewPlaylist] = useState<LibraryPlaylistDetail | null>(null);
  // feat/two-provider-libraries — provider de l'onglet bibliothèque au moment du
  // pick (youtube|spotify), relu au launch. Ref : survit pick→preview→confirm.
  const pickedProviderRef = useRef<'youtube' | 'spotify' | 'apple_music'>('youtube');
  // feat/thematic-level-filter — niveau choisi sur une thématique éclatée, relu
  // au launch (clone-filtré). Ref : survit pick→preview→confirm. undefined =
  // tous niveaux (Mix / décennies / thématique non éclatée).
  // fix/mix-em-types — inclut 'MIX_EM' (mix Facile/Moyen), cf. LaunchLevel.
  const pickedDifficultyRef = useRef<'EASY' | 'MEDIUM' | 'EXPERT' | 'MIX_EM' | undefined>(
    undefined,
  );
  const [previewReport, setPreviewReport] = useState<PlayabilityReport | null>(null);

  const fetchHostProviders = async (): Promise<HostProviders> => {
    // fix/disable-spotify-sdk-non-allowlist — skip /api/providers/spotify/*
    // pour les users non allowlistés. Évite l'appel HTTP + le risque
    // d'erreur 404/410 si Spotify Connect a été désactivé pour ce user.
    const [sp, yt] = await Promise.allSettled([
      spotifyAllowlisted ? getSpotifyStatus() : Promise.resolve(null),
      getYouTubeStatus(),
    ]);
    const spotify = sp.status === 'fulfilled' ? sp.value : null;
    const youtube = yt.status === 'fulfilled' ? yt.value : null;
    // feat/apple-music — statut Apple Music (best-effort, non bloquant).
    const appleStatus = await getAppleMusicStatus().catch(() => null);
    setAppleConnected(appleStatus?.connected ?? false);
    const providers: HostProviders = {
      spotify: { connected: spotify?.connected ?? false, premium: true },
      youtube: { connected: youtube?.connected ?? false, premium: youtube?.premium ?? false },
      apple: { connected: appleStatus?.connected ?? false, premium: true },
    };
    setHostProviders(providers);
    return providers;
  };

  // fix/spotify-toggle-lock — le toggle « source Spotify » de l'écran de
  // sélection dépend de hostProviders.spotify.connected, MAIS hostProviders
  // n'était peuplé qu'au pick d'une playlist (fetchHostProviders appelé dans
  // les handlers). Sur l'écran de sélection, hostProviders=null → connected
  // effectivement false → cadenas 🔒 verrouillé même pour un host allowlisté +
  // Spotify connecté. On charge donc le statut des providers dès que la session
  // est prête, et on re-fetch quand spotifyAllowlisted bascule à true (à ce
  // moment getSpotifyStatus() est enfin appelé et connected devient correct).
  useEffect(() => {
    if (!session) return;
    void fetchHostProviders();
    // fetchHostProviders est recréé à chaque render (closure sur spotifyAllowlisted) ;
    // on ne le met pas en dép pour éviter une boucle — on veut re-fetch sur
    // changement de session ou du flag allowlist uniquement.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session?.id, spotifyAllowlisted]);

  // Cœur partagé du lancement officiel : charge providers + détail + playability
  // et ouvre la PreviewModal. Réutilisé par le toggle bibliothèque (RoundSelection)
  // ET par l'entrée "Bibliothèque officielle" de Tutti Tracks (BUG 2) via le
  // param d'URL — AUCUNE logique dupliquée (même preview → pregame → launch).
  const openOfficialPreview = async (
    playlistId: string,
    provider: 'youtube' | 'spotify' | 'apple_music' = 'youtube',
    // fix/mix-em-types — LaunchLevel a gagné 'MIX_EM' (mix Facile/Moyen) en
    // 9a41413 ; cette signature n'avait pas suivi → build frontend cassé.
    difficulty?: 'EASY' | 'MEDIUM' | 'EXPERT' | 'MIX_EM',
  ): Promise<void> => {
    if (!session) return;
    pickedProviderRef.current = provider; // source choisie → relue au launch
    setAudioProvider(provider);
    pickedDifficultyRef.current = difficulty; // niveau choisi → relu au launch

    const providers = await fetchHostProviders();
    const hasAny =
      providers.spotify.connected || providers.youtube.connected || !!providers.apple?.connected;
    if (!hasAny) {
      setNoProviderOpen(true);
      return;
    }
    try {
      const detail = await getLibraryPlaylist(playlistId);
      if (detail.locked) return; // premium non débloqué
      // feat/watertight-provider — aperçu STRICTEMENT sur la source choisie.
      const report = computePlayability(detail.tracks, providers, provider);
      setPreviewPlaylist(detail);
      setPreviewReport(report);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const handlePickOfficial = async (
    summary: LibraryPlaylistSummary,
    provider: 'youtube' | 'spotify' | 'apple_music' = 'youtube',
    // fix/mix-em-types — LaunchLevel a gagné 'MIX_EM' (mix Facile/Moyen) en
    // 9a41413 ; cette signature n'avait pas suivi → build frontend cassé.
    difficulty?: 'EASY' | 'MEDIUM' | 'EXPERT' | 'MIX_EM',
  ): Promise<void> => {
    if (summary.locked) return; // ne devrait pas arriver — card disabled
    await openOfficialPreview(summary.id, provider, difficulty);
  };

  // BUG 2 — lancement d'une playlist officielle depuis "Tutti Tracks" : la page
  // crée une session puis navigue vers /host?session=…&official=<id>. Ici on
  // ouvre la même Preview qu'au flux Nouvelle session (une seule fois), avec la
  // source par défaut BUG 3 (apple_music si connecté, sinon youtube). On attend
  // que le statut Apple soit chargé pour ne pas figer YouTube par erreur.
  const officialParam = params.get('official');
  const autoOfficialDoneRef = useRef(false);
  useEffect(() => {
    if (!session || !officialParam || !appleStatusLoaded || autoOfficialDoneRef.current) return;
    autoOfficialDoneRef.current = true;
    const prov: 'youtube' | 'apple_music' = appleConnected ? 'apple_music' : 'youtube';
    void openOfficialPreview(officialParam, prov);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session, officialParam, appleStatusLoaded, appleConnected]);

  /**
   * feat/tv-carousel-polish — accepter directement la proposition d'un joueur.
   * Court-circuite l'étape "Picker bibliothèque" : fetch détail + open preview
   * directement, host valide ensuite (PreviewModal existant gère le launch).
   */
  const handleProposalLaunch = async (officialPlaylistId: string): Promise<void> => {
    if (!session) return;
    const providers = await fetchHostProviders();
    if (!providers.apple?.connected) {
      setNoProviderOpen(true);
      return;
    }
    try {
      // Proposition joueur → même source que le reste du catalogue (Apple Music).
      pickedProviderRef.current = 'apple_music';
      setAudioProvider('apple_music');
      pickedDifficultyRef.current = undefined;
      const detail = await getLibraryPlaylist(officialPlaylistId);
      const report = computePlayability(detail.tracks, providers, 'apple_music');
      setPreviewPlaylist(detail);
      setPreviewReport(report);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const handleConfirmLaunchOfficial = (): void => {
    if (!session || !previewPlaylist || !hostProviders) return;
    // feat/watertight-provider — la SOURCE choisie via le toggle UI est
    // transmise TELLE QUELLE au launch (plus d'override par preferredProvider,
    // qui écrasait le choix YouTube et laissait passer un clone Spotify). Le
    // backend clone alors 100% mono-provider (étanche). Garde : la source doit
    // être connectée, sinon on renvoie vers l'écran "connecter un provider".
    const prefer: PreferProvider = pickedProviderRef.current;
    const connected =
      prefer === 'spotify'
        ? hostProviders.spotify.connected
        : prefer === 'apple_music'
          ? !!hostProviders.apple?.connected
          : hostProviders.youtube.connected;
    if (!connected) {
      setNoProviderOpen(true);
      setPreviewPlaylist(null);
      setPreviewReport(null);
      return;
    }
    // Bug 3 — stage state pré-game au lieu de lancer directement.
    const playableCount = previewReport?.playable ?? previewPlaylist.tracks.length;
    setPendingFirstPlay({
      source: 'official',
      previewPlaylist,
      prefer,
      // BUG3 — cape à la taille de manche (official dss=15) : la manche ne joue
      // que min(15, playable), jamais tout le pool playable.
      trackCount: Math.min(playableCount, DEFAULT_SESSION_SIZE),
      // feat/thematic-level-filter — niveau choisi au pick (ref), relu ici.
      difficulty: pickedDifficultyRef.current,
    });
    setPreviewPlaylist(null);
    setPreviewReport(null);
  };

  // Bug 3 — exécute la chaîne async réelle (create/launch + startRound +
  // playTrack) depuis le clic "▶ Démarrer" du PreGameStartScreen. Le clic
  // est le user gesture qui débloque l'autoplay des deux SDK.
  const handleStartFirstPlay = async (): Promise<void> => {
    if (!session || !pendingFirstPlay) return;
    const t0 = Date.now();
    const step = (m: string, meta?: Record<string, unknown>): void =>
      remoteLog('lancement', `${m} (+${Date.now() - t0}ms)`, meta);
    step('clic Démarrer', {
      source: pendingFirstPlay.source,
      playlist:
        pendingFirstPlay.source === 'official'
          ? pendingFirstPlay.previewPlaylist.id
          : pendingFirstPlay.playlistId,
    });
    // fix/diagnostic-blocage — les trois réveils audio ci-dessous sont
    // PROTÉGÉS : une exception synchrone dans l'un d'eux empêchait la demande
    // de lancement de partir, sans aucun message. Chacun est journalisé.
    // fix/pwa-safari-audio-unlock — voir handleStartSession. Doit être SYNC
    // avant tout await pour préserver le user gesture en PWA standalone.
    try {
      unlockAudioSync('start-first-play-button');
      step('audio déverrouillé');
    } catch (err: unknown) {
      step('unlockAudioSync a échoué', { err: String(err) });
    }
    // fix/ipad-pwa-audio-persistent-player — claim YouTube SYNC dans le
    // gesture, AVANT tout await. Asymétrie corrigée : handleStartSession le
    // faisait, pas ce handler. Avec le player persistant, à la manche 2+ le
    // player garde la dernière vidéo cued → warmupSync fait un vrai
    // playVideo/pauseVideo qui re-claim l'audio iOS. (Manche 1 : player tout
    // neuf sans vidéo → no-op safe cf. #73, le claim passe par le flow
    // cueVideoById→CUED→playVideo de PreGameStartScreen.)
    try {
      youtube.warmupSync();
      step('youtube réveillé');
    } catch (err: unknown) {
      step('youtube.warmupSync a échoué', { err: String(err) });
    }
    // fix/robust-autoplay-no-refresh (Apple) — déverrouille MusicKit dans le
    // geste du clic « Démarrer » (authorize + claim audio), symétrique
    // youtube.warmupSync. No-op sûr hors source Apple.
    try {
      void apple.activate().then(
        (ok) => step('apple activé', { ok }),
        (err: unknown) => step('apple.activate a échoué', { err: String(err) }),
      );
    } catch (err: unknown) {
      step('apple.activate a levé', { err: String(err) });
    }
    setBusy(true);
    // fix/diagnostic-blocage — FILET, pas une attente : un lancement normal
    // répond en 1 à 3 s. Si le serveur ne répond pas du tout, on libère la
    // console après 12 s avec un message clair, au lieu d'un écran mort.
    const withTimeout = <T,>(p: Promise<T>, label: string): Promise<T> =>
      Promise.race([
        p,
        new Promise<T>((_, reject) =>
          window.setTimeout(() => reject(new Error(`${label} : le serveur ne répond pas`)), 12_000),
        ),
      ]);
    try {
      // fix/ipad-pwa-audio-persistent-player — n'active QUE le pipeline du
      // provider qui va jouer. iOS = audio session singleton : activer
      // Spotify SDK (HTMLMediaElement interne) juste avant que l'iframe YT
      // demande son claim crée une contention → YT perd → musique gelée.
      // Pivot YouTube-only : les playlists officielles forcent youtube
      // (library.ts), donc skip Spotify sauf si explicitement préféré.
      const wantsSpotify =
        spotifyAllowlisted &&
        (pendingFirstPlay.source === 'official' ? pendingFirstPlay.prefer === 'spotify' : true);
      if (wantsSpotify) {
        await spotify.activate();
      }
      let roundId: string;
      step('envoi de la demande de lancement');
      if (pendingFirstPlay.source === 'perso') {
        const round = await withTimeout(
          createRound(session.id, pendingFirstPlay.playlistId, vocalManche),
          'création de la manche',
        );
        roundId = round.id;
      } else {
        const result = await withTimeout(
          launchLibraryPlaylist(
            pendingFirstPlay.previewPlaylist.id,
            session.id,
            pendingFirstPlay.prefer,
            pendingFirstPlay.difficulty,
            vocalManche,
          ),
          'lancement de la playlist',
        );
        roundId = result.round.id;
      }
      step('manche créée', { roundId });
      await withTimeout(startRound(session.id, roundId), 'démarrage de la manche');
      step('manche démarrée');
      await withTimeout(playTrack(session.id, roundId), 'premier morceau');
      step('premier morceau demandé');
      setPendingFirstPlay(null);
      // Le choix ne vaut que pour CETTE manche : la suivante repart du défaut
      // de la partie.
      setVocalManche(null);
    } catch (err: unknown) {
      step('ÉCHEC', { err: (err as Error).message });
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleCancelFirstPlay = (): void => {
    if (busy) return;
    setPendingFirstPlay(null);
  };

  const handleConnectSpotify = async (): Promise<void> => {
    try {
      const url = await startSpotifyConnect();
      window.location.href = url;
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const handleConnectYoutube = async (): Promise<void> => {
    try {
      const url = await startYouTubeConnect();
      window.location.href = url;
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const handleNextTrack = async (): Promise<void> => {
    console.info(
      '[Next Track] Click bouton — session:',
      session?.id,
      '| round:',
      playingRound?.id,
      '| current track index:',
      currentTrack?.track_index,
      '| busy:',
      busy,
    );
    if (!session || !playingRound) {
      console.warn('[Next Track] ABORT — pas de session ou playingRound');
      return;
    }
    setBusy(true);
    try {
      console.info('[Next Track] POST /next-track');
      const result = await nextTrack(session.id, playingRound.id);
      console.info('[Next Track] Response:', result);
      // feat/round-end-rankings — quand on est sur le dernier morceau,
      // /next-track auto-end le round (advanceToNextOrEndRound). Le backend
      // broadcast round:ended via socket mais on applique aussi un update
      // optimistic local pour éviter la fenêtre "page vide" entre l'ack HTTP
      // et le socket event (cf. handleEndCurrentRound qui fait pareil).
      if (result.ended === true && result.round) {
        setSession((prev) =>
          prev
            ? {
                ...prev,
                is_paused: false,
                rounds: prev.rounds.map((r) => (r.id === result.round!.id ? result.round! : r)),
              }
            : prev,
        );
        setCurrentTrack(null);
        await refreshCumulative(session.id);
      }
      // Sinon le nouveau track arrive via socket track:start. Le useEffect
      // audio appellera spotify.play() avec le nouveau provider_track_id.
    } catch (err: unknown) {
      console.error('[Next Track] ERROR:', err);
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  // fix/refus-apple-dit-vrai — quand Apple REFUSE un morceau (droits de
  // streaming absents, identifiant mort), la console passe au suivant toute
  // seule et le dit. Trois refus d'affilée → on s'arrête et on le dit aussi,
  // plutôt que de sauter toute la manche en silence.
  const refusConsecutifsRef = useRef(0);
  const dernierRefusIdRef = useRef('');
  /** fix/apple-ne-repond-plus — refus « vrais » récents (id + instant). */
  const refusRecentsRef = useRef<{ id: string; t: number }[]>([]);
  /** fix/cascade-de-morceaux-sautes — essais de rattrapage déjà faits, par morceau. */
  const essaisRattrapageRef = useRef<Map<string, number>>(new Map());
  useEffect(() => {
    const refus = apple.refusNatif;
    if (!refus || !session || !playingRound) return;
    if (!currentTrack || currentTrack.provider_track_id !== refus.id) return;
    if (appleBloque) return; // on attend que l'animateur relance l'app

    // fix/cascade-de-morceaux-sautes — UN REFUS N'EST PAS FORCÉMENT LE MORCEAU.
    //
    // Soirée du 11/09, 22:43 (journal serveur) : « Bella » échoue vraiment
    // (erreur Apple), le pont natif observe alors sa pause de sécurité de 8 s
    // avant de réinterroger Apple. Pendant ces 8 s, la console est passée au
    // suivant, qui a été refusé par la pause — pas par Apple — puis au suivant,
    // puis au suivant :
    //     Apple refuse le morceau — Bella      (vrai échec)
    //     Apple refuse le morceau — Réseaux    (pause apres erreur, encore 6 s)
    //     Apple refuse le morceau — Tchikita   (pause apres erreur, encore 5 s)
    //     Apple refuse le morceau — Life       (pause apres erreur, encore 3 s)
    // Quatre titres brûlés en huit secondes et la manche Hip-Hop FR arrêtée.
    // Même mécanique à 21:36 sur « Under Pressure », qui a mis fin à la
    // manche 1 après un seul titre.
    //
    // Ces refus-là disent « pas maintenant », pas « pas ce morceau » : on
    // attend la fin de la pause annoncée et on relance LE MÊME morceau.
    const refusTemporaire =
      /pas disponible à l'instant|déjà en cours de démarrage|recherche\(s\) Apple bloquee/i.test(
        refus.message,
      );
    if (refusTemporaire) {
      const secondes = /encore (\d+)\s*s/.exec(refus.message);
      const attenteMs = secondes ? (Number(secondes[1]) + 1) * 1000 : 3000;
      remoteLog(
        'lancement',
        'refus temporaire du pont — on attend, on ne saute pas le morceau',
        { id: refus.id, titre: currentTrack.title || refus.id, erreur: refus.message, attenteMs },
        'warn',
      );
      const vise = refus.id;
      window.setTimeout(() => {
        if (currentTrackRef.current?.provider_track_id !== vise) return; // l'animateur a changé
        // fix/ne-pas-relancer-ce-qui-joue — UN REFUS PEUT ÊTRE EN RETARD SUR LA
        // RÉALITÉ. Le délai de garde déclare un refus au bout de 9 s, mais
        // l'appel natif continue de son côté : le morceau peut avoir démarré
        // entre-temps. Relancer alors le MÊME identifiant le fait repartir du
        // début, en pleine salle. On ne relance que si le silence dure encore.
        if (appleRef.current.isPlaying) return;
        void appleRef.current.play(vise);
      }, attenteMs);
      return;
    }

    if (dernierRefusIdRef.current === refus.id) return; // déjà traité
    dernierRefusIdRef.current = refus.id;

    // fix/apple-ne-repond-plus — deux morceaux DIFFÉRENTS refusés en moins de
    // 90 s : ce n'est plus le morceau, c'est le lecteur Apple. On n'enchaîne
    // plus les refus, on demande de relancer l'app.
    if (/refuse ce morceau/i.test(refus.message)) {
      const maintenant = Date.now();
      const recents = refusRecentsRef.current.filter((r) => maintenant - r.t < 90_000);
      recents.push({ id: refus.id, t: maintenant });
      refusRecentsRef.current = recents;
      const differents = new Set(recents.map((r) => r.id)).size;
      if (differents >= 2) {
        remoteLog(
          'lancement',
          "Apple Music ne répond plus — on arrête de sauter et on demande de relancer l'app",
          { morceauxRefuses: differents, dernier: refus.id, erreur: refus.message },
          'error',
        );
        setAppleBloque(true);
        return;
      }
    }
    refusConsecutifsRef.current += 1;
    const titre = currentTrack.title || refus.id;
    remoteLog(
      'lancement',
      'Apple refuse le morceau — passage au suivant',
      {
        id: refus.id,
        titre,
        erreur: refus.message,
        refusConsecutifs: refusConsecutifsRef.current,
      },
      'warn',
    );
    if (/non autoris/i.test(refus.message)) {
      // Pas un problème de morceau : sauter ne servirait à rien. Le geste à
      // faire dépend du statut rendu par iOS, et il n'est pas le même :
      //   refusé   → l'interrupteur existe dans Réglages, il est éteint ;
      //   restreint→ Temps d'écran ou gestion d'appareil bloque, Réglages ne
      //              montre alors AUCUN interrupteur (piège classique) ;
      //   jamais demandé → la fenêtre système n'a pas pu être présentée.
      if (/restreint/i.test(refus.message)) {
        setError(
          "Apple Music est BLOQUÉ sur cet iPad par une restriction — Réglages → Temps d'écran → Restrictions de contenu et de confidentialité → Apple Music. (Réglages → Tutti n'affichera aucun interrupteur tant que la restriction est active.)",
        );
      } else if (/jamais demand/i.test(refus.message)) {
        setError(
          "iOS n'a jamais demandé l'accès à Apple Music pour Tutti — ferme complètement l'app et rouvre-la pour que la fenêtre d'autorisation s'affiche.",
        );
      } else {
        setError(
          "Apple Music n'est pas autorisé sur cet iPad — Réglages → Tutti → Musique et Apple Music.",
        );
      }
      return;
    }
    // fix/jamais-de-console-bloquee — ON SAUTE TOUJOURS, ON NE S'ARRÊTE JAMAIS.
    //
    // Avant, au-delà de trois refus la console affichait un message et
    // RENDAIT LA MAIN SANS SAUTER : plus rien ne se passait tant que
    // l'animateur n'intervenait pas. Soirée du 02/10 : l'app a dû être
    // relancée à la main deux fois (22 h 24 et 22 h 37).
    //
    // Pire, l'arithmétique trahissait le message : chaque morceau en échec
    // consommait DEUX incréments (un pour le rattrapage, un pour le saut), si
    // bien que le seuil « trois morceaux d'affilée » tombait en réalité dès le
    // DEUXIÈME. Le compteur ne sert donc plus qu'à prévenir l'animateur ; il
    // n'interrompt plus rien.
    if (refusConsecutifsRef.current > 3) {
      setError(
        `Apple Music enchaîne les refus (« ${titre} ») — on passe au suivant. Si ça continue, vérifie la connexion Apple Music ou change de playlist.`,
      );
      void handleSkipTrack();
      return;
    }
    // fix/cascade-de-morceaux-sautes — UN SEUL ÉCHEC NE CONDAMNE PAS LE MORCEAU.
    // « Bella », « Under Pressure », « Réseaux », « Tchikita » et « Life » sont
    // tous les cinq vérifiés présents et diffusables dans la boutique FR
    // (contrôle API du 12/09) : l'échec du 11/09 était passager. On redonne
    // donc une chance au morceau — après la pause de sécurité du pont — avant
    // de le sauter.
    const essais = essaisRattrapageRef.current.get(refus.id) ?? 0;
    if (essais < 1) {
      essaisRattrapageRef.current.set(refus.id, essais + 1);
      dernierRefusIdRef.current = ''; // le prochain refus de ce morceau sera retraité
      remoteLog(
        'lancement',
        'Apple a refusé ce morceau — nouvel essai avant de passer au suivant',
        { id: refus.id, titre, erreur: refus.message },
        'warn',
      );
      setError(`Apple Music n'a pas démarré « ${titre} » — nouvel essai…`);
      const vise = refus.id;
      window.setTimeout(() => {
        if (currentTrackRef.current?.provider_track_id !== vise) return;
        // Le morceau a pu démarrer depuis : ne pas le faire repartir du début.
        if (appleRef.current.isPlaying) {
          setError('');
          return;
        }
        void appleRef.current.play(vise);
      }, 9000); // la pause de sécurité du pont natif dure 8 s
      return;
    }
    setError(`Apple Music ne peut pas lire « ${titre} » — passage au suivant.`);
    void handleSkipTrack();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apple.refusNatif, currentTrack?.provider_track_id, session?.id, playingRound?.id]);
  useEffect(() => {
    // Un morceau qui démarre remet le compteur de refus à zéro.
    if (apple.isPlaying) refusConsecutifsRef.current = 0;
  }, [apple.isPlaying]);

  // ── Pilote automatique ────────────────────────────────────────────────────
  //
  // feat/pilote-automatique — LA CONSOLE ENCHAÎNE SEULE, SANS TOUCHER AU
  // CHEMIN DE LANCEMENT.
  //
  // Ce que le pilote fait : il appuie sur « Morceau suivant » à la place de
  // l'animateur, dès que la réponse est révélée et après un temps de lecture.
  // Quand la liste est épuisée, c'est le serveur qui termine la manche
  // (`advanceToNextOrEndRound` renvoie `ended: true`), exactement comme sur un
  // appui humain — le pilote n'a rien de spécial à faire.
  //
  // Ce que le pilote NE fait PAS, volontairement : choisir et lancer la manche
  // suivante. Lancer une manche n'est pas un appel unique ; il faut poser
  // `pendingFirstPlay`, ce qui remplace tout l'écran par PreGameStartScreen.
  // Un pilote qui ferait ça ferait clignoter un plein écran à chaque manche.
  // Le choix de la playlist reviendra au VOTE des joueurs, et c'est à ce
  // moment-là qu'on démêlera ce chemin — pour une bonne raison, pas pour
  // contourner.
  //
  // Trois gardes, tirées de la lecture du code :
  //   `busy`  — tous les handlers le posent, et les commandes audio refusent
  //             quand il est vrai : un pilote qui n'attend pas se fait avaler
  //             ses appels sans message.
  //   la révélation — on n'enchaîne jamais avant que la salle ait vu la
  //             réponse, sinon le pilote vole le moment qui fait la soirée.
  //   un seul saut par morceau — sinon un re-rendu déclenche deux « suivant ».
  const piloteActif = session?.pilote_auto === true;
  const dernierAutoRef = useRef<string>('');
  useEffect(() => {
    if (!piloteActif) return;
    if (effectivePhase !== 'roundPlaying') return;
    if (!session || !playingRound || !currentTrack) return;
    if (session.is_paused) return;

    const DELAI_APRES_REVELATION_MS = 6000;

    const id = window.setInterval(() => {
      if (busyRef.current) return;
      const t = currentTrackRef.current;
      if (!t) return;
      // On attend que la réponse ait été montrée à la salle.
      if (t.phase !== 'phase3-revealed') return;
      const cle = `${playingRound.id}|${t.track_index}`;
      if (dernierAutoRef.current === cle) return;

      const revelationA = reveleDepuisRef.current;
      if (!revelationA || Date.now() - revelationA < DELAI_APRES_REVELATION_MS) return;

      dernierAutoRef.current = cle;
      remoteLog(
        'pilote',
        'morceau suivant — pilote automatique',
        { round: playingRound.id, index: t.track_index },
        'info',
      );
      void handleNextTrack();
    }, 1000);
    return () => window.clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    piloteActif,
    effectivePhase,
    session?.id,
    session?.is_paused,
    playingRound?.id,
    currentTrack?.track_index,
  ]);

  /** Instant où la réponse du morceau courant a été révélée (null tant qu'elle ne l'est pas). */
  const reveleDepuisRef = useRef<number | null>(null);
  useEffect(() => {
    reveleDepuisRef.current = currentTrack?.phase === 'phase3-revealed' ? Date.now() : null;
  }, [currentTrack?.phase, currentTrack?.track_index]);

  const [piloteBusy, setPiloteBusy] = useState(false);
  const basculerPilote = async (): Promise<void> => {
    if (!session || piloteBusy) return;
    const vise = !piloteActif;
    setPiloteBusy(true);
    // Le clic lui-même sert de geste utilisateur : c'est le seul moment où le
    // pilote peut débloquer l'audio, puisqu'ensuite plus personne ne touche
    // l'iPad (cf. la doctrine de lib/audioUnlock.ts).
    if (vise) unlockAudioSync('pilote-auto-bouton');
    setSession((prev) => (prev ? { ...prev, pilote_auto: vise } : prev));
    try {
      await setPiloteAuto(session.id, vise);
    } catch (err: unknown) {
      setSession((prev) => (prev ? { ...prev, pilote_auto: !vise } : prev));
      setError((err as Error).message);
    } finally {
      setPiloteBusy(false);
    }
  };

  // ── Chien de garde : la salle ne reste JAMAIS dans le silence ──────────────
  //
  // fix/jamais-de-console-bloquee — DERNIER FILET, VOLONTAIREMENT AVEUGLE AUX
  // CAUSES.
  //
  // Tous les rattrapages existants partent d'un refus REÇU : le pont natif
  // rejette, `refusNatif` se pose, la console réagit. Ils ne couvrent donc pas
  // le cas où le pont ne répond jamais — et il n'y a aucun délai de garde côté
  // JavaScript autour de `nativeMusicKit.play()`. Quand MusicKit reste pendu
  // sur un appel que Swift ne peut pas annuler, la promesse ne se résout
  // jamais, aucun refus n'est signalé, et la console attend indéfiniment un
  // événement qui ne viendra pas. C'est le scénario du 02/10.
  //
  // Celui-ci ne cherche pas à savoir POURQUOI rien ne joue. Il constate le
  // silence et passe au suivant. C'est moins fin que les autres chemins, et
  // c'est exactement ce qu'on veut d'un dernier filet : il attrape aussi les
  // pannes qu'on n'a pas prévues.
  //
  // fix/ne-pas-bruler-la-manche — MAIS IL NE DOIT PAS BRÛLER LA PLAYLIST.
  //
  // Thomas, le 09/10/2026 : « si problème de musique trop longue à démarrer tu
  // as fait buguer la partie ». Exact, et voici par où.
  //
  // Sauter au bout de 25 s de silence est juste quand UN morceau ne part pas.
  // Quand c'est la liaison Apple Music qui est tombée — wifi de la salle,
  // abonnement, pont natif figé — aucun morceau ne partira, et chaque suivant
  // repart avec ses 25 s à lui. La console enchaîne alors les sauts : quinze
  // titres consommés en six minutes, la manche se termine toute seule, et la
  // salle n'a rien entendu. C'est pire que le blocage qu'on voulait éviter,
  // parce que la playlist est perdue en plus du silence.
  //
  // On compte donc les sauts aveugles d'affilée. Le compteur retombe à zéro
  // dès qu'on entend quelque chose. Au TROISIÈME, ce n'est plus le morceau,
  // c'est la source : on arrête de sauter, on le dit clairement à l'animateur,
  // et on coupe le pilote automatique — personne ne surveille l'iPad quand il
  // est allumé, et il continuerait à dérouler une manche muette.
  const dernierSonVuARef = useRef<number>(Date.now());
  const sautAveugleFaitRef = useRef<string>('');
  const sautsAveuglesDAffileeRef = useRef(0);
  /** Au-delà, le silence n'est plus imputable au morceau mais à la liaison. */
  const SAUTS_AVEUGLES_MAX = 3;
  useEffect(() => {
    if (phase !== 'roundPlaying' || !session || !playingRound || !currentTrack) return;
    if (session.is_paused) return; // pause voulue par l'animateur : pas une panne
    // L'écran de décompte d'avant-manche : la manche est déjà PLAYING côté
    // serveur, mais aucune lecture n'a encore été demandée. Compter le silence
    // ici reviendrait à rogner le délai du PREMIER morceau de chaque manche.
    // Le compte part donc à la fermeture de cet écran (d'où la dépendance).
    if (pendingFirstPlay) return;

    const SILENCE_MAX_MS = 25_000;
    dernierSonVuARef.current = Date.now();

    const id = window.setInterval(() => {
      if (audioPausedRef.current) {
        dernierSonVuARef.current = Date.now();
        return;
      }
      // fix/chien-de-garde-aveugle-au-son — LIRE L'ÉTAT VIVANT, PAS CELUI DU
      // MONTAGE. Soirée du 09/10, 21 h 23 → 21 h 29 : chaque morceau coupé à
      // 25 s pile, toute la manche « Années 90 — International » brûlée, alors
      // que le journal montrait trois secondes plus tôt « son vérifié : avance,
      // isPlaying: true ». Le morceau JOUAIT. Mais cet intervalle lisait
      // `apple.isPlaying` capturé au moment où l'effet s'est monté — avant le
      // démarrage de la lecture, donc toujours faux. `appleRef` est remis à
      // jour à chaque rendu : c'est lui qu'il faut lire ici.
      const joue =
        audioProvider === 'apple_music'
          ? appleRef.current.isPlaying
          : audioProvider === 'spotify'
            ? spotify.isPlaying
            : youtube.isPlaying;
      if (joue) {
        // On entend quelque chose : la liaison fonctionne, le compteur de
        // sauts aveugles repart de zéro.
        dernierSonVuARef.current = Date.now();
        sautsAveuglesDAffileeRef.current = 0;
        return;
      }
      const silence = Date.now() - dernierSonVuARef.current;
      if (silence < SILENCE_MAX_MS) return;

      // Un seul saut aveugle par morceau : si le suivant est muet lui aussi,
      // c'est son propre compteur qui repartira, et on avancera de nouveau.
      const vise = currentTrack.provider_track_id ?? '';
      if (sautAveugleFaitRef.current === vise) return;
      sautAveugleFaitRef.current = vise;
      dernierSonVuARef.current = Date.now();

      // Plusieurs morceaux muets de suite : la cause n'est pas le morceau.
      // Sauter encore ne ferait que consommer la playlist en silence.
      if (sautsAveuglesDAffileeRef.current >= SAUTS_AVEUGLES_MAX) {
        remoteLog(
          'lancement',
          'SILENCE PERSISTANT — on arrête de sauter, la cause est la liaison',
          {
            id: vise,
            titre: currentTrack.title,
            silenceMs: silence,
            source: audioProvider,
            sautsAveugles: sautsAveuglesDAffileeRef.current,
          },
          'error',
        );
        setError(
          `Aucun son depuis ${sautsAveuglesDAffileeRef.current} morceaux — ce n'est pas le morceau, ` +
            "c'est la liaison Apple Music. Vérifie la connexion de l'iPad puis relance la lecture. " +
            'La console ne saute plus toute seule pour ne pas brûler la playlist.',
        );
        // Le pilote automatique déroulerait la manche sans que personne ne
        // regarde : on le coupe, l'animateur reprend la main.
        if (session.pilote_auto) void basculerPilote();
        return;
      }

      sautsAveuglesDAffileeRef.current += 1;
      remoteLog(
        'lancement',
        'SILENCE PROLONGÉ — passage au suivant sans attendre de refus',
        {
          id: vise,
          titre: currentTrack.title,
          silenceMs: silence,
          source: audioProvider,
          sautsAveugles: sautsAveuglesDAffileeRef.current,
        },
        'error',
      );
      setError(`Aucun son depuis ${Math.round(silence / 1000)} s — passage au morceau suivant.`);
      void handleSkipTrack();
    }, 1000);
    return () => window.clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    phase,
    session?.id,
    session?.is_paused,
    playingRound?.id,
    currentTrack?.provider_track_id,
    audioProvider,
    pendingFirstPlay,
  ]);

  const handleSkipTrack = async (): Promise<void> => {
    console.info('[Skip Track] Click — session:', session?.id, '| round:', playingRound?.id);
    if (!session || !playingRound) {
      console.warn('[Skip Track] ABORT — pas de session ou playingRound');
      return;
    }
    setBusy(true);
    try {
      const result = await skipTrack(session.id, playingRound.id);
      console.info('[Skip Track] Response:', result);
      // feat/round-end-rankings — idem handleNextTrack : skip sur dernier
      // morceau → auto-end → optimistic update pour éviter page vide.
      if (result.ended === true && result.round) {
        setSession((prev) =>
          prev
            ? {
                ...prev,
                is_paused: false,
                rounds: prev.rounds.map((r) => (r.id === result.round!.id ? result.round! : r)),
              }
            : prev,
        );
        setCurrentTrack(null);
        await refreshCumulative(session.id);
      }
    } catch (err: unknown) {
      console.error('[Skip Track] ERROR:', err);
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleGiveAnswer = async (): Promise<void> => {
    if (!session || !playingRound) return;
    setBusy(true);
    try {
      await giveAnswer(session.id, playingRound.id);
    } catch (err: unknown) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleEndCurrentRound = async (): Promise<void> => {
    if (!session || !playingRound) return;
    setBusy(true);
    try {
      console.info(
        `[HostPage] handleEndCurrentRound START playingRoundId=${playingRound.id} position=${playingRound.position}`,
      );
      const updatedRound = await endRound(session.id, playingRound.id);
      console.info(
        `[HostPage] endRound resolved roundId=${updatedRound.id} status=${updatedRound.status}`,
      );
      // Bug C v5 — update LOCAL state directement avec le round retourné par
      // l'API. Avant : on attendait le socket round:ended pour mettre à jour
      // session.rounds → race condition possible (socket lent ou perdu) →
      // phase reste 'roundPlaying' avec playingRound stale → page vide entre
      // RoundPlayingScreen (pas de currentTrack) et RoundIntermissionScreen
      // (pas encore de lastEndedRound). Avec setSession optimistic ici, le
      // rendu passe IMMÉDIATEMENT à 'intermission' (rounds map a la nouvelle
      // version ENDED), donc RoundIntermissionScreen rend tout de suite.
      setSession((prev) =>
        prev
          ? {
              ...prev,
              is_paused: false,
              rounds: prev.rounds.map((r) => (r.id === updatedRound.id ? updatedRound : r)),
            }
          : prev,
      );
      setCurrentTrack(null);
      await refreshCumulative(session.id);
    } catch (err: unknown) {
      console.error('[HostPage] handleEndCurrentRound FAIL', err);
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleToggleMaster = async (participantId: string): Promise<void> => {
    if (!session) return;
    try {
      await toggleParticipantMaster(session.id, participantId);
      // L'event socket participant:master_changed mettra à jour l'UI.
    } catch (err: unknown) {
      setError((err as Error).message);
    }
  };

  // feat/multi-animator-roles — attribue un rôle explicite (multi-animateurs).
  // L'event socket participant:role_changed rafraîchit l'UI.
  const handleSetRole = async (participantId: string, role: ParticipantRole): Promise<void> => {
    if (!session) return;
    // fix/role-en-un-appui (06/11) — l'écran change TOUT DE SUITE (avant :
    // il attendait l'événement socket, l'animateur réappuyait croyant que le
    // premier appui n'avait pas marché). Réponse serveur appliquée ensuite.
    const appliquer = (p: Pick<Participant, 'id' | 'role' | 'is_master'>): void =>
      setSession((prev) =>
        prev
          ? {
              ...prev,
              participants: prev.participants.map((x) =>
                x.id === p.id ? { ...x, role: p.role, is_master: p.is_master } : x,
              ),
            }
          : prev,
      );
    const avant = session.participants.find((x) => x.id === participantId);
    appliquer({ id: participantId, role, is_master: isAnimatorRole(role) });
    try {
      const maj = await setParticipantRole(session.id, participantId, role);
      appliquer(maj);
    } catch (err: unknown) {
      if (avant) appliquer(avant);
      setError((err as Error).message);
    }
  };

  const handleEndSession = async (): Promise<void> => {
    if (!session) return;
    if (!window.confirm(t('host.endBlindTestConfirm'))) return;
    setBusy(true);
    try {
      console.info(
        `[HostPage] handleEndSession START sessionId=${session.id} status=${session.status}`,
      );
      const result = await endSession(session.id);
      console.info(
        `[HostPage] endSession resolved status=${result.session.status} cumulative.count=${result.cumulative.length}`,
      );
      // Bug C v5 — update LOCAL state aussi pour cas où navigate échoue (ex:
      // erreur React Router, popup confirm bloqué). Le user voit alors au
      // moins l'EndedScreen au lieu d'une page vide.
      setSession((prev) => (prev ? { ...prev, ...result.session } : prev));
      setCumulative(result.cumulative);
      setCurrentTrack(null);
      // Pattern terminal : navigate explicite au lieu de dépendre du render
      // derived (qui a montré son fragile — Bug 4 récurrent). Le podium final
      // s'affiche sur l'écran TV (FINAL_PODIUM via ScreenState polling), pas
      // besoin de doublon sur la console host. URL param ?notice=session-ended
      // déclenche un banner de confirmation sur le dashboard.
      // feat/classement-final-persistant — ON RESTE SUR LE PODIUM.
      // Le renvoi immédiat au tableau de bord démontait la console, ce qui
      // fermait aussi la fenêtre TV : l'écran joueurs revenait au menu de base
      // à l'instant même où le classement final devait s'afficher. La console
      // affiche désormais EndedScreen (podium) et la TV son FINAL_PODIUM, tant
      // que l'animateur n'a pas fermé le classement (iPad ou téléphone).
      setBusy(false);
    } catch (err: unknown) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  // Retour dashboard SANS terminer la session = abandon silencieux.
  // Marque la session ENDED en DB pour que l'écran TV ne reste pas bloqué
  // sur PAUSED/PLAYING zombie. Erreur swallowed (pas bloquant pour navigation).
  const handleBackToDashboard = async (): Promise<void> => {
    if (session && session.status !== 'ENDED') {
      try {
        await abandonSession(session.id);
      } catch (err) {
        console.warn('[HostPage] abandon failed (non-blocking):', err);
      }
    }
    navigate('/admin/dashboard');
  };

  // Issue 5 (6 mai) — bouton "Retour dashboard" en salle d'attente.
  // - 0 joueur connecté : navigate direct (pas de confirm).
  // - >=1 joueur : confirm() avant d'abandon + navigate (pour ne pas
  //   faire disparaître la partie sous les yeux des joueurs déjà sur /play).
  // Pose ?notice=session-cancelled pour banner de confirmation côté dashboard.
  const handleCancelWaiting = async (): Promise<void> => {
    if (!session) {
      navigate('/admin/dashboard');
      return;
    }
    const playersCount = session.participants.filter((p) => !p.is_kicked).length;
    if (playersCount > 0) {
      if (!window.confirm(t('host.cancelWaitingConfirm', { count: playersCount }))) return;
    }
    try {
      await abandonSession(session.id);
    } catch (err) {
      console.warn('[HostPage] abandon failed (non-blocking):', err);
    }
    navigate('/admin/dashboard?notice=session-cancelled');
  };

  // ── Render ─────────────────────────────────────────────────────────────

  // Bug C v5 (fix/playback-and-host-render-v5) — logs massifs pour
  // diagnostiquer la page host vide après end-session ou end-round.
  // Permet de voir dans la console :
  //   - status session (WAITING / PLAYING / ENDED)
  //   - phase dérivée (waiting / roundSelection / roundPlaying /
  //     intermission / ended)
  //   - rounds list + status par round
  //   - quel composant va être rendu (early return vs main vs ModeB)
  console.info(
    `[HostPage] Render status=${session?.status ?? 'no-session'} ` +
      `phase=${phase} effectivePhase=${effectivePhase} ` +
      `sessionId=${session?.id ?? 'n/a'} ` +
      `rounds=[${session?.rounds.map((r) => `${r.position}:${r.status}`).join(',') ?? 'none'}] ` +
      `hasError=${error !== null} hasPlayingRound=${playingRound !== null} ` +
      `lastEndedRound=${lastEndedRound?.id ?? 'null'} ` +
      `inGameplay=will-compute hasAnimator=${session?.has_animator ?? '?'}`,
  );

  if (appleBloque) {
    return (
      <div className="min-h-screen flex flex-col">
        <MultiColorBar height="md" />
        <div className="flex-1 flex items-center justify-center p-8">
          <div className="max-w-lg text-center space-y-5">
            <p className="font-display text-3xl text-raspberry">Apple Music ne répond plus</p>
            <p className="text-lg">
              Le lecteur Apple Music de l&apos;iPad refuse tous les morceaux. Ce n&apos;est pas la
              playlist : il faut relancer l&apos;app.
            </p>
            <ol className="text-left text-lg space-y-2 list-decimal list-inside">
              <li>Balaye l&apos;app Tutti vers le haut pour la fermer complètement.</li>
              <li>Rouvre Tutti.</li>
              <li>La partie reprend là où elle en était, les joueurs restent connectés.</li>
            </ol>
          </div>
        </div>
      </div>
    );
  }

  if (error) {
    console.info(`[HostPage] About to render <ErrorScreen /> (error="${error}")`);
    return (
      <div className="min-h-screen flex flex-col">
        <MultiColorBar height="md" />
        <div className="flex-1 flex items-center justify-center p-8">
          <div className="max-w-md text-center">
            <p className="text-raspberry font-medium mb-4">{error}</p>
            {/* fix/bouton-qui-tue-la-soiree — RECHARGER D'ABORD.
                Le seul bouton proposé mettait FIN à la partie en cours : sur une
                erreur passagère, l'animateur perdait la soirée devant la salle.
                Recharger répare la quasi-totalité des cas ; quitter reste
                possible, mais en second et clairement nommé. */}
            <div className="flex flex-col gap-2 items-center">
              <Button variant="primary" onClick={() => window.location.reload()}>
                Recharger la console
              </Button>
              <Button variant="ghost" size="sm" onClick={() => void handleBackToDashboard()}>
                {t('host.backDashboard')}
              </Button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (!session) {
    console.info('[HostPage] About to render <LoadingScreen /> (session=null)');
    return (
      <div className="min-h-screen flex items-center justify-center">
        <p className="font-mono text-ink-soft">{t('common.loading')}</p>
      </div>
    );
  }

  console.info(`[HostPage] Past early returns. Session game_type=${session.game_type}`);

  // ── Branche Tutti Quizz : vue dédiée pour les sessions QUIZZ ─────────────
  // Mode A (has_animator) : iPad = console host avec contrôles.
  // Mode B (!has_animator) : iPad = vue publique festive XL, master pilote depuis tel.
  if (session.game_type === 'QUIZZ') {
    console.info('[HostPage] About to render <HostQuizzView />');
    return (
      <HostQuizzView
        session={session}
        cumulative={cumulative}
        socket={hostSocket}
        onRetourTableauDeBord={() => void handleCancelWaiting()}
        onSessionUpdate={(s) => setSession(s)}
        onCumulativeUpdate={(c) => setCumulative(c)}
        publicView={!session.has_animator}
        onMediaEnCours={setQuizMediaEnCours}
        boutonMusique={
          session.status !== 'ENDED' ? (
            <button
              type="button"
              onClick={() => setMusiqueQuizCoupee((c) => !c)}
              className={`rounded-xl border-2 px-5 py-2.5 font-display text-lg text-white ${
                musiqueQuizCoupee
                  ? 'border-white/40 bg-white/[0.08]'
                  : 'border-[#FF3366] bg-[#FF3366]'
              }`}
            >
              {musiqueQuizCoupee ? t('quizTheme.musiqueRemettre') : t('quizTheme.musiqueCouper')}
            </button>
          ) : null
        }
        enTete={
          <MasterBadge
            master={currentMaster}
            participants={session.participants}
            onToggleMaster={handleToggleMaster}
          />
        }
        // feat/quiz-roles-comme-le-blind-test — Thomas, 08/11 : « on devrait
        // pouvoir proposer aux personnes d'être joueur / joueur animateur ou
        // animateur seul, même principe que le blind test ». Même liste que le
        // lobby du blind test : rôles, équipes, exclusion.
        listeJoueurs={(() => {
          const surDeplacer = async (pid: string, tid: string | null): Promise<void> => {
            try {
              await moveParticipantTeam(session.id, pid, tid);
            } catch (err: unknown) {
              console.error('[Équipe] déplacement en échec :', err);
              window.alert("Déplacement d'équipe non pris en compte");
            }
          };
          const surExclure = async (pid: string): Promise<void> => {
            if (!window.confirm(t('host.kickConfirm'))) return;
            try {
              await kickParticipant(session.id, pid);
            } catch (err: unknown) {
              console.error('[Exclusion] échec :', err);
              window.alert('Exclusion non prise en compte');
            }
          };
          return session.mode === 'TEAMS' ? (
            <TeamsView
              teams={(session.teams_config as Team[] | null) ?? []}
              participants={session.participants}
              showMasterToggle={true}
              onMove={surDeplacer}
              onKick={surExclure}
              onToggleMaster={handleToggleMaster}
              onSetRole={handleSetRole}
              gestion={gestionEquipes}
              dark
            />
          ) : (
            <ParticipantsList
              participants={session.participants}
              showMasterToggle={true}
              onKick={surExclure}
              onToggleMaster={handleToggleMaster}
              onSetRole={handleSetRole}
              dark
            />
          );
        })()}
      />
    );
  }

  const teams = (session.teams_config as Team[] | null) ?? [];
  const playUrl = `${getShareableOrigin()}/play?session=${session.short_code}`;
  const isModeB = !session.has_animator;
  // feat/console-jamais-morte — Thomas : « je ne peux pas choisir la playlist
  // sur la console et sur le téléphone — il faut des boutons de choix sur les
  // deux ». En mode B, la sélection de playlist passait par la vue publique
  // (« X choisit la prochaine playlist… ») : la console attendait le téléphone
  // sans rien pouvoir faire. La phase roundSelection rend désormais l'écran
  // de sélection sur la console AUSSI ; le téléphone garde le sien. Le premier
  // qui lance gagne, l'autre écran suit par le socket.
  const inGameplay = effectivePhase === 'roundPlaying' || effectivePhase === 'intermission';

  console.info(
    `[HostPage] Decision : isModeB=${isModeB} inGameplay=${inGameplay} → ` +
      `${isModeB && inGameplay ? '<MainScreenView /> (early ModeB return)' : 'main render block'}`,
  );

  // ── Mode B en cours de jeu : vue festive publique sans contrôles ─────
  // Vue désormais accessible mobile aussi (plus de blocage MinScreen).
  // L'animateur peut piloter sa partie depuis n'importe quel écran.
  if (isModeB && inGameplay) {
    console.info('[HostPage] About to render <MainScreenView /> (ModeB inGameplay path)');
    return (
      <>
        {/* Bug 2 — Banner fallback audio bloqué (mode B festif aussi) */}
        {spotify.audioBlocked && (
          <button
            type="button"
            onClick={() => {
              // fix/pwa-safari-audio-unlock — SYNC unlock avant l'async Spotify.
              unlockAudioSync('spotify-audio-blocked-banner-modeB');
              void spotify.unblockAudio();
            }}
            className="fixed top-0 left-0 right-0 z-50 bg-raspberry text-white px-4 py-3 font-bold border-b-4 border-hairline flex items-center justify-center gap-3 hover:bg-raspberry-deep transition-colors animate-pop-in"
          >
            <span className="text-2xl" aria-hidden>
              <Icone nom="son" />
            </span>
            <span>{t('host.audioBlockedBanner')}</span>
          </button>
        )}
        {/* fix/robust-autoplay-no-refresh (Apple) — même banner de secours en
            mode B festif, branché sur Apple Music. */}
        {apple.audioBlocked && (
          <button
            type="button"
            onClick={() => {
              unlockAudioSync('apple-audio-blocked-banner-modeB');
              void apple.unblockAudio();
            }}
            className="fixed top-0 left-0 right-0 z-50 bg-raspberry text-white px-4 py-3 font-bold border-b-4 border-hairline flex items-center justify-center gap-3 hover:bg-raspberry-deep transition-colors animate-pop-in"
          >
            <span className="text-2xl" aria-hidden>
              <Icone nom="son" />
            </span>
            <span>{t('host.audioBlockedBanner')}</span>
          </button>
        )}
        {/* Badge master + change-master accessible discrètement en haut-droite */}
        <div className="fixed top-4 right-4 z-30 flex gap-2 items-center">
          <PwaSafetyControls />
          <BoutonMinuit />
          <BadgeManches lancees={playingRoundsCount} completes={manchesCompletes} />
          <BadgeAppleMusic etat={apple.prechauffage} />
          <TvCastButton tvCode={session.tv_code} shortCode={session.short_code} />
          {/* feat/ecran-joueurs — bouton direct « Écran TV » retiré : tout passe
              par TvCastButton (renommé « Écran Joueurs »), qui propose déjà QR +
              « ouvrir ici » (desktop). Un seul bouton. */}
          {/* feat/audio-auto-routing — capsule "son sur la TV" retirée : le
              routing est désormais automatique (écran TV externe prêt → TV,
              sinon console). Plus aucun bouton de choix côté host. */}
          <MasterBadge
            master={currentMaster}
            participants={session.participants}
            onToggleMaster={handleToggleMaster}
          />
        </div>
        {/* fix/youtube-removechild-notfound — le container DOM YouTube est
            désormais créé et possédé par useYouTubePlayer sous <body>, hors de
            l'arbre React (évite le removeChild NotFoundError au changement de
            phase). Plus aucun <div id="youtube-player-host"> rendu ici. */}
        <MainScreenView
          session={session}
          currentTrack={currentTrack}
          cumulative={cumulative}
          correctAnswers={correctAnswers}
          phase2StartedAt={phase2StartedAt}
          lastReveal={lastReveal}
          activeBuzzCount={activeBuzzers.size}
          busy={busy}
          positionMs={audioPositionMs}
          durationMs={audioDurationMs}
          lyrics={
            lyricsLines
              ? {
                  lines: lyricsLines,
                  // Position RÉELLE du lecteur (mode B : le son sort d'ici),
                  // pas l'état React à 1 Hz — sinon les paroles saccadent.
                  // fix/paroles-saccadees-cote-animateur — FONCTION STABLE.
                  // Recréée à chaque rendu, elle faisait détruire et relancer
                  // l'animation des paroles quatre fois par seconde : l'image
                  // en attente était annulée avant même d'avoir été dessinée.
                  getPositionMs: lirePositionParoles,
                  paused: session?.is_paused ?? false,
                }
              : undefined
          }
          onSkipTrack={handleSkipTrack}
          onGiveAnswer={handleGiveAnswer}
          onNextTrack={handleNextTrack}
          onPause={() => void handlePauseAudio()}
          onResume={() => void handleResumeAudio()}
          onRestartTrack={() => void handleRestartTrack()}
          onSeekBack={() => handleConsoleSeek(-10_000)}
          onSeekForward={() => handleConsoleSeek(10_000)}
          onAudioKick={handleAudioUnlockTap}
          onEndRound={() => void handleEndCurrentRound()}
          // feat/console-jamais-morte — « Terminer la partie » à côté de
          // « Terminer la manche », même quand l'animateur est au téléphone.
          onEndSession={() => void handleEndSession()}
          lyricsAvailable={canShowLyrics}
          lyricsOn={lyricsOn}
          onToggleLyrics={toggleLyrics}
        />
        <div className="fixed bottom-4 right-4 z-40 space-y-2 max-w-xs">
          {toasts.map((toast) => (
            <div
              key={toast.id}
              className={`px-4 py-2 border-2 border-hairline rounded-xl bg-cream-3 text-ink animate-pop-in font-medium text-sm ${
                toast.tone === 'spritz'
                  ? 'border-l-8 border-l-spritz'
                  : toast.tone === 'basil'
                    ? 'border-l-8 border-l-basil'
                    : 'border-l-8 border-l-raspberry'
              }`}
            >
              {toast.text}
            </div>
          ))}
        </div>
      </>
    );
  }

  // Bug 3 — overlay full-screen "Prêt à jouer ?" affiché entre la sélection
  // de playlist et le lancement effectif du round. Le clic sur le bouton
  // fournit un user gesture frais qui débloque l'autoplay des SDK audio.
  if (pendingFirstPlay) {
    console.info('[HostPage] About to render <PreGameStartScreen />');
    const isOfficial = pendingFirstPlay.source === 'official';
    const playlistName =
      pendingFirstPlay.source === 'perso'
        ? pendingFirstPlay.name
        : (pendingFirstPlay.previewPlaylist.name_fr ?? pendingFirstPlay.previewPlaylist.name_en);
    const providerLabel = isOfficial
      ? pendingFirstPlay.prefer === 'youtube'
        ? 'YouTube'
        : pendingFirstPlay.prefer === 'apple_music'
          ? 'Apple Music'
          : 'Spotify'
      : null;
    return (
      <>
        {/* fix/youtube-removechild-notfound — container YT possédé par le hook
            sous <body>, hors arbre React. Le player reste vivant dès
            roundSelection sans qu'aucun <div> rendu ici ne soit démonté au
            passage sélection→pregame→playing (plus de NotFoundError). */}
        <PreGameStartScreen
          playlistName={playlistName}
          trackCount={pendingFirstPlay.trackCount}
          badge={isOfficial ? t('preGame.officialBadge') : null}
          providerLabel={providerLabel}
          busy={busy}
          // fix/demarrer-apres-apple-pret (06/11) — pas de lancement tant que
          // l'iPad prépare Apple Music : un gel arrive AVANT, jamais au lancement.
          attenteApple={
            apple.prechauffage === 'en-cours'
              ? 'en-cours'
              : apple.prechauffage === 'echec'
                ? 'echec'
                : null
          }
          onStart={() => void handleStartFirstPlay()}
          onCancel={handleCancelFirstPlay}
          onYoutubeWarmup={youtube.warmupSync}
          getYoutubeState={
            // fix/avertissement-a-tort — cette détection ne vaut que pour
            // YouTube. Sur une manche Apple Music, le lecteur YouTube existe
            // mais n'a jamais reçu de vidéo : il se déclarait « non démarré »
            // et un avertissement plein écran recouvrait le lancement alors
            // que la musique partait normalement.
            audioProvider === 'youtube' ? youtube.getPlayerState : undefined
          }
          vocalActif={vocalManche ?? session?.voice_enabled !== false}
          onToggleVocal={(actif) => {
            if (!session) return;
            // feat/vocal-par-manche — L INTERRUPTEUR NE TOUCHE PLUS A LA PARTIE.
            //
            // Avant, il appelait setVoiceMode() qui ecrit sessions.voice_enabled ;
            // le serveur refuse ce changement des que la partie est lancee
            // (409 SESSION_DEJA_LANCEE), donc a partir de la 2e playlist le
            // bouton s affichait, basculait une demi-seconde, puis revenait en
            // arriere avec une erreur. Desormais le choix est garde ici et
            // part avec le lancement : il ne vaut que pour cette manche, et la
            // suivante repart du defaut pris au demarrage de la partie.
            setVocalManche(actif === (session.voice_enabled !== false) ? null : actif);
          }}
        />
      </>
    );
  }

  return (
    <div className="min-h-screen flex flex-col bg-gradient-to-b from-[#0E0D17] to-[#181628] text-white">
      <MultiColorBar height="md" />

      {/* fix/restrict-banners-to-host-pages — Safari content-blocker hint.
          Affiché UNIQUEMENT sur /host (où le SDK Spotify et YouTube IFrame
          peuvent être bloqués). Auto-dismissed via localStorage. */}
      <SafariMediaBanner />

      {/* fix/eliminate-blank-pages-state-recovery — bandeau discret quand
          le socket est déconnecté. socket.io retente automatiquement
          (reconnection: Infinity dans lib/socket.ts), au reconnect on
          re-emit join_by_code pour re-sync l'état. */}
      {!socketConnected && (
        <div
          role="status"
          aria-live="polite"
          className="w-full bg-lemon text-ink px-4 py-2 text-sm font-mono text-center border-b-2 border-hairline animate-fade-in"
        >
          {t('host.reconnecting')}
        </div>
      )}

      {/* Bug 2 — Banner fallback "🔊 son bloqué par le navigateur".
          Visible quand le SDK Spotify a détecté un blocage Chrome/Safari
          (autoplay_failed OU still_paused 3s après play). Click =
          activateElement() + resume() depuis un user-gesture handler. */}
      {spotify.audioBlocked && (
        <button
          type="button"
          onClick={() => {
            // fix/pwa-safari-audio-unlock — SYNC unlock avant l'async Spotify.
            unlockAudioSync('spotify-audio-blocked-banner-modeA');
            void spotify.unblockAudio();
          }}
          className="w-full bg-raspberry text-white px-4 py-3 font-bold border-b-4 border-hairline flex items-center justify-center gap-3 hover:bg-raspberry-deep transition-colors animate-pop-in"
        >
          <span className="text-2xl" aria-hidden>
            <Icone nom="son" />
          </span>
          <span>{t('host.audioBlockedBanner')}</span>
        </button>
      )}

      {/* fix/robust-autoplay-no-refresh — overlay YouTube fallback. Affiché
          quand useYouTubePlayer a tenté ready + retries auto sans succès.
          Click = user gesture frais → tapToStart() relance loadVideoById
          dans le contexte du tap (bypass autoplay policy Safari/iOS).
          JAMAIS de window.location.reload(). */}
      {youtube.audioBlocked && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={t('host.youtubeBlockedTitle')}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm animate-fade-in p-6"
        >
          <button
            type="button"
            onClick={() => {
              // fix/pwa-safari-audio-unlock — débloque l'audio SYNC dans le
              // gesture du tap, puis appelle tapToStart() (lui-même sync).
              unlockAudioSync('tap-to-start-overlay');
              youtube.tapToStart();
            }}
            className="bg-raspberry text-white max-w-md w-full px-6 py-8 rounded-lg border-4 border-hairline shadow-pop-lg flex flex-col items-center gap-4 hover:bg-raspberry-deep transition-transform hover:-translate-y-0.5 active:translate-y-0"
          >
            <span className="text-5xl" aria-hidden>
              ▶
            </span>
            <span className="font-display text-2xl text-center leading-tight">
              {t('host.youtubeBlockedTitle')}
            </span>
            <span className="font-mono text-xs uppercase tracking-wider opacity-90">
              {t('host.youtubeBlockedCta')}
            </span>
          </button>
        </div>
      )}

      {/* fix/robust-autoplay-no-refresh (Apple) — overlay de secours IDENTIQUE
          à YouTube, branché sur Apple Music. Affiché quand MusicKit a refusé la
          lecture (autoplay bloqué / non autorisé). Click = geste user frais →
          unblockAudio() (authorize + rejoue le dernier morceau). JAMAIS
          d'alert() ni de reload. */}
      {apple.audioBlocked && !isCapacitorNative() && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={t('host.youtubeBlockedTitle')}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm animate-fade-in p-6"
        >
          <button
            type="button"
            onClick={() => {
              // Débloque l'audio SYNC dans le geste du tap, puis unblockAudio().
              unlockAudioSync('apple-tap-to-start-overlay');
              void apple.unblockAudio();
            }}
            className="bg-raspberry text-white max-w-md w-full px-6 py-8 rounded-lg border-4 border-hairline shadow-pop-lg flex flex-col items-center gap-4 hover:bg-raspberry-deep transition-transform hover:-translate-y-0.5 active:translate-y-0"
          >
            <span className="text-5xl" aria-hidden>
              ▶
            </span>
            <span className="font-display text-2xl text-center leading-tight">
              {t('host.youtubeBlockedTitle')}
            </span>
            <span className="font-mono text-xs uppercase tracking-wider opacity-90">
              {t('host.youtubeBlockedCta')}
            </span>
          </button>
        </div>
      )}

      {/* feat/detect-content-blocker-youtube — overlay informatif quand le
          IFrame YouTube ne fire pas onReady dans les 5s (typique : Content
          Blocker Safari qui filtre youtube.com / googlevideo.com). Variante
          PWA si standalone (instructions pour ouvrir Safari et désactiver). */}
      {/* Coque native (Capacitor) : la modale « bloqueur de contenu Safari »
          est un FAUX POSITIF (pas de bloqueur Safari dans la WebView) et son
          bouton « recharger » ne fait que reboucler → dead-end. Le player
          YouTube web ne s'initialise pas dans la WebView native ; la source
          fiable en natif est Apple Music. On masque donc la modale en natif. */}
      {youtube.blockedByContentFilter &&
        currentTrack?.provider === 'youtube' &&
        !isCapacitorNative() && <ContentBlockerWarning isStandalone={isStandalone} />}

      {/* fix/prevent-safari-reader-mode — role="application" évite que Safari
          détecte la page host comme article éditorial et propose son mode
          Lecteur (qui casserait YT IFrame + boutons + audio). */}
      <main role="application" className="flex-1 px-4 sm:px-6 lg:px-10 py-4 sm:py-8">
        <header className="max-w-7xl mx-auto mb-4 sm:mb-8 flex items-center justify-between flex-wrap gap-3">
          <div>
            <p
              className="font-mono text-xs uppercase tracking-[0.2em] mb-1"
              style={{ color: '#FF3366' }}
            >
              {effectivePhase === 'waiting'
                ? t('host.eyebrow')
                : effectivePhase === 'ended'
                  ? t('host.eyebrowEnded')
                  : libelleManches}
            </p>
            <h1 className="font-display text-4xl leading-tight text-white">
              {session.name
                ? session.name
                : effectivePhase === 'waiting'
                  ? t('host.titleWaiting')
                  : effectivePhase === 'roundPlaying'
                    ? t('host.titleRoundPlaying')
                    : effectivePhase === 'intermission'
                      ? t('host.titleIntermission')
                      : effectivePhase === 'ended'
                        ? t('host.titleEnded')
                        : t('host.title')}
            </h1>
          </div>
          <div className="flex items-center gap-3 flex-wrap">
            {/* Issue 5 (6 mai) — bouton "Retour dashboard" visible uniquement
                en salle d'attente. Permet d'annuler la session avant qu'elle
                ne démarre. Confirme si des joueurs sont déjà connectés. */}
            {effectivePhase === 'waiting' && (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => void handleCancelWaiting()}
                disabled={busy}
              >
                ← {t('host.backDashboard')}
              </Button>
            )}
            {session.has_animator && <PwaSafetyControls />}
            {/* feat/pilote-automatique — interrupteur visible pendant toute la
                partie. Ce n'est pas une action mais un MODE : l'animateur part
                au bar, l'allume, revient, l'éteint. D'où un libellé qui dit
                l'état plutôt qu'un pictogramme à deviner. */}
            {(effectivePhase === 'roundPlaying' ||
              effectivePhase === 'intermission' ||
              effectivePhase === 'roundSelection') && (
              <button
                type="button"
                onClick={() => void basculerPilote()}
                disabled={piloteBusy}
                aria-pressed={piloteActif}
                className={`px-3 py-1.5 rounded-full border-2 text-sm font-medium transition-colors ${
                  piloteActif
                    ? 'bg-basil text-cream border-basil shadow-pop-sm'
                    : 'bg-cream text-ink border-hairline hover:bg-cream-2'
                } ${piloteBusy ? 'opacity-50' : ''}`}
              >
                {piloteActif ? 'Pilote auto — ON' : 'Pilote auto'}
              </button>
            )}
            <BoutonMinuit />
            <BadgeManches lancees={playingRoundsCount} completes={manchesCompletes} />
            <BadgeAppleMusic etat={apple.prechauffage} />
            <TvCastButton tvCode={session.tv_code} shortCode={session.short_code} />
            {(effectivePhase === 'roundPlaying' ||
              effectivePhase === 'intermission' ||
              effectivePhase === 'roundSelection') && (
              <Button variant="secondary" size="sm" onClick={() => setGestionJoueursOuverte(true)}>
                {t('host.gestionJoueurs')}
              </Button>
            )}
            <Modal
              open={gestionJoueursOuverte}
              onClose={() => setGestionJoueursOuverte(false)}
              title={t('host.gestionJoueurs')}
              size="lg"
            >
              <div className="max-h-[65vh] overflow-y-auto">
                {(() => {
                  const surDeplacer = async (pid: string, tid: string | null): Promise<void> => {
                    try {
                      await moveParticipantTeam(session.id, pid, tid);
                    } catch (err: unknown) {
                      console.error('[Équipe] déplacement en échec :', err);
                      pushToast(setToasts, "Déplacement d'équipe non pris en compte", 'raspberry');
                    }
                  };
                  const surExclure = async (pid: string): Promise<void> => {
                    if (!window.confirm(t('host.kickConfirm'))) return;
                    try {
                      await kickParticipant(session.id, pid);
                    } catch (err: unknown) {
                      console.error('[Exclusion] échec :', err);
                      pushToast(setToasts, 'Exclusion non prise en compte', 'raspberry');
                    }
                  };
                  return session.mode === 'TEAMS' ? (
                    <TeamsView
                      teams={(session.teams_config as Team[] | null) ?? []}
                      participants={session.participants}
                      showMasterToggle={true}
                      onMove={surDeplacer}
                      onKick={surExclure}
                      onToggleMaster={handleToggleMaster}
                      onSetRole={handleSetRole}
                      gestion={gestionEquipes}
                      dark
                    />
                  ) : (
                    <ParticipantsList
                      participants={session.participants}
                      showMasterToggle={true}
                      onKick={surExclure}
                      onToggleMaster={handleToggleMaster}
                      onSetRole={handleSetRole}
                      dark
                    />
                  );
                })()}
              </div>
              <div className="mt-4 flex justify-end">
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => setGestionJoueursOuverte(false)}
                >
                  {t('host.gestionJoueursFermer')}
                </Button>
              </div>
            </Modal>
            {/* feat/ecran-joueurs — bouton direct « Écran TV » retiré (voir plus
                haut) : un seul bouton « Écran Joueurs » via TvCastButton. */}
            {/* feat/audio-auto-routing — capsule son→TV retirée : routing
                automatique (écran TV externe prêt → TV, sinon console). */}
            {!session.has_animator &&
              (effectivePhase === 'roundPlaying' ||
                effectivePhase === 'roundSelection' ||
                effectivePhase === 'intermission') && (
                <MasterBadge
                  master={currentMaster}
                  participants={session.participants}
                  onToggleMaster={handleToggleMaster}
                />
              )}
            {/* feat/boutons-propres — Thomas : « pas un petit bouton de merde
                tout en haut ». En mode B, terminer la partie se fait par le
                vrai bouton de l'écran de sélection ou de la barre de commandes,
                jamais par cette pastille d'en-tête. */}
            {session.has_animator &&
              (effectivePhase === 'roundPlaying' ||
                effectivePhase === 'roundSelection' ||
                effectivePhase === 'intermission') && (
                <Button
                  variant="danger"
                  size="sm"
                  onClick={() => void handleEndSession()}
                  disabled={busy}
                >
                  {t('host.endBlindTest')}
                </Button>
              )}
          </div>
        </header>

        <div className="max-w-7xl mx-auto">
          <HostContentBoundary
            fallback={
              <Card tone="cream" size="lg" className="text-center max-w-2xl mx-auto">
                <p className="font-mono text-xs uppercase tracking-[0.2em] text-raspberry mb-2">
                  <Icone nom="alerte" />
                </p>
                <TitleHandwritten as="h2" className="mb-3">
                  <Underline>{t('host.contentCrashTitle')}</Underline>
                </TitleHandwritten>
                <p className="font-editorial italic text-ink-2 mb-4">
                  {t('host.contentCrashHint')}
                </p>
                <div className="flex gap-3 justify-center flex-wrap">
                  <Button variant="primary" size="lg" onClick={() => window.location.reload()}>
                    {t('host.contentCrashReload')}
                  </Button>
                  <Button variant="ghost" size="lg" onClick={() => void handleBackToDashboard()}>
                    {t('host.backDashboard')}
                  </Button>
                </div>
              </Card>
            }
          >
            {effectivePhase === 'waiting' && (
              <>
                {/* feat/tv-carousel-polish — chip propositions live + click-launch. */}
                <ProposalsChip
                  proposals={proposals}
                  onPick={(id) => void handleProposalLaunch(id)}
                />
                <WaitingPhase
                  shortCode={session.short_code}
                  playUrl={playUrl}
                  participants={session.participants}
                  teams={teams}
                  mode={session.mode}
                  busy={busy}
                  hasPendingRound={!!pendingRound}
                  hasAnimator={session.has_animator}
                  currentMasterId={currentMaster?.id ?? null}
                  onStart={handleStartSession}
                  // fix/echec-silencieux-sur-les-joueurs — L'ÉCHEC SE VOIT.
                  // Sans capture, un déplacement d'équipe qui échouait laissait
                  // le menu revenir tout seul à sa valeur d'origine, sans un
                  // mot : l'animateur recommençait en croyant à un bug de
                  // l'iPad.
                  onMove={async (pid, tid) => {
                    try {
                      await moveParticipantTeam(session.id, pid, tid);
                    } catch (err: unknown) {
                      console.error('[Équipe] déplacement en échec :', err);
                      pushToast(setToasts, "Déplacement d'équipe non pris en compte", 'raspberry');
                    }
                  }}
                  onKick={async (pid) => {
                    if (!window.confirm(t('host.kickConfirm'))) return;
                    try {
                      await kickParticipant(session.id, pid);
                    } catch (err: unknown) {
                      console.error('[Exclusion] échec :', err);
                      pushToast(setToasts, 'Exclusion non prise en compte', 'raspberry');
                    }
                  }}
                  onToggleMaster={handleToggleMaster}
                  onSetRole={handleSetRole}
                  gestion={gestionEquipes}
                />
              </>
            )}

            {effectivePhase === 'roundSelection' && (
              <RoundSelectionScreen
                isFirstRound={session.rounds.length === 0}
                onPickPlaylist={handlePickPlaylist}
                onPickOfficial={handlePickOfficial}
                spotifyLibraryAvailable={spotifyAllowlisted && !!hostProviders?.spotify.connected}
                appleLibraryAvailable={!!hostProviders?.apple?.connected}
                // feat/quiz-comme-le-blind-test — plus d'onglet Quiz dans une
                // partie de blind test : il créait une AUTRE partie et
                // terminait celle-ci (joueurs perdus). Le quiz s'ouvre depuis
                // le tableau de bord, puis on y choisit ses thèmes.
                canUseQuizz={false}
                onCreateExpress={() => setExpressModalOpen(true)}
                onEndSession={handleEndSession}
                loading={busy}
                joinCode={session.short_code}
                sessionId={session.id}
              />
            )}

            {/* fix/eliminate-blank-pages-state-recovery — fallback si phase
                est roundPlaying mais playingRound est null (race condition
                socket round:started attendu mais session.rounds pas encore
                à jour côté local). Au lieu de blank, on affiche un état de
                chargement avec bouton manuel "Recharger" si ça persiste. */}
            {effectivePhase === 'roundPlaying' && !playingRound && (
              <Card tone="cream" size="lg" className="text-center max-w-2xl mx-auto">
                <p className="font-mono text-xs uppercase tracking-[0.2em] text-spritz-deep mb-2">
                  {libelleManches}
                </p>
                <TitleHandwritten as="h2" className="mb-3">
                  <Underline>{t('host.syncing')}</Underline>
                </TitleHandwritten>
                <p className="font-editorial italic text-ink-2 mb-4">{t('host.syncingHint')}</p>
                <Button variant="ghost" size="sm" onClick={() => window.location.reload()}>
                  {t('host.contentCrashReload')}
                </Button>
              </Card>
            )}

            {effectivePhase === 'roundPlaying' && playingRound && (
              <RoundPlayingScreen
                sessionId={session.id}
                round={playingRound}
                cumulative={cumulative}
                participants={session.participants}
                currentTrack={currentTrack}
                recentBuzzes={recentBuzzes}
                onNextTrack={handleNextTrack}
                onEndRound={handleEndCurrentRound}
                busy={busy}
                isPaused={session.is_paused}
                positionMs={audioPositionMs}
                durationMs={audioDurationMs}
                spotifyStatus={spotify.status}
                spotifyError={spotify.error}
                spotifyErrorCode={spotify.errorCode}
                onForceAudio={() => {
                  // fix/pwa-safari-audio-unlock — débloque l'audio en mode
                  // FULLY SYNC dans le gesture (resume AudioContext + silent
                  // buffer). Doit être la 1ʳᵉ instruction avant tout async.
                  unlockAudioSync('force-audio-button');
                  // fix/forcer-le-son-sans-effet — APPLE MUSIC ÉTAIT OUBLIÉ.
                  // Tout ce qui n'était pas YouTube partait sur Spotify : sur
                  // une manche Apple Music, le bouton ne faisait rien d'utile.
                  if (currentTrack?.provider === 'youtube') {
                    youtube.unblockAudio();
                  } else if (currentTrack?.provider === 'apple_music') {
                    void apple.unblockAudio();
                  } else {
                    void spotify.transferToTutti();
                  }
                }}
                onPauseAudio={() => void handlePauseAudio()}
                onResumeAudio={() => void handleResumeAudio()}
                onRestartTrack={() => void handleRestartTrack()}
                onRevealAnswer={() => void handleGiveAnswer()}
                lyricsAvailable={canShowLyrics}
                lyricsOn={lyricsOn}
                onToggleLyrics={toggleLyrics}
                onRejectLyrics={rejectLyrics}
                onSeek={(ms) => {
                  // fix/barre-de-lecture-inerte — APPLE MUSIC ÉTAIT OUBLIÉ.
                  // Tout ce qui n'était pas YouTube partait sur Spotify : sur
                  // une manche Apple Music, cliquer dans la barre ne déplaçait
                  // rien alors que la fonction existe.
                  if (currentTrack?.provider === 'youtube') youtube.seek(ms);
                  else if (currentTrack?.provider === 'apple_music') void apple.seek(ms);
                  else void spotify.seek(ms);
                }}
              />
            )}

            {/* feat/tv-join-qr-codes (D) — petit QR en coin pendant la partie ;
                clic → overlay QR géant sur la TV (re-clic → off). */}
            {effectivePhase === 'roundPlaying' && playingRound && (
              <>
                <JoinQrCorner joinCode={session.short_code} onClick={toggleQrBig} active={qrBig} />
                {/* feat/synced-lyrics — bouton PAROLES (affichage manuel).
                  Rendu UNIQUEMENT si des paroles vérifiées existent pour ce
                  morceau ET qu'il est révélé. Sinon : pas de bouton du tout. */}
                {/* fix/boutons-paroles-comme-les-autres — les boutons Paroles sont
                    désormais dans la barre de commandes (PlayerControls). */}
              </>
            )}

            {effectivePhase === 'intermission' &&
              (() => {
                // Bug v2 (fix/end-round-blank-page-v2) — log + fallback :
                // si lastEndedRound est falsy alors que phase===intermission
                // (race condition theorique), afficher un placeholder au
                // lieu de blank. Garantit que le user voit TOUJOURS un
                // contenu en intermission, jamais une page vide.
                console.info(
                  `[HostPage] Render intermission branch lastEndedRound=${
                    lastEndedRound ? `${lastEndedRound.id}/${lastEndedRound.position}` : 'NULL'
                  } cumulative.count=${cumulative.length}`,
                );
                if (lastEndedRound) {
                  return (
                    <RoundIntermissionScreen
                      sessionId={session.id}
                      round={lastEndedRound}
                      cumulative={cumulative}
                      onNextRound={() => setForcedSelection(true)}
                      onEndSession={handleEndSession}
                      loading={busy}
                    />
                  );
                }
                return (
                  <Card tone="cream" size="lg" className="text-center max-w-2xl mx-auto">
                    <p className="font-mono text-xs uppercase tracking-[0.2em] text-spritz-deep mb-2">
                      {libelleManches}
                    </p>
                    <TitleHandwritten as="h2" className="mb-4">
                      <Underline>{t('host.titleIntermission')}</Underline>
                    </TitleHandwritten>
                    <p className="font-editorial italic text-ink-2 mb-4">{t('host.noScoresYet')}</p>
                    <div className="flex gap-3 justify-center flex-wrap">
                      <Button
                        variant="primary"
                        size="lg"
                        onClick={() => setForcedSelection(true)}
                        disabled={busy}
                      >
                        {t('host.nextRound')} →
                      </Button>
                      <Button
                        variant="ghost"
                        size="lg"
                        onClick={() => void handleEndSession()}
                        disabled={busy}
                      >
                        {t('host.endBlindTest')}
                      </Button>
                    </div>
                  </Card>
                );
              })()}

            {effectivePhase === 'ended' && (
              <EndedScreen cumulative={cumulative} sessionId={session.id} />
            )}

            {/* fix/eliminate-blank-pages-state-recovery — défense ultime :
                si effectivePhase ne matche aucun case ci-dessus (valeur
                inconnue / état transitoire), on rend un placeholder loading
                au lieu de laisser le `<HostContentBoundary>` vide.
                Garantit qu'il y a TOUJOURS un contenu visible. */}
            {effectivePhase !== 'waiting' &&
              effectivePhase !== 'roundSelection' &&
              effectivePhase !== 'roundPlaying' &&
              effectivePhase !== 'intermission' &&
              effectivePhase !== 'ended' && (
                <Card tone="cream" size="lg" className="text-center max-w-2xl mx-auto">
                  <p className="font-mono text-xs uppercase tracking-[0.2em] text-ink-soft mb-2">
                    {String(effectivePhase)}
                  </p>
                  <TitleHandwritten as="h2" className="mb-3">
                    <Underline>{t('host.syncing')}</Underline>
                  </TitleHandwritten>
                  <p className="font-editorial italic text-ink-2 mb-4">{t('host.syncingHint')}</p>
                  <Button variant="ghost" size="sm" onClick={() => window.location.reload()}>
                    {t('host.contentCrashReload')}
                  </Button>
                </Card>
              )}
          </HostContentBoundary>
        </div>
      </main>

      <ExpressPlaylistModal
        open={expressModalOpen}
        onClose={() => setExpressModalOpen(false)}
        nextRoundPosition={session.rounds.length + 1}
        language={(session.language as 'fr' | 'en') ?? 'fr'}
        onLaunch={(info) => {
          setExpressModalOpen(false);
          handlePickExpress(info);
        }}
      />

      {/* Bibliothèque officielle Tutti — flow validation + lancement */}
      <NoProviderModal
        open={noProviderOpen}
        onClose={() => setNoProviderOpen(false)}
        onConnectSpotify={() => void handleConnectSpotify()}
        onConnectYoutube={() => void handleConnectYoutube()}
      />
      <PreviewModal
        open={!!previewPlaylist}
        playlist={previewPlaylist}
        report={previewReport}
        provider={pickedProviderRef.current}
        busy={busy}
        onCancel={() => {
          setPreviewPlaylist(null);
          setPreviewReport(null);
        }}
        onConfirm={() => void handleConfirmLaunchOfficial()}
      />

      <div className="fixed bottom-4 right-4 z-40 space-y-2 max-w-xs">
        {toasts.map((toast) => (
          <div
            key={toast.id}
            className={`px-4 py-2 border-2 border-hairline rounded-xl bg-cream-3 text-ink animate-pop-in font-medium text-sm ${
              toast.tone === 'spritz'
                ? 'border-l-8 border-l-spritz'
                : toast.tone === 'basil'
                  ? 'border-l-8 border-l-basil'
                  : 'border-l-8 border-l-raspberry'
            }`}
          >
            {toast.text}
          </div>
        ))}
      </div>

      <MultiColorBar height="md" />

      {/* fix/youtube-removechild-notfound — le container DOM YouTube est créé
          et possédé par useYouTubePlayer sous <body>, en dehors de l'arbre
          React. React ne le monte ni ne le démonte jamais : fini le
          NotFoundError (removeChild sur un nœud déjà remplacé par l'<iframe>
          YT) au passage roundSelection→pregame→roundPlaying→intermission.
          Le nœud persiste tant que le player est `enabled` → l'iframe survit
          aux manches (persistance audio iPad PWA #80). */}

      {/* Debug Spotify (visible uniquement en mode Spotify + SDK actif) */}
      {spotify.status !== 'idle' && audioProvider === 'spotify' && (
        <div className="fixed bottom-2 left-2 z-50 max-w-[280px] px-2 py-1 bg-black/90 text-white font-mono text-[10px] rounded border border-white/30 leading-tight">
          <div>
            Spotify: <strong>{spotify.status}</strong>
            {spotify.isPlaying ? ' lecture' : ' pause'}
          </div>
          <div className="opacity-70 truncate">
            device: {spotify.deviceId ? spotify.deviceId.substring(0, 16) + '…' : 'none'}
          </div>
          {spotify.lastEvent && (
            <div className="opacity-70 truncate">last: {spotify.lastEvent}</div>
          )}
          {spotify.error && <div className="text-raspberry truncate">{spotify.error}</div>}
        </div>
      )}
    </div>
  );
}

// ── Sous-écrans ─────────────────────────────────────────────────────────────

/**
 * fix/personne-na-la-manette — QUAND PERSONNE NE PILOTE, CA SE VOIT.
 *
 * Soiree du 18/09, partie KOMP-YMWH : douze joueurs connectes, deux heures de
 * salon ouvert, et aucun participant promu animateur. Le telephone cense
 * piloter etait un joueur ordinaire : chacune de ses commandes revenait en
 * 403, sans rien afficher. La console, elle, affichait « pas d animateur »
 * dans un petit bouton gris que personne ne regarde. La partie a ete refaite
 * de zero.
 *
 * Le badge passe desormais en alerte tant que la manette n est donnee a
 * personne — et seulement dans ce cas.
 */
function MasterBadge({
  master,
  participants,
  onToggleMaster,
}: {
  master: Participant | null;
  participants: Participant[];
  onToggleMaster: (id: string) => Promise<void>;
}): JSX.Element {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const personneNePilote = !master;
  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className={[
          'flex items-center gap-2 text-xs font-mono px-3 py-1.5 border-2 rounded',
          personneNePilote
            ? 'border-raspberry bg-raspberry/15 text-raspberry font-bold animate-pulse hover:bg-raspberry/25'
            : 'border-hairline bg-cream-2 hover:bg-cream',
        ].join(' ')}
      >
        <span aria-hidden>
          <Icone nom="couronne" />
        </span>
        <span>
          {master ? (
            <>
              {t('host.masterIs')} <strong>{master.pseudo}</strong>
            </>
          ) : (
            t('host.masterNone')
          )}
        </span>
        <span aria-hidden className="text-ink-soft">
          ▾
        </span>
      </button>
      {open && (
        // fix/manette-lisible — fond blanc + texte « ink » : illisible sur la
        // console du quiz (thème nuit, ink = blanc). Jetons de thème.
        <div className="absolute right-0 top-full mt-2 z-30 w-64 max-h-72 overflow-auto bg-panel text-ink border-2 border-hairline rounded shadow-pop p-2">
          <p className="text-[10px] font-mono uppercase tracking-wider text-ink-soft px-2 py-1">
            {t('host.masterChange')}
          </p>
          <ul className="space-y-1">
            {participants.length === 0 && (
              <li className="px-2 py-2 font-editorial italic text-xs text-ink-soft">
                {t('host.waitingForPlayers')}
              </li>
            )}
            {participants.map((p) => {
              const isCurrent = p.id === master?.id;
              return (
                <li key={p.id}>
                  <button
                    type="button"
                    onClick={() => {
                      void onToggleMaster(p.id);
                      setOpen(false);
                    }}
                    className={[
                      'w-full text-left px-2 py-1.5 rounded text-sm flex items-center gap-2',
                      isCurrent ? 'bg-basil/15 text-ink' : 'hover:bg-cream-2',
                    ].join(' ')}
                  >
                    {isCurrent && (
                      <span aria-hidden>
                        <Icone nom="couronne" />
                      </span>
                    )}
                    <span className="truncate flex-1">{p.pseudo}</span>
                    {isCurrent && (
                      <span className="text-[10px] font-mono text-basil-deep">
                        {t('host.masterRevoke')}
                      </span>
                    )}
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}

function WaitingPhase({
  shortCode,
  playUrl,
  participants,
  teams,
  mode,
  busy,
  hasPendingRound,
  hasAnimator,
  currentMasterId,
  onStart,
  onMove,
  onKick,
  onToggleMaster,
  onSetRole,
  gestion,
}: {
  shortCode: string;
  playUrl: string;
  participants: Participant[];
  teams: Team[];
  mode: 'SOLO' | 'TEAMS';
  busy: boolean;
  hasPendingRound: boolean;
  hasAnimator: boolean;
  currentMasterId: string | null;
  onStart: () => Promise<void>;
  onMove: (participantId: string, teamId: string | null) => Promise<void>;
  onKick: (participantId: string) => Promise<void>;
  onToggleMaster: (participantId: string) => Promise<void>;
  onSetRole: (participantId: string, role: ParticipantRole) => Promise<void>;
  /** feat/equipes-en-cours-de-partie — points par joueur, ajout, transfert. */
  gestion?: GestionEquipes;
}): JSX.Element {
  const { t } = useTranslation();
  // F2 (feat/playlist-search-and-host-improvements) — autoriser démarrage
  // avec 0 joueur (mode démo / test / animateur seul). Mode B exige
  // toujours un master désigné — sans master, l'animateur n'a personne
  // pour piloter le round.
  const needsMaster = !hasAnimator && !currentMasterId;
  const noPlayers = participants.length === 0;
  const canStart = !busy && !needsMaster;
  const CORAL = '#FF3366';
  return (
    // feat/console-dark — stage sombre premium (cohérent écran TV + console jeu).
    <div className="relative">
      <div className="grid gap-8 lg:grid-cols-1 xl:grid-cols-[auto_1fr]">
        <div className="rounded-[24px] border border-white/[0.07] bg-[#181628]/80 p-8 text-center backdrop-blur-xl">
          <p className="mb-4 font-mono text-xs uppercase tracking-[0.25em] text-white/50">
            {t('host.scanToJoin')}
          </p>
          <div className="mx-auto mb-4 inline-block rounded-2xl bg-white p-3">
            <QRCode value={playUrl} size={260} />
          </div>
          <p className="mb-1 font-mono text-3xl font-bold tracking-[0.2em] text-white">
            {shortCode}
          </p>
          <p className="font-editorial text-sm italic text-white/40">{playUrl}</p>
        </div>

        <div className="space-y-4">
          <div
            className="rounded-2xl border p-4"
            style={{ backgroundColor: '#FF336614', borderColor: '#FF336655' }}
          >
            <p className="mb-1 font-mono text-xs uppercase tracking-wider" style={{ color: CORAL }}>
              {t('host.tvHintTitle')}
            </p>
            <p className="font-editorial text-sm italic text-white/60">{t('host.tvHintBody')}</p>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="font-display text-2xl text-white">
              {t('host.participants')}{' '}
              <span className="text-white/40">({participants.length})</span>
            </p>
            <Button
              onClick={() => {
                if (noPlayers && !window.confirm(t('host.startWithZeroPlayersConfirm'))) {
                  return;
                }
                void onStart();
              }}
              disabled={!canStart}
              size="lg"
            >
              {busy
                ? t('host.starting')
                : hasPendingRound
                  ? t('host.startBlindTestWithFirstRound')
                  : t('host.startBlindTest')}
            </Button>
          </div>

          {!hasAnimator && (
            <div
              className="rounded-2xl border p-4"
              style={{
                backgroundColor: currentMasterId ? '#4ade8014' : '#ffffff08',
                borderColor: currentMasterId ? '#4ade8055' : '#ffffff14',
              }}
            >
              <p className="mb-1 font-mono text-xs uppercase tracking-wider text-white/50">
                {t('host.masterSectionLabel')}
              </p>
              <p className="font-editorial text-sm italic text-white/60">
                {currentMasterId
                  ? t('host.masterPickedHint', {
                      pseudo: participants.find((p) => p.id === currentMasterId)?.pseudo ?? '',
                    })
                  : t('host.masterPickHint')}
              </p>
            </div>
          )}

          {mode === 'TEAMS' ? (
            <TeamsView
              teams={teams}
              participants={participants}
              showMasterToggle={true}
              onMove={onMove}
              onKick={onKick}
              onToggleMaster={onToggleMaster}
              onSetRole={onSetRole}
              gestion={gestion}
              dark
            />
          ) : (
            <ParticipantsList
              participants={participants}
              showMasterToggle={true}
              onKick={onKick}
              onToggleMaster={onToggleMaster}
              onSetRole={onSetRole}
              dark
            />
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * F2 (host-tv-perfect-sync) — horloge serveur pause-aware côté host. Compte le
 * temps écoulé depuis `startedAtIso` (reset 0 au changement), +delta par tick si
 * !isPaused, FIGE si isPaused. Sert de fallback à la position du lecteur local
 * quand le son est sur la TV (lecteur host muet → position figée). MÊME logique
 * que la TV (MainScreenView.useTimeElapsed) → les 2 timers restent synchrones.
 * Lecture seule — NE touche PAS started_at_ms (ancre buzz/scoring).
 */
function useServerElapsedMs(startedAtIso: string | null, isPaused: boolean): number {
  // Amorce depuis l'horloge serveur (now - started_at), PAS depuis 0 — cf.
  // MainScreenView.useTimeElapsed : sinon la barre repart à 0 à chaque (re)montage.
  const seed = (): number => {
    if (!startedAtIso) return 0;
    const ms = Date.now() - new Date(startedAtIso).getTime();
    return Number.isFinite(ms) && ms > 0 ? ms : 0;
  };
  const [elapsed, setElapsed] = useState(seed);
  const lastTickRef = useRef<number>(Date.now());
  useEffect(() => {
    setElapsed(seed());
    lastTickRef.current = Date.now();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [startedAtIso]);
  useEffect(() => {
    if (!startedAtIso) return;
    const tick = (): void => {
      const now = Date.now();
      const delta = now - lastTickRef.current;
      lastTickRef.current = now;
      if (!isPaused) setElapsed((e) => e + delta);
    };
    lastTickRef.current = Date.now();
    const id = window.setInterval(tick, 250);
    return () => window.clearInterval(id);
  }, [isPaused, startedAtIso]);
  return elapsed;
}

function RoundPlayingScreen({
  sessionId,
  round,
  cumulative,
  participants,
  currentTrack,
  recentBuzzes,
  onNextTrack,
  onEndRound,
  busy,
  isPaused,
  positionMs,
  durationMs,
  spotifyStatus,
  spotifyError,
  spotifyErrorCode,
  onForceAudio,
  onPauseAudio,
  onResumeAudio,
  onRestartTrack,
  onRevealAnswer,
  onSeek,
  lyricsAvailable,
  lyricsOn,
  onToggleLyrics,
  onRejectLyrics,
}: {
  sessionId: string;
  round: SessionRoundWithPlaylist;
  cumulative: CumulativeScore[];
  participants: Participant[];
  currentTrack: CurrentTrackState | null;
  recentBuzzes: BuzzResult[];
  onNextTrack: () => Promise<void>;
  onEndRound: () => Promise<void>;
  busy: boolean;
  isPaused: boolean;
  /** F2 — undefined quand le son est sur la TV → fallback horloge serveur. */
  positionMs?: number;
  durationMs?: number;
  spotifyStatus: import('../lib/useSpotifyPlayer.js').SpotifyPlayerStatus;
  spotifyError: string | null;
  spotifyErrorCode: string | null;
  onForceAudio: () => void;
  onPauseAudio: () => void;
  onResumeAudio: () => void;
  onRestartTrack: () => void;
  onRevealAnswer: () => void;
  onSeek: (ms: number) => void;
  lyricsAvailable?: boolean;
  lyricsOn?: boolean;
  onToggleLyrics?: () => void;
  onRejectLyrics?: () => void;
}): JSX.Element {
  const { t } = useTranslation();
  // F2 — position/durée effectives : lecteur local si fourni (sink=host), sinon
  // horloge serveur (sink=tv → lecteur host muet). Le timer tourne pareil et la
  // pause (isPaused serveur) fige les deux côtés.
  const serverElapsedMs = useServerElapsedMs(currentTrack?.started_at ?? null, isPaused);
  const effPositionMs = positionMs ?? serverElapsedMs;
  const effDurationMs = durationMs ?? currentTrack?.duration_ms ?? 0;
  const top5 = cumulative.slice(0, 5);
  const totalTracks = round.playlist.tracks_count ?? 0;
  const trackPosition = currentTrack ? currentTrack.track_index + 1 : round.current_track_index + 1;

  const showSpotifyStatus =
    currentTrack?.provider === 'spotify' || (currentTrack === null && spotifyStatus !== 'idle');
  const isDemoProvider = currentTrack?.provider === 'demo';

  const CORAL = '#FF3366';
  const chip = 'rounded-full px-3 py-1 font-mono text-[11px] font-bold uppercase tracking-[0.2em]';
  const darkPanel =
    'rounded-[20px] border border-white/[0.07] bg-[#181628]/80 p-5 backdrop-blur-xl';
  return (
    // feat/console-dark — stage sombre premium (cohérent écran TV). Bleed sur le
    // padding du <main> via marges négatives pour couvrir toute la zone de jeu.
    <div className="relative">
      <div className="grid gap-6 lg:grid-cols-[2fr_1fr]">
        {/* ── Colonne gauche : track en cours ──────────────────────────── */}
        <div className="rounded-[24px] border border-white/[0.07] bg-[#181628]/80 p-6 text-center backdrop-blur-xl lg:p-8">
          <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
            <span className={`${chip} text-[#0E0D17]`} style={{ backgroundColor: CORAL }}>
              {t('host.currentRound', { n: round.position })}
            </span>
            {totalTracks > 0 && (
              <span className={`${chip} border border-white/15 text-white/80`}>
                {t('host.trackPosition', { current: trackPosition, total: totalTracks })}
              </span>
            )}
          </div>
          <h2 className="mb-4 font-display text-4xl leading-tight text-white">
            {round.playlist.name}
          </h2>

          {showSpotifyStatus && (
            <SpotifyStatusBanner
              status={spotifyStatus}
              error={spotifyError}
              errorCode={spotifyErrorCode}
            />
          )}
          {/* feat/console-simple — « Forcer audio sur cet appareil » RETIRÉ :
              il appelait exactement la même fonction que « Relancer le son »
              de la barre de commandes (onAudioKick={onForceAudio}). Deux
              boutons, une action — Thomas l'avait vu. Un seul reste. */}
          {isDemoProvider && (
            <p className="my-3 font-mono text-xs text-white/45">{t('host.demoProviderHint')}</p>
          )}

          {!currentTrack ? (
            <p className="my-8 font-editorial italic text-white/55">{t('host.noTrackYet')}</p>
          ) : (
            <AnimatorTrackInfo
              track={currentTrack}
              positionMs={effPositionMs}
              durationMs={effDurationMs}
              onSeek={onSeek}
              dark
            />
          )}

          <PlayerControls
            currentTrack={currentTrack}
            isPaused={isPaused}
            busy={busy}
            totalTracks={totalTracks}
            onNextTrack={() => void onNextTrack()}
            onEndRound={() => void onEndRound()}
            onPauseAudio={onPauseAudio}
            onResumeAudio={onResumeAudio}
            onRestartTrack={onRestartTrack}
            onRevealAnswer={onRevealAnswer}
            onAudioKick={onForceAudio}
            lyricsAvailable={lyricsAvailable}
            lyricsOn={lyricsOn}
            onToggleLyrics={onToggleLyrics}
            onRejectLyrics={onRejectLyrics}
            dark
          />
        </div>

        {/* ── Colonne droite : programme + joueurs + classement + buzz ── */}
        <div className="space-y-4">
          <RoundProgramPanel
            sessionId={sessionId}
            roundId={round.id}
            refetchKey={`${currentTrack?.track_index ?? -1}-${currentTrack?.started_at ?? ''}`}
            dark
          />
          <PlayersPanel
            sessionId={sessionId}
            participants={participants}
            cumulative={cumulative}
            dark
          />

          <div className={darkPanel}>
            <p className="mb-3 font-mono text-xs uppercase tracking-wider text-white/50">
              {t('host.cumulativeScores')}
            </p>
            {top5.length === 0 ? (
              <p className="font-editorial text-sm italic text-white/45">{t('host.noScoresYet')}</p>
            ) : (
              <ol className="space-y-2">
                {top5.map((entry, idx) => (
                  <li
                    key={entry.id}
                    className="flex items-center gap-3 rounded-xl border border-white/10 bg-white/[0.05] px-3 py-2"
                  >
                    <span
                      className="w-6 text-center font-display text-xl"
                      style={{ color: idx === 0 ? CORAL : '#ffffff' }}
                    >
                      {idx + 1}
                    </span>
                    {entry.color && (
                      <span
                        aria-hidden
                        className="h-3 w-3 shrink-0 rounded-full ring-1 ring-white/30"
                        style={{ backgroundColor: entry.color }}
                      />
                    )}
                    <span className="flex-1 truncate text-sm font-medium text-white">
                      {entry.label}
                    </span>
                    <span className="font-mono text-sm font-bold tabular-nums text-white">
                      {entry.total_points}
                    </span>
                  </li>
                ))}
              </ol>
            )}
          </div>

          <div className={darkPanel}>
            <p className="mb-3 font-mono text-xs uppercase tracking-wider text-white/50">
              {t('host.buzzFeed')}
            </p>
            {recentBuzzes.length === 0 ? (
              <p className="font-editorial text-sm italic text-white/45">
                {t('host.buzzFeedEmpty')}
              </p>
            ) : (
              <ul className="space-y-2">
                {recentBuzzes.map((buzz, idx) => (
                  <li
                    key={`${buzz.round_id}-${buzz.track_index}-${idx}`}
                    className="flex items-center gap-2 text-xs"
                  >
                    <span className="truncate font-medium text-white">
                      {buzz.participant_pseudo}
                    </span>
                    <span className="flex-1 truncate text-white/50">
                      {buzz.matched_artist
                        ? buzz.matched_title
                          ? `${buzz.reveal.artist} — ${buzz.reveal.title}`
                          : buzz.reveal.artist
                        : t('host.notFound')}
                    </span>
                    <span
                      className="rounded-full px-2 py-0.5 font-mono text-[11px] font-bold"
                      style={{
                        backgroundColor: buzz.total_points > 0 ? '#4ade8033' : '#ffffff12',
                        color: buzz.total_points > 0 ? '#00e5a3' : '#ffffff99',
                      }}
                    >
                      {buzz.total_points > 0 ? `+${buzz.total_points}` : '0'}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

// ── Sous-vues du track en cours ──────────────────────────────────────────

/**
 * Correction 2 — Panel d'info animateur avec pochette + titre + artiste +
 * barre de progression. Visible UNIQUEMENT côté animateur (jamais côté
 * joueurs ou écran TV). Permet à l'animateur de savoir ce qui joue.
 */
function AnimatorTrackInfo({
  track,
  positionMs,
  durationMs,
  onSeek,
  dark = false,
}: {
  track: CurrentTrackState;
  positionMs: number;
  durationMs: number;
  onSeek: (ms: number) => void;
  dark?: boolean;
}): JSX.Element {
  const total = durationMs || track.duration_ms || 0;
  return (
    <div className="py-4">
      {/* Pochette + titre + artiste — affichage privé animateur */}
      <div className="flex items-center justify-center gap-4 mb-4">
        {track.cover_url ? (
          <img
            src={track.cover_url}
            alt=""
            className={`w-24 h-24 rounded object-cover ${dark ? 'ring-1 ring-white/15 shadow-[0_10px_30px_rgba(0,0,0,0.5)]' : 'border-2 border-hairline shadow-pop-sm'}`}
          />
        ) : (
          <div
            className={`w-24 h-24 rounded flex items-center justify-center font-display text-3xl ${dark ? 'bg-white/[0.06] ring-1 ring-white/10 text-white/60' : 'border-2 border-hairline bg-cream-2 text-ink-soft'}`}
          >
            ♪
          </div>
        )}
        <div className="text-left min-w-0 flex-1">
          <p className={`font-display text-2xl break-words ${dark ? 'text-white' : 'text-ink'}`}>
            {track.title}
          </p>
          {/* feat/oeuvre-affichee — œuvre / chanson / interprète */}
          {track.song_title && (
            <p
              className={`font-display text-lg break-words ${dark ? 'text-white/85' : 'text-ink/85'}`}
            >
              {track.song_title}
            </p>
          )}
          <p
            className={`font-editorial italic break-words ${dark ? 'text-white/55' : 'text-ink-2'}`}
          >
            {track.artist}
          </p>
          {track.year && (
            <p className={`font-mono text-xs ${dark ? 'text-white/40' : 'text-ink-soft'}`}>
              {track.year}
            </p>
          )}
        </div>
      </div>
      {/* Barre de temps SEEKABLE (host-only) — extraite dans <SeekBar>. */}
      <SeekBar positionMs={positionMs} durationMs={total} onSeek={onSeek} dark={dark} />
    </div>
  );
}

// Bug 5 — ListeningView, BuzzedView et CooldownView supprimés.
// Le morceau en cours + sa pochette + son titre sont déjà dans le panneau
// "Programme de la manche" (RoundProgramPanel) à droite. Le carré central
// "EN COURS ♪?????" était un duplicate inutile. Remplacé par
// CompactProgressBar (juste la barre de progression + temps restant).

function SpotifyStatusBanner({
  status,
  error,
  errorCode,
}: {
  status: import('../lib/useSpotifyPlayer.js').SpotifyPlayerStatus;
  error: string | null;
  errorCode: string | null;
}): JSX.Element | null {
  const { t } = useTranslation();
  if (status === 'idle' || status === 'ready') return null;
  if (status === 'loading_sdk' || status === 'loading_token' || status === 'connecting') {
    return (
      <p className="font-mono text-xs text-ink-soft my-3 animate-pulse">
        {t('host.spotifyLoading')}
      </p>
    );
  }
  // Erreur
  const msg =
    errorCode === 'NOT_CONNECTED'
      ? t('host.spotifyNotConnected')
      : errorCode === 'PREMIUM_REQUIRED'
        ? t('host.spotifyPremiumRequired')
        : (error ?? t('host.spotifyError'));
  return (
    <div className="my-3 px-3 py-2 border-2 border-raspberry rounded bg-cream-2 text-xs text-raspberry">
      <span className="font-medium">{t('host.spotifyErrorEyebrow')} :</span> {msg}
    </div>
  );
}

// CooldownView supprimé (Bug 5) — voir commentaire au-dessus de SpotifyStatusBanner.

function EndedScreen({
  cumulative,
  sessionId,
}: {
  cumulative: CumulativeScore[];
  sessionId: string;
}): JSX.Element {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [first, second, third, ...rest] = cumulative;

  return (
    <div className="max-w-3xl mx-auto text-center">
      <p className="font-mono text-xs uppercase tracking-[0.2em] text-spritz-deep mb-2">
        {t('host.podiumEyebrow')}
      </p>
      <TitleHandwritten as="h2" className="mb-8">
        <Underline>{t('host.podiumTitle')}</Underline>
      </TitleHandwritten>

      {cumulative.length === 0 ? (
        <p className="font-editorial italic text-ink-soft mb-6">{t('host.noScoresYet')}</p>
      ) : (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 mb-6">
            {[second, first, third].filter(Boolean).map((entry) => {
              const rank = entry === first ? 1 : entry === second ? 2 : 3;
              const tone = (rank === 1 ? 'spritz' : rank === 2 ? 'basil' : 'plum') as
                | 'spritz'
                | 'basil'
                | 'plum';
              return (
                <Card
                  key={entry!.id}
                  tone={tone}
                  size="md"
                  className={
                    rank === 1
                      ? 'sm:order-2 sm:scale-110'
                      : rank === 2
                        ? 'sm:order-1'
                        : 'sm:order-3'
                  }
                >
                  <p className="font-display text-5xl mb-1">{rank}</p>
                  <p className="font-medium truncate">{entry!.label}</p>
                  <Badge tone="ink" className="mt-2">
                    {entry!.total_points}
                  </Badge>
                </Card>
              );
            })}
          </div>
          {rest.length > 0 && (
            <ul className="space-y-1 mb-6 text-sm font-mono text-ink-soft">
              {rest.map((entry, idx) => (
                <li key={entry.id}>
                  {idx + 4}. {entry.label} — {entry.total_points} pts
                </li>
              ))}
            </ul>
          )}
        </>
      )}

      <Button
        variant="secondary"
        onClick={() => {
          // feat/classement-final-persistant — fermer le podium partout (TV
          // comprise) avant de quitter.
          void hidePodium(sessionId)
            .catch(() => undefined)
            .finally(() => navigate('/admin/dashboard?notice=session-ended'));
        }}
      >
        ✕ Fermer le classement
      </Button>
    </div>
  );
}

function pushToast(
  set: React.Dispatch<React.SetStateAction<Toast[]>>,
  text: string,
  tone: Toast['tone'],
): void {
  const id = crypto.randomUUID();
  set((prev) => [...prev, { id, text, tone }]);
  window.setTimeout(() => {
    set((prev) => prev.filter((tt) => tt.id !== id));
  }, 4000);
}

/**
 * feat/tv-carousel-polish — Chip live qui agrège les propositions de
 * playlists des joueurs (socket event `proposal:received`). Affichée en
 * lobby host. Click sur une proposition → ouvre la preview / launch.
 */
interface ProposalsChipProps {
  proposals: Array<{
    official_playlist_id: string;
    playlist_name: string;
    participant_pseudo: string;
  }>;
  onPick: (officialPlaylistId: string) => void;
}

function ProposalsChip({ proposals, onPick }: ProposalsChipProps): JSX.Element | null {
  const [expanded, setExpanded] = useState(false);
  if (proposals.length === 0) return null;

  // Agrégation par playlist : count + liste participants
  const byPlaylist = new Map<
    string,
    { official_playlist_id: string; playlist_name: string; participants: string[] }
  >();
  for (const p of proposals) {
    const entry = byPlaylist.get(p.official_playlist_id) ?? {
      official_playlist_id: p.official_playlist_id,
      playlist_name: p.playlist_name,
      participants: [],
    };
    if (!entry.participants.includes(p.participant_pseudo)) {
      entry.participants.push(p.participant_pseudo);
    }
    byPlaylist.set(p.official_playlist_id, entry);
  }
  const aggregated = Array.from(byPlaylist.values()).sort(
    (a, b) => b.participants.length - a.participants.length,
  );
  const total = proposals.length;
  const top3 = aggregated
    .slice(0, 3)
    .map((a) => a.playlist_name)
    .join(', ');

  return (
    <div className="max-w-3xl mx-auto mb-4">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="w-full flex items-center gap-3 px-4 py-3 border-2 border-hairline rounded-lg bg-lemon text-ink shadow-pop-sm hover:translate-y-px transition text-left"
        aria-expanded={expanded}
      >
        <span aria-hidden className="text-xl">
          <Icone nom="ampoule" />
        </span>
        <span className="flex-1 min-w-0">
          <p className="font-display text-sm">
            {total} proposition{total > 1 ? 's' : ''} de playlist
            {aggregated.length > 1 ? `s (${aggregated.length} différentes)` : ''}
          </p>
          <p className="font-mono text-[11px] text-ink-soft truncate">{top3}</p>
        </span>
        <span aria-hidden className="font-mono text-xs">
          {expanded ? '▲' : '▼'}
        </span>
      </button>
      {expanded && (
        <ul className="mt-2 border-2 border-hairline rounded-lg bg-cream overflow-hidden divide-y divide-ink/15">
          {aggregated.map((row) => (
            <li key={row.official_playlist_id}>
              <button
                type="button"
                onClick={() => onPick(row.official_playlist_id)}
                className="w-full text-left px-4 py-3 hover:bg-spritz/20 active:translate-y-px transition flex items-center gap-3"
              >
                <span className="font-display font-semibold flex-1 truncate">
                  {row.playlist_name}
                </span>
                <span className="font-mono text-xs bg-spritz text-ink border border-hairline px-2 py-0.5 rounded">
                  {row.participants.length} <Icone nom="cible" />
                </span>
              </button>
              <p className="px-4 pb-2 font-mono text-[10px] text-ink-soft">
                {row.participants.join(', ')}
              </p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
