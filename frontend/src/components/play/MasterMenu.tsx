/**
 * MasterMenu — panneau de pilotage qui apparaît sur le tel du joueur
 * désigné master EN MODE B "Sans animateur" (désigné DEPUIS LA CONSOLE).
 *
 * Boutons phase-aware :
 *   - listening  : ▶ Réponse  /  ⏭ Morceau suivant  /  ⏸ Pause  /  🛑 Terminer
 *   - buzzed     : (rien — le buzzer répond)  /  ⏸ Pause  /  🛑 Terminer
 *   - cooldown   : ▶ Suivant  /  ⏸ Pause  /  🛑 Terminer
 *   - pas de round PLAYING : ▶ Manche suivante (picker)  /  🛑 Terminer
 *   - paused     : ▶ Reprendre / 🛑 Terminer
 *   - tout au long : ⚖ Ajuster les points
 *
 * feat/manette-console-master :
 *   - titre + artiste (dévoilés au reveal comme partout — masqués en phase 1).
 *   - timeline EXACTE (affichage seul) : la position vient de la console
 *     (broadcast track:progress). Le scrub tactile a été retiré
 *     (fix/master-timeline-readonly) — trop de risque de toucher la barre par
 *     erreur en soirée. L'avance/recul se fait par les boutons ±10 s. La
 *     télécommande n'émet AUCUN son.
 */

import { useEffect, useState, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { CurrentTrackState, Participant, ParticipantRole, Team } from '@tutti/shared';
import { Button } from '../ui/index.js';
import { RoleSelector } from '../host/RoleSelector.js';
import { TeamsView, type GestionEquipes } from '../host/ListesJoueurs.js';
import { Icone } from '../ui/Icone.js';

export interface MasterProgress {
  position_ms: number;
  duration_ms: number | null;
  is_paused: boolean;
  /** Date.now() à la réception (interpolation locale entre 2 broadcasts). */
  at: number;
}

export interface MasterMenuProps {
  isPaused: boolean;
  currentTrack: CurrentTrackState | null;
  hasActiveRound: boolean;
  /** feat/master-titres-restants — total de titres de la manche en cours. */
  tracksTotal?: number | null;
  /** feat/relancer-le-son-telecommande — relance le son sur la console. */
  onAudioKick?: () => void;
  busy: boolean;
  onReveal: () => Promise<void>;
  onSkipTrack: () => Promise<void>;
  onNextTrack: () => Promise<void>;
  onPause: () => Promise<void>;
  onResume: () => Promise<void>;
  onRestartTrack?: () => Promise<void>;
  /** ±10s. Seek serveur → la console applique (pas de son ici). */
  onSeekBack?: () => void;
  onSeekForward?: () => void;
  /** Scrub tactile → seek serveur absolu (ms). */
  onSeekTo?: (ms: number) => void;
  /** feat/master-volume — volume 0..1 → commande serveur, la console applique. */
  onSetVolume?: (v: number) => void;
  /**
   * feat/synced-lyrics — paroles disponibles ET morceau révélé ? Calculé par
   * l'appelant depuis currentTrack.lyrics_available + la phase. Si false, le
   * bouton n'est PAS rendu (règle : pas de paroles vérifiées → pas de bouton).
   */
  lyricsAvailable?: boolean;
  /** Overlay paroles actuellement affiché (source de vérité = serveur). */
  lyricsOn?: boolean;
  onToggleLyrics?: (on: boolean) => void;
  onRejectLyrics?: () => void;
  /** Position/durée diffusées par la console (track:progress). */
  progress?: MasterProgress | null;
  onEndRound?: () => Promise<void>;
  onEndSession: () => Promise<void>;
  onPickRound: () => void;
  onAdjustPoints: () => void;
  /** feat/animator-full-control — score rapide (−5/+5/+10 par joueur), comme la console. */
  players?: { id: string; pseudo: string; score: number; role?: ParticipantRole }[];
  onQuickAdjust?: (participantId: string, delta: number) => void;
  /**
   * feat/joueurs-sur-la-manette (Thomas, 20/11) — gestion des joueurs comme
   * sur l'iPad : retirer un joueur, changer son rôle. `moiId` = ce téléphone
   * (pas de bouton pour se retirer soi-même).
   */
  onKick?: (participantId: string, pseudo: string) => void;
  onSetRole?: (participantId: string, role: ParticipantRole) => void;
  moiId?: string;
  /**
   * feat/equipes-en-cours-de-partie (03/12) — partie en équipes : la gestion
   * des joueurs montre les fiches d'équipe de la console (points de chaque
   * joueur, changement d'équipe avec ou sans ses points, ajout d'une équipe).
   */
  equipes?: { teams: Team[]; participants: Participant[]; gestion: GestionEquipes };
}

function fmtTime(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/**
 * feat/master-touch-buttons — vrais boutons tactiles pour la console animateur.
 * Zone tactile généreuse (≥ 56px), coins 12px, icône + label centrés, press
 * arcade (translate + ombre écrasée). Couleurs sémantiques :
 *   - coral    : Pause (fond spritz)
 *   - go       : Reprendre (fond basil/vert)
 *   - key      : action clé — Réponse / Suivant / Manche suivante (fond rose)
 *   - neutral  : contrôles courants — bord ink sur cream
 *   - endRound : Fin manche — bleu doux, calme, démarqué du destructif
 *   - danger   : Fin soirée — rouge (irréversible)
 */
type CtrlTone = 'coral' | 'go' | 'key' | 'neutral' | 'endRound' | 'danger';

// feat/telecommande-look-console — MÊME HABILLAGE QUE LA CONSOLE iPad.
// Fond sombre #181628, filets blancs à 10 %, accent corail #FF3366 : les
// valeurs sont copiées de MainScreenView/TvScreenView pour que l'animateur
// retrouve exactement la même lecture visuelle sur son téléphone et sur l'iPad.
const CTRL_TONES: Record<CtrlTone, string> = {
  coral: 'bg-[#FF3366] text-[#0E0D17] border-transparent',
  go: 'bg-basil text-white border-transparent',
  key: 'bg-[#FF3366] text-[#0E0D17] border-transparent',
  neutral: 'bg-white/[0.07] text-white border-white/15',
  endRound: 'bg-white/[0.07] text-[#9FC6DA] border-[#9FC6DA]/35',
  danger: 'bg-raspberry text-white border-transparent',
};

interface CtrlButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  tone?: CtrlTone;
  icon: ReactNode;
  label: ReactNode;
  /** Icône à côté du label (rangée) au lieu d'au-dessus (colonne). */
  row?: boolean;
}

function CtrlButton({
  tone = 'neutral',
  icon,
  label,
  row = false,
  className,
  ...rest
}: CtrlButtonProps): JSX.Element {
  return (
    <button
      type="button"
      className={[
        'flex items-center justify-center min-h-[60px] rounded-2xl border px-2 text-center',
        'font-bold text-sm leading-tight select-none touch-manipulation',
        'transition-all duration-[80ms] ease-out active:translate-y-[2px]',
        'disabled:opacity-40 disabled:active:translate-y-0',
        row ? 'flex-row gap-2' : 'flex-col gap-1',
        CTRL_TONES[tone],
        className ?? '',
      ].join(' ')}
      {...rest}
    >
      <span aria-hidden className="text-2xl leading-none">
        {icon}
      </span>
      <span>{label}</span>
    </button>
  );
}

export function MasterMenu(props: MasterMenuProps): JSX.Element {
  const { t } = useTranslation();
  const [confirmEnd, setConfirmEnd] = useState(false);
  const [confirmEndRound, setConfirmEndRound] = useState(false);
  const [showScores, setShowScores] = useState(false);
  // feat/master-volume — volume local de la manette (0..1, défaut plein).
  // Fire-and-forget : chaque changement pousse une commande serveur ; la console
  // est seule à émettre du son. Pas de lecture inverse (la manette est muette).
  const [volume, setVolume] = useState(1);
  const phase = props.currentTrack?.phase ?? null;
  const track = props.currentTrack;

  // Tick 250ms pour interpoler la position entre deux broadcasts (sauf en pause).
  const [, force] = useState(0);
  useEffect(() => {
    if (props.isPaused) return;
    const id = window.setInterval(() => force((n) => (n + 1) % 1_000_000), 250);
    return () => window.clearInterval(id);
  }, [props.isPaused]);

  // Position live : progress console interpolé, sinon fallback started_at.
  const prog = props.progress ?? null;
  const durationMs = prog?.duration_ms ?? track?.duration_ms ?? null;
  let positionMs = 0;
  if (prog) {
    positionMs = prog.position_ms + (prog.is_paused || props.isPaused ? 0 : Date.now() - prog.at);
  } else if (track?.started_at) {
    positionMs = Math.max(0, Date.now() - new Date(track.started_at).getTime());
  }
  if (durationMs) positionMs = Math.min(positionMs, durationMs);

  // fix/master-timeline-readonly — la timeline est désormais AFFICHAGE SEUL.
  // Le scrub tactile (glisser le doigt pour déplacer la lecture) a été retiré :
  // en soirée, l'animateur touchait la barre par erreur en tenant son téléphone
  // et faisait sauter la musique. On garde l'avance/recul par boutons ±10 s
  // (gestes délibérés). Progression + temps restent affichés.
  const displayFrac = durationMs ? Math.min(1, positionMs / durationMs) : 0;
  const displayLeftMs = positionMs;

  const hasMeta = !!track && (!!track.title || !!track.artist);

  return (
    <section className="relative overflow-hidden rounded-3xl border border-white/10 bg-[#181628] p-4 text-white shadow-[0_24px_70px_rgba(0,0,0,0.55)]">
      <div className="mb-3">
        <p
          className="font-mono text-[11px] uppercase tracking-[0.3em]"
          style={{ color: '#FF3366' }}
        >
          {t('play.masterMenuTitle')}
        </p>
      </div>

      {/* feat/manette-console-master — titre + artiste + timeline exacte + scrub */}
      {props.hasActiveRound && track && (
        <div className="mb-3">
          {typeof props.tracksTotal === 'number' && props.tracksTotal > 0 && (
            <p className="font-mono text-[11px] uppercase tracking-[0.25em] text-white/45 mb-1">
              Titre {track.track_index + 1}/{props.tracksTotal} · reste{' '}
              {Math.max(0, props.tracksTotal - (track.track_index + 1))}
            </p>
          )}
          {/* feat/pochettes-album — pochette du morceau en cours, à côté du
              titre. Rendue seulement si le serveur l'a fournie : avant la
              révélation elle est nulle pour un animateur-joueur (anti-triche). */}
          <div className="flex items-center gap-2.5">
            {track.cover_url && (
              <img
                src={track.cover_url}
                alt=""
                className="h-11 w-11 shrink-0 rounded-lg object-cover ring-1 ring-white/15"
              />
            )}
            <p className="min-w-0 flex-1 truncate text-sm font-semibold text-white">
              {hasMeta ? (
                <>
                  {track.title}
                  {/* feat/oeuvre-affichee — œuvre / chanson / interprète */}
                  {track.song_title ? (
                    <span className="text-white/80"> · {track.song_title}</span>
                  ) : null}
                  {track.artist ? <span className="text-white/55"> — {track.artist}</span> : null}
                </>
              ) : (
                <span className="text-white/55">♪ Lecture en cours…</span>
              )}
            </p>
          </div>
          <div className="mt-1 mb-1 flex items-center justify-between font-mono text-xs text-white/45">
            <span className="tabular-nums">{fmtTime(displayLeftMs)}</span>
            {durationMs ? (
              <span className="tabular-nums">{fmtTime(durationMs)}</span>
            ) : (
              <span aria-hidden>♪</span>
            )}
          </div>
          {/* fix/master-timeline-readonly — barre de progression AFFICHAGE SEUL
              (non tactile) : plus de scrub accidental. Pas de handlers pointer,
              pas de poignée, pas de role="slider". */}
          <div className="-mx-1 px-1 py-2">
            <div className="relative h-2 rounded-full bg-white/12">
              <div
                className="absolute inset-y-0 left-0 rounded-full transition-[width] duration-200 ease-linear"
                style={{
                  width: `${Math.round(displayFrac * 100)}%`,
                  // Corail de la console iPad.
                  backgroundColor: '#FF3366',
                }}
              />
            </div>
          </div>
        </div>
      )}

      {/* feat/master-volume — réglage du volume de la console depuis la manette. */}
      {props.hasActiveRound && track && props.onAudioKick && (
        <button
          type="button"
          onClick={props.onAudioKick}
          disabled={props.busy}
          className="mb-3 w-full rounded-2xl border border-white/15 bg-white/[0.07] py-3 text-sm font-bold text-white active:translate-y-[2px] disabled:opacity-40"
        >
          RELANCER LE SON
        </button>
      )}

      {props.hasActiveRound && track && props.onSetVolume && (
        <div className="mb-3 flex items-center gap-2">
          <span aria-hidden className="text-base">
            <Icone nom="son" />
          </span>
          <input
            type="range"
            min={0}
            max={100}
            step={1}
            value={Math.round(volume * 100)}
            onChange={(e) => {
              const v = Number(e.target.value) / 100;
              setVolume(v);
              props.onSetVolume!(v);
            }}
            aria-label={t('play.masterVolume')}
            className="flex-1 touch-none accent-[#FF3366]"
          />
          <span className="w-9 text-right font-mono text-xs tabular-nums text-white/45">
            {Math.round(volume * 100)}%
          </span>
        </div>
      )}

      {/* ── feat/synced-lyrics — paroles (affichage MANUEL) ───────────────
          Rendu UNIQUEMENT si des paroles vérifiées existent pour le morceau
          ET qu'il est révélé (l'appelant calcule `lyricsAvailable`). */}
      <div className="grid grid-cols-2 gap-2.5">
        {/* fix/boutons-paroles-comme-les-autres — les deux boutons Paroles sont
            DANS la grille, avec le même style que Pause / Suivant / Révéler.
            Avant : un bouton à part au-dessus, et « Paroles fausses » en texte
            souligné minuscule. */}
        {props.lyricsAvailable && props.onToggleLyrics && (
          <CtrlButton
            tone={props.lyricsOn ? 'go' : 'neutral'}
            row
            icon={<Icone nom="micro" />}
            label={props.lyricsOn ? t('host.session.lyricsHide') : t('host.session.lyricsShow')}
            onClick={() => props.onToggleLyrics!(!props.lyricsOn)}
            disabled={props.busy}
          />
        )}
        {props.lyricsAvailable && props.onToggleLyrics && props.onRejectLyrics && (
          <CtrlButton
            tone="neutral"
            row
            icon={<Icone nom="interdit" />}
            label={t('host.session.lyricsWrong')}
            onClick={() => props.onRejectLyrics!()}
            disabled={props.busy}
          />
        )}
        {/* ── Pause ↔ Reprendre (toggle selon l'état) ─────────────────────── */}
        {props.hasActiveRound && !props.isPaused && (
          <CtrlButton
            tone="coral"
            icon={<Icone nom="pause" />}
            label={t('play.masterPause')}
            onClick={() => void props.onPause()}
            disabled={props.busy}
          />
        )}
        {props.isPaused && (
          <CtrlButton
            tone="go"
            icon="▶"
            label={t('play.masterResume')}
            onClick={() => void props.onResume()}
            disabled={props.busy}
          />
        )}

        {props.hasActiveRound && track && props.onRestartTrack && (
          <CtrlButton
            tone="neutral"
            icon={<Icone nom="recharger" />}
            label={t('play.masterRestart')}
            onClick={() => void props.onRestartTrack!()}
            disabled={props.busy}
          />
        )}

        {props.hasActiveRound &&
          track &&
          !props.isPaused &&
          props.onSeekBack &&
          props.onSeekForward && (
            <>
              <CtrlButton
                tone="neutral"
                row
                icon={<Icone nom="reculer" />}
                label="−10s"
                onClick={props.onSeekBack}
                disabled={props.busy}
              />
              <CtrlButton
                tone="neutral"
                row
                icon={<Icone nom="avancer" />}
                label="+10s"
                onClick={props.onSeekForward}
                disabled={props.busy}
              />
            </>
          )}

        {/* Réponse (action clé, plus large) / Morceau suivant — phase1 */}
        {/* fix/boutons-identiques — RÉVÉLER + SAUTER : mêmes conditions que la
            console iPad (phase 1 ET phase 2, y compris en pause). Avant, la
            télécommande n'affichait ces boutons qu'en phase 1 hors pause :
            dès qu'un joueur avait trouvé, « Révéler la réponse » disparaissait
            et semblait « ne pas réagir ». */}
        {(phase === 'phase1' || phase === 'phase2') && (
          <div className="col-span-2 grid grid-cols-[1.4fr_1fr] gap-2.5">
            <CtrlButton
              tone="key"
              row
              icon={<Icone nom="oeil" />}
              label={t('play.masterReveal')}
              onClick={() => void props.onReveal()}
              disabled={props.busy}
            />
            <CtrlButton
              tone="neutral"
              row
              icon={<Icone nom="suivant" />}
              label={t('play.masterSkip')}
              onClick={() => void props.onSkipTrack()}
              disabled={props.busy}
            />
          </div>
        )}

        {/* ── Morceau suivant (cooldown / après reveal) ─────────────────────
            BUG FIX : l'ancienne condition `phase3 || (phase3-revealed && !paused
            && <Button/>)` rendait `true` (donc RIEN) en phase3, et cachait le
            bouton en pause. On l'affiche dès qu'on est en phase3/phase3-revealed,
            même en pause (avancer reprend la lecture sur le morceau suivant). */}
        {props.hasActiveRound && track && (phase === 'phase3' || phase === 'phase3-revealed') && (
          <CtrlButton
            tone="key"
            row
            icon="▶"
            label={`${t('play.masterNext')} →`}
            onClick={() => void props.onNextTrack()}
            disabled={props.busy}
            className="col-span-2"
          />
        )}

        {!props.hasActiveRound && (
          <CtrlButton
            tone="key"
            row
            icon="▶"
            label={t('play.masterPickRound')}
            onClick={props.onPickRound}
            disabled={props.busy}
            className="col-span-2"
          />
        )}

        <CtrlButton
          tone="neutral"
          row
          icon={<Icone nom="points" />}
          label={t('play.masterAdjust')}
          onClick={props.onAdjustPoints}
          disabled={props.busy}
          className="col-span-2"
        />

        {/* feat/joueurs-sur-la-manette (20/11) — « Gestion des joueurs », comme
            sur l'iPad : points −5/+5/+10, retirer, et les trois rôles. Remplace
            l'ancien dépliant « Scores » (points seulement, peu visible). */}
        {props.players && props.players.length > 0 && props.onQuickAdjust && (
          <div className="col-span-2">
            <CtrlButton
              tone="neutral"
              row
              icon="≡"
              label={t('host.gestionJoueurs')}
              onClick={() => setShowScores((s) => !s)}
              aria-expanded={showScores}
              className="w-full"
            />
            {showScores && props.equipes && (
              <div className="mt-2 max-h-[70vh] overflow-y-auto">
                <TeamsView
                  teams={props.equipes.teams}
                  participants={props.equipes.participants}
                  showMasterToggle={false}
                  onMove={async () => undefined}
                  onKick={async (pid) => {
                    const joueur = props.equipes?.participants.find((p) => p.id === pid);
                    props.onKick?.(pid, joueur?.pseudo ?? '');
                  }}
                  onToggleMaster={async () => undefined}
                  onSetRole={
                    props.onSetRole ? async (pid, role) => props.onSetRole?.(pid, role) : undefined
                  }
                  gestion={props.equipes.gestion}
                  onQuickAdjust={props.onQuickAdjust}
                  sansRetraitPour={props.moiId}
                  dark
                />
              </div>
            )}
            {showScores && !props.equipes && (
              <ul className="space-y-2 mt-2 max-h-[60vh] overflow-y-auto">
                {props.players.map((pl) => (
                  <li
                    key={pl.id}
                    className="space-y-2 rounded-xl border border-white/10 bg-white/[0.05] px-2 py-2"
                  >
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <div className="min-w-[6rem] flex-1">
                        <p className="truncate text-sm font-medium text-white">{pl.pseudo}</p>
                        <p className="font-mono text-[11px] tabular-nums text-white/50">
                          {pl.score} {t('host.playersPts')}
                        </p>
                      </div>
                      <div className="ml-auto flex shrink-0 gap-1">
                        {[-5, 5, 10].map((d) => (
                          <button
                            key={d}
                            type="button"
                            disabled={props.busy}
                            onClick={() => props.onQuickAdjust!(pl.id, d)}
                            className="min-w-[2.5rem] rounded-lg border border-white/15 px-2 py-1.5 font-mono text-sm text-white/85 active:bg-white/15 disabled:opacity-50"
                          >
                            {d > 0 ? `+${d}` : d}
                          </button>
                        ))}
                        {props.onKick && pl.id !== props.moiId && (
                          <button
                            type="button"
                            disabled={props.busy}
                            onClick={() => props.onKick!(pl.id, pl.pseudo)}
                            aria-label={t('host.kickPlayer')}
                            title={t('host.kickPlayer')}
                            className="rounded-lg border border-raspberry/40 px-2 py-1.5 font-mono text-sm text-raspberry active:bg-raspberry/15 disabled:opacity-50"
                          >
                            ✕
                          </button>
                        )}
                      </div>
                    </div>
                    {props.onSetRole && pl.role && (
                      <RoleSelector
                        role={pl.role}
                        onSetRole={(r) => props.onSetRole!(pl.id, r)}
                        dark
                        pleineLargeur
                      />
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        {/* ── Zone fin : Fin manche | Fin soirée (côte à côte), confirmation
            en pleine largeur. Fin manche = bleu doux (calme), Fin soirée =
            rouge (irréversible). ─────────────────────────────────────────── */}
        {confirmEndRound && props.onEndRound && (
          <div className="col-span-2 mt-1 rounded-2xl border border-[#9FC6DA]/35 bg-white/[0.06] p-2.5">
            <p className="mb-2 text-xs font-medium text-[#9FC6DA]">
              {t('play.masterEndRoundConfirm')}
            </p>
            <div className="flex gap-2">
              <Button
                variant="primary"
                size="sm"
                onClick={() => {
                  setConfirmEndRound(false);
                  void props.onEndRound!();
                }}
                disabled={props.busy}
              >
                {t('play.masterEndRoundYes')}
              </Button>
              <Button variant="ghost" size="sm" onClick={() => setConfirmEndRound(false)}>
                {t('common.cancel')}
              </Button>
            </div>
          </div>
        )}

        {confirmEnd && (
          <div className="col-span-2 mt-1 rounded-2xl border border-raspberry/60 bg-white/[0.06] p-2.5">
            <p className="mb-2 text-xs font-medium text-raspberry">
              {t('play.masterEndSessionConfirm')}
            </p>
            <div className="flex gap-2">
              <Button
                variant="danger"
                size="sm"
                onClick={() => void props.onEndSession()}
                disabled={props.busy}
              >
                {t('play.masterEndSessionYes')}
              </Button>
              <Button variant="ghost" size="sm" onClick={() => setConfirmEnd(false)}>
                {t('common.cancel')}
              </Button>
            </div>
          </div>
        )}

        {!confirmEndRound && !confirmEnd && (
          <div
            className={`col-span-2 grid gap-2.5 ${
              props.hasActiveRound && props.onEndRound ? 'grid-cols-2' : 'grid-cols-1'
            }`}
          >
            {props.hasActiveRound && props.onEndRound && (
              <CtrlButton
                tone="endRound"
                row
                icon={<Icone nom="stop" />}
                label={t('play.masterEndRound')}
                onClick={() => setConfirmEndRound(true)}
                disabled={props.busy}
              />
            )}
            <CtrlButton
              tone="danger"
              row
              icon={<Icone nom="stop" />}
              label={t('play.masterEndSession')}
              onClick={() => setConfirmEnd(true)}
              disabled={props.busy}
            />
          </div>
        )}
      </div>

      {props.isPaused && (
        <p className="mt-3 rounded-xl border border-white/15 bg-white/[0.06] px-3 py-2 text-center font-mono text-xs uppercase tracking-[0.25em] text-white/70">
          {t('play.masterPausedBadge')}
        </p>
      )}

      {/* feat/console-simple — « Installer Tutti » retiré du téléphone de
          l'animateur : c'est un invité avec son téléphone pour une soirée, il
          n'installe rien. Le bouton reste dans le back-office (barre latérale),
          hors du déroulé d'une partie. */}

      {/* Signature multicolore — identique au pied de la console iPad. */}
      <div className="absolute bottom-0 left-0 right-0 flex h-1">
        <div className="flex-1 bg-spritz" />
        <div className="flex-1 bg-basil" />
        <div className="flex-1 bg-raspberry" />
        <div className="flex-1 bg-lemon" />
        <div className="flex-1 bg-plum" />
      </div>
    </section>
  );
}
