/**
 * <AlerteComptesApple /> — bandeau du tableau de bord, propriétaire seulement.
 *
 * Thomas, 29/11 : « les comptes qui se déconnectent comme ça, sans raison et
 * sans me prévenir, c'est vraiment naze ». La veille, quatre jetons du parc
 * étaient refusés par Apple depuis une date inconnue, et il l'a découvert en
 * pleine soirée, devant ses clients.
 *
 * Tant qu'Apple refuse un compte du parc, ce bandeau le dit ici, sur le
 * premier écran qu'il voit, avec les noms et le chemin pour réparer. Il
 * disparaît tout seul une fois les comptes re-signés.
 */
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { comptesAppleARessigner } from '../../lib/appleMusic.js';

export function AlerteComptesApple({ className = '' }: { className?: string }): JSX.Element | null {
  const [comptes, setComptes] = useState<string[]>([]);

  useEffect(() => {
    let annule = false;
    comptesAppleARessigner().then(
      (d) => {
        if (!annule) setComptes(d.comptes ?? []);
      },
      () => {
        /* pas propriétaire, ou serveur injoignable : pas de bandeau */
      },
    );
    return () => {
      annule = true;
    };
  }, []);

  if (comptes.length === 0) return null;
  const pluriel = comptes.length > 1;
  return (
    <div
      role="alert"
      className={`rounded-2xl border-2 border-raspberry bg-raspberry/10 p-4 sm:p-5 ${className}`}
    >
      <p className="font-display text-lg text-ink">
        {pluriel
          ? `${comptes.length} comptes Apple Music sont à re-signer`
          : 'Un compte Apple Music est à re-signer'}
      </p>
      <p className="mt-1 text-sm text-ink-2 break-words">
        Apple refuse {pluriel ? 'les comptes' : 'le compte'}{' '}
        {comptes.map((c) => `« ${c} »`).join(', ')}. {pluriel ? 'Ils sont mis' : 'Il est mis'} de
        côté et ne {pluriel ? 'servent' : 'sert'} plus aux parties.
      </p>
      <Link
        to="/admin/comptes-apple"
        className="mt-3 inline-flex min-h-[44px] items-center rounded-xl border-2 border-raspberry px-4 font-bold text-ink hover:bg-raspberry/20"
      >
        Ouvrir « Comptes Apple Music »
      </Link>
    </div>
  );
}
