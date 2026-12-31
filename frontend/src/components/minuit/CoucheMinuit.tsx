/**
 * <CoucheMinuit /> — feat/decompte-nouvel-an
 *
 * Le décompte DANS une partie, posé par-dessus la page en cours (console,
 * télécommande, téléphone joueur, écran TV). Trois choses :
 *   1. à partir de 23 h 55, la console et la télécommande proposent le
 *      décompte ; rien ne se passe sans accord ;
 *   2. trente secondes avant minuit, le serveur met la partie en pause et tous
 *      les écrans affichent le décompte ;
 *   3. la partie reprend seule 90 s après minuit, sauf « Garder la pause ».
 * Le son sort de la console seulement, comme la musique du jeu.
 *
 * Bouton « Décompte » de la console (BoutonMinuit) : ouvre le bandeau à la
 * demande, pour une répétition en vraie partie (ou l'adresse &minuit=test).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { DecompteMinuit } from './DecompteMinuit.js';
import { Icone } from '../ui/Icone.js';
import {
  AVANCE_MS,
  EN_AVANCE_MS,
  PROPOSITION_MS,
  cibleNouvelAn,
  commanderDecompte,
  lireDecompte,
  secondesRestantes,
  type ActionDecompte,
  type EtatDecompte,
} from '../../lib/minuit.js';
import { SonMinuit } from '../../lib/minuitSon.js';
import { useHorlogeServeur } from '../../lib/useHorlogeServeur.js';
import { useMinuitStore } from '../../stores/minuit.js';

/** Marge pour les appareils dont l'horloge est fausse. */
const VEILLE_MS = 30 * 60 * 1000;

/** « Garder la pause » : la chanson s'arrête avant sa fin (la file du jeu suit). */
const RAPPEL_MS = 60_000;
const CHANSON_AVANCE_MS = 2500;
const CHANSON_MAX_MS = 4 * 60 * 1000;

function procheDeMinuit(): boolean {
  const reste = cibleNouvelAn(Date.now()) - Date.now();
  return reste < VEILLE_MS && reste > -VEILLE_MS;
}

const testDemande = (): boolean =>
  new URLSearchParams(window.location.search).get('minuit') === 'test';

const BOUTON =
  'inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg px-4 py-2 text-base font-bold disabled:opacity-60';

export function CoucheMinuit(): JSX.Element | null {
  const partie = useMinuitStore((s) => s.partie);
  const setAffiche = useMinuitStore((s) => s.setAffiche);
  const sessionId = partie?.sessionId ?? null;
  const socket = partie?.socket ?? null;
  const pilote = partie?.role === 'console' || partie?.role === 'telecommande';

  const [etat, setEtat] = useState<EtatDecompte | null>(null);
  const [veille, setVeille] = useState(procheDeMinuit);
  const [fermee, setFermee] = useState(false);
  const [envoi, setEnvoi] = useState(false);
  const [erreur, setErreur] = useState(false);
  // Le bandeau demandé : par le bouton « Décompte » de la console, ou par l'adresse.
  const demande = useMinuitStore((s) => s.demande);
  const setDemande = useMinuitStore((s) => s.setDemande);
  useEffect(() => {
    if (testDemande()) setDemande(true);
    return () => setDemande(false);
  }, [setDemande]);
  /** Le rappel « prévu dans… » masqué à la croix (le décompte reste programmé). */
  const [rappelMasque, setRappelMasque] = useState(false);
  const { maintenant } = useHorlogeServeur(!!partie && (veille || !!etat || demande));
  const [t, setT] = useState(() => Date.now());

  // Le battement : quatre fois par seconde quand il se passe quelque chose,
  // sinon un coup d'œil à l'heure toutes les trente secondes.
  const vif = !!partie && (veille || !!etat || demande);
  useEffect(() => {
    const battre = (): void => {
      setT(maintenant());
      setVeille(procheDeMinuit());
    };
    battre();
    const m = window.setInterval(battre, vif ? 250 : 30000);
    return () => window.clearInterval(m);
  }, [vif, maintenant]);

  // L'état : lu à l'arrivée, à chaque reconnexion et au retour au premier
  // plan ; reçu en direct ; relu de temps en temps autour de minuit.
  useEffect(() => {
    setEtat(null);
    setFermee(false);
    if (!sessionId) return;
    let vivant = true;
    const lire = (): void => {
      lireDecompte(sessionId)
        .then((e) => vivant && setEtat(e))
        .catch(() => undefined);
    };
    const recevoir = (m: { etat: EtatDecompte | null }): void => setEtat(m.etat);
    const auRetour = (): void => {
      if (document.visibilityState === 'visible') lire();
    };
    lire();
    socket?.on('minuit:etat', recevoir);
    socket?.on('connect', lire);
    document.addEventListener('visibilitychange', auRetour);
    const m = veille ? window.setInterval(lire, 20000) : null;
    return () => {
      vivant = false;
      socket?.off('minuit:etat', recevoir);
      socket?.off('connect', lire);
      document.removeEventListener('visibilitychange', auRetour);
      if (m !== null) window.clearInterval(m);
    };
  }, [sessionId, socket, veille]);

  // Demande satisfaite. Fait ici, une fois l'état reçu, et non au clic : sinon
  // le son, ouvert par ce clic, serait fermé puis rouvert sans geste.
  useEffect(() => {
    if (etat) setDemande(false);
  }, [etat, setDemande]);

  // Une nouvelle programmation rouvre un décompte fermé à la croix.
  const cible = etat?.cible ?? null;
  useEffect(() => {
    setFermee(false);
    setRappelMasque(false);
  }, [cible]);

  // Fermer l'image à la croix n'arrête ni la pause ni la musique de minuit.
  const enCours =
    !!partie && !!etat && t >= etat.debut && (etat.reprise === null || t < etat.reprise);
  const visible = enCours && !fermee;
  // La chanson est demandée un peu avant minuit : le lecteur met deux à trois
  // secondes à la faire entendre (Thomas, 31/12 : « elle démarre trop tard »).
  const fete =
    enCours && !!etat && t >= etat.cible - CHANSON_AVANCE_MS && t < etat.cible + CHANSON_MAX_MS;
  const setFete = useMinuitStore((s) => s.setFete);
  useEffect(() => {
    setAffiche(enCours);
    return () => setAffiche(false);
  }, [enCours, setAffiche]);
  useEffect(() => {
    setFete(fete);
    return () => setFete(false);
  }, [fete, setFete]);
  const avant = enCours && !!etat && t < etat.cible - CHANSON_AVANCE_MS;
  const setAvant = useMinuitStore((s) => s.setAvant);
  useEffect(() => {
    setAvant(avant);
    return () => setAvant(false);
  }, [avant, setAvant]);

  // Le son : la console a déjà reçu des gestes (on y lance la musique) ; on
  // l'ouvre au premier geste venu pour qu'il soit prêt à minuit.
  const son = useRef<SonMinuit | null>(null);
  const [sonPret, setSonPret] = useState(false);
  const sonore = partie?.role === 'console' && !partie.muette && (veille || !!etat || demande);
  useEffect(() => {
    if (!sonore) return;
    const s = new SonMinuit();
    son.current = s;
    const ouvrir = (): void => s.activer();
    ouvrir();
    setSonPret(true);
    window.addEventListener('pointerdown', ouvrir);
    window.addEventListener('keydown', ouvrir);
    return () => {
      window.removeEventListener('pointerdown', ouvrir);
      window.removeEventListener('keydown', ouvrir);
      s.fermer();
      son.current = null;
      setSonPret(false);
    };
  }, [sonore]);

  const jeton = partie?.jeton ?? null;
  const commander = useCallback(
    (action: ActionDecompte): void => {
      if (!sessionId) return;
      setEnvoi(true);
      setErreur(false);
      commanderDecompte(sessionId, action, jeton)
        .then(setEtat)
        .catch(() => setErreur(true))
        .finally(() => setEnvoi(false));
    },
    [sessionId, jeton],
  );

  // D'office : dans les cinq dernières minutes, la console (ou la télécommande)
  // programme le décompte sans rien demander. Le serveur refuse si un animateur
  // l'a annulé, et ne fait rien si c'est déjà programmé.
  const dOffice = useRef<number | null>(null);
  const cibleReelle = cibleNouvelAn(t);
  const aProgrammer =
    pilote && !!sessionId && !etat && cibleReelle - t <= PROPOSITION_MS && cibleReelle - t > 3000;
  useEffect(() => {
    if (!aProgrammer || !sessionId || dOffice.current === cibleReelle) return;
    dOffice.current = cibleReelle;
    commanderDecompte(sessionId, 'auto', jeton)
      .then((e) => e && setEtat(e))
      .catch(() => {
        window.setTimeout(() => {
          dOffice.current = null;
        }, 5000);
      });
  }, [aProgrammer, sessionId, cibleReelle, jeton, t]);

  if (!partie) return null;

  if (visible && etat) {
    const apres = t >= etat.cible;
    // Les boutons sont HORS de la couche : les confettis passent entre les deux.
    return (
      <>
        <div
          className="fixed inset-0 z-[90] bg-[#0e0d17]"
          data-testid="couche-minuit"
          data-role={partie.role}
        >
          <DecompteMinuit
            cible={etat.cible}
            maintenant={maintenant}
            son={sonPret ? son.current : null}
            anglais={partie.anglais}
            horloge={partie.role === 'ecran'}
          />
        </div>
        <button
          type="button"
          data-testid="couche-minuit-fermer"
          aria-label={partie.anglais ? 'Close' : 'Fermer'}
          onClick={() => setFermee(true)}
          className={`fixed right-3 z-[120] inline-flex h-11 w-11 items-center justify-center rounded-lg hover:text-white ${
            partie.role === 'ecran' ? 'text-white/20' : 'bg-black/40 text-white/60'
          }`}
          style={{ top: 'calc(env(safe-area-inset-top, 0px) + 12px)' }}
        >
          <Icone nom="croix" />
        </button>
        {etat.repetition && (
          <p
            className="pointer-events-none fixed left-3 z-[120] rounded-md bg-[#ffe600] px-3 py-1 text-sm font-bold uppercase tracking-widest text-black"
            style={{ top: 'calc(env(safe-area-inset-top, 0px) + 12px)' }}
          >
            Répétition
          </p>
        )}
        {pilote && (
          <div
            data-testid="couche-minuit-boutons"
            className="fixed inset-x-3 z-[120] flex flex-wrap items-center justify-center gap-2"
            style={{ bottom: 'calc(env(safe-area-inset-bottom, 0px) + 12px)' }}
          >
            <button
              type="button"
              disabled={envoi}
              data-testid="couche-minuit-arreter"
              onClick={() => commander('arreter')}
              className={`${BOUTON} bg-white text-[#0e0d17]`}
            >
              {apres
                ? 'Reprendre la partie'
                : t < etat.cible - AVANCE_MS - 5000
                  ? 'Revenir au jeu'
                  : 'Annuler le décompte'}
            </button>
            {etat.reprise !== null ? (
              <button
                type="button"
                disabled={envoi}
                data-testid="couche-minuit-garder"
                onClick={() => commander('garder_pause')}
                className={`${BOUTON} border border-white/30 bg-black/60 text-white`}
              >
                Garder la pause
                {apres && (
                  <span className="tabular-nums">
                    {' '}
                    (reprise dans {secondesRestantes(etat.reprise - t)} s)
                  </span>
                )}
              </button>
            ) : (
              <span className="rounded-lg bg-black/60 px-4 py-2 text-white/80">
                Partie gardée en pause
              </span>
            )}
            {erreur && (
              <span className="rounded-lg bg-[#e11d48] px-4 py-2 font-semibold">
                Non pris en compte, réessayez
              </span>
            )}
          </div>
        )}
      </>
    );
  }

  if (!pilote) return null;

  // Accepté, pas encore commencé : un rappel discret, annulable.
  if (etat && t < etat.debut) {
    // Le rappel ne vient de lui-même que dans la dernière minute.
    if ((rappelMasque || etat.debut - t > RAPPEL_MS) && !demande) return null;
    return (
      <Bandeau
        onFermer={() => {
          setRappelMasque(true);
          setDemande(false);
        }}
      >
        <p className="min-w-0 basis-full font-semibold sm:flex-1 sm:basis-0">
          Décompte de minuit prévu dans{' '}
          <span className="tabular-nums">{secondesRestantes(etat.debut - t)} s</span> : la partie se
          mettra en pause toute seule.
          {erreur && <span className="block text-[#ff8aa5]">Non pris en compte, réessayez.</span>}
        </p>
        <button
          type="button"
          disabled={envoi}
          data-testid="minuit-maintenant"
          onClick={() => commander('maintenant')}
          className={`${BOUTON} bg-[#ff3366] text-white`}
        >
          Afficher maintenant
        </button>
        <button
          type="button"
          disabled={envoi}
          data-testid="minuit-annuler"
          onClick={() => commander('arreter')}
          className={`${BOUTON} border border-white/30 text-white`}
        >
          Annuler
        </button>
      </Bandeau>
    );
  }

  // Décompte en cours mais fermé à la croix : de quoi reprendre la main.
  if (etat && fermee) {
    return (
      <Bandeau onFermer={null}>
        <p className="min-w-0 basis-full font-semibold sm:flex-1 sm:basis-0">
          Le décompte est affiché dans la salle.
        </p>
        <button
          type="button"
          data-testid="minuit-revoir"
          onClick={() => setFermee(false)}
          className={`${BOUTON} border border-white/30 text-white`}
        >
          Le revoir
        </button>
        <button
          type="button"
          disabled={envoi}
          onClick={() => commander('arreter')}
          className={`${BOUTON} bg-white text-[#0e0d17]`}
        >
          Reprendre la partie
        </button>
      </Bandeau>
    );
  }

  // Rien de programmé : le bandeau ne vient que sur demande (bouton de la console).
  if (etat || !demande) return null;
  const reste = cibleReelle - t;
  const heure = reste > 5000 && reste <= PROPOSITION_MS;
  const enAvance = reste > 5000 && reste <= EN_AVANCE_MS;
  return (
    <Bandeau onFermer={() => setDemande(false)}>
      <p className="min-w-0 basis-full font-semibold sm:flex-1 sm:basis-0">
        {enAvance
          ? 'Décompte de minuit. Il se lance tout seul 30 secondes avant minuit. Vous pouvez aussi l’afficher dès maintenant : la partie se met en pause, avec une musique de fond jusqu’à minuit.'
          : 'Décompte de minuit. Le 31, il se lance tout seul 30 secondes avant minuit. Pour l’essayer : faux minuit dans 40 secondes, sur tous les écrans de cette partie.'}
        {erreur && <span className="block text-[#ff8aa5]">Non pris en compte, réessayez.</span>}
      </p>
      {enAvance && (
        <button
          type="button"
          disabled={envoi}
          data-testid="minuit-maintenant"
          onClick={() => commander('maintenant')}
          className={`${BOUTON} bg-[#ff3366] text-white`}
        >
          Afficher maintenant
        </button>
      )}
      {heure && (
        <button
          type="button"
          disabled={envoi}
          data-testid="minuit-accepter"
          onClick={() => commander('programmer')}
          className={`${BOUTON} border border-white/30 text-white`}
        >
          Le reprogrammer
        </button>
      )}
      {!heure && (
        <button
          type="button"
          disabled={envoi}
          data-testid={enAvance ? 'minuit-repeter' : 'minuit-accepter'}
          onClick={() => commander('repetition')}
          className={`${BOUTON} ${
            enAvance ? 'border border-white/30 text-white' : 'bg-[#ff3366] text-white'
          }`}
        >
          Répéter
        </button>
      )}
    </Bandeau>
  );
}

function Bandeau({
  children,
  onFermer,
}: {
  children: React.ReactNode;
  onFermer: (() => void) | null;
}): JSX.Element {
  return (
    <div
      data-testid="minuit-bandeau"
      className="fixed inset-x-3 z-[80] mx-auto flex max-w-3xl flex-wrap items-center gap-3 rounded-xl border border-[#ff3366]/60 bg-[#181628] p-3 text-white shadow-[0_20px_60px_rgba(0,0,0,0.6)]"
      style={{ top: 'calc(env(safe-area-inset-top, 0px) + 12px)' }}
    >
      {children}
      {onFermer && (
        <button
          type="button"
          aria-label="Fermer"
          data-testid="minuit-refuser"
          onClick={onFermer}
          className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-white/70 hover:text-white"
        >
          <Icone nom="croix" />
        </button>
      )}
    </div>
  );
}
