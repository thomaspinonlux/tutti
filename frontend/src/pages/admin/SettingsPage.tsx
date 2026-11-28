/**
 * /admin/settings — édition de l'établissement courant.
 *
 * Champs : nom, couleur d'accent, logo (upload Supabase Storage),
 * langue par défaut, source musicale active, musique d'ambiance du salon.
 *
 * Critère étape 6 : changer le nom puis valider, le nouveau nom doit
 * apparaître dans la sidebar et le dashboard sans rechargement.
 */

import { useEffect, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useEstablishment } from './AdminLayout.js';
import { api, ApiError } from '../../lib/api.js';
import { uploadEstablishmentLogo } from '../../lib/upload.js';
import {
  startSpotifyConnect,
  getSpotifyStatus,
  disconnectSpotify,
  startYouTubeConnect,
  getYouTubeStatus,
  disconnectYouTube,
  setYouTubePremium,
  type SpotifyStatus,
  type YouTubeStatus,
} from '../../lib/music.js';
import {
  getAppleMusicStatus,
  authorizeAppleMusic,
  preparerLecteurApple,
  disconnectAppleMusic,
  type AppleMusicStatus,
} from '../../lib/appleMusic.js';
import { canUseInAppOAuth, connectViaInAppBrowser } from '../../lib/nativeOAuth.js';
import { Button, Card, TitleHandwritten, Underline } from '../../components/ui/index.js';
import { WorkspaceMembersCard } from '../../components/admin/settings/WorkspaceMembersCard.js';
import { getMe } from '../../lib/me.js';

const PROVIDER_IDS = ['demo', 'spotify', 'youtube', 'deezer', 'apple_music'] as const;
type ProviderRow = {
  id: (typeof PROVIDER_IDS)[number];
  i18n:
    | 'settings.providerDemo'
    | 'settings.providerSpotify'
    | 'settings.providerYoutube'
    | 'settings.providerDeezer'
    | 'settings.providerAppleMusic';
  /** Activable : la source répond aux critères (Spotify connecté, YouTube key OK, etc.). */
  enabled: boolean;
};

type SaveState = 'idle' | 'saving' | 'saved' | 'error';

export function SettingsPage(): JSX.Element {
  const { t } = useTranslation();
  const { establishment, refetch, loading, error: fetchError } = useEstablishment();
  // Un client ne voit pas les réglages de sources musicales ; celui qui joue
  // avec son propre abonnement garde la carte de connexion Apple Music.
  const [estProprietaire, setEstProprietaire] = useState(false);
  const [compteApplePropre, setCompteApplePropre] = useState(false);
  useEffect(() => {
    void getMe()
      .then((me) => {
        setEstProprietaire(me.role === 'OWNER' || me.isSuperAdmin);
        setCompteApplePropre(me.workspace?.compte_apple_propre === true);
      })
      .catch(() => undefined);
  }, []);

  const [name, setName] = useState('');
  const [brandingColor, setBrandingColor] = useState('');
  const [defaultLanguage, setDefaultLanguage] = useState<'fr' | 'en'>('fr');
  // feat/ambiance-salon — collée telle quelle depuis l'app Apple Music : le
  // backend extrait l'identifiant pl.xxxx de l'URL.
  const [ambiancePlaylist, setAmbiancePlaylist] = useState('');
  const [ambianceAleatoire, setAmbianceAleatoire] = useState(true);
  const [activeProviders, setActiveProviders] = useState<Array<(typeof PROVIDER_IDS)[number]>>([
    'demo',
  ]);

  const [saveState, setSaveState] = useState<SaveState>('idle');
  const [saveError, setSaveError] = useState<string | null>(null);

  const [logoUploading, setLogoUploading] = useState(false);
  const [logoError, setLogoError] = useState<string | null>(null);

  // Spotify
  const [spotify, setSpotify] = useState<SpotifyStatus | null>(null);
  const [spotifyBusy, setSpotifyBusy] = useState(false);
  const [spotifyToast, setSpotifyToast] = useState<{
    kind: 'success' | 'error';
    msg: string;
  } | null>(null);
  // YouTube (Phase 3.5)
  const [youtube, setYoutube] = useState<YouTubeStatus | null>(null);
  const [youtubeBusy, setYoutubeBusy] = useState(false);
  const [youtubeToast, setYoutubeToast] = useState<{
    kind: 'success' | 'error';
    msg: string;
  } | null>(null);
  // Apple Music (feat/apple-music étape 5)
  const [apple, setApple] = useState<AppleMusicStatus | null>(null);
  const [appleBusy, setAppleBusy] = useState(false);
  const [appleToast, setAppleToast] = useState<{
    kind: 'success' | 'error';
    msg: string;
  } | null>(null);
  const [searchParams, setSearchParams] = useSearchParams();

  useEffect(() => {
    if (!establishment) return;
    setName(establishment.name);
    setBrandingColor(establishment.branding_color ?? '');
    setDefaultLanguage((establishment.default_language as 'fr' | 'en') ?? 'fr');
    setAmbiancePlaylist(establishment.ambiance_playlist_id ?? '');
    setAmbianceAleatoire(establishment.ambiance_aleatoire !== false);
    const incoming = establishment.active_providers as Array<(typeof PROVIDER_IDS)[number]>;
    setActiveProviders(incoming.length > 0 ? incoming : ['demo']);
  }, [establishment]);

  useEffect(() => {
    void getSpotifyStatus()
      .then(setSpotify)
      .catch(() => {
        /* ignore : statut non critique */
      });
    void getYouTubeStatus()
      .then(setYoutube)
      .catch(() => {
        /* ignore */
      });
    void getAppleMusicStatus()
      .then(setApple)
      .catch(() => {
        /* ignore : statut non critique */
      });
  }, []);

  // Callback OAuth YouTube
  useEffect(() => {
    const flag = searchParams.get('youtube');
    if (!flag) return;
    if (flag === 'connected') {
      setYoutubeToast({ kind: 'success', msg: t('settings.youtubeConnectedToast') });
      void getYouTubeStatus().then(setYoutube);
    } else if (flag === 'error') {
      const reason = searchParams.get('reason') ?? '';
      setYoutubeToast({
        kind: 'error',
        msg: `${t('settings.youtubeErrorToast')}${reason ? ` (${reason})` : ''}`,
      });
    }
    const next = new URLSearchParams(searchParams);
    next.delete('youtube');
    next.delete('reason');
    setSearchParams(next, { replace: true });
    const timer = window.setTimeout(() => setYoutubeToast(null), 5000);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Toast après callback OAuth (?spotify=connected ou ?spotify=error&detail=…)
  useEffect(() => {
    const flag = searchParams.get('spotify');
    if (!flag) return;
    if (flag === 'connected') {
      setSpotifyToast({ kind: 'success', msg: t('settings.spotifyConnectedToast') });
      void getSpotifyStatus().then(setSpotify);
    } else if (flag === 'error') {
      const detail = searchParams.get('detail') ?? '';
      setSpotifyToast({
        kind: 'error',
        msg: `${t('settings.spotifyErrorToast')}${detail ? ` (${detail})` : ''}`,
      });
    }
    // Nettoyer la query string sans rechargement
    const next = new URLSearchParams(searchParams);
    next.delete('spotify');
    next.delete('detail');
    setSearchParams(next, { replace: true });
    const timer = window.setTimeout(() => setSpotifyToast(null), 5000);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // fix/reglages-bloques-sur-chargement — L'ERREUR PASSE AVANT.
  // Quand la lecture de l'établissement échouait, « chargement » l'emportait
  // et la branche d'erreur juste en dessous n'était JAMAIS atteinte : la page
  // restait sur « Chargement… » pour toujours, sans message ni moyen de
  // réessayer.
  if (fetchError) {
    return (
      <div className="space-y-3">
        <p role="alert" className="text-raspberry">
          {t('common.error')} : {fetchError}
        </p>
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="rounded-full border border-hairline px-4 py-2 text-sm"
        >
          Réessayer
        </button>
      </div>
    );
  }
  if (loading || !establishment) {
    return <p className="font-mono text-ink-soft">{t('common.loading')}</p>;
  }

  const handleSubmit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    setSaveState('saving');
    setSaveError(null);
    try {
      if (activeProviders.length === 0) {
        setSaveError(t('settings.providersAtLeastOne'));
        setSaveState('error');
        return;
      }
      await api('/api/establishment', {
        method: 'PATCH',
        body: {
          name: name.trim(),
          branding_color: brandingColor || null,
          default_language: defaultLanguage,
          active_providers: activeProviders,
          ambiance_playlist_id: ambiancePlaylist.trim() || null,
          ambiance_aleatoire: ambianceAleatoire,
        },
      });
      await refetch();
      setSaveState('saved');
      window.setTimeout(() => setSaveState('idle'), 2000);
    } catch (err: unknown) {
      const msg = err instanceof ApiError ? err.message : (err as Error).message;
      setSaveError(msg);
      setSaveState('error');
    }
  };

  const handleLogoUpload = async (file: File | null): Promise<void> => {
    if (!file) return;
    setLogoUploading(true);
    setLogoError(null);
    try {
      const { publicUrl } = await uploadEstablishmentLogo(establishment.workspace_id, file);
      await api('/api/establishment', {
        method: 'PATCH',
        body: { branding_logo: publicUrl },
      });
      await refetch();
    } catch (err: unknown) {
      setLogoError((err as Error).message ?? t('settings.uploadFailed'));
    } finally {
      setLogoUploading(false);
    }
  };

  const handleLogoRemove = async (): Promise<void> => {
    setLogoUploading(true);
    try {
      await api('/api/establishment', {
        method: 'PATCH',
        body: { branding_logo: null },
      });
      await refetch();
    } finally {
      setLogoUploading(false);
    }
  };

  const handleSpotifyConnect = async (): Promise<void> => {
    setSpotifyBusy(true);
    try {
      const authUrl = await startSpotifyConnect();
      // Coque native : la redirection pleine page quitterait l'app sans y
      // revenir → on passe par le navigateur in-app + sondage du statut.
      if (canUseInAppOAuth()) {
        const ok = await connectViaInAppBrowser(
          authUrl,
          async () => (await getSpotifyStatus().catch(() => null))?.connected ?? false,
        );
        if (ok) {
          setSpotify(await getSpotifyStatus());
          await refetch();
          setSpotifyToast({ kind: 'success', msg: t('settings.spotifyConnectedToast') });
        }
        setSpotifyBusy(false);
        return;
      }
      window.location.href = authUrl;
    } catch (err: unknown) {
      setSpotifyToast({
        kind: 'error',
        msg: (err as Error).message ?? t('settings.spotifyErrorToast'),
      });
      setSpotifyBusy(false);
    }
  };

  const handleSpotifyDisconnect = async (): Promise<void> => {
    setSpotifyBusy(true);
    try {
      await disconnectSpotify();
      setSpotify({ connected: false, account_email: null, expires_at: null, connected_at: null });
      await refetch(); // peut basculer activeProvider de spotify→demo côté backend
    } catch (err: unknown) {
      // fix/bascules-muettes — L'ÉCHEC SE DIT.
      // Sans capture, une bascule refusée par le serveur laissait la case
      // revenir toute seule à sa valeur d'origine, sans un mot : on cochait,
      // ça revenait, on concluait que « ça ne marche pas ».
      console.error('[Réglages] action en échec :', err);
      setSaveState('error');
    } finally {
      setSpotifyBusy(false);
    }
  };

  // fix/fenetre-apple-dans-le-clic — le lecteur Apple est préparé à
  // l'ouverture des réglages : au clic sur « Connecter », la fenêtre Apple
  // part tout de suite, sinon Safari la bloque sans rien dire.
  useEffect(() => {
    void preparerLecteurApple().catch(() => undefined);
  }, []);

  // Apple Music — connexion interactive (popup MusicKit, pas de redirect OAuth).
  const handleAppleConnect = async (): Promise<void> => {
    setAppleBusy(true);
    setAppleToast(null);
    try {
      await authorizeAppleMusic();
      const status = await getAppleMusicStatus();
      setApple(status);
      setAppleToast({ kind: 'success', msg: 'Apple Music connecté avec succès.' });
    } catch (err: unknown) {
      setAppleToast({ kind: 'error', msg: (err as Error).message });
    } finally {
      setAppleBusy(false);
    }
  };

  const handleAppleDisconnect = async (): Promise<void> => {
    setAppleBusy(true);
    try {
      await disconnectAppleMusic();
      setApple((a) => (a ? { ...a, connected: false } : a));
      await refetch();
    } catch (err: unknown) {
      // fix/bascules-muettes — L'ÉCHEC SE DIT.
      // Sans capture, une bascule refusée par le serveur laissait la case
      // revenir toute seule à sa valeur d'origine, sans un mot : on cochait,
      // ça revenait, on concluait que « ça ne marche pas ».
      console.error('[Réglages] action en échec :', err);
      setSaveState('error');
    } finally {
      setAppleBusy(false);
    }
  };

  const handleYouTubeConnect = async (): Promise<void> => {
    setYoutubeBusy(true);
    try {
      const authUrl = await startYouTubeConnect();
      // Coque native : navigateur in-app + sondage du statut (cf. Spotify).
      if (canUseInAppOAuth()) {
        const ok = await connectViaInAppBrowser(
          authUrl,
          async () => (await getYouTubeStatus().catch(() => null))?.connected ?? false,
        );
        if (ok) {
          setYoutube(await getYouTubeStatus());
          setYoutubeToast({ kind: 'success', msg: t('settings.youtubeConnectedToast') });
        }
        setYoutubeBusy(false);
        return;
      }
      window.location.href = authUrl;
    } catch (err: unknown) {
      setYoutubeToast({
        kind: 'error',
        msg: (err as Error).message ?? t('settings.youtubeErrorToast'),
      });
      setYoutubeBusy(false);
    }
  };

  const handleYouTubeDisconnect = async (): Promise<void> => {
    setYoutubeBusy(true);
    try {
      await disconnectYouTube();
      setYoutube({ connected: false });
    } catch (err: unknown) {
      // fix/bascules-muettes — L'ÉCHEC SE DIT.
      // Sans capture, une bascule refusée par le serveur laissait la case
      // revenir toute seule à sa valeur d'origine, sans un mot : on cochait,
      // ça revenait, on concluait que « ça ne marche pas ».
      console.error('[Réglages] action en échec :', err);
      setSaveState('error');
    } finally {
      setYoutubeBusy(false);
    }
  };

  const handleYouTubePremiumToggle = async (next: boolean): Promise<void> => {
    setYoutubeBusy(true);
    try {
      await setYouTubePremium(next);
      setYoutube((y) => (y ? { ...y, premium: next } : y));
    } catch (err: unknown) {
      // fix/bascules-muettes — L'ÉCHEC SE DIT.
      // Sans capture, une bascule refusée par le serveur laissait la case
      // revenir toute seule à sa valeur d'origine, sans un mot : on cochait,
      // ça revenait, on concluait que « ça ne marche pas ».
      console.error('[Réglages] action en échec :', err);
      setSaveState('error');
    } finally {
      setYoutubeBusy(false);
    }
  };

  // Liste des providers : Spotify activable seulement si connecté ; YouTube
  // activable dès que la clé YOUTUBE_API_KEY est en place côté backend (toujours
  // true côté UI — le backend renverra une erreur si non).
  const providers: ProviderRow[] = [
    { id: 'demo', i18n: 'settings.providerDemo', enabled: true },
    { id: 'spotify', i18n: 'settings.providerSpotify', enabled: spotify?.connected ?? false },
    { id: 'youtube', i18n: 'settings.providerYoutube', enabled: true },
    { id: 'deezer', i18n: 'settings.providerDeezer', enabled: false },
    { id: 'apple_music', i18n: 'settings.providerAppleMusic', enabled: apple?.connected ?? false },
  ];

  const toggleProvider = (id: (typeof PROVIDER_IDS)[number]): void => {
    setActiveProviders((prev) => {
      if (prev.includes(id)) {
        const next = prev.filter((p) => p !== id);
        // Garantit qu'au moins une source reste active
        return next.length > 0 ? next : prev;
      }
      return [...prev, id];
    });
  };

  return (
    <div className="max-w-3xl mx-auto">
      <TitleHandwritten as="h1" className="mb-2">
        <Underline>{t('settings.title')}</Underline>
      </TitleHandwritten>
      <p className="font-editorial italic text-ink-2 mb-8">{t('settings.description')}</p>

      <form onSubmit={(e) => void handleSubmit(e)} className="space-y-6">
        {/* Pivot B2C — champ "Nom affiché" caché par défaut. Le nom interne
            de l'establishment reste éditable via API mais n'est plus exposé
            dans l'UI normale. L'utilisateur nomme chaque session
            individuellement (champ name à la création de session). */}

        <Card>
          <label className="block">
            <span className="text-xs font-mono uppercase tracking-wider text-ink/70 mb-2 block">
              {t('settings.brandingLogo')}
            </span>
            <div className="flex items-center gap-4">
              {establishment.branding_logo ? (
                <img
                  src={establishment.branding_logo}
                  alt=""
                  className="w-16 h-16 object-contain border-2 border-hairline rounded bg-cream"
                />
              ) : (
                <div className="w-16 h-16 border-2 border-dashed border-ink-faded rounded bg-cream/30" />
              )}
              <div className="flex-1 flex flex-wrap items-center gap-2">
                <label className="cursor-pointer inline-flex">
                  <span className="px-3 py-1.5 text-sm bg-cream text-ink border-2 border-hairline rounded shadow-pop-sm hover:shadow-none hover:translate-x-0.5 hover:translate-y-0.5 transition-all font-bold">
                    {logoUploading
                      ? t('settings.brandingLogoUploading')
                      : t('settings.brandingLogoCta')}
                  </span>
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/webp,image/svg+xml"
                    className="hidden"
                    disabled={logoUploading}
                    onChange={(e) => void handleLogoUpload(e.target.files?.[0] ?? null)}
                  />
                </label>
                {establishment.branding_logo && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={logoUploading}
                    onClick={() => void handleLogoRemove()}
                  >
                    {t('settings.brandingLogoRemove')}
                  </Button>
                )}
              </div>
            </div>
            <span className="block text-xs text-ink-soft mt-2 italic">
              {t('settings.brandingLogoHint')}
            </span>
            {logoError && (
              <span role="alert" className="block text-xs text-raspberry mt-2 font-medium">
                {logoError}
              </span>
            )}
          </label>
        </Card>

        <Card>
          <label className="block">
            <span className="text-xs font-mono uppercase tracking-wider text-ink/70 mb-2 block">
              {t('settings.brandingColor')}
            </span>
            <div className="flex items-center gap-3">
              <input
                type="color"
                value={brandingColor || '#00f0ff'}
                onChange={(e) => setBrandingColor(e.target.value)}
                className="w-12 h-12 border-2 border-hairline rounded cursor-pointer"
              />
              <input
                type="text"
                value={brandingColor}
                onChange={(e) => setBrandingColor(e.target.value)}
                placeholder="#00f0ff"
                pattern="^#[0-9a-fA-F]{6}$"
                className="flex-1 px-3 py-2 border-2 border-hairline rounded bg-cream/30 font-mono text-sm focus:bg-panel focus:outline-none focus:ring-2 focus:ring-spritz"
              />
            </div>
            <span className="block text-xs text-ink-soft mt-2 italic">
              {t('settings.brandingColorHint')}
            </span>
          </label>
        </Card>

        <Card>
          <label className="block">
            <span className="text-xs font-mono uppercase tracking-wider text-ink/70 mb-2 block">
              {t('settings.defaultLanguage')}
            </span>
            <div className="flex gap-2">
              {(['fr', 'en'] as const).map((lng) => (
                <button
                  key={lng}
                  type="button"
                  onClick={() => setDefaultLanguage(lng)}
                  aria-pressed={defaultLanguage === lng}
                  className={`flex-1 px-3 py-2 border-2 border-hairline rounded font-medium transition-colors ${
                    defaultLanguage === lng
                      ? 'bg-cream-4 text-spritz shadow-pop-sm'
                      : 'bg-cream text-ink hover:bg-cream-2'
                  }`}
                >
                  {t(lng === 'fr' ? 'settings.languageFr' : 'settings.languageEn')}
                </button>
              ))}
            </div>
          </label>
        </Card>

        {/* feat/ambiance-salon — de la musique pendant que les joueurs scannent
            le QR code, sans quitter l'app. Vide = boucle intégrée. */}
        <Card>
          <p className="text-xs font-mono uppercase tracking-wider text-ink/70 mb-1">
            {t('settings.ambianceTitle')}
          </p>
          <p className="font-editorial italic text-sm text-ink-2 mb-4">
            {t('settings.ambianceDescription')}
          </p>
          <label className="block mb-3">
            <span className="text-xs font-mono uppercase tracking-wider text-ink/70 mb-2 block">
              {t('settings.ambiancePlaylistLabel')}
            </span>
            <input
              type="text"
              value={ambiancePlaylist}
              onChange={(e) => setAmbiancePlaylist(e.target.value)}
              placeholder="https://music.apple.com/fr/playlist/…/pl.u-…"
              className="w-full px-3 py-2 border-2 border-hairline rounded bg-cream text-ink"
            />
            <span className="text-xs text-ink-2 mt-1 block">
              {t('settings.ambiancePlaylistHint')}
            </span>
          </label>
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={ambianceAleatoire}
              onChange={(e) => setAmbianceAleatoire(e.target.checked)}
              className="w-4 h-4"
            />
            <span className="text-sm text-ink">{t('settings.ambianceShuffle')}</span>
          </label>
        </Card>

        {/* Sources musicales : réglages du propriétaire, invisibles pour un client. */}
        {estProprietaire && (
          <Card tone={spotify?.connected ? 'basil' : 'default'}>
            <div className="flex flex-wrap items-start justify-between gap-3 mb-4">
              <div>
                <p className="text-xs font-mono uppercase tracking-wider text-ink/70 mb-1">
                  {t('settings.spotifyTitle')}
                </p>
                <p className="font-editorial italic text-sm text-ink-2">
                  {t('settings.spotifyDescription')}
                </p>
              </div>
              {spotify?.connected ? (
                <div className="flex items-center gap-2 flex-wrap">
                  {/* feat/spotify-refresh-scopes — relance l'OAuth (show_dialog=true
                    déjà activé côté backend) pour ré-accorder les scopes actuels
                    sans avoir à déconnecter/reconnecter à la main. Utile quand le
                    token a été accordé avant l'ajout d'un scope (ex. lecture des
                    playlists). */}
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    disabled={spotifyBusy}
                    onClick={() => void handleSpotifyConnect()}
                    title="Relance l'autorisation Spotify pour mettre à jour les permissions (lecture des playlists, etc.)"
                  >
                    {spotifyBusy ? t('common.loading') : 'Mettre à jour les autorisations'}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={spotifyBusy}
                    onClick={() => void handleSpotifyDisconnect()}
                  >
                    {t('settings.spotifyDisconnect')}
                  </Button>
                </div>
              ) : (
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  disabled={spotifyBusy}
                  onClick={() => void handleSpotifyConnect()}
                >
                  {spotifyBusy ? t('common.loading') : t('settings.spotifyConnect')}
                </Button>
              )}
            </div>
            {spotify?.connected && spotify.account_email && (
              <p className="font-mono text-xs text-ink-soft">
                {t('settings.spotifyAccount')}:{' '}
                <span className="text-ink">{spotify.account_email}</span>
              </p>
            )}
            {spotifyToast && (
              <p
                role="alert"
                className={`mt-3 text-sm font-medium ${
                  spotifyToast.kind === 'success' ? 'text-basil-deep' : 'text-raspberry'
                }`}
              >
                {spotifyToast.msg}
              </p>
            )}
          </Card>
        )}

        {/* ── Apple Music connect (feat/apple-music étape 5) ──────────── */}
        {(estProprietaire || compteApplePropre) && (
          <Card tone={apple?.connected ? 'basil' : 'default'}>
            <div className="flex flex-wrap items-start justify-between gap-3 mb-4">
              <div>
                <p className="text-xs font-mono uppercase tracking-wider text-ink/70 mb-1">
                  Apple Music
                </p>
                <p className="font-editorial italic text-sm text-ink-2">
                  Connecte ton compte Apple Music (abonnement actif requis) pour lire les morceaux
                  depuis la console.
                </p>
              </div>
              {apple?.connected ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={appleBusy}
                  onClick={() => void handleAppleDisconnect()}
                >
                  {appleBusy ? t('common.loading') : 'Déconnecter'}
                </Button>
              ) : (
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  disabled={appleBusy || (apple !== null && !apple.configured)}
                  onClick={() => void handleAppleConnect()}
                  title={
                    apple !== null && !apple.configured
                      ? 'Apple Music non configuré côté serveur (clé MusicKit manquante).'
                      : undefined
                  }
                >
                  {appleBusy ? t('common.loading') : 'Connecter Apple Music'}
                </Button>
              )}
            </div>
            {apple !== null && !apple.configured && (
              <p className="font-mono text-xs text-ink-soft">
                Apple Music n'est pas encore configuré côté serveur (clé MusicKit / env APPLE_*). La
                connexion sera possible une fois le backend déployé.
              </p>
            )}
            {appleToast && (
              <p
                role="alert"
                className={`mt-3 text-sm font-medium ${
                  appleToast.kind === 'success' ? 'text-basil-deep' : 'text-raspberry'
                }`}
              >
                {appleToast.msg}
              </p>
            )}
          </Card>
        )}

        {estProprietaire && (
          <>
            {/* ── YouTube Premium connect (Phase 3.5) ─────────────────────── */}
            <Card tone={youtube?.connected ? 'basil' : 'default'}>
              <div className="flex flex-wrap items-start justify-between gap-3 mb-4">
                <div>
                  <p className="text-xs font-mono uppercase tracking-wider text-ink/70 mb-1">
                    {t('settings.youtubeTitle')}
                  </p>
                  <p className="font-editorial italic text-sm text-ink-2">
                    {t('settings.youtubeDescription')}
                  </p>
                </div>
                {youtube?.connected ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={youtubeBusy}
                    onClick={() => void handleYouTubeDisconnect()}
                  >
                    {t('settings.youtubeDisconnect')}
                  </Button>
                ) : (
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    disabled={youtubeBusy}
                    onClick={() => void handleYouTubeConnect()}
                  >
                    {youtubeBusy ? t('common.loading') : t('settings.youtubeConnect')}
                  </Button>
                )}
              </div>
              {youtube?.connected && (
                <>
                  {youtube.account_email && (
                    <p className="font-mono text-xs text-ink-soft mb-2">
                      {t('settings.youtubeAccount')}:{' '}
                      <span className="text-ink">{youtube.account_email}</span>
                    </p>
                  )}
                  <label className="flex items-center gap-2 text-sm font-mono">
                    <input
                      type="checkbox"
                      checked={youtube.premium ?? false}
                      disabled={youtubeBusy}
                      onChange={(e) => void handleYouTubePremiumToggle(e.target.checked)}
                      className="w-4 h-4 accent-spritz-deep"
                    />
                    <span>{t('settings.youtubePremiumToggle')}</span>
                  </label>
                  <p className="font-editorial italic text-xs text-ink-soft mt-1">
                    {t('settings.youtubePremiumHint')}
                  </p>
                </>
              )}
              {youtubeToast && (
                <p
                  role="alert"
                  className={`mt-3 text-sm font-medium ${
                    youtubeToast.kind === 'success' ? 'text-basil-deep' : 'text-raspberry'
                  }`}
                >
                  {youtubeToast.msg}
                </p>
              )}
            </Card>

            <Card>
              <p className="text-xs font-mono uppercase tracking-wider text-ink/70 mb-3">
                {t('settings.activeProviders')}
              </p>
              <p className="font-editorial italic text-xs text-ink-soft mb-3">
                {t('settings.activeProvidersHint')}
              </p>
              <ul className="space-y-2">
                {providers.map((p) => {
                  const checked = activeProviders.includes(p.id);
                  const disabled = !p.enabled;
                  const isPremium = p.id === 'youtube' && (youtube?.premium ?? false);
                  return (
                    <li key={p.id}>
                      <label
                        className={`flex items-center gap-3 px-3 py-2 border-2 rounded transition-colors ${
                          disabled
                            ? 'border-ink/20 bg-ink/5 cursor-not-allowed opacity-60'
                            : checked
                              ? 'border-hairline bg-spritz/20 cursor-pointer'
                              : 'border-hairline bg-panel hover:bg-cream-2 cursor-pointer'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={disabled}
                          onChange={() => toggleProvider(p.id)}
                          className="w-4 h-4 accent-spritz-deep"
                        />
                        <span className="font-medium flex-1">{t(p.i18n)}</span>
                        {isPremium && checked && (
                          <span className="font-mono text-[10px] uppercase tracking-wider px-2 py-0.5 rounded-full bg-basil text-ink">
                            Premium
                          </span>
                        )}
                        {p.id === 'spotify' && !p.enabled && (
                          <span className="font-mono text-[10px] uppercase tracking-wider text-raspberry">
                            {t('settings.spotifyConnectFirst')}
                          </span>
                        )}
                        {(p.id === 'deezer' || p.id === 'apple_music') && (
                          <span className="font-mono text-[10px] uppercase tracking-wider text-ink-soft">
                            {t('settings.providerComingSoon')}
                          </span>
                        )}
                      </label>
                    </li>
                  );
                })}
              </ul>
            </Card>
          </>
        )}

        <div className="flex items-center gap-3">
          <Button type="submit" disabled={saveState === 'saving'}>
            {saveState === 'saving' ? t('common.saving') : t('common.save')}
          </Button>
          {saveState === 'saved' && (
            <span className="text-sm font-medium text-basil-deep animate-fade-in">
              {t('common.saved')}
            </span>
          )}
          {saveState === 'error' && saveError && (
            <span role="alert" className="text-sm text-raspberry">
              {saveError}
            </span>
          )}
        </div>
      </form>

      <div className="mt-6">
        <WorkspaceMembersCard />
      </div>
    </div>
  );
}
