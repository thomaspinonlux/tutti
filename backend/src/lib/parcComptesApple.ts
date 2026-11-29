/**
 * parcComptesApple.ts — feat/parc-comptes-apple
 *
 * Thomas : « on enregistre les identifiants des comptes apple dans le système
 * pour que 6 parties puissent être faites simultanément ».
 *
 * UN ABONNEMENT APPLE MUSIC = UN FLUX. Deux soirées ne peuvent pas se partager
 * le même compte : la seconde couperait le son de la première. Ce module tient
 * le parc et en réserve un compte par session, puis le libère à la fin.
 *
 * Au-delà du nombre de comptes, on REFUSE le lancement avec un message clair,
 * plutôt que de laisser deux bars se voler la musique.
 *
 * RAPPEL — aucun mot de passe n'est stocké nulle part. Apple ne délivre de
 * Music User Token que par `music.authorize()`, donc par une connexion faite
 * par une personne dans la fenêtre Apple. Le parc conserve ce jeton.
 */
import { prisma } from './prisma.js';
import { getAppleDeveloperToken } from './appleDeveloperToken.js';
import { getNotificationRecipients, sendNotificationEmail } from './email.js';

export class ParcCompletError extends Error {
  readonly code = 'PARC_APPLE_COMPLET';
  constructor(
    readonly comptesTotal: number,
    readonly comptesOccupes: number,
    /** Refus parce que le dernier compte libre est gardé pour le propriétaire. */
    readonly gardePourProprietaire = false,
  ) {
    super(
      comptesTotal === 0
        ? "Aucun compte Apple Music n'est enregistré : ajoutez-en un depuis le back-office."
        : gardePourProprietaire
          ? 'Toutes les parties clientes possibles sont déjà en cours. Réessaie dans un moment.'
          : `Les ${comptesTotal} comptes Apple Music sont déjà utilisés par ${comptesOccupes} parties en cours.`,
    );
  }
}

/** Sessions qui immobilisent un compte : tout ce qui n'est pas terminé. */
const SESSIONS_VIVANTES = ['WAITING', 'PLAYING'] as const;

/**
 * Réserve un compte libre pour la session, ou renvoie celui déjà réservé.
 *
 * La réservation est faite dans une transaction SERIALIZABLE : deux salles qui
 * lancent à la même seconde ne peuvent pas se voir attribuer le même compte.
 */
export async function reserverCompteApple(
  sessionId: string,
  options: {
    /**
     * feat/reservation-de-creneaux — Thomas : « on garde un compte disponible
     * pour la brasserie ». Vrai pour une partie CLIENT : elle ne peut pas
     * prendre le DERNIER compte libre, qui reste au propriétaire.
     */
    garderUnPourLeProprietaire?: boolean;
  } = {},
): Promise<{
  id: string;
  libelle: string;
  music_user_token: string;
}> {
  return prisma.$transaction(
    async (tx) => {
      const session = await tx.session.findUnique({
        where: { id: sessionId },
        select: { apple_music_account_id: true },
      });
      // Déjà servie : on rend le même compte, sans en consommer un second.
      if (session?.apple_music_account_id) {
        const dejaLa = await tx.appleMusicAccount.findUnique({
          where: { id: session.apple_music_account_id },
          select: { id: true, libelle: true, music_user_token: true, actif: true },
        });
        if (dejaLa?.actif) return dejaLa;
      }

      const occupes = await tx.session.findMany({
        where: {
          status: { in: [...SESSIONS_VIVANTES] },
          apple_music_account_id: { not: null },
          id: { not: sessionId },
        },
        select: { apple_music_account_id: true },
      });
      const prisIds = occupes
        .map((s) => s.apple_music_account_id)
        .filter((v): v is string => v !== null);

      const libre = await tx.appleMusicAccount.findFirst({
        where: { actif: true, id: { notIn: prisIds } },
        orderBy: { created_at: 'asc' },
        select: { id: true, libelle: true, music_user_token: true },
      });
      if (!libre) {
        const total = await tx.appleMusicAccount.count({ where: { actif: true } });
        throw new ParcCompletError(total, prisIds.length);
      }
      if (options.garderUnPourLeProprietaire) {
        const libres = await tx.appleMusicAccount.count({
          where: { actif: true, id: { notIn: prisIds } },
        });
        if (libres <= 1) {
          const total = await tx.appleMusicAccount.count({ where: { actif: true } });
          throw new ParcCompletError(total, prisIds.length, true);
        }
      }

      await tx.session.update({
        where: { id: sessionId },
        data: { apple_music_account_id: libre.id },
      });
      return libre;
    },
    { isolationLevel: 'Serializable' },
  );
}

/** Libère le compte d'une session terminée : il redevient disponible. */
export async function libererCompteApple(sessionId: string): Promise<void> {
  await prisma.session.updateMany({
    where: { id: sessionId, apple_music_account_id: { not: null } },
    data: { apple_music_account_id: null },
  });
}

/** Combien de parties peuvent encore démarrer maintenant. */
export async function etatDuParc(): Promise<{
  total: number;
  occupes: number;
  disponibles: number;
}> {
  const total = await prisma.appleMusicAccount.count({ where: { actif: true } });
  const occupes = await prisma.session.count({
    where: {
      status: { in: [...SESSIONS_VIVANTES] },
      apple_music_account_id: { not: null },
    },
  });
  return { total, occupes, disponibles: Math.max(0, total - occupes) };
}

// ─── fix/jetons-du-parc-controles (29/11) ───────────────────────────────────
//
// Soirée du 28/11 : Thomas anime depuis Safari, et le site lui demande de se
// connecter à Apple alors que le parc existe « pour que les gens puissent
// jouer ». Contrôle fait auprès d'Apple : QUATRE jetons du parc sur cinq
// étaient refusés (403 Invalid authentication). Le serveur donnait le plus
// ancien compte libre — un jeton mort — sans jamais l'avoir vérifié depuis sa
// saisie. Le bar passe par l'app iPad, qui n'emploie pas ces jetons : personne
// ne pouvait le voir.
//
// Règle désormais : UN JETON N'EST DONNÉ À UNE PARTIE QUE SI APPLE L'ACCEPTE.
// Un jeton refusé met son compte de côté, et la partie reçoit le suivant.

export type EtatJeton = 'valide' | 'refuse' | 'inconnu';

/** Un jeton accepté n'est pas redemandé à Apple pendant ce délai. */
const VALIDITE_DU_CONTROLE_MS = 10 * 60 * 1000;
const controles = new Map<string, { etat: EtatJeton; a: number }>();

/**
 * Demande à Apple si ce jeton d'écoute est encore accepté.
 *   200       → « valide »
 *   401 / 403 → « refuse » : jeton révoqué ou expiré, il faut re-signer
 *   autre     → « inconnu » : panne passagère d'Apple ou du réseau. On ne
 *               condamne JAMAIS un compte sur une panne.
 */
export async function controlerJetonApple(
  musicUserToken: string,
  opts: { frais?: boolean } = {},
): Promise<EtatJeton> {
  // Une panne (« inconnu ») n'est jamais gardée : on redemande à Apple.
  const connu = controles.get(musicUserToken);
  if (
    !opts.frais &&
    connu &&
    connu.etat !== 'inconnu' &&
    Date.now() - connu.a < VALIDITE_DU_CONTROLE_MS
  ) {
    return connu.etat;
  }
  let etat: EtatJeton = 'inconnu';
  try {
    const { token } = getAppleDeveloperToken();
    const r = await fetch('https://api.music.apple.com/v1/me/storefront', {
      headers: { Authorization: `Bearer ${token}`, 'Music-User-Token': musicUserToken },
      signal: AbortSignal.timeout(6000),
    });
    if (r.ok) etat = 'valide';
    else if (r.status === 401 || r.status === 403) etat = 'refuse';
  } catch {
    etat = 'inconnu';
  }
  controles.set(musicUserToken, { etat, a: Date.now() });
  return etat;
}

/**
 * Réserve un compte du parc DONT LE JETON EST ACCEPTÉ PAR APPLE.
 *
 * Le contrôle se fait hors de la transaction de réservation (un appel réseau
 * n'a rien à faire dans une transaction) : on réserve, on contrôle, et si Apple
 * refuse on met le compte de côté, on libère la partie et on recommence avec
 * le suivant. Borné au nombre de comptes du parc.
 */
export async function reserverCompteAppleControle(
  sessionId: string,
  options: { garderUnPourLeProprietaire?: boolean } = {},
): Promise<{ id: string; libelle: string; music_user_token: string }> {
  const maximum = (await prisma.appleMusicAccount.count({ where: { actif: true } })) + 1;
  for (let essai = 0; essai < maximum; essai += 1) {
    const compte = await reserverCompteApple(sessionId, options);
    const etat = await controlerJetonApple(compte.music_user_token);
    if (etat !== 'refuse') {
      if (etat === 'valide') {
        await prisma.appleMusicAccount
          .updateMany({ where: { id: compte.id }, data: { verifie_le: new Date() } })
          .catch(() => undefined);
      }
      return compte;
    }
    console.error(
      `[Apple] compte du parc « ${compte.libelle} » REFUSÉ par Apple — mis de côté, à re-signer dans le back-office`,
    );
    void prevenirComptesRefuses([compte.libelle]);
    await prisma.appleMusicAccount.updateMany({ where: { id: compte.id }, data: { actif: false } });
    await prisma.session.updateMany({
      where: { id: sessionId, apple_music_account_id: compte.id },
      data: { apple_music_account_id: null },
    });
  }
  const total = await prisma.appleMusicAccount.count({ where: { actif: true } });
  throw new ParcCompletError(total, 0);
}

// ─── « Sans me prévenir, c'est vraiment naze » (Thomas, 29/11) ──────────────
//
// Un compte qu'Apple refuse est écarté tout seul — encore faut-il que le
// propriétaire le sache AVANT sa prochaine soirée. Trois moyens : un e-mail au
// moment où le refus est constaté, un bandeau sur son tableau de bord, et
// l'état écrit sur la page « Comptes Apple Music ».

/** E-mail d'alerte au propriétaire. Ne lève jamais : une alerte ratée ne doit
 *  pas empêcher une partie de recevoir le compte suivant. */
export async function prevenirComptesRefuses(libelles: string[]): Promise<void> {
  if (libelles.length === 0) return;
  try {
    const enService = await prisma.appleMusicAccount.count({ where: { actif: true } });
    const site = (process.env.FRONTEND_URL ?? 'https://tuttiparty.app').replace(/\/$/, '');
    const echapper = (t: string): string =>
      t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const noms = libelles.map((l) => `« ${echapper(l)} »`).join(', ');
    const pluriel = libelles.length > 1;
    const r = await sendNotificationEmail({
      to: getNotificationRecipients(),
      subject: pluriel
        ? `Tutti : ${libelles.length} comptes Apple Music à re-signer`
        : `Tutti : le compte Apple Music « ${libelles[0]} » est à re-signer`,
      html: [
        `<p>Apple refuse désormais ${pluriel ? 'les jetons des comptes' : 'le jeton du compte'} ${noms}.</p>`,
        `<p>${pluriel ? 'Ces comptes ont été mis' : 'Ce compte a été mis'} de côté : ${pluriel ? 'ils ne seront plus donnés' : 'il ne sera plus donné'} à une partie, pour qu'aucune soirée ne se retrouve sans musique.</p>`,
        `<p><strong>Comptes encore en service : ${enService}.</strong> Chaque partie jouée dans un navigateur en occupe un.</p>`,
        `<p>Pour ${pluriel ? 'les' : 'le'} remettre en service : <a href="${site}/admin/comptes-apple">Comptes Apple Music</a>, bouton « Re-signer », puis connexion avec l'identifiant Apple du compte.</p>`,
      ].join(''),
    });
    if (!r.ok) {
      console.error(
        `[Apple] alerte e-mail NON envoyée pour ${libelles.join(', ')} (${r.skipReason ?? r.errorName ?? 'erreur'})`,
      );
    }
  } catch (err: unknown) {
    console.error('[Apple] alerte e-mail en échec :', err);
  }
}

/** Libellés des comptes qu'Apple refuse (en service ou déjà mis de côté). */
export async function comptesARessigner(): Promise<string[]> {
  const comptes = await prisma.appleMusicAccount.findMany({
    orderBy: { created_at: 'asc' },
    select: { libelle: true, music_user_token: true },
  });
  const etats = await Promise.all(comptes.map((c) => controlerJetonApple(c.music_user_token)));
  return comptes.filter((_, i) => etats[i] === 'refuse').map((c) => c.libelle);
}

/**
 * Contrôle tous les comptes EN SERVICE auprès d'Apple. Un refus met le compte
 * de côté et déclenche l'alerte. Une panne d'Apple ne change rien.
 */
export async function controlerLeParc(): Promise<{
  valides: number;
  refuses: string[];
  inconnus: number;
}> {
  const comptes = await prisma.appleMusicAccount.findMany({
    where: { actif: true },
    orderBy: { created_at: 'asc' },
    select: { id: true, libelle: true, music_user_token: true },
  });
  let valides = 0;
  let inconnus = 0;
  const refuses: string[] = [];
  for (const c of comptes) {
    const etat = await controlerJetonApple(c.music_user_token, { frais: true });
    if (etat === 'valide') {
      valides += 1;
      await prisma.appleMusicAccount.updateMany({
        where: { id: c.id },
        data: { verifie_le: new Date() },
      });
    } else if (etat === 'refuse') {
      refuses.push(c.libelle);
      await prisma.appleMusicAccount.updateMany({ where: { id: c.id }, data: { actif: false } });
      console.error(`[Apple] contrôle du parc : « ${c.libelle} » REFUSÉ par Apple — mis de côté`);
    } else {
      inconnus += 1;
    }
  }
  if (refuses.length > 0) await prevenirComptesRefuses(refuses);
  return { valides, refuses, inconnus };
}

const INTERVALLE_CONTROLE_MS = 6 * 60 * 60 * 1000;
let minuterieParc: ReturnType<typeof setInterval> | null = null;

/** Contrôle du parc 5 minutes après le démarrage, puis toutes les six heures. */
export function demarrerControleDuParc(): void {
  if (minuterieParc) return;
  const passer = (): void => {
    void controlerLeParc().then(
      (r) =>
        console.info(
          `[Apple] contrôle du parc : ${r.valides} accepté(s), ${r.refuses.length} refusé(s), ${r.inconnus} sans réponse`,
        ),
      (err: unknown) => console.error('[Apple] contrôle du parc en échec :', err),
    );
  };
  setTimeout(passer, 5 * 60 * 1000);
  minuterieParc = setInterval(passer, INTERVALLE_CONTROLE_MS);
  console.info('[Apple] contrôle du parc programmé toutes les 6 h');
}
