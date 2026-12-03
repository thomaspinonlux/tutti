/**
 * equipes.ts — feat/equipes-en-cours-de-partie (Thomas, 03/12)
 *
 * Trois besoins, pendant une partie en équipes :
 *   1. ajouter une équipe et la nommer (des joueurs arrivent en cours de route) ;
 *   2. voir, dans chaque équipe, quel joueur a marqué combien ;
 *   3. changer un joueur d'équipe, avec ou sans ses points.
 *
 * Les points vivent dans `score_events`, une ligne par gain, qui porte à la
 * fois le joueur (`participant_id`) et l'équipe créditée (`team_id`). Le total
 * d'une équipe est la somme des lignes qui portent son identifiant : déplacer
 * les points d'un joueur, c'est donc changer `team_id` sur SES lignes.
 *
 * RÈGLE DU MEILLEUR SCORE (blind test). Une équipe ne marque qu'une fois par
 * morceau. Si le joueur arrive avec des points sur un morceau où sa nouvelle
 * équipe a déjà marqué, on ne cumule pas : la nouvelle équipe garde la
 * meilleure des deux réponses. L'autre n'est plus créditée à aucune équipe
 * (`team_id` vidé) — la ligne reste en base, rien n'est effacé.
 *
 * Ne sont PAS comparés, et suivent le joueur en entier :
 *   - les corrections à la main de l'animateur (ce ne sont pas des réponses) ;
 *   - les points de quiz : au quiz chaque joueur marque pour son équipe, il
 *     n'y a pas « une réponse par équipe » à départager.
 */

import { randomUUID } from 'node:crypto';
import { Prisma, ScoreEventType } from '@prisma/client';
import type { BilanTransfert, PointsJoueurEquipe, Team } from '@tutti/shared';
import { COULEURS_EQUIPES } from '@tutti/shared';
import { prisma } from './prisma.js';

export class EquipeErreur extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/** Compare deux noms d'équipe sans tenir compte des majuscules ni des accents. */
function cleDeNom(nom: string): string {
  return nom.normalize('NFD').replace(/[̀-ͯ]/gu, '').replace(/\s+/gu, ' ').trim().toLowerCase();
}

/** Première couleur de la palette pas encore prise ; sinon on reprend au début. */
function couleurLibre(equipes: Team[]): string {
  const prises = new Set(equipes.map((e) => e.color.toLowerCase()));
  const libre = COULEURS_EQUIPES.find((c) => !prises.has(c));
  return libre ?? COULEURS_EQUIPES[equipes.length % COULEURS_EQUIPES.length] ?? '#00f0ff';
}

/**
 * Ajoute une équipe à une partie en équipes, avant ou pendant le jeu.
 * La ligne de la partie est verrouillée le temps de l'ajout : deux animateurs
 * qui ajoutent en même temps ne s'écrasent pas.
 */
export async function ajouterEquipe(
  sessionId: string,
  nomBrut: string,
): Promise<{ equipe: Team; equipes: Team[] }> {
  const nom = nomBrut.replace(/\s+/gu, ' ').trim();
  if (nom.length < 1 || nom.length > 40) {
    throw new EquipeErreur(400, 'NOM_INVALIDE', 'Le nom de l’équipe fait de 1 à 40 caractères');
  }
  return prisma.$transaction(async (tx) => {
    const lignes = await tx.$queryRaw<
      Array<{ mode: string; status: string; teams_config: unknown }>
    >(Prisma.sql`SELECT mode::text AS mode, status::text AS status, teams_config
                 FROM sessions WHERE id = ${sessionId}::uuid FOR UPDATE`);
    const partie = lignes[0];
    if (!partie) throw new EquipeErreur(404, 'NOT_FOUND', 'Partie introuvable');
    if (partie.mode !== 'TEAMS') {
      throw new EquipeErreur(409, 'PAS_EN_EQUIPES', 'Cette partie ne se joue pas en équipes');
    }
    if (partie.status === 'ENDED') {
      throw new EquipeErreur(409, 'PARTIE_TERMINEE', 'La partie est terminée');
    }
    const equipes = (Array.isArray(partie.teams_config) ? partie.teams_config : []) as Team[];
    if (equipes.some((e) => cleDeNom(e.name) === cleDeNom(nom))) {
      throw new EquipeErreur(409, 'NOM_PRIS', `Une équipe s’appelle déjà « ${nom} »`);
    }
    const equipe: Team = { id: randomUUID(), name: nom, color: couleurLibre(equipes) };
    const suivantes = [...equipes, equipe];
    await tx.session.update({
      where: { id: sessionId },
      data: { teams_config: suivantes as unknown as Prisma.InputJsonValue },
    });
    return { equipe, equipes: suivantes };
  });
}

/** Points marqués par chaque joueur pour chaque équipe (lignes créditées seulement). */
export async function pointsParJoueur(sessionId: string): Promise<PointsJoueurEquipe[]> {
  const lignes = await prisma.scoreEvent.groupBy({
    by: ['participant_id', 'team_id'],
    where: { session_id: sessionId, team_id: { not: null } },
    _sum: { points: true },
  });
  return lignes
    .filter((l): l is typeof l & { team_id: string } => l.team_id !== null)
    .map((l) => ({
      participant_id: l.participant_id,
      team_id: l.team_id,
      points: l._sum.points ?? 0,
    }));
}

/** Les gains qui sont des réponses à un morceau (tout sauf les corrections à la main). */
function estUneReponse(type: ScoreEventType): boolean {
  return type !== ScoreEventType.MANUAL_ADJUSTMENT;
}

interface Deplacement {
  sessionId: string;
  participantId: string;
  /** Équipe d'arrivée ; null = sans équipe. */
  equipeId: string | null;
  avecPoints: boolean;
}

/**
 * Change un joueur d'équipe. Avec `avecPoints`, les points qu'il a marqués
 * pour l'équipe qu'il quitte le suivent, selon la règle du meilleur score
 * décrite en tête de fichier.
 */
export async function changerEquipe({
  sessionId,
  participantId,
  equipeId,
  avecPoints,
}: Deplacement): Promise<{
  participant: Awaited<ReturnType<typeof prisma.participant.update>>;
  bilan: BilanTransfert | null;
  ancienneEquipeId: string | null;
}> {
  return prisma.$transaction(async (tx) => {
    // Verrou sur la partie : deux changements d'équipe (ou un changement et un
    // ajout d'équipe) passent l'un après l'autre, jamais en même temps.
    const lignes = await tx.$queryRaw<Array<{ teams_config: unknown }>>(
      Prisma.sql`SELECT teams_config FROM sessions WHERE id = ${sessionId}::uuid FOR UPDATE`,
    );
    const partie = lignes[0];
    if (!partie) throw new EquipeErreur(404, 'NOT_FOUND', 'Partie introuvable');
    const equipes = (Array.isArray(partie.teams_config) ? partie.teams_config : []) as Team[];
    if (equipeId !== null && !equipes.some((e) => e.id === equipeId)) {
      throw new EquipeErreur(400, 'INVALID_TEAM', 'Équipe inconnue');
    }
    const joueur = await tx.participant.findUnique({
      where: { id: participantId },
      select: { id: true, session_id: true, team_id: true },
    });
    if (!joueur || joueur.session_id !== sessionId) {
      throw new EquipeErreur(404, 'TARGET_INVALID', 'Joueur introuvable dans cette partie');
    }
    const ancienne = joueur.team_id;

    let bilan: BilanTransfert | null = null;
    if (avecPoints && ancienne !== equipeId) {
      bilan = { transferes: 0, non_cumules: 0, remplaces: 0 };
      // Les points du joueur pour l'équipe qu'il quitte.
      const siens = await tx.scoreEvent.findMany({
        where: { session_id: sessionId, participant_id: participantId, team_id: ancienne },
        select: { id: true, session_round_id: true, round_index: true, type: true, points: true },
      });
      const aDeplacer: string[] = [];
      const aEcarter: string[] = [];
      // Ses réponses de blind test, regroupées par morceau (manche + rang).
      const parMorceau = new Map<
        string,
        { manche: string; rang: number; ids: string[]; total: number }
      >();
      for (const e of siens) {
        if (e.session_round_id !== null && estUneReponse(e.type)) {
          const cle = `${e.session_round_id}#${e.round_index}`;
          const groupe = parMorceau.get(cle) ?? {
            manche: e.session_round_id,
            rang: e.round_index,
            ids: [],
            total: 0,
          };
          groupe.ids.push(e.id);
          groupe.total += e.points;
          parMorceau.set(cle, groupe);
        } else {
          // Corrections à la main, points de quiz : ils suivent le joueur.
          aDeplacer.push(e.id);
          bilan.transferes += e.points;
        }
      }
      if (equipeId === null) {
        // Sans équipe d'arrivée, rien à comparer : ses points ne sont plus crédités.
        for (const g of parMorceau.values()) aEcarter.push(...g.ids);
      } else if (parMorceau.size > 0) {
        // Ce que l'équipe d'arrivée a déjà marqué sur ces mêmes morceaux.
        const manches = [...new Set([...parMorceau.values()].map((g) => g.manche))];
        const enFace = await tx.scoreEvent.findMany({
          where: {
            session_id: sessionId,
            team_id: equipeId,
            session_round_id: { in: manches },
            type: { not: ScoreEventType.MANUAL_ADJUSTMENT },
          },
          select: { id: true, session_round_id: true, round_index: true, points: true },
        });
        const dejaMarque = new Map<string, { ids: string[]; total: number }>();
        for (const e of enFace) {
          const cle = `${e.session_round_id}#${e.round_index}`;
          const groupe = dejaMarque.get(cle) ?? { ids: [], total: 0 };
          groupe.ids.push(e.id);
          groupe.total += e.points;
          dejaMarque.set(cle, groupe);
        }
        for (const [cle, sien] of parMorceau) {
          const autre = dejaMarque.get(cle);
          if (!autre) {
            aDeplacer.push(...sien.ids);
            bilan.transferes += sien.total;
          } else if (sien.total > autre.total) {
            // Le joueur avait mieux : sa réponse remplace celle de l'équipe.
            aDeplacer.push(...sien.ids);
            aEcarter.push(...autre.ids);
            bilan.transferes += sien.total;
            bilan.remplaces += autre.total;
          } else {
            // L'équipe avait autant ou mieux : la réponse du joueur n'est pas cumulée.
            aEcarter.push(...sien.ids);
            bilan.non_cumules += sien.total;
          }
        }
      }
      if (aDeplacer.length > 0) {
        await tx.scoreEvent.updateMany({
          where: { id: { in: aDeplacer } },
          data: { team_id: equipeId },
        });
      }
      if (aEcarter.length > 0) {
        await tx.scoreEvent.updateMany({
          where: { id: { in: aEcarter } },
          data: { team_id: null },
        });
      }
      console.info(
        `[Equipes] session=${sessionId} joueur=${participantId} ${ancienne ?? 'sans équipe'} → ${equipeId ?? 'sans équipe'} avec ses points : ` +
          `${bilan.transferes} transférés, ${bilan.non_cumules} non cumulés, ${bilan.remplaces} remplacés ` +
          `(${aDeplacer.length} ligne(s) déplacée(s), ${aEcarter.length} écartée(s))`,
      );
    }

    const participant = await tx.participant.update({
      where: { id: participantId },
      data: { team_id: equipeId },
    });
    return { participant, bilan, ancienneEquipeId: ancienne };
  });
}
