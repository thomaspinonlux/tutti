/**
 * decompteMinuitPartie.ts — feat/decompte-nouvel-an
 * Branche le décompte (decompteMinuit.ts) sur les vraies parties : la pause du
 * blind test, celle du quiz, et la diffusion à tous les écrans.
 */
import { z } from 'zod';
import { prisma } from './prisma.js';
import { broadcastToSession } from '../socket/index.js';
import { basculerPause } from './quizzPilotage.js';
import { ConducteurDecompte, type EtatDecompte } from './decompteMinuit.js';

export const decompte = new ConducteurDecompte({
  async pauser(sessionId) {
    const s = await prisma.session.findUnique({
      where: { id: sessionId },
      select: { game_type: true, is_paused: true, status: true },
    });
    if (!s || s.status === 'ENDED') return false;
    if (s.game_type === 'QUIZZ') {
      // Pas de question en cours, jeu sans pause, ou déjà en pause : rien à figer.
      try {
        await basculerPause(sessionId, true);
        return true;
      } catch {
        return false;
      }
    }
    if (s.is_paused) return false;
    // Entre deux manches il n'y a pas de musique à couper.
    const manche = await prisma.sessionRound.findFirst({
      where: { session_id: sessionId, status: 'PLAYING' },
      select: { id: true },
    });
    if (!manche) return false;
    await prisma.session.update({ where: { id: sessionId }, data: { is_paused: true } });
    broadcastToSession(sessionId, 'session:paused', {
      session_id: sessionId,
      requested_by: 'decompte',
    });
    return true;
  },
  async reprendre(sessionId) {
    const s = await prisma.session.findUnique({
      where: { id: sessionId },
      select: { game_type: true, status: true },
    });
    if (!s || s.status === 'ENDED') return;
    if (s.game_type === 'QUIZZ') {
      await basculerPause(sessionId, false).catch(() => undefined);
      return;
    }
    await prisma.session.update({ where: { id: sessionId }, data: { is_paused: false } });
    broadcastToSession(sessionId, 'session:resumed', { session_id: sessionId });
  },
  diffuser(sessionId, etat) {
    broadcastToSession(sessionId, 'minuit:etat', { etat });
  },
});

/** Le décompte se programme d'office dans les six dernières minutes. */
const D_OFFICE_MS = 6 * 60 * 1000;
/** L'animateur peut l'afficher lui-même jusqu'à une heure avant minuit. */
const EN_AVANCE_MAX_MS = 61 * 60 * 1000;

const corps = z.object({
  action: z.enum(['programmer', 'auto', 'maintenant', 'repetition', 'garder_pause', 'arreter']),
});

/** Minuit du 31 décembre à Luxembourg (UTC+1), le prochain. */
export function prochainNouvelAn(maintenant = Date.now()): number {
  const annee = new Date(maintenant).getUTCFullYear();
  const c = Date.UTC(annee, 11, 31, 23);
  return maintenant < c ? c : Date.UTC(annee + 1, 11, 31, 23);
}

/** Exécute une demande d'animateur. Rend null si la demande est mal formée. */
export async function commanderDecompte(
  sessionId: string,
  body: unknown,
): Promise<{ etat: EtatDecompte | null } | null> {
  const p = corps.safeParse(body);
  if (!p.success) return null;
  switch (p.data.action) {
    case 'programmer':
      return { etat: decompte.programmer(sessionId, prochainNouvelAn()) };
    case 'auto': {
      const cible = prochainNouvelAn();
      // D'office seulement dans les dernières minutes de l'année.
      if (cible - Date.now() > D_OFFICE_MS) return { etat: decompte.lire(sessionId) };
      return { etat: decompte.programmerDOffice(sessionId, cible) };
    }
    case 'maintenant': {
      const cible = prochainNouvelAn();
      if (cible - Date.now() > EN_AVANCE_MAX_MS) return null;
      return { etat: decompte.programmer(sessionId, cible, false, Date.now()) };
    }
    case 'repetition':
      return { etat: decompte.programmer(sessionId, Date.now() + 40_000, true) };
    case 'garder_pause':
      return { etat: decompte.garderPause(sessionId) };
    case 'arreter':
      await decompte.arreter(sessionId);
      // Après un affichage en avance, le décompte d'office reste programmé.
      return { etat: decompte.lire(sessionId) };
  }
}
