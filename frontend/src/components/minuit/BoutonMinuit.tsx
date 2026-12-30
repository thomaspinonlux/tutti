/**
 * BoutonMinuit — feat/decompte-nouvel-an
 *
 * Thomas, 30/12/2026 : « mettre un bouton dans le logiciel ». Dans la console
 * d'une partie, du 15 décembre au 2 janvier : ouvre le bandeau du décompte
 * (répétition, ou lancement dans la dernière demi-heure de l'année).
 */
import { Icone } from '../ui/Icone.js';
import { saisonNouvelAn } from '../../lib/minuit.js';
import { useMinuitStore } from '../../stores/minuit.js';

export function BoutonMinuit(): JSX.Element | null {
  const demande = useMinuitStore((s) => s.demande);
  const setDemande = useMinuitStore((s) => s.setDemande);
  if (!saisonNouvelAn()) return null;
  return (
    <button
      type="button"
      data-testid="bouton-minuit"
      aria-pressed={demande}
      onClick={() => setDemande(!demande)}
      className="inline-flex min-h-[44px] items-center gap-2 rounded-full border-2 border-[#ffe600] bg-[#0e0d17] px-4 text-sm font-bold text-[#ffe600] hover:bg-[#ffe600] hover:text-[#0e0d17]"
    >
      <Icone nom="horloge" />
      Décompte de minuit
    </button>
  );
}
