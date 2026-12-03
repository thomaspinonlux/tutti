/**
 * Constantes partagées frontend + backend.
 */

/**
 * Taille de manche par défaut (nombre de morceaux JOUÉS dans un round) quand
 * la playlist n'a pas de `default_session_size`. Source UNIQUE pour le backend
 * (enforcement du pick + sérialiseur `getEffectiveRoundTrackCount`) ET le
 * frontend (cap d'affichage pré-lancement). Règle absolue : une manche joue au
 * plus ce nombre de titres — jamais la taille brute du pool de la playlist.
 */
export const DEFAULT_SESSION_SIZE = 15;

/**
 * Couleurs des équipes, dans l'ordre d'attribution. Source unique : l'écran de
 * création de partie (frontend) et l'ajout d'une équipe en cours de partie
 * (backend) piochent dans la même liste. Au-delà de la dernière, on reprend au
 * début.
 */
export const COULEURS_EQUIPES = [
  '#00f0ff',
  '#00e5a3',
  '#e11d48',
  '#ffe600',
  '#7928ca',
  '#e89a64',
  '#2f7fc1',
  '#1fb5a3',
  '#8b5a2b',
  '#d94a4a',
  '#7b68ee',
  '#3cb371',
  '#ff8fab',
  '#a0a0a0',
  '#f5f5dc',
] as const;
