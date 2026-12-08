/**
 * useLangueDeLaPartie — feat/partie-en-anglais
 *
 * Thomas, 08/12 : un client d'entreprise vient avec son quiz en anglais ;
 * « toute l'interface joueurs / animateur / écran doit être en ANGLAIS ».
 *
 * Jusqu'ici la langue de l'interface suivait CHAQUE APPAREIL (son réglage, ou
 * la langue du navigateur) : dans une partie en anglais, un téléphone en
 * français et la TV de la salle restaient en français.
 *
 * Une partie réglée en anglais met donc en anglais tout écran qui l'affiche :
 * téléphones, console, TV. Le temps de la partie seulement — la préférence de
 * l'appareil n'est pas touchée, et il retrouve sa langue en quittant la partie.
 * Une partie en français ne force rien : chaque appareil garde sa langue,
 * comme avant.
 */

import { useEffect } from 'react';
import i18n from '../i18n/index.js';

const CLE = 'i18nextLng';

function lirePreference(): string | null {
  try {
    return window.localStorage.getItem(CLE);
  } catch {
    return null;
  }
}

/** i18next range la langue choisie dans le navigateur : on remet ce qu'il y avait. */
function remettrePreference(avant: string | null): void {
  try {
    if (avant === null) window.localStorage.removeItem(CLE);
    else window.localStorage.setItem(CLE, avant);
  } catch {
    /* stockage indisponible : rien à remettre */
  }
}

export function useLangueDeLaPartie(langue: string | null | undefined): void {
  const anglais = (langue ?? '').toLowerCase().startsWith('en');
  useEffect(() => {
    if (!anglais) return;
    if ((i18n.resolvedLanguage ?? i18n.language ?? '').toLowerCase().startsWith('en')) return;
    const langueAvant = i18n.resolvedLanguage ?? i18n.language ?? 'fr';
    const preference = lirePreference();
    void i18n.changeLanguage('en').then(() => remettrePreference(preference));
    return () => {
      void i18n.changeLanguage(langueAvant).then(() => remettrePreference(preference));
    };
  }, [anglais]);
}
