/**
 * /minuit — feat/decompte-nouvel-an
 *
 * Thomas, 29/12/2026 : « un outil pour le décompte de la fin d'année […] qu'on
 * puisse diffuser sur les écrans », y compris les soirs où la salle est sur
 * Karafun et non dans une partie de Tutti.
 *
 * Cette page est donc INDÉPENDANTE de toute partie : on l'ouvre sur une TV, un
 * iPad ou un ordinateur, elle affiche l'heure, puis le décompte, puis « Bonne
 * année ». Elle ne lit ni n'écrit rien dans une partie.
 *
 * Répétition : pour l'essayer avant le 31, les boutons « Répétition » (ou
 * l'adresse /minuit?test=30) font comme si minuit tombait dans 30 ou 90
 * secondes. Une étiquette « Répétition » reste affichée, et la page revient
 * d'elle-même au vrai décompte une minute après le faux minuit.
 *
 * Sortie : la barre du haut (Quitter, répétitions, plein écran) apparaît dès
 * qu'on touche l'écran ou qu'on bouge la souris, et s'efface après six
 * secondes pour ne pas rester sur l'image.
 */
import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { DecompteMinuit } from '../components/minuit/DecompteMinuit.js';
import { Icone } from '../components/ui/Icone.js';
import { cibleNouvelAn } from '../lib/minuit.js';
import { SonMinuit } from '../lib/minuitSon.js';
import { useHorlogeServeur } from '../lib/useHorlogeServeur.js';

const BARRE_VISIBLE_MS = 6000;
/** Après un faux minuit, on revient au vrai décompte au bout d'une minute. */
const FIN_REPETITION_MS = 60000;
/** Une demande de répétition venue d'un autre logiciel vaut deux minutes. */
const DEMANDE_VALABLE_MS = 120000;

export function MinuitPage(): JSX.Element {
  const { maintenant, source } = useHorlogeServeur();
  const location = useLocation();
  const [params] = useSearchParams();
  const vers = (location.state as { retour?: unknown } | null)?.retour;
  const retour = typeof vers === 'string' && vers.startsWith('/admin') ? vers : '/';

  const [cibleReelle, setCibleReelle] = useState(() => cibleNouvelAn(maintenant()));
  const [repetition, setRepetition] = useState<number | null>(null);
  const [barre, setBarre] = useState(true);
  const [pleinEcran, setPleinEcran] = useState(false);
  const testLance = useRef(false);
  const son = useRef<SonMinuit>();
  if (!son.current) son.current = new SonMinuit();
  /** 'ferme' : le navigateur attend un geste ; 'ouvert' ; 'coupe' : coupé à la main. */
  const [etatSon, setEtatSon] = useState<'ferme' | 'ouvert' | 'coupe'>('ferme');

  // Le son : ouvert au premier geste sur la page (règle des navigateurs).
  useEffect(() => {
    const s = son.current;
    if (!s) return;
    const lire = (): void => setEtatSon(s.estCoupe() ? 'coupe' : s.ouvert() ? 'ouvert' : 'ferme');
    const ouvrir = (): void => {
      s.activer();
      window.setTimeout(lire, 150);
    };
    // Arrivé depuis une autre page de Tutti par un clic : le geste compte déjà.
    ouvrir();
    window.addEventListener('pointerdown', ouvrir);
    window.addEventListener('keydown', ouvrir);
    const veille = window.setInterval(lire, 2000);
    return () => {
      window.removeEventListener('pointerdown', ouvrir);
      window.removeEventListener('keydown', ouvrir);
      window.clearInterval(veille);
      s.fermer();
    };
  }, []);

  // Le vrai minuit : recalculé de temps en temps (l'heure du serveur arrive
  // après le premier rendu ; et une heure après minuit on vise l'an prochain).
  useEffect(() => {
    const recalculer = (): void => setCibleReelle(cibleNouvelAn(maintenant()));
    recalculer();
    const minuteur = window.setInterval(recalculer, 20000);
    return () => window.clearInterval(minuteur);
  }, [maintenant, source]);

  // /minuit?test=30 : une répétition lancée dès que l'heure est connue.
  useEffect(() => {
    if (testLance.current || source === 'mesure') return;
    const s = Number(params.get('test'));
    // Avec « du=… » (instant de la demande), une adresse gardée par un écran et
    // rouverte plus tard ne relance pas de fausse fête le soir du 31.
    const du = params.get('du');
    const perimee = du !== null && Math.abs(maintenant() - Number(du)) > DEMANDE_VALABLE_MS;
    if (perimee) testLance.current = true;
    else if (Number.isFinite(s) && s >= 5 && s <= 3600) {
      testLance.current = true;
      setRepetition(maintenant() + s * 1000);
    }
  }, [params, source, maintenant]);

  // Fin automatique d'une répétition.
  useEffect(() => {
    if (repetition === null) return;
    const attente = repetition + FIN_REPETITION_MS - maintenant();
    const minuteur = window.setTimeout(() => setRepetition(null), Math.max(0, attente));
    return () => window.clearTimeout(minuteur);
  }, [repetition, maintenant]);

  // La barre : visible au toucher, effacée après six secondes.
  useEffect(() => {
    let minuteur = window.setTimeout(() => setBarre(false), BARRE_VISIBLE_MS);
    const montrer = (): void => {
      setBarre(true);
      window.clearTimeout(minuteur);
      minuteur = window.setTimeout(() => setBarre(false), BARRE_VISIBLE_MS);
    };
    window.addEventListener('pointerdown', montrer);
    window.addEventListener('pointermove', montrer);
    window.addEventListener('keydown', montrer);
    return () => {
      window.clearTimeout(minuteur);
      window.removeEventListener('pointerdown', montrer);
      window.removeEventListener('pointermove', montrer);
      window.removeEventListener('keydown', montrer);
    };
  }, []);

  // L'écran ne doit pas se mettre en veille à 23 h 58.
  useEffect(() => {
    type Verrou = { release: () => Promise<void> };
    const nav = navigator as Navigator & {
      wakeLock?: { request: (t: 'screen') => Promise<Verrou> };
    };
    let verrou: Verrou | null = null;
    const demander = (): void => {
      if (document.visibilityState !== 'visible' || !nav.wakeLock) return;
      nav.wakeLock
        .request('screen')
        .then((v) => {
          verrou = v;
        })
        .catch(() => undefined);
    };
    demander();
    document.addEventListener('visibilitychange', demander);
    return () => {
      document.removeEventListener('visibilitychange', demander);
      void verrou?.release().catch(() => undefined);
    };
  }, []);

  useEffect(() => {
    const suivre = (): void => setPleinEcran(document.fullscreenElement !== null);
    document.addEventListener('fullscreenchange', suivre);
    return () => document.removeEventListener('fullscreenchange', suivre);
  }, []);

  const basculerPleinEcran = (): void => {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    else void document.documentElement.requestFullscreen?.().catch(() => undefined);
  };

  const bouton =
    'inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-white/25 bg-black/60 px-4 text-base font-semibold text-white backdrop-blur hover:bg-black/80';

  return (
    <div className="fixed inset-0 bg-[#0e0d17]" data-testid="page-minuit">
      <DecompteMinuit cible={repetition ?? cibleReelle} maintenant={maintenant} son={son.current} />

      {etatSon === 'ferme' && (
        <p
          data-testid="minuit-son-ferme"
          className="pointer-events-none fixed left-3 z-[120] max-w-[44vw] rounded-md bg-black/70 px-3 py-2 text-sm font-semibold text-white"
          style={{ bottom: 'calc(env(safe-area-inset-bottom, 0px) + 12px)' }}
        >
          Son coupé : touchez l'écran ou une touche pour l'activer
        </p>
      )}

      {repetition !== null && (
        <p
          data-testid="minuit-etiquette-repetition"
          className="pointer-events-none fixed right-3 z-[120] rounded-md bg-[#ffe600] px-3 py-1 text-sm font-bold uppercase tracking-widest text-black"
          style={{
            bottom: 'calc(env(safe-area-inset-bottom, 0px) + 24px + clamp(1.25rem, 8vh, 6rem))',
          }}
        >
          Répétition
        </p>
      )}

      <div
        data-testid="minuit-barre"
        aria-hidden={!barre}
        className={`fixed inset-x-3 z-[120] flex flex-wrap items-center gap-2 transition-opacity duration-300 ${
          barre ? 'opacity-100' : 'pointer-events-none opacity-0'
        }`}
        style={{ top: 'calc(env(safe-area-inset-top, 0px) + 12px)' }}
      >
        <Link to={retour} className={bouton} tabIndex={barre ? 0 : -1} data-testid="minuit-quitter">
          <Icone nom="retour" />
          Quitter
        </Link>
        {repetition === null ? (
          <>
            <button
              type="button"
              className={bouton}
              tabIndex={barre ? 0 : -1}
              onClick={() => setRepetition(maintenant() + 30000)}
              data-testid="minuit-repetition-30"
            >
              Répétition 30 s
            </button>
            <button
              type="button"
              className={bouton}
              tabIndex={barre ? 0 : -1}
              onClick={() => setRepetition(maintenant() + 90000)}
              data-testid="minuit-repetition-90"
            >
              Répétition 90 s
            </button>
          </>
        ) : (
          <button
            type="button"
            className={bouton}
            tabIndex={barre ? 0 : -1}
            onClick={() => setRepetition(null)}
            data-testid="minuit-fin-repetition"
          >
            <Icone nom="croix" />
            Arrêter la répétition
          </button>
        )}
        <button
          type="button"
          className={bouton}
          tabIndex={barre ? 0 : -1}
          data-testid="minuit-son"
          onClick={() => {
            const s = son.current;
            if (!s) return;
            if (etatSon === 'ouvert') s.couper(true);
            else {
              s.couper(false);
              s.activer();
            }
            window.setTimeout(
              () => setEtatSon(s.estCoupe() ? 'coupe' : s.ouvert() ? 'ouvert' : 'ferme'),
              150,
            );
          }}
        >
          <Icone nom="son" />
          {etatSon === 'ouvert' ? 'Son activé' : 'Activer le son'}
        </button>
        {document.fullscreenEnabled && (
          <button
            type="button"
            className={bouton}
            tabIndex={barre ? 0 : -1}
            onClick={basculerPleinEcran}
            data-testid="minuit-plein-ecran"
          >
            <Icone nom="ecran" />
            {pleinEcran ? 'Quitter le plein écran' : 'Plein écran'}
          </button>
        )}
        <span
          data-testid="minuit-source"
          className="ml-auto rounded-md bg-black/60 px-3 py-2 text-sm text-white/80 backdrop-blur"
        >
          {source === 'serveur'
            ? 'Heure : serveur Tutti'
            : source === 'appareil'
              ? 'Heure : cet appareil (serveur injoignable)'
              : 'Heure : réglage en cours'}
        </span>
      </div>
    </div>
  );
}
