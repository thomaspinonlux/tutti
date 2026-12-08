/**
 * quizzBareme.ts — feat/quiz-bareme
 *
 * Thomas, 08/12 : un client apporte SON quiz, avec SON barème (2 points la
 * bonne réponse, 10 points la devise en luxembourgeois et 5 pour son sens en
 * anglais, 10 points la réponse la plus drôle et 3 pour les autres). La
 * notation habituelle de Tutti (points de la question + bonus de vitesse,
 * réponse libre comparée lettre à lettre) ne sait pas le faire.
 *
 * Une question peut donc porter un BARÈME (colonne `questions.bareme`, JSON).
 * Sans barème, rien ne change.
 *
 *   {
 *     "bonus_vitesse": false,            // points exacts, sans bonus de rapidité
 *     "reponses_visibles": true,         // à la révélation, la salle voit toutes les réponses
 *     "paliers": [                       // du plus payé au moins payé ; le premier qui convient gagne
 *       { "points": 10, "mode": "exact",    "reponses": ["Mir wëlle bleiwe wat mir sinn"] },
 *       { "points": 5,  "mode": "proche",   "reponses": ["We want to remain what we are"] },
 *       { "points": 10, "mode": "contient", "mots": [["luxemb", "letzeb"], ["67"]] },
 *       { "points": 3,  "mode": "tout" },       // toute réponse non vide
 *       { "points": 10, "mode": "animateur" }   // jamais automatique : l'animateur l'attribue
 *     ]
 *   }
 *
 * Modes :
 *   exact     : le texte attendu mot pour mot (seul ou dans une phrase), sans tenir compte de la
 *               casse, des accents ni de la ponctuation. Aucune faute de frappe admise.
 *   proche    : la réponse CONTIENT une des réponses attendues, à une faute de frappe près
 *               (« Schengen » dans « the shengen agreement »).
 *   contient  : chaque groupe de `mots` a au moins un de ses fragments dans la réponse.
 *   tout      : n'importe quelle réponse non vide.
 *   animateur : aucun joueur ne l'obtient seul ; c'est une valeur que l'animateur peut donner.
 *
 * L'animateur peut toujours corriger après coup (voir `corrigerReponse`).
 */

import { levenshtein, normalize } from './quizzMatch.js';

export type ModePalier = 'exact' | 'proche' | 'contient' | 'tout' | 'animateur';

export interface Palier {
  points: number;
  mode: ModePalier;
  reponses?: string[];
  mots?: string[][];
}

export interface Bareme {
  bonus_vitesse: boolean;
  reponses_visibles: boolean;
  paliers: Palier[];
}

const MODES: readonly ModePalier[] = ['exact', 'proche', 'contient', 'tout', 'animateur'];

/** Lit la colonne JSON. Tout ce qui est mal formé est ignoré (null = pas de barème). */
export function lireBareme(brut: unknown): Bareme | null {
  if (!brut || typeof brut !== 'object' || Array.isArray(brut)) return null;
  const b = brut as Record<string, unknown>;
  const paliers: Palier[] = [];
  if (Array.isArray(b.paliers)) {
    for (const p of b.paliers) {
      if (!p || typeof p !== 'object') continue;
      const q = p as Record<string, unknown>;
      const points =
        typeof q.points === 'number' && Number.isFinite(q.points) ? Math.round(q.points) : NaN;
      const mode = MODES.find((m) => m === q.mode);
      if (!mode || Number.isNaN(points) || points <= 0) continue;
      paliers.push({
        points,
        mode,
        reponses: Array.isArray(q.reponses)
          ? q.reponses.filter((r): r is string => typeof r === 'string')
          : [],
        mots: Array.isArray(q.mots)
          ? q.mots
              .filter((g): g is unknown[] => Array.isArray(g))
              .map((g) => g.filter((m): m is string => typeof m === 'string' && m.trim() !== ''))
              .filter((g) => g.length > 0)
          : [],
      });
    }
  }
  paliers.sort((x, y) => y.points - x.points);
  return {
    bonus_vitesse: b.bonus_vitesse !== false,
    reponses_visibles: b.reponses_visibles === true,
    paliers,
  };
}

/**
 * La réponse du joueur contient-elle la réponse attendue, à une faute de
 * frappe près ? On glisse une fenêtre de mots de la taille de l'attendu.
 * Un attendu court (moins de 5 lettres, ou un nombre) doit être exact : sinon
 * « 2003 » passerait pour « 2002 ».
 */
export function contientApprox(soumis: string, attendu: string): boolean {
  const s = normalize(soumis);
  const a = normalize(attendu);
  if (!s || !a) return false;
  const ms = s.split(' ');
  const ma = a.split(' ');
  const strict = a.replace(/ /g, '').length < 5 || /\d/.test(a);
  const collee = a.replace(/ /g, '');
  for (let largeur = Math.max(1, ma.length - 1); largeur <= ma.length + 1; largeur++) {
    for (let i = 0; i + largeur <= ms.length; i++) {
      const fenetre = ms.slice(i, i + largeur).join(' ');
      if (fenetre === a || fenetre.replace(/ /g, '') === collee) return true;
      if (strict) continue;
      const d = levenshtein(fenetre, a);
      if (d / Math.max(fenetre.length, a.length) < 0.2) return true;
    }
  }
  return false;
}

function convient(palier: Palier, soumis: string): boolean {
  const s = normalize(soumis);
  if (!s) return false;
  switch (palier.mode) {
    case 'tout':
      return true;
    case 'animateur':
      return false;
    case 'exact':
      // Le texte attendu, mot pour mot, seul ou au milieu d'une phrase.
      return (palier.reponses ?? []).some((r) => {
        const a = normalize(r);
        return a !== '' && ` ${s} `.includes(` ${a} `);
      });
    case 'proche':
      return (palier.reponses ?? []).some((r) => contientApprox(soumis, r));
    case 'contient': {
      const groupes = palier.mots ?? [];
      const colle = s.replace(/ /g, '');
      return (
        groupes.length > 0 &&
        groupes.every((g) => g.some((m) => colle.includes(normalize(m).replace(/ /g, ''))))
      );
    }
  }
}

/** Points du palier le plus payé qui convient (0 si aucun). */
export function pointsDuBareme(bareme: Bareme, soumis: string): number {
  for (const p of bareme.paliers) if (convient(p, soumis)) return p.points;
  return 0;
}

/** Valeurs que l'animateur peut donner à une réponse, de la plus haute à 0. */
export function pointsPossibles(bareme: Bareme | null, pointsQuestion: number): number[] {
  const valeurs = new Set<number>([0]);
  if (bareme && bareme.paliers.length > 0) for (const p of bareme.paliers) valeurs.add(p.points);
  else valeurs.add(pointsQuestion);
  return [...valeurs].sort((x, y) => y - x);
}
