/**
 * appleMusic.ts — client des routes /api/auth/apple/* (feat/apple-music étape 4).
 *
 * Le developer token (JWT app-level) est minté côté backend ; MusicKit JS s'en
 * sert pour s'initialiser + appeler l'Apple Music API. Le Music User Token
 * (compte abonné du host) est obtenu côté navigateur via MusicKit.authorize()
 * puis persité via connectAppleMusic().
 */

import { api } from './api.js';
import {
  interdireLaDeconnexionChezApple,
  loadMusicKitSdk,
  oublierLeCompteAppleDuNavigateur,
  type MusicKitInstance,
} from './musickitLoader.js';
import { borner } from './borner.js';
import { supportsNativeAppleMusic } from './platform.js';
import { nativeMusicKit } from './nativeMusicKit.js';

export async function getAppleDeveloperToken(): Promise<{ token: string; expires_at: string }> {
  return api('/api/auth/apple/developer-token');
}

export interface AppleMusicStatus {
  connected: boolean;
  configured: boolean;
  account_email: string | null;
  expires_at: string | null;
  connected_at: string | null;
}

export async function getAppleMusicStatus(): Promise<AppleMusicStatus> {
  return api('/api/auth/apple/status');
}

export async function connectAppleMusic(
  musicUserToken: string,
): Promise<{ ok: boolean; expires_at: string }> {
  return api('/api/auth/apple/connect', {
    method: 'POST',
    body: { music_user_token: musicUserToken },
  });
}

export async function disconnectAppleMusic(): Promise<void> {
  await api('/api/auth/apple/disconnect', { method: 'DELETE' });
}

export interface ApplePublicTokens {
  developer_token: string;
  developer_token_expires_at: string;
  music_user_token: string;
  music_user_token_expires_at: string | null;
}

/** feat/tv-audio-output — tokens pour la TV publique (gated session active). */
export async function getApplePublicTokens(workspaceId: string): Promise<ApplePublicTokens> {
  return api(`/api/auth/apple/token-public/${encodeURIComponent(workspaceId)}`);
}

// ─── fix/fenetre-apple-dans-le-clic (29/11) ─────────────────────────────────
//
// Thomas, en pleine soirée : « je clique sur Re-signer, ça marche pas, rien ne
// se passe ». Au clic, on chargeait d'abord le jeton développeur, puis le
// lecteur Apple, puis on le configurait, et SEULEMENT ENSUITE on demandait la
// fenêtre de connexion Apple. Safari n'accepte une fenêtre que si elle s'ouvre
// dans le clic lui-même : après ces attentes, il la bloque, sans un mot, et la
// promesse d'Apple ne répond jamais. Bouton grisé pour toujours, aucun message.
//
// Désormais le lecteur est préparé À L'OUVERTURE DE LA PAGE. Au clic, la
// demande de fenêtre part immédiatement, sans rien attendre avant. Et la
// demande est bornée : si rien ne revient, on le dit et on explique quoi faire.

let preparation: Promise<MusicKitInstance> | null = null;
let lecteurPret: MusicKitInstance | null = null;

/** Vrai dans la coque iPhone/iPad : la connexion passe par iOS, sans fenêtre. */
export function connexionAppleParLeTelephone(): boolean {
  return supportsNativeAppleMusic() && nativeMusicKit.isAvailable();
}

/**
 * Prépare le lecteur Apple du navigateur (jeton développeur, script, réglage).
 * À appeler à l'ouverture de la page, pour que le clic n'ait plus rien à
 * attendre.
 *
 * `nouveauCompte` : repart d'un lecteur qui ne connaît AUCUN compte, pour que
 * la prochaine fenêtre demande bien quel compte signer. On oublie le compte
 * dans le navigateur seulement — JAMAIS de `unauthorize()`, qui fait annuler
 * le jeton par Apple (voir interdireLaDeconnexionChezApple).
 */
export async function preparerLecteurApple(nouveauCompte = false): Promise<void> {
  if (connexionAppleParLeTelephone()) return;
  if (nouveauCompte) {
    oublierLeCompteAppleDuNavigateur();
    preparation = null;
    lecteurPret = null;
  }
  if (!preparation) {
    const enCours = (async () => {
      const { token } = await getAppleDeveloperToken();
      const MusicKit = await loadMusicKitSdk();
      const music = await MusicKit.configure({
        developerToken: token,
        app: { name: 'Tutti', build: '1.0.0' },
      });
      interdireLaDeconnexionChezApple(music);
      return music;
    })();
    preparation = enCours;
    // Un échec ne doit pas condamner les essais suivants.
    enCours.catch(() => {
      if (preparation === enCours) preparation = null;
    });
  }
  const attendue = preparation;
  const music = await attendue;
  // Une préparation plus récente a pu être lancée entre-temps : elle seule compte.
  if (preparation === attendue) lecteurPret = music;
}

/** Temps laissé pour taper l'identifiant Apple et le code de vérification. */
const DELAI_FENETRE_APPLE_MS = 180_000;

/**
 * Demande à Apple un jeton d'écoute pour le compte que la personne signe.
 * À appeler depuis un CLIC. Si le lecteur est prêt, la fenêtre est demandée
 * dans le clic, avant toute attente.
 */
async function demanderJetonApple(compteSuivant: boolean): Promise<string> {
  if (compteSuivant && connexionAppleParLeTelephone()) {
    // Dans l'app, iOS ne connaît qu'UN compte Apple : celui de l'appareil. Le
    // poser sur une ligne du parc mettrait le même abonnement sur plusieurs
    // lignes, et deux parties se couperaient le son.
    throw new Error(
      "Dans l'app, cette connexion prendrait le compte Apple de cet appareil. Ajoutez ou re-signez un compte du parc depuis un navigateur (Safari ou Chrome), sur tuttiparty.app.",
    );
  }
  if (connexionAppleParLeTelephone()) {
    const { token } = await getAppleDeveloperToken();
    const { userToken } = await nativeMusicKit.getUserToken(token);
    if (!userToken) throw new Error('Autorisation Apple Music annulée.');
    return userToken;
  }
  // PAS d'attente ici quand le lecteur est prêt : c'est ce qui garde la
  // fenêtre « dans le clic ». Sinon (page à peine ouverte) on prépare d'abord,
  // au risque que le navigateur bloque — le message ci-dessous le dira.
  if (!lecteurPret) await preparerLecteurApple(compteSuivant);
  const music = lecteurPret;
  if (!music) throw new Error("Le lecteur Apple Music ne s'est pas chargé. Rechargez la page.");
  let jeton: string;
  try {
    jeton = await borner(music.authorize(), DELAI_FENETRE_APPLE_MS, 'Connexion Apple');
  } catch (err: unknown) {
    const detail = (err as Error)?.message ?? '';
    throw new Error(
      detail.includes('pas de réponse')
        ? "La fenêtre de connexion Apple n'a rien renvoyé. Si aucune fenêtre ne s'est ouverte, votre navigateur bloque les fenêtres pop-up : autorisez-les pour tuttiparty.app, rechargez la page et recommencez."
        : `Connexion Apple Music annulée ou refusée${detail ? ` (${detail})` : ''}. Si aucune fenêtre ne s'est ouverte, autorisez les fenêtres pop-up pour tuttiparty.app.`,
    );
  }
  if (!jeton) throw new Error('Connexion Apple Music annulée.');
  if (compteSuivant) {
    // Prêt pour le compte suivant : nouveau lecteur sans compte, sans rien
    // annuler chez Apple. Le jeton qu'on vient d'obtenir reste valide.
    await preparerLecteurApple(true).catch(() => undefined);
  }
  return jeton;
}

/**
 * Connexion interactive Apple Music : charge MusicKit, configure avec le
 * developer token, ouvre le popup Apple (MusicKit.authorize) où le host se
 * logue avec son compte abonné, puis persiste le Music User Token via
 * /connect. À appeler depuis un CLIC utilisateur (popup bloqué sinon).
 */
export async function authorizeAppleMusic(): Promise<{ expires_at: string }> {
  // Coque native : dialogue d'autorisation iOS, sans fenêtre web. Navigateur :
  // fenêtre Apple demandée dans le clic (voir demanderJetonApple).
  return connectAppleMusic(await demanderJetonApple(false));
}

// ─── feat/parc-comptes-apple ────────────────────────────────────────────────
//
// Parc de comptes Apple Music partagés : un abonnement ne porte qu'un flux,
// donc N soirées en parallèle demandent N comptes. Réservé au propriétaire.
//
// AUCUN MOT DE PASSE NE TRANSITE : Apple ne délivre de Music User Token que
// par MusicKit.authorize(), c'est-à-dire une connexion faite par une personne
// dans la fenêtre Apple. On ne récupère et ne conserve que ce jeton.

export interface CompteApple {
  id: string;
  libelle: string;
  account_email: string | null;
  actif: boolean;
  expires_at: string | null;
  verifie_le: string | null;
  created_at: string;
  /** Partie qui occupe ce compte en ce moment, null s'il est libre. */
  occupe_par: { id: string; nom: string } | null;
  /**
   * Réponse d'Apple au contrôle du jeton, fait à l'ouverture de la page :
   * « refuse » = à re-signer. Absent sur un serveur d'avant le 29/11.
   */
  etat_jeton?: 'valide' | 'refuse' | 'inconnu';
}

export interface EtatParc {
  total: number;
  occupes: number;
  disponibles: number;
}

export async function listerComptesApple(): Promise<{
  comptes: CompteApple[];
  etat: EtatParc;
}> {
  return api('/api/comptes-apple');
}

/**
 * Ajoute un compte au parc. Ouvre la fenêtre Apple : la personne s'y connecte
 * AVEC LE COMPTE À ENREGISTRER, et seul le jeton nous revient.
 * À appeler depuis un CLIC (sinon la fenêtre est bloquée par le navigateur).
 */
export async function ajouterCompteApple(
  libelle: string,
  accountEmail?: string,
): Promise<{ compte: CompteApple; etat: EtatParc }> {
  // La connexion précédente est fermée à la préparation de la page, sinon
  // Apple re-signerait le MÊME compte et on l'enregistrerait deux fois.
  const musicUserToken = await demanderJetonApple(true);
  return api('/api/comptes-apple', {
    method: 'POST',
    body: {
      libelle,
      music_user_token: musicUserToken,
      ...(accountEmail ? { account_email: accountEmail } : {}),
    },
  });
}

/** Comptes du parc qu'Apple refuse : alimente le bandeau du tableau de bord. */
export async function comptesAppleARessigner(): Promise<{ comptes: string[] }> {
  return api('/api/comptes-apple/a-resigner');
}

export async function majCompteApple(
  id: string,
  champs: { libelle?: string; actif?: boolean },
): Promise<{ etat: EtatParc }> {
  return api(`/api/comptes-apple/${encodeURIComponent(id)}`, { method: 'PATCH', body: champs });
}

/** Re-signature : le jeton Apple a expiré, on en repose un neuf sur ce compte. */
export async function resignerCompteApple(id: string): Promise<{ etat: EtatParc }> {
  const musicUserToken = await demanderJetonApple(true);
  return api(`/api/comptes-apple/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    // Un compte re-signé repart en service : il avait pu être mis de côté
    // parce que son ancien jeton était refusé par Apple.
    body: { music_user_token: musicUserToken, actif: true },
  });
}

export async function supprimerCompteApple(id: string): Promise<{ etat: EtatParc }> {
  return api(`/api/comptes-apple/${encodeURIComponent(id)}`, { method: 'DELETE' });
}
