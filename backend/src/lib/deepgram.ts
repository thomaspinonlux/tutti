/**
 * deepgram.ts — feat/voice-cascade-l1-l2
 *
 * Client Deepgram Nova-3 pour la reconnaissance vocale Tutti.
 *
 * Nova-3 + Keyterm Prompting : modèle multilingue (~300ms latence sur ~10s
 * audio, vs 2-5s pour Whisper). Le Keyterm Prompting boost la reconnaissance
 * sur les termes "musique" (titres + artistes) en passant ces termes au modèle
 * comme contexte. Améliore drastiquement le match "Laïk a préyeur" → "Like a
 * Prayer" via les keyterms ["Madonna", "Like a Prayer"].
 *
 * Endpoint : https://api.deepgram.com/v1/listen
 *
 * Auth : DEEPGRAM_API_KEY dans les env vars Railway.
 *
 * Fallback : si Deepgram échoue (réseau / quota / erreur), le caller décide
 * de basculer sur Whisper (cf. /voice-transcribe-deepgram qui chainera).
 */

import { createHash } from 'node:crypto';

const DEEPGRAM_URL = 'https://api.deepgram.com/v1/listen';
const DEEPGRAM_MODEL = process.env.DEEPGRAM_MODEL ?? 'nova-3';
const DEEPGRAM_TIMEOUT_MS = 8_000;

export class DeepgramError extends Error {
  constructor(
    public readonly code: 'CONFIG_MISSING' | 'API_ERROR' | 'INVALID_AUDIO' | 'TIMEOUT',
    message: string,
  ) {
    super(message);
    this.name = 'DeepgramError';
  }
}

export interface DeepgramTranscribeArgs {
  audio: Buffer;
  /** MIME audio (audio/webm, audio/mp4, audio/ogg…). */
  contentType: string;
  /**
   * Code langue Deepgram. Pour Nova-3 multilingue, "multi" couvre EN+FR
   * (+autres) sans avoir à choisir. Override possible via env DEEPGRAM_LANGUAGE.
   */
  language?: string;
  /**
   * Keyterms à passer au modèle (Keyterm Prompting). Boost la précision sur
   * ces termes spécifiques. Ex: [track.title, track.artist] → titre + nom de
   * l'artiste reconnus même avec accent fort.
   */
  keyterms?: string[];
}

export interface DeepgramTranscribeResult {
  text: string;
  /** Confidence Deepgram (0-1) — utile pour debug, pas pour la décision. */
  confidence: number;
}

/**
 * Construit l'URL Deepgram avec les query params (model, language, keyterms…).
 * Les keyterms sont passés en multiples `?keyterm=foo&keyterm=bar` (limite ~50
 * keyterms par requête, on en envoie 2 = titre + artiste).
 */
function buildUrl(args: { language: string; keyterms: string[] }): string {
  const params = new URLSearchParams();
  params.set('model', DEEPGRAM_MODEL);
  params.set('language', args.language);
  params.set('smart_format', 'true');
  // Punctuation false → réduit les artefacts qui perturbent le matching fuzzy.
  params.set('punctuate', 'false');
  for (const kt of args.keyterms) {
    if (kt && kt.length > 1) params.append('keyterm', kt);
  }
  return `${DEEPGRAM_URL}?${params.toString()}`;
}

/**
 * Transcrit un buffer audio via Deepgram Nova-3. Lève DeepgramError sur
 * échec (le caller fallback alors sur Whisper si pertinent).
 */
export async function transcribeWithDeepgram(
  args: DeepgramTranscribeArgs,
): Promise<DeepgramTranscribeResult> {
  const apiKey = process.env.DEEPGRAM_API_KEY;
  if (!apiKey) {
    throw new DeepgramError('CONFIG_MISSING', 'DEEPGRAM_API_KEY non défini côté serveur');
  }

  const language = args.language ?? process.env.DEEPGRAM_LANGUAGE ?? 'multi';
  const keyterms = (args.keyterms ?? []).slice(0, 50);
  const url = buildUrl({ language, keyterms });

  const sizeKb = Math.round((args.audio?.byteLength ?? 0) / 1024);
  const startMs = Date.now();
  console.info(
    `[Deepgram] ⏱  transcribe start | model=${DEEPGRAM_MODEL} | size=${sizeKb}KB | lang=${language} | keyterms=${JSON.stringify(keyterms)}`,
  );

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), DEEPGRAM_TIMEOUT_MS);

  let res: Response;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Token ${apiKey}`,
        'Content-Type': args.contentType || 'audio/webm',
      },
      body: new Uint8Array(args.audio.buffer, args.audio.byteOffset, args.audio.byteLength),
      signal: controller.signal,
    });
  } catch (err) {
    clearTimeout(timeout);
    if ((err as { name?: string })?.name === 'AbortError') {
      throw new DeepgramError('TIMEOUT', `Deepgram timeout après ${DEEPGRAM_TIMEOUT_MS}ms`);
    }
    throw new DeepgramError(
      'API_ERROR',
      `Deepgram unreachable: ${err instanceof Error ? err.message : 'unknown'}`,
    );
  }
  // fix/reponse-qui-traine — LE DÉLAI DE GARDE COUVRE AUSSI LA LECTURE.
  // Il était désarmé dès l'arrivée des en-têtes : un service qui répond puis
  // laisse traîner le corps échappait à la limite, et le téléphone du joueur
  // restait sur « analyse ».
  if (res.status === 400) {
    const detail = await res.text().catch(() => '');
    clearTimeout(timeout);
    throw new DeepgramError('INVALID_AUDIO', `Audio invalide: ${detail.slice(0, 200)}`);
  }
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    clearTimeout(timeout);
    throw new DeepgramError('API_ERROR', `Deepgram API ${res.status}: ${detail.slice(0, 200)}`);
  }

  // Réponse Deepgram : { results: { channels: [{ alternatives: [{ transcript, confidence }] }] } }
  let json: unknown;
  try {
    json = await res.json();
  } catch (err) {
    clearTimeout(timeout);
    throw new DeepgramError(
      'API_ERROR',
      `Deepgram JSON parse failed: ${err instanceof Error ? err.message : 'unknown'}`,
    );
  }
  clearTimeout(timeout);
  const alt = (
    json as {
      results?: {
        channels?: Array<{
          alternatives?: Array<{ transcript?: string; confidence?: number }>;
        }>;
      };
    }
  )?.results?.channels?.[0]?.alternatives?.[0];

  const text = (alt?.transcript ?? '').trim();
  const confidence = typeof alt?.confidence === 'number' ? alt.confidence : 0;

  const elapsedMs = Date.now() - startMs;
  console.info(
    `[Deepgram] ✓ transcribe done | latency=${elapsedMs}ms | conf=${confidence.toFixed(2)} | text="${text.slice(0, 80)}${text.length > 80 ? '…' : ''}"`,
  );

  return { text, confidence };
}

// ── Écoute en direct (06/12) ─────────────────────────────────────────────
//
// Jusqu'ici l'appareil envoyait son enregistrement APRÈS le relâchement, puis
// le serveur le faisait transcrire. En direct, l'appareil ouvre une ligne vers
// Deepgram dès l'appui et lui envoie le son au fil de la parole : au
// relâchement, le texte est déjà là.
//
// LA CLÉ NE QUITTE JAMAIS LE SERVEUR. L'appareil reçoit un jeton TEMPORAIRE
// (deux minutes) qui ne sert qu'à écouter. Si Deepgram refuse d'en émettre un
// (clé sans le rôle « Member » → 403), l'appelant le dit et l'appareil garde
// l'ancienne voie : le fichier envoyé au relâchement.

/** Durée de vie du jeton : une réponse et sa marge, pas davantage. */
export const ECOUTE_JETON_S = 120;
const DEEPGRAM_GRANT_URL = 'https://api.deepgram.com/v1/auth/grant';
const DELAI_JETON_MS = 4_000;

/**
 * Adresse de l'écoute en direct : son brut 16 kHz mono 16 bits.
 *
 * Langue : CELLE DE LA SOIRÉE (« fr » le plus souvent), pas « multi ». Mesuré le
 * 06/12 sur 360 réponses, même son par les deux voies : en direct, « multi »
 * reconnaît 155 réponses, « fr » 205 — sur une réponse courte, « multi » se
 * trompe de langue (textes vides, écriture arabe pour « Vanilla Ice »).
 *
 * Mots-clés : voir `aideEcoute`. Jamais le seul titre du morceau en cours.
 */
export function urlEcouteDirecte(args: { langue: string; motsCles: readonly string[] }): string {
  const p = new URLSearchParams();
  p.set('model', 'nova-3');
  p.set('language', args.langue);
  p.set('smart_format', 'true');
  p.set('punctuate', 'true');
  p.set('interim_results', 'true');
  p.set('encoding', 'linear16');
  p.set('sample_rate', '16000');
  p.set('channels', '1');
  for (const m of args.motsCles) p.append('keyterm', m);
  return `wss://api.deepgram.com/v1/listen?${p.toString()}`;
}

/** Langue d'écoute en direct : la langue de la soirée si Deepgram la connaît, sinon « fr ». */
export function langueEcouteDirecte(langueSoiree: string | null | undefined): string {
  const l = (langueSoiree ?? '').trim().toLowerCase();
  return l === 'fr' || l === 'en' ? l : 'fr';
}

/**
 * Plafonds de l'aide. Deepgram refuse une écoute au-delà de 500 « tokens » de
 * mots-clés (mesuré : 80 termes / 1 076 caractères refusés ; 37 termes /
 * 440 caractères acceptés sur 720 écoutes). On reste en dessous des deux.
 */
export const AIDE_MAX_CARACTERES = 400;
export const AIDE_MAX_TERMES = 36;
const AIDE_MAX_TERME = 60;

export interface MorceauAide {
  titre: string;
  artiste: string;
}

/** Rang stable d'un élément pour une graine donnée : même graine, même ordre. */
function rang(graine: string, cle: string): string {
  return createHash('sha256').update(`${graine}|${cle}`).digest('hex');
}

/**
 * L'AIDE QUI NE DONNE PAS LA RÉPONSE (Thomas, 06/12).
 *
 * L'adresse d'écoute part chez l'appareil : un joueur qui la lirait ne doit pas
 * y trouver la réponse seule. On y met le titre et l'artiste du morceau en
 * cours NOYÉS parmi ceux d'autres morceaux de la même playlist (même genre,
 * donc impossibles à écarter d'un coup d'œil), dans un ordre mêlé.
 *
 * La liste est FIXE pour un même morceau (graine = manche + morceau) : appuyer
 * plusieurs fois redonne la même liste, on ne peut donc pas croiser plusieurs
 * listes pour isoler la réponse.
 *
 * Mesuré le 06/12 (360 réponses, ancienne voie 307) : direct « fr » sans aide
 * 205, avec une aide de 32 à 37 termes 292.
 */
export function aideEcoute(args: {
  courant: MorceauAide;
  autres: readonly MorceauAide[];
  graine: string;
}): string[] {
  const termes: string[] = [];
  const vus = new Set<string>();
  let total = 0;
  const ajouter = (terme: string, obligatoire: boolean): boolean => {
    const t = terme.replace(/\s+/g, ' ').trim();
    if (!t) return true;
    const cle = t.toLowerCase();
    if (vus.has(cle)) return true;
    if (!obligatoire && t.length > AIDE_MAX_TERME) return true;
    if (termes.length >= AIDE_MAX_TERMES || total + t.length > AIDE_MAX_CARACTERES) return false;
    vus.add(cle);
    termes.push(t);
    total += t.length;
    return true;
  };
  ajouter(args.courant.titre, true);
  ajouter(args.courant.artiste, true);
  // Sans le morceau en cours, l'aide ne sert à rien : on n'en met aucune.
  if (termes.length === 0) return [];

  const leurres = [...args.autres]
    .filter(
      (m) =>
        m.titre.trim().toLowerCase() !== args.courant.titre.trim().toLowerCase() ||
        m.artiste.trim().toLowerCase() !== args.courant.artiste.trim().toLowerCase(),
    )
    .map((m) => ({ m, r: rang(args.graine, `${m.titre}\u0000${m.artiste}`) }))
    .sort((x, y) => (x.r < y.r ? -1 : x.r > y.r ? 1 : 0));
  for (const { m } of leurres) {
    // Un morceau entre en entier (titre ET artiste) ou pas du tout.
    const avant = termes.length;
    const avantTotal = total;
    const okTitre = ajouter(m.titre, false);
    const okArtiste = okTitre && ajouter(m.artiste, false);
    if (!okTitre || !okArtiste) {
      for (const t of termes.splice(avant)) vus.delete(t.toLowerCase());
      total = avantTotal;
      if (termes.length >= AIDE_MAX_TERMES) break;
    }
  }
  return termes
    .map((t) => ({ t, r: rang(args.graine, t.toLowerCase()) }))
    .sort((x, y) => (x.r < y.r ? -1 : x.r > y.r ? 1 : 0))
    .map((x) => x.t);
}

export type EcouteDirecte =
  | { ok: true; url: string; jeton: string; expireDansS: number }
  | { ok: false; raison: 'SANS_CLE' | 'CLE_REFUSEE' | 'INDISPONIBLE'; statut?: number };

/** Demande à Deepgram un jeton temporaire pour une écoute en direct à l'adresse `url`. */
export async function ouvrirEcouteDirecte(url: string): Promise<EcouteDirecte> {
  const apiKey = process.env.DEEPGRAM_API_KEY;
  if (!apiKey) return { ok: false, raison: 'SANS_CLE' };

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), DELAI_JETON_MS);
  try {
    const res = await fetch(DEEPGRAM_GRANT_URL, {
      method: 'POST',
      headers: { Authorization: `Token ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ttl_seconds: ECOUTE_JETON_S }),
      signal: controller.signal,
    });
    if (!res.ok) {
      // 401 / 403 : la clé n'a pas le droit d'émettre un jeton (rôle « Member »
      // au minimum). On le dit en clair dans le journal, sans rien du corps.
      const refusee = res.status === 401 || res.status === 403;
      console.error(
        `[Deepgram] jeton d'écoute refusé | statut=${res.status}${refusee ? ' | la clé doit avoir le rôle « Member » au minimum' : ''}`,
      );
      return { ok: false, raison: refusee ? 'CLE_REFUSEE' : 'INDISPONIBLE', statut: res.status };
    }
    const j = (await res.json()) as { access_token?: unknown; expires_in?: unknown };
    if (typeof j.access_token !== 'string' || !j.access_token) {
      console.error("[Deepgram] jeton d'écoute absent de la réponse");
      return { ok: false, raison: 'INDISPONIBLE' };
    }
    return {
      ok: true,
      url,
      jeton: j.access_token,
      expireDansS: typeof j.expires_in === 'number' ? j.expires_in : ECOUTE_JETON_S,
    };
  } catch (err) {
    console.error(
      "[Deepgram] jeton d'écoute impossible :",
      (err as { name?: string })?.name === 'AbortError'
        ? `délai dépassé (${DELAI_JETON_MS} ms)`
        : err instanceof Error
          ? err.message
          : err,
    );
    return { ok: false, raison: 'INDISPONIBLE' };
  } finally {
    clearTimeout(timeout);
  }
}
