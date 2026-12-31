/**
 * <DecompteMinuit /> — feat/decompte-nouvel-an
 *
 * Le décompte du Nouvel An, plein cadre. Quatre moments :
 *   attente  plus d'une minute avant : un compte à rebours géant (heures,
 *            minutes, secondes), et l'heure en petit dans un coin ;
 *   minute   la dernière minute : les secondes dans un anneau qui se vide ;
 *   dix      les dix dernières secondes : un chiffre géant par seconde ;
 *   fete     minuit passé : l'année, les vœux en plusieurs langues, le feu
 *            d'artifice (confettis), pendant une heure.
 *
 * Le composant ne connaît ni la partie ni la page : on lui donne l'instant de
 * minuit et une fonction qui rend l'heure exacte. Il occupe tout son parent.
 * L'affichage ne change qu'une fois par seconde ; seul l'anneau est redessiné
 * à chaque image, sans passer par React.
 */
import { Fragment, useEffect, useRef, useState } from 'react';
import confetti from 'canvas-confetti';
import {
  VOEUX,
  anneeQuiCommence,
  compteARebours,
  heureLuxembourg,
  phaseDe,
  secondesRestantes,
  type Phase,
  type UniteRebours,
} from '../../lib/minuit.js';
import type { SonMinuit } from '../../lib/minuitSon.js';

/** Le tic-tac commence à ce nombre de secondes de minuit. */
export const TIC_TAC_DES = 30;

const COULEURS = ['#ff3366', '#00f0ff', '#00e5a3', '#ffe600', '#7928ca', '#ffffff'];
const DUREE_VOEU_MS = 2600;
const RAYON = 46;
const TOUR = 2 * Math.PI * RAYON;

interface Props {
  /** L'instant de minuit, en millisecondes (heure du serveur). */
  cible: number;
  /** L'heure exacte, en millisecondes. */
  maintenant: () => number;
  /** Le son (tic-tac, minuit, fusées). Absent : le décompte est muet. */
  son?: SonMinuit | null;
  /** La partie se joue en anglais. */
  anglais?: boolean;
  /** L'heure dans le coin en bas à droite (défaut : oui). */
  horloge?: boolean;
}

const LIBELLES: Record<UniteRebours, [fr: string, en: string]> = {
  j: ['jours', 'days'],
  h: ['heures', 'hours'],
  m: ['minutes', 'minutes'],
  s: ['secondes', 'seconds'],
};

interface Vue {
  phase: Phase;
  secondes: number;
  heure: string;
  voeu: number;
}

function vueDe(cible: number, t: number): Vue {
  const reste = cible - t;
  return {
    phase: phaseDe(reste),
    secondes: secondesRestantes(reste),
    heure: heureLuxembourg(t),
    voeu: reste <= 0 ? Math.floor(-reste / DUREE_VOEU_MS) % VOEUX.length : 0,
  };
}

/** Une fusée : une gerbe ronde quelque part dans la moitié haute de l'image. */
function fusee(force = 1): void {
  void confetti({
    particleCount: Math.round(70 * force),
    spread: 360,
    startVelocity: 30,
    gravity: 0.75,
    ticks: 110,
    scalar: 1.15,
    origin: { x: 0.12 + Math.random() * 0.76, y: 0.14 + Math.random() * 0.4 },
    colors: COULEURS,
    disableForReducedMotion: true,
  });
}

/** Le bouquet de minuit : deux canons depuis les bords, puis trois fusées. */
function bouquet(): void {
  for (const [x, angle] of [
    [0, 60],
    [1, 120],
  ] as const) {
    void confetti({
      particleCount: 140,
      angle,
      spread: 70,
      startVelocity: 62,
      ticks: 150,
      scalar: 1.2,
      origin: { x, y: 0.9 },
      colors: COULEURS,
      disableForReducedMotion: true,
    });
  }
  fusee(1.3);
  window.setTimeout(() => fusee(1.3), 180);
  window.setTimeout(() => fusee(1.3), 360);
}

export function DecompteMinuit({
  cible,
  maintenant,
  son,
  anglais = false,
  horloge = true,
}: Props): JSX.Element {
  const [vue, setVue] = useState<Vue>(() => vueDe(cible, maintenant()));
  const anneau = useRef<SVGCircleElement | null>(null);
  const annee = anneeQuiCommence(cible);
  const rebours = compteARebours(vue.secondes);

  // L'horloge de la vue : une lecture par image, un rendu par seconde.
  useEffect(() => {
    let image = 0;
    let derniere = '';
    let tic = -1;
    const battre = (): void => {
      const t = maintenant();
      const v = vueDe(cible, t);
      const cle = `${v.phase}|${v.secondes}|${v.heure}|${v.voeu}`;
      if (cle !== derniere) {
        derniere = cle;
        setVue(v);
      }
      // Le tic-tac : un coup à chaque seconde qui tombe, sur les trente dernières.
      if (v.secondes !== tic) {
        const premiere = tic === -1;
        tic = v.secondes;
        if (!premiere && v.secondes >= 1 && v.secondes <= TIC_TAC_DES) son?.tic(v.secondes);
      }
      if (anneau.current) {
        const part = Math.min(1, Math.max(0, (cible - t) / 60000));
        anneau.current.style.strokeDashoffset = String(TOUR * (1 - part));
      }
      image = window.requestAnimationFrame(battre);
    };
    image = window.requestAnimationFrame(battre);
    return () => window.cancelAnimationFrame(image);
  }, [cible, maintenant, son]);

  // Le feu d'artifice : serré la première demi-minute, puis de plus en plus
  // espacé. Une TV lente ne doit pas se retrouver avec des milliers de
  // particules : chaque gerbe est courte (110 images).
  const enFete = vue.phase === 'fete';
  useEffect(() => {
    if (!enFete) return;
    const depuis = maintenant() - cible;
    if (depuis < 4000) {
      bouquet();
      son?.minuit();
    }
    let minuteur = 0;
    let coups = 0;
    const suivant = (): void => {
      const ecoule = maintenant() - cible;
      if (ecoule > 60 * 60 * 1000) return;
      fusee();
      // Une détonation sur une fusée sur deux, la première minute seulement.
      coups += 1;
      if (ecoule < 60000 && coups % 2 === 0) son?.fusee();
      const pause = ecoule < 30000 ? 420 : ecoule < 180000 ? 1400 : 5000;
      minuteur = window.setTimeout(suivant, pause);
    };
    minuteur = window.setTimeout(suivant, 500);
    return () => {
      window.clearTimeout(minuteur);
      confetti.reset();
      son?.arreterMusique();
    };
  }, [enFete, cible, maintenant, son]);

  return (
    <div
      data-testid="decompte-minuit"
      data-phase={vue.phase}
      className="relative flex h-full w-full select-none flex-col items-center justify-center overflow-hidden bg-[#0e0d17] text-white"
      style={{ fontVariantNumeric: 'lining-nums' }}
    >
      <style>{`
        @keyframes minuit-chiffre { 0% { transform: scale(1.75); opacity: 0 } 16% { opacity: 1 } 100% { transform: scale(1); opacity: 1 } }
        @keyframes minuit-annee { 0% { transform: scale(0.25); opacity: 0 } 55% { transform: scale(1.1); opacity: 1 } 100% { transform: scale(1); opacity: 1 } }
        @keyframes minuit-voeu { 0% { opacity: 0; transform: translateY(0.35em) } 14% { opacity: 1; transform: none } 86% { opacity: 1; transform: none } 100% { opacity: 0; transform: translateY(-0.35em) } }
        @keyframes minuit-battement { 0% { transform: scale(1.12) } 45%, 100% { transform: scale(1) } }
        .minuit-rebours { display: flex; align-items: flex-start; justify-content: center; line-height: 0.95; font-variant-numeric: lining-nums tabular-nums; --t: min(18.5vw, 50vh); }
        .minuit-rebours[data-champs='2'] { --t: min(28.5vw, 56vh); }
        .minuit-rebours[data-champs='4'] { --t: min(13.4vw, 44vh); }
        .minuit-champ { display: flex; flex-direction: column; align-items: center; gap: 0.12em; font-size: var(--t); }
        .minuit-champ small { font-size: max(0.13em, 0.8rem); letter-spacing: 0.16em; margin-right: -0.16em; }
        .minuit-points { font-size: calc(var(--t) * 0.8); padding: 0.04em 0.05em 0; color: #ff3366; }
        @media (orientation: portrait) {
          .minuit-rebours { flex-direction: column; align-items: center; gap: 1.5vh; --t: min(44vw, 15.5vh); }
          .minuit-rebours[data-champs='2'] { --t: min(56vw, 24vh); }
          .minuit-rebours[data-champs='4'] { --t: min(36vw, 11vh); }
          .minuit-points { display: none; }
        }
        @media (prefers-reduced-motion: reduce) { .minuit-battement { animation: none !important } }
        @keyframes minuit-halo { 0%, 100% { opacity: 0.45 } 50% { opacity: 0.9 } }
      `}</style>

      {/* Le halo : discret en attente, rose et battant sur les dix dernières secondes. */}
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0"
        style={{
          background:
            vue.phase === 'fete'
              ? 'radial-gradient(60% 55% at 50% 45%, rgba(255,51,102,0.38), transparent 70%), radial-gradient(45% 40% at 20% 80%, rgba(0,240,255,0.18), transparent 70%), radial-gradient(45% 40% at 82% 78%, rgba(121,40,202,0.3), transparent 70%)'
              : vue.phase === 'dix'
                ? 'radial-gradient(55% 55% at 50% 50%, rgba(255,51,102,0.42), transparent 72%)'
                : 'radial-gradient(60% 55% at 50% 45%, rgba(121,40,202,0.28), transparent 72%)',
          animation: vue.phase === 'dix' ? 'minuit-halo 1s ease-in-out infinite' : undefined,
        }}
      />

      {horloge && (vue.phase === 'attente' || vue.phase === 'minute') && (
        <p
          data-testid="minuit-heure"
          className="absolute right-[max(16px,2.5vw)] font-display font-bold leading-none lining-nums tabular-nums text-white/70 text-[clamp(1.1rem,min(5vh,6vw),3.5rem)]"
          style={{ bottom: 'calc(env(safe-area-inset-bottom, 0px) + max(16px, 3vh))' }}
        >
          {vue.heure}
        </p>
      )}

      {vue.phase === 'attente' && (
        <div className="relative flex flex-col items-center gap-[3vh] text-center portrait:pb-[9vh]">
          <p className="font-display text-[clamp(1rem,min(5vh,5.5vw),3.4rem)] uppercase tracking-[0.25em] text-[#ff3366]">
            {anglais ? 'New Year' : 'Nouvel An'} {annee}
          </p>
          <div
            className="minuit-rebours font-display font-bold tabular-nums"
            data-testid="minuit-rebours"
            data-champs={rebours.length}
            role="timer"
          >
            {rebours.map(([unite, valeur], i) => (
              <Fragment key={unite}>
                {i > 0 && (
                  <span className="minuit-points" aria-hidden>
                    :
                  </span>
                )}
                <span className="minuit-champ" data-unite={unite}>
                  <span
                    key={unite === 's' ? valeur : unite}
                    className={unite === 's' ? 'minuit-battement text-[#ffe600]' : undefined}
                    style={
                      unite === 's' ? { animation: 'minuit-battement 0.9s ease-out' } : undefined
                    }
                  >
                    {valeur}
                  </span>
                  <small className="font-sans font-semibold uppercase text-white/65">
                    {LIBELLES[unite][anglais ? 1 : 0]}
                  </small>
                </span>
              </Fragment>
            ))}
          </div>
        </div>
      )}

      {vue.phase === 'minute' && (
        <div
          className="relative flex items-center justify-center"
          style={{ width: 'min(78vh, 78vw)', height: 'min(78vh, 78vw)' }}
        >
          <svg
            viewBox="0 0 100 100"
            className="absolute inset-0 h-full w-full -rotate-90"
            aria-hidden
          >
            <circle
              cx="50"
              cy="50"
              r={RAYON}
              fill="none"
              stroke="rgba(255,255,255,0.12)"
              strokeWidth="3"
            />
            <circle
              ref={anneau}
              cx="50"
              cy="50"
              r={RAYON}
              fill="none"
              stroke="#ff3366"
              strokeWidth="3"
              strokeLinecap="round"
              strokeDasharray={TOUR}
              strokeDashoffset={TOUR * (1 - Math.min(1, vue.secondes / 60))}
            />
          </svg>
          <div className="relative flex flex-col items-center">
            <p
              data-testid="minuit-secondes"
              className="font-display font-bold leading-none lining-nums tabular-nums text-[min(40vh,40vw)]"
            >
              {vue.secondes}
            </p>
            <p className="text-[min(4.2vh,4.2vw)] uppercase tracking-[0.3em] text-white/70">
              {anglais ? 'seconds' : 'secondes'}
            </p>
          </div>
        </div>
      )}

      {vue.phase === 'dix' && (
        <p
          key={vue.secondes}
          data-testid="minuit-chiffre"
          className="relative font-display font-bold leading-none lining-nums tabular-nums text-[min(78vh,62vw)]"
          style={{
            animation: 'minuit-chiffre 0.9s cubic-bezier(0.2, 0.9, 0.3, 1) both',
            textShadow: '0 0 0.18em rgba(255,51,102,0.9)',
          }}
        >
          {vue.secondes}
        </p>
      )}

      {vue.phase === 'fete' && (
        <div className="relative flex w-full flex-col items-center gap-[3vh] px-[4vw] text-center">
          <p
            data-testid="minuit-annee"
            className="font-display font-bold leading-none lining-nums tabular-nums text-[min(46vh,30vw)]"
            style={{
              animation: 'minuit-annee 1.1s cubic-bezier(0.2, 0.9, 0.3, 1) both',
              backgroundImage: 'linear-gradient(100deg, #ff3366 0%, #ffe600 45%, #00f0ff 100%)',
              WebkitBackgroundClip: 'text',
              backgroundClip: 'text',
              color: 'transparent',
            }}
          >
            {annee}
          </p>
          <p
            key={vue.voeu}
            data-testid="minuit-voeu"
            className="max-w-[92vw] font-display font-bold leading-tight text-[clamp(1.5rem,5.6vw,13vh)]"
            style={{ animation: `minuit-voeu ${DUREE_VOEU_MS}ms ease both` }}
          >
            {VOEUX[vue.voeu]}
          </p>
        </div>
      )}
    </div>
  );
}
