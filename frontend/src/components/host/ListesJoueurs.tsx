/**
 * <ParticipantsList /> et <TeamsView /> — listes des joueurs de la console
 * (accueil du blind test, accueil du quiz, fenêtre « Gestion des joueurs »).
 *
 * fix/gestion-joueurs-lisible (26/11) — photo de Thomas : dans la fenêtre
 * « Gestion des joueurs », on ne voyait plus le NOM des joueurs. Le rôle, le
 * menu d'équipe et la croix tenaient sur la même ligne que le nom, sans
 * pouvoir rétrécir : le nom tombait à zéro et le menu d'équipe sortait de la
 * case. Impossible de savoir qui déplacer.
 *
 * Règle retenue, la même que dans le panneau « Joueurs » et sur le téléphone
 * de l'animateur : une fiche par joueur, le nom d'abord, sur toute la largeur,
 * puis les commandes en dessous. Les colonnes se comptent sur la place
 * réellement disponible (fenêtre, accueil, téléphone) et non sur la taille de
 * l'écran.
 *
 * feat/equipes-en-cours-de-partie (03/12) — Thomas : pendant la partie, pouvoir
 * ajouter une équipe et la nommer, voir dans chaque équipe quel joueur a marqué
 * combien, et changer un joueur d'équipe avec ou sans ses points. Tout se fait
 * ici, dans les fiches d'équipe, sur la console comme sur le téléphone de
 * l'animateur (même composant) :
 *   - les points du joueur à côté de son nom, le total en tête d'équipe ;
 *   - au changement d'équipe, deux touches « avec ses points » / « sans ses
 *     points » — sauf s'il n'a marqué aucun point, le choix serait le même ;
 *   - les points restés à l'équipe après un départ sont listés à part : la
 *     somme des lignes fait toujours le total de l'équipe ;
 *   - une case « Nouvelle équipe » après la dernière équipe.
 */

import { useState, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { Participant, ParticipantRole, PointsJoueurEquipe, Team } from '@tutti/shared';
import { isAnimatorRole } from '@tutti/shared';
import { Card } from '../ui/index.js';
import { Icone } from '../ui/Icone.js';
import { RoleSelector } from './RoleSelector.js';

/** Autant de colonnes que la place le permet, jamais moins large qu'une fiche. */
const GRILLE = 'grid gap-3 grid-cols-[repeat(auto-fill,minmax(min(100%,17rem),1fr))]';

function classesFiche(estAnimateur: boolean, dark: boolean): string {
  return [
    'min-w-0 rounded-xl border-2 px-3 py-2.5 space-y-2',
    estAnimateur
      ? 'border-basil bg-basil/15'
      : dark
        ? 'border-white/10 bg-white/[0.05]'
        : 'border-hairline bg-cream-2',
  ].join(' ');
}

/** Le nom, toujours entier : il passe à la ligne plutôt que d'être coupé. */
function NomJoueur({
  pseudo,
  estAnimateur,
  dark,
}: {
  pseudo: string;
  estAnimateur: boolean;
  dark: boolean;
}): JSX.Element {
  return (
    <p
      className={`min-w-0 flex-1 break-words text-base font-medium leading-snug ${dark ? 'text-white' : 'text-ink'}`}
    >
      {estAnimateur && (
        <span aria-hidden className="mr-1.5 inline-block align-[-2px] text-basil">
          <Icone nom="couronne" />
        </span>
      )}
      {pseudo}
    </p>
  );
}

function BoutonRetirer({ onClick }: { onClick: () => void }): JSX.Element {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      onClick={onClick}
      title={t('host.kickPlayer')}
      aria-label={t('host.kickPlayer')}
      className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-raspberry/40 text-base text-raspberry transition-colors hover:bg-raspberry/15 active:bg-raspberry/25"
    >
      <Icone nom="croix" />
    </button>
  );
}

function BoutonAnimateur({
  estAnimateur,
  dark,
  onClick,
}: {
  estAnimateur: boolean;
  dark: boolean;
  onClick: () => void;
}): JSX.Element {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={estAnimateur}
      className={[
        'min-h-[40px] w-full rounded-lg border-2 px-3 font-mono text-xs transition-colors',
        estAnimateur
          ? 'border-basil bg-basil/10 text-basil hover:bg-basil/20'
          : dark
            ? 'border-white/15 text-white/70 hover:bg-white/10'
            : 'border-hairline text-ink-soft hover:bg-cream',
      ].join(' ')}
    >
      {estAnimateur ? t('host.masterRevoke') : t('host.masterAssign')}
    </button>
  );
}

export function ParticipantsList({
  participants,
  showMasterToggle,
  onKick,
  onToggleMaster,
  onSetRole,
  dark = false,
}: {
  participants: Participant[];
  showMasterToggle: boolean;
  onKick: (id: string) => Promise<void>;
  onToggleMaster: (id: string) => Promise<void>;
  onSetRole?: (id: string, role: ParticipantRole) => Promise<void>;
  dark?: boolean;
}): JSX.Element {
  const { t } = useTranslation();
  const wrap = (children: ReactNode): JSX.Element =>
    dark ? (
      <div className="rounded-[20px] border border-white/[0.07] bg-[#181628]/80 p-3 backdrop-blur-xl sm:p-4">
        {children}
      </div>
    ) : (
      <Card>{children}</Card>
    );
  if (participants.length === 0) {
    return wrap(
      <p
        className={`font-editorial italic text-center py-6 ${dark ? 'text-white/45' : 'text-ink-soft'}`}
      >
        {t('host.waitingForPlayers')}
      </p>,
    );
  }
  return wrap(
    <ul className={GRILLE}>
      {participants.map((p) => {
        const estAnimateur = isAnimatorRole(p.role);
        return (
          <li key={p.id} className={classesFiche(estAnimateur, dark)}>
            <div className="flex items-center gap-2">
              <NomJoueur pseudo={p.pseudo} estAnimateur={estAnimateur} dark={dark} />
              <BoutonRetirer onClick={() => void onKick(p.id)} />
            </div>
            {onSetRole ? (
              <RoleSelector
                role={p.role}
                onSetRole={(r) => void onSetRole(p.id, r)}
                dark={dark}
                pleineLargeur
              />
            ) : (
              showMasterToggle && (
                <BoutonAnimateur
                  estAnimateur={estAnimateur}
                  dark={dark}
                  onClick={() => void onToggleMaster(p.id)}
                />
              )
            )}
          </li>
        );
      })}
    </ul>,
  );
}

/** Ce dont la fiche d'équipe a besoin pour gérer les équipes en cours de partie. */
export interface GestionEquipes {
  /** Points de chaque joueur pour chaque équipe. */
  points: PointsJoueurEquipe[];
  /** Ajoute une équipe. Rend le message à afficher en cas de refus, sinon null. */
  ajouterEquipe: (nom: string) => Promise<string | null>;
  /** Change un joueur d'équipe, avec ou sans ses points. */
  deplacer: (participantId: string, teamId: string, avecPoints: boolean) => Promise<void>;
}

/** Case « Nouvelle équipe » : un nom, une touche. */
function NouvelleEquipe({
  dark,
  onAjouter,
}: {
  dark: boolean;
  onAjouter: (nom: string) => Promise<string | null>;
}): JSX.Element {
  const { t } = useTranslation();
  const [nom, setNom] = useState('');
  const [envoi, setEnvoi] = useState(false);
  const [erreur, setErreur] = useState<string | null>(null);
  const envoyer = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    const propre = nom.trim();
    if (!propre || envoi) return;
    setEnvoi(true);
    setErreur(null);
    const refus = await onAjouter(propre);
    setEnvoi(false);
    if (refus) setErreur(refus);
    else setNom('');
  };
  return (
    <form
      onSubmit={(e) => void envoyer(e)}
      className={`min-w-0 space-y-2 rounded-2xl border-2 border-dashed p-3 sm:p-4 ${dark ? 'border-white/25 bg-white/[0.03]' : 'border-hairline bg-cream-2'}`}
    >
      <label className="block space-y-2">
        <span
          className={`block font-mono text-xs font-bold uppercase tracking-wider ${dark ? 'text-white/70' : 'text-ink-soft'}`}
        >
          {t('host.equipeNouvelle')}
        </span>
        <input
          type="text"
          value={nom}
          onChange={(e) => {
            setNom(e.target.value);
            setErreur(null);
          }}
          maxLength={40}
          placeholder={t('host.equipeNom')}
          autoComplete="off"
          className={`min-h-[44px] w-full rounded-lg border-2 px-3 text-base ${dark ? 'border-white/20 bg-white/10 text-white placeholder:text-white/40' : 'border-hairline bg-cream text-ink placeholder:text-ink-soft'}`}
        />
      </label>
      <button
        type="submit"
        disabled={envoi || nom.trim() === ''}
        className="min-h-[44px] w-full rounded-lg bg-basil px-3 font-bold text-[#0E0D17] transition-opacity disabled:opacity-40"
      >
        {t('host.equipeAjouter')}
      </button>
      {erreur && (
        <p role="alert" className="text-sm font-medium text-raspberry">
          {erreur}
        </p>
      )}
    </form>
  );
}

export function TeamsView({
  teams,
  participants,
  showMasterToggle,
  onMove,
  onKick,
  onToggleMaster,
  onSetRole,
  dark = false,
  gestion,
  onQuickAdjust,
  sansRetraitPour,
}: {
  teams: Team[];
  participants: Participant[];
  showMasterToggle: boolean;
  onMove: (participantId: string, teamId: string | null) => Promise<void>;
  onKick: (id: string) => Promise<void>;
  onToggleMaster: (id: string) => Promise<void>;
  onSetRole?: (id: string, role: ParticipantRole) => Promise<void>;
  dark?: boolean;
  /** Points par joueur, ajout d'équipe, changement avec ou sans points. */
  gestion?: GestionEquipes;
  /** Téléphone de l'animateur : touches −5 / +5 / +10 sur chaque fiche. */
  onQuickAdjust?: (participantId: string, delta: number) => void;
  /** Joueur qui ne peut pas être retiré (l'animateur lui-même, au téléphone). */
  sansRetraitPour?: string;
}): JSX.Element {
  const { t } = useTranslation();
  /** Changement d'équipe en attente du choix « avec / sans ses points ». */
  const [choix, setChoix] = useState<{ pid: string; versId: string } | null>(null);
  const [enCours, setEnCours] = useState(false);

  const pointsDe = (pid: string, teamId: string): number =>
    gestion?.points.find((l) => l.participant_id === pid && l.team_id === teamId)?.points ?? 0;
  const nomEquipe = (id: string | null): string | null =>
    id ? (teams.find((e) => e.id === id)?.name ?? null) : null;

  const surChoixEquipe = (p: Participant, versId: string): void => {
    if (!versId || versId === p.team_id) {
      setChoix(null);
      return;
    }
    // Aucun point marqué pour l'équipe quittée : avec ou sans, c'est pareil.
    if (!gestion || !p.team_id || pointsDe(p.id, p.team_id) === 0) {
      setChoix(null);
      if (gestion) void gestion.deplacer(p.id, versId, false);
      else void onMove(p.id, versId);
      return;
    }
    setChoix({ pid: p.id, versId });
  };
  const confirmer = async (avecPoints: boolean): Promise<void> => {
    if (!choix || !gestion || enCours) return;
    setEnCours(true);
    try {
      await gestion.deplacer(choix.pid, choix.versId, avecPoints);
    } finally {
      setEnCours(false);
      setChoix(null);
    }
  };

  const boutonChoix =
    'min-h-[44px] w-full rounded-lg border-2 px-3 text-sm font-bold transition-colors disabled:opacity-50';

  return (
    // auto-fit : deux équipes se partagent toute la largeur, six équipes
    // passent sur plusieurs rangées. Chaque colonne garde la place d'une fiche.
    <div className="grid items-start gap-4 grid-cols-[repeat(auto-fit,minmax(min(100%,17rem),1fr))]">
      {teams.map((team) => {
        const members = participants.filter((p) => p.team_id === team.id);
        const lignes = gestion ? gestion.points.filter((l) => l.team_id === team.id) : [];
        const total = lignes.reduce((somme, l) => somme + l.points, 0);
        // Points restés à l'équipe alors que le joueur n'y est plus.
        const laisses = lignes.filter(
          (l) => l.points !== 0 && !members.some((m) => m.id === l.participant_id),
        );
        const card = (
          <>
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <span
                className={`min-w-0 break-words rounded-full px-3 py-1 font-mono text-xs font-bold uppercase tracking-wider ${dark ? 'text-white' : 'bg-cream-4 text-spritz'}`}
                style={dark ? { backgroundColor: '#ffffff14' } : undefined}
              >
                {team.name}
              </span>
              <span
                className={`shrink-0 font-mono text-sm tabular-nums ${dark ? 'text-white/70' : 'text-ink-soft'}`}
              >
                {gestion
                  ? `${t('host.equipeJoueurs', { count: members.length })} · ${total} ${t('host.playersPts')}`
                  : members.length}
              </span>
            </div>
            {members.length === 0 ? (
              <p
                className={`font-editorial italic text-sm py-2 ${dark ? 'text-white/50' : 'text-ink-soft'}`}
              >
                {t('host.teamEmpty')}
              </p>
            ) : (
              <ul className="space-y-2">
                {members.map((p) => {
                  const estAnimateur = isAnimatorRole(p.role);
                  const sesPoints = pointsDe(p.id, team.id);
                  const enChoix = choix?.pid === p.id ? choix : null;
                  return (
                    <li key={p.id} className={classesFiche(estAnimateur, dark)}>
                      <div className="flex items-center gap-2">
                        <NomJoueur pseudo={p.pseudo} estAnimateur={estAnimateur} dark={dark} />
                        {gestion && (
                          <span
                            className={`shrink-0 font-mono text-sm font-bold tabular-nums ${dark ? 'text-white' : 'text-ink'}`}
                          >
                            {sesPoints} {t('host.playersPts')}
                          </span>
                        )}
                        {p.id !== sansRetraitPour && (
                          <BoutonRetirer onClick={() => void onKick(p.id)} />
                        )}
                      </div>
                      {onQuickAdjust && (
                        <div className="flex gap-2">
                          {[-5, 5, 10].map((d) => (
                            <button
                              key={d}
                              type="button"
                              onClick={() => onQuickAdjust(p.id, d)}
                              className={`min-h-[40px] flex-1 rounded-lg border-2 font-mono text-sm ${dark ? 'border-white/15 text-white/85 active:bg-white/15' : 'border-hairline text-ink active:bg-cream'}`}
                            >
                              {d > 0 ? `+${d}` : d}
                            </button>
                          ))}
                        </div>
                      )}
                      {onSetRole ? (
                        <RoleSelector
                          role={p.role}
                          onSetRole={(r) => void onSetRole(p.id, r)}
                          dark={dark}
                          pleineLargeur
                        />
                      ) : (
                        showMasterToggle && (
                          <BoutonAnimateur
                            estAnimateur={estAnimateur}
                            dark={dark}
                            onClick={() => void onToggleMaster(p.id)}
                          />
                        )
                      )}
                      {/* Sur une fiche étroite, le menu passe sous son libellé : le nom
                          de l'équipe reste lisible en entier. */}
                      <label className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <span
                          className={`shrink-0 font-mono text-[11px] uppercase tracking-wider ${dark ? 'text-white/55' : 'text-ink-soft'}`}
                        >
                          {t('host.moveToTeam')}
                        </span>
                        <select
                          value={enChoix ? enChoix.versId : (p.team_id ?? '')}
                          disabled={enCours}
                          onChange={(e) => surChoixEquipe(p, e.target.value)}
                          className={`min-h-[40px] min-w-[8.5rem] max-w-full flex-1 truncate rounded-lg border-2 px-2 text-base ${dark ? 'border-white/20 bg-white/10 text-white' : 'border-hairline bg-cream text-ink'}`}
                        >
                          {teams.map((t2) => (
                            <option
                              key={t2.id}
                              value={t2.id}
                              className={dark ? 'text-ink' : undefined}
                            >
                              {t2.name}
                            </option>
                          ))}
                        </select>
                      </label>
                      {enChoix && (
                        <div
                          className={`space-y-2 rounded-lg border-2 p-2 ${dark ? 'border-lemon/60 bg-lemon/10' : 'border-spritz bg-cream'}`}
                        >
                          <p
                            className={`break-words text-sm font-medium ${dark ? 'text-white' : 'text-ink'}`}
                          >
                            {t('host.equipePassage', {
                              pseudo: p.pseudo,
                              equipe: nomEquipe(enChoix.versId) ?? '',
                            })}
                          </p>
                          <button
                            type="button"
                            disabled={enCours}
                            onClick={() => void confirmer(true)}
                            className={`${boutonChoix} border-basil bg-basil text-[#0E0D17]`}
                          >
                            {t('host.equipeAvecPoints', { points: sesPoints })}
                          </button>
                          <button
                            type="button"
                            disabled={enCours}
                            onClick={() => void confirmer(false)}
                            className={`${boutonChoix} ${dark ? 'border-white/30 text-white' : 'border-hairline text-ink'}`}
                          >
                            {t('host.equipeSansPoints')}
                          </button>
                          <button
                            type="button"
                            disabled={enCours}
                            onClick={() => setChoix(null)}
                            className={`min-h-[40px] w-full rounded-lg px-3 text-sm ${dark ? 'text-white/70' : 'text-ink-soft'}`}
                          >
                            {t('common.cancel')}
                          </button>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
            {laisses.length > 0 && (
              <div className="mt-3">
                <p
                  className={`mb-1 font-mono text-[11px] uppercase tracking-wider ${dark ? 'text-white/55' : 'text-ink-soft'}`}
                >
                  {t('host.equipePointsLaisses')}
                </p>
                <ul className="space-y-1">
                  {laisses.map((l) => {
                    const joueur = participants.find((p) => p.id === l.participant_id);
                    const ou = joueur ? nomEquipe(joueur.team_id) : null;
                    return (
                      <li
                        key={l.participant_id}
                        className={`flex flex-wrap items-baseline justify-between gap-x-2 text-sm ${dark ? 'text-white/80' : 'text-ink'}`}
                      >
                        <span className="min-w-0 break-words">
                          {joueur ? joueur.pseudo : '—'}
                          <span className={dark ? 'text-white/55' : 'text-ink-soft'}>
                            {' · '}
                            {joueur && ou
                              ? t('host.equipePartiChez', { equipe: ou })
                              : t('host.equipeAQuitte')}
                          </span>
                        </span>
                        <span className="shrink-0 font-mono tabular-nums">
                          {l.points} {t('host.playersPts')}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
          </>
        );
        return dark ? (
          <div
            key={team.id}
            className="min-w-0 rounded-2xl border-[3px] bg-[#181628]/80 p-3 backdrop-blur-xl sm:p-4"
            style={{ borderColor: team.color }}
          >
            {card}
          </div>
        ) : (
          <Card key={team.id} className="min-w-0 !border-3" style={{ borderColor: team.color }}>
            {card}
          </Card>
        );
      })}
      {gestion && <NouvelleEquipe dark={dark} onAjouter={gestion.ajouterEquipe} />}
    </div>
  );
}
