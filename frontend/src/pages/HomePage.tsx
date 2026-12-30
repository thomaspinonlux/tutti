/**
 * Tutti — page publique unique : plateforme en développement.
 *
 * Thomas, 10/12/2026 : le site est fermé au public. Une seule page, sans prix
 * ni inscription : « plateforme en développement, laissez votre e-mail ».
 *
 * - Compte connecté : redirection vers le tableau de bord (inchangé).
 * - Application installée (iPad) sans compte connecté : écran de connexion,
 *   sinon l'application n'aurait aucun moyen d'y arriver.
 * - L'adresse laissée part par /api/contact-pro (route existante).
 */

import { useState, type FormEvent } from 'react';
import { Navigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAuthStore } from '../stores/auth.js';
import { isCapacitorNative } from '../lib/platform.js';
import { api, ApiError } from '../lib/api.js';
import { LanguageSwitch } from '../components/LanguageSwitch.js';

export function HomePage(): JSX.Element {
  const { session, loading } = useAuthStore();
  const { t, i18n } = useTranslation();
  const [email, setEmail] = useState('');
  const [piege, setPiege] = useState('');
  const [etat, setEtat] = useState<'idle' | 'envoi' | 'ok'>('idle');
  const [erreur, setErreur] = useState<string | null>(null);

  if (session) {
    return <Navigate to="/admin/dashboard" replace />;
  }
  if (isCapacitorNative()) {
    // fix/reste-connecte — attendre que la session gardée soit relue. Sans cela
    // l'app affichait la connexion à chaque ouverture, compte pourtant connecté.
    if (loading) {
      return (
        <div className="min-h-screen flex items-center justify-center bg-cream">
          <p className="font-mono text-ink/60">{t('common.loading')}</p>
        </div>
      );
    }
    return <Navigate to="/auth/login" replace />;
  }

  const envoyer = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    setEtat('envoi');
    setErreur(null);
    try {
      await api('/api/contact-pro', {
        method: 'POST',
        body: {
          nom: 'Liste d’attente',
          email,
          message: 'Souhaite être prévenu de l’ouverture.',
          source: 'site',
          langue: i18n.resolvedLanguage === 'en' ? 'en' : 'fr',
          site_web: piege,
        },
      });
      setEtat('ok');
    } catch (err: unknown) {
      setErreur(err instanceof ApiError ? err.message : t('enDev.erreur'));
      setEtat('idle');
    }
  };

  return (
    <div
      className="min-h-screen flex flex-col"
      style={{ backgroundColor: '#0E0D17', color: '#FFFFFF' }}
    >
      <header className="flex justify-end p-4">
        <LanguageSwitch />
      </header>
      <main className="flex-1 flex items-center justify-center px-5 pb-16">
        <div className="w-full max-w-xl text-center">
          <p className="font-display text-5xl sm:text-6xl mb-6" data-testid="en-dev-nom">
            Tutti
          </p>
          <h1 className="font-display text-2xl sm:text-3xl mb-4">{t('enDev.titre')}</h1>
          <p className="text-base sm:text-lg mb-8" style={{ color: 'rgba(255,255,255,0.78)' }}>
            {t('enDev.texte')}
          </p>

          {etat === 'ok' ? (
            <p
              className="text-lg font-semibold rounded-xl px-4 py-4"
              style={{ backgroundColor: 'rgba(255,255,255,0.08)' }}
              role="status"
              data-testid="en-dev-merci"
            >
              {t('enDev.merci')}
            </p>
          ) : (
            <form
              onSubmit={(e) => void envoyer(e)}
              className="flex flex-col sm:flex-row gap-3"
              data-testid="en-dev-formulaire"
            >
              <label htmlFor="en-dev-email" className="sr-only">
                {t('enDev.email')}
              </label>
              <input
                id="en-dev-email"
                type="email"
                required
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder={t('enDev.email')}
                className="flex-1 min-w-0 px-4 py-3 text-base rounded-xl border-2"
                style={{
                  backgroundColor: 'rgba(255,255,255,0.06)',
                  borderColor: 'rgba(255,255,255,0.35)',
                  color: '#FFFFFF',
                }}
              />
              {/* Champ piège invisible : un humain le laisse vide. */}
              <input
                type="text"
                tabIndex={-1}
                autoComplete="off"
                aria-hidden="true"
                value={piege}
                onChange={(e) => setPiege(e.target.value)}
                className="hidden"
                name="site_web"
              />
              <button
                type="submit"
                disabled={etat === 'envoi'}
                className="px-6 py-3 text-base font-semibold rounded-xl disabled:opacity-60"
                style={{ backgroundColor: '#FFFFFF', color: '#0E0D17', minHeight: 48 }}
              >
                {etat === 'envoi' ? t('enDev.envoi') : t('enDev.bouton')}
              </button>
            </form>
          )}
          {erreur && (
            <p className="mt-3 text-base" style={{ color: '#FFB4A8' }} role="alert">
              {erreur}
            </p>
          )}
          <p className="mt-6 text-sm" style={{ color: 'rgba(255,255,255,0.6)' }}>
            {t('enDev.mention')}
          </p>
        </div>
      </main>
    </div>
  );
}
