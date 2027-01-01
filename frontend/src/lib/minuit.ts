/**
 * minuit.ts — feat/decompte-nouvel-an
 *
 * Thomas, 29/12/2026 : « mets-moi en place un outil pour le décompte de la fin
 * d'année […] qu'on puisse diffuser sur les écrans ».
 *
 * Deux choses vivent ici, communes à la page /minuit et (plus tard) à la
 * partie : QUAND tombe minuit, et QUELLE HEURE il est vraiment.
 *
 * L'heure : chaque écran a sa propre horloge, parfois fausse de plusieurs
 * secondes (TV, vieux iPad). Deux écrans côte à côte qui ne tombent pas à
 * zéro ensemble, c'est raté. On demande donc l'heure au serveur
 * (GET /api/health renvoie son horodatage à la milliseconde) et on garde
 * l'écart avec l'horloge de l'appareil. Serveur injoignable : on retombe sur
 * l'horloge de l'appareil, et la page le dit.
 */

import { api } from './api.js';

const API_URL = (import.meta.env.VITE_API_URL as string | undefined) ?? 'http://localhost:3001';

/** Une heure : durée pendant laquelle on reste sur « Bonne année » après minuit. */
export const FETE_MS = 60 * 60 * 1000;

/**
 * L'instant du prochain Nouvel An À LUXEMBOURG (minuit, heure d'hiver = UTC+1),
 * quel que soit le fuseau réglé sur l'appareil. Pendant l'heure qui suit
 * minuit, on rend encore le minuit qui vient de passer : la fête continue.
 */
export function cibleNouvelAn(maintenantMs: number): number {
  const annee = new Date(maintenantMs).getUTCFullYear();
  const celuiDeCetteAnnee = Date.UTC(annee - 1, 11, 31, 23, 0, 0);
  const leProchain = Date.UTC(annee, 11, 31, 23, 0, 0);
  if (maintenantMs < celuiDeCetteAnnee) return celuiDeCetteAnnee;
  if (maintenantMs - celuiDeCetteAnnee < FETE_MS) return celuiDeCetteAnnee;
  return leProchain;
}

/**
 * L'année à fêter : 2027 pour le minuit du 31/12/2026, et aussi pour une
 * répétition faite les jours ou les mois d'avant (on arrondit au Nouvel An le
 * plus proche).
 */
export function anneeQuiCommence(cibleMs: number): number {
  return new Date(cibleMs + 182 * 24 * 60 * 60 * 1000).getUTCFullYear();
}

export type Phase = 'attente' | 'minute' | 'dix' | 'fete';

/** Secondes entières restantes, comme on les lit à voix haute : 10, 9 … 1, puis 0. */
export function secondesRestantes(resteMs: number): number {
  return Math.max(0, Math.ceil(resteMs / 1000));
}

export function phaseDe(resteMs: number): Phase {
  if (resteMs <= 0) return 'fete';
  const s = secondesRestantes(resteMs);
  if (s <= 10) return 'dix';
  if (s <= 60) return 'minute';
  return 'attente';
}

export type UniteRebours = 'j' | 'h' | 'm' | 's';

/**
 * Les champs du compte à rebours, du plus grand au plus petit : « 37 : 04 : 09 »,
 * puis « 04 : 09 » dans la dernière heure. Les jours n'apparaissent qu'au-delà
 * de 99 heures.
 */
export function compteARebours(secondes: number): [UniteRebours, string][] {
  const deux = (n: number): string => String(n).padStart(2, '0');
  const heures = Math.floor(secondes / 3600);
  const champs: [UniteRebours, string][] = [
    ['m', deux(Math.floor((secondes % 3600) / 60))],
    ['s', deux(secondes % 60)],
  ];
  if (heures > 99) {
    return [['j', String(Math.floor(heures / 24))], ['h', deux(heures % 24)], ...champs];
  }
  return heures > 0 ? [['h', deux(heures)], ...champs] : champs;
}

/** L'heure qu'il est à Luxembourg, « 23:59:42 ». */
export function heureLuxembourg(ms: number): string {
  return new Intl.DateTimeFormat('fr-FR', {
    timeZone: 'Europe/Luxembourg',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(new Date(ms));
}

/** Les vœux qui défilent à minuit. Le luxembourgeois vient de luxembourg.public.lu. */
export const VOEUX: readonly string[] = [
  'Bonne année',
  'Happy New Year',
  'Frohes neues Jahr',
  'Alles Guddes am neie Joer',
  'Feliz Ano Novo',
  'Buon anno',
  'Feliz Año Nuevo',
  'Gelukkig Nieuwjaar',
];

export interface MesureHorloge {
  /** À ajouter à Date.now() pour obtenir l'heure du serveur. */
  ecartMs: number;
  /** Aller-retour de la mesure retenue : plus il est court, plus l'écart est sûr. */
  allerRetourMs: number;
}

/**
 * Demande l'heure au serveur, plusieurs fois, et garde la mesure dont
 * l'aller-retour est le plus court (c'est la moins faussée par le réseau).
 * Rend null si le serveur ne répond pas.
 */
export async function mesurerHorlogeServeur(essais = 4): Promise<MesureHorloge | null> {
  let meilleure: MesureHorloge | null = null;
  for (let i = 0; i < essais; i += 1) {
    try {
      const depart = Date.now();
      const r = await fetch(`${API_URL}/api/health`, {
        cache: 'no-store',
        signal: AbortSignal.timeout(4000),
      });
      const arrivee = Date.now();
      if (!r.ok) continue;
      const corps = (await r.json()) as { timestamp?: string };
      const serveur = corps.timestamp ? Date.parse(corps.timestamp) : NaN;
      if (!Number.isFinite(serveur)) continue;
      const allerRetourMs = arrivee - depart;
      const ecartMs = serveur - (depart + arrivee) / 2;
      if (!meilleure || allerRetourMs < meilleure.allerRetourMs)
        meilleure = { ecartMs, allerRetourMs };
    } catch {
      // serveur injoignable ou trop lent : on essaie encore, puis on abandonne.
    }
  }
  return meilleure;
}

// ── Décompte d'une partie en cours (conduit par le serveur) ─────────────────

export interface EtatDecompte {
  debut: number;
  cible: number;
  /** Reprise automatique de la partie, ou null si l'animateur garde la pause. */
  reprise: number | null;
  repetition: boolean;
}

export type ActionDecompte =
  | 'programmer'
  | 'auto'
  | 'maintenant'
  | 'repetition'
  | 'garder_pause'
  | 'arreter';

/** La console programme le décompte d'office cinq minutes avant minuit. */
export const PROPOSITION_MS = 5 * 60 * 1000;
/** La partie se met en pause ce temps-là avant minuit (comme le serveur). */
export const AVANCE_MS = 30_000;
/** L'animateur peut afficher le décompte lui-même jusqu'à une heure avant. */
export const EN_AVANCE_MS = 60 * 60 * 1000;

export async function lireDecompte(sessionId: string): Promise<EtatDecompte | null> {
  const r = await api<{ etat: EtatDecompte | null }>(
    `/api/decompte/${encodeURIComponent(sessionId)}`,
    { anonymous: true },
  );
  return r.etat;
}

/** Avec un jeton de participant : télécommande. Sans : console (compte connecté). */
export async function commanderDecompte(
  sessionId: string,
  action: ActionDecompte,
  jeton: string | null,
): Promise<EtatDecompte | null> {
  const id = encodeURIComponent(sessionId);
  const r = jeton
    ? await api<{ etat: EtatDecompte | null }>(`/api/sessions/${id}/master/decompte`, {
        method: 'POST',
        body: { token: jeton, action },
        anonymous: true,
      })
    : await api<{ etat: EtatDecompte | null }>(`/api/decompte/${id}`, {
        method: 'POST',
        body: { action },
      });
  return r.etat;
}

/**
 * Thomas, 01/01/2027 : « tu peux arrêter le compte à rebours. On va pas
 * remettre pour l'année prochaine ». Éteint : plus de boutons, plus de
 * décompte d'office dans une partie. Le code reste, il suffit de rallumer ici.
 */
export const DECOMPTE_ACTIF = false;

/** Le décompte se montre dans les menus du 15 décembre au 2 janvier (s'il est allumé). */
export function saisonNouvelAn(d = new Date()): boolean {
  if (!DECOMPTE_ACTIF) return false;
  return (d.getMonth() === 11 && d.getDate() >= 15) || (d.getMonth() === 0 && d.getDate() <= 2);
}
