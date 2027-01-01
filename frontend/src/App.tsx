/**
 * Tutti — racine du routeur.
 *
 * IMPORTANT : toute nouvelle route doit respecter la stratégie responsive
 * documentée dans `docs/RESPONSIVE.md`. En résumé :
 *   - mobile-first systématique
 *   - /admin/*  : bloqué sub-md, 2 cols md→xl (panel en modale), 3 cols xl+
 *   - /host     : bloqué sub-lg, 2x2 lg→xl, 4 cols xl+
 *   - /screen   : adaptatif lg→2xl, polices XL en 2xl pour TV
 *   - /play     : mobile-first absolu, max-w-[500px] centré sur grands écrans
 *   - public    : 360 px → 2xl
 *
 * Outils dispo : <MinScreen min="md|lg|xl"> + useBreakpoint().
 */

import { lazy, Suspense, useEffect } from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { initAuth } from './stores/auth.js';
import { HomePage } from './pages/HomePage.js';
import { LoginPage } from './pages/LoginPage.js';
import { ForgotPasswordPage } from './pages/ForgotPasswordPage.js';
import { ResetPasswordPage } from './pages/ResetPasswordPage.js';
import { AdminLayout } from './pages/admin/AdminLayout.js';
import { DashboardPage } from './pages/admin/DashboardPage.js';
import { TracksPage } from './pages/admin/TracksPage.js';
import { QuizzPage } from './pages/admin/QuizzPage.js';
import { SettingsPage } from './pages/admin/SettingsPage.js';
import { ComptesApplePage } from './pages/admin/ComptesApplePage.js';
import { ArcadePage } from './pages/admin/ArcadePage.js';
import { ReservationsPage } from './pages/admin/ReservationsPage.js';
import { ReserverPage } from './pages/admin/ReserverPage.js';
import { AccountPage } from './pages/admin/AccountPage.js';
import { SuperAdminPage } from './pages/admin/SuperAdminPage.js';
import { VoiceAnalyticsPage } from './pages/admin/VoiceAnalyticsPage.js';
import { AliasesPage } from './pages/admin/AliasesPage.js';
import { ArtistAliasesPage } from './pages/admin/ArtistAliasesPage.js';
import { UsersPage } from './pages/admin/UsersPage.js';
import { UserDetailPage } from './pages/admin/UserDetailPage.js';
import { ImportPlaylistPage } from './pages/admin/ImportPlaylistPage.js';
import { LibraryPage } from './pages/admin/LibraryPage.js';
import { LibraryPlaylistDetailPage } from './pages/admin/LibraryPlaylistDetailPage.js';
import { LibraryQuizPackDetailPage } from './pages/admin/LibraryQuizPackDetailPage.js';
import { LibraryAuditPage } from './pages/admin/LibraryAuditPage.js';
import { LibraryTagsPage } from './pages/admin/LibraryTagsPage.js';
import { ProtectedRoute } from './components/auth/ProtectedRoute.js';
import { SuperAdminRouteGuard } from './components/auth/SuperAdminRouteGuard.js';
import { PrivacyPage } from './pages/legal/PrivacyPage.js';
import { TermsPage } from './pages/legal/TermsPage.js';
import { PwaUpdateBanner } from './components/PwaUpdateBanner.js';
import { AvecRetour } from './components/RetourFlottant.js';
import { CoucheMinuit } from './components/minuit/CoucheMinuit.js';
import { DECOMPTE_ACTIF } from './lib/minuit.js';
import { DebugOverlay } from './components/DebugOverlay.js';
import { ScreenApercuPage } from './pages/screen/ScreenApercuPage.js';
import { PlayApercuPage } from './pages/play/PlayApercuPage.js';

// Lazy : chunks dédiés aux pages volumineuses (audio, dnd, qrcode, socket.io…)
const DesignSystemPage = lazy(() =>
  import('./pages/DesignSystemPage.js').then((m) => ({ default: m.DesignSystemPage })),
);
const PlaylistEditPage = lazy(() =>
  import('./pages/admin/PlaylistEditPage.js').then((m) => ({ default: m.PlaylistEditPage })),
);
const QuizzPackEditPage = lazy(() =>
  import('./pages/admin/QuizzPackEditPage.js').then((m) => ({ default: m.QuizzPackEditPage })),
);
const SessionConfigPage = lazy(() =>
  import('./pages/admin/SessionConfigPage.js').then((m) => ({ default: m.SessionConfigPage })),
);
const HostPage = lazy(() => import('./pages/HostPage.js').then((m) => ({ default: m.HostPage })));
const PlayPage = lazy(() => import('./pages/PlayPage.js').then((m) => ({ default: m.PlayPage })));
const ScreenPage = lazy(() =>
  import('./pages/ScreenPage.js').then((m) => ({ default: m.ScreenPage })),
);
// feat/course-test — jeu de course (test), téléphones-volants.
const CourseTvPage = lazy(() =>
  import('./pages/course/CourseTvPage.js').then((m) => ({ default: m.CourseTvPage })),
);
const CourseManettePage = lazy(() =>
  import('./pages/course/CourseManettePage.js').then((m) => ({ default: m.CourseManettePage })),
);
// feat/jeux-manette — autres jeux téléphone-manette (test, aucun lien public).
const SerpentsTvPage = lazy(() =>
  import('./pages/jeux/SerpentsTvPage.js').then((m) => ({ default: m.SerpentsTvPage })),
);
const SumoTvPage = lazy(() =>
  import('./pages/jeux/SumoTvPage.js').then((m) => ({ default: m.SumoTvPage })),
);
const ReflexeTvPage = lazy(() =>
  import('./pages/jeux/ReflexeTvPage.js').then((m) => ({ default: m.ReflexeTvPage })),
);
const PongTvPage = lazy(() =>
  import('./pages/jeux/PongTvPage.js').then((m) => ({ default: m.PongTvPage })),
);
const ManetteEntreePage = lazy(() =>
  import('./pages/jeux/ManetteEntreePage.js').then((m) => ({ default: m.ManetteEntreePage })),
);
const ManettePage = lazy(() =>
  import('./pages/jeux/ManettePage.js').then((m) => ({ default: m.ManettePage })),
);
// feat/jeux-manette-2 — jeux de course (test, aucun lien public).
const KartTvPage = lazy(() =>
  import('./pages/jeux/KartTvPage.js').then((m) => ({ default: m.KartTvPage })),
);
const SprintTvPage = lazy(() =>
  import('./pages/jeux/SprintTvPage.js').then((m) => ({ default: m.SprintTvPage })),
);
const SkiTvPage = lazy(() =>
  import('./pages/jeux/SkiTvPage.js').then((m) => ({ default: m.SkiTvPage })),
);
const TamponTvPage = lazy(() =>
  import('./pages/jeux/TamponTvPage.js').then((m) => ({ default: m.TamponTvPage })),
);
const MotoTvPage = lazy(() =>
  import('./pages/jeux/MotoTvPage.js').then((m) => ({ default: m.MotoTvPage })),
);
// feat/decompte-nouvel-an — le décompte de minuit, indépendant de toute partie.
const MinuitPage = lazy(() =>
  import('./pages/MinuitPage.js').then((m) => ({ default: m.MinuitPage })),
);
const TvJoinPage = lazy(() =>
  import('./pages/TvJoinPage.js').then((m) => ({ default: m.TvJoinPage })),
);

function App(): JSX.Element {
  useEffect(() => {
    const cleanup = initAuth();
    return cleanup;
  }, []);

  return (
    <BrowserRouter>
      {/* feat/pwa-installable — banner global non-modal. S'affiche quand le SW
          a téléchargé une nouvelle version, propose un reload manuel. JAMAIS
          d'auto-reload (casserait une partie host en cours). */}
      <PwaUpdateBanner />
      {/* feat/decompte-nouvel-an — le décompte par-dessus une partie en cours. */}
      {DECOMPTE_ACTIF && <CoucheMinuit />}
      {/* feat/debug-audio-overlay — overlay temporaire diagnostic audio PWA
          Safari. Activé via `?debug=audio` ou localStorage `debugAudio=true`.
          Sinon → return null (zero coût). */}
      <DebugOverlay />
      <Routes>
        <Route path="/" element={<HomePage />} />
        <Route path="/course" element={<CourseTvPage />} />
        <Route path="/course/:code" element={<CourseManettePage />} />
        <Route path="/serpents" element={<SerpentsTvPage />} />
        <Route path="/sumo" element={<SumoTvPage />} />
        <Route path="/reflexe" element={<ReflexeTvPage />} />
        <Route path="/pong" element={<PongTvPage />} />
        {/* fix/parcours-arcade — sans QR code : on tape le code de la TV. */}
        <Route path="/manette" element={<ManetteEntreePage />} />
        <Route path="/manette/:code" element={<ManettePage />} />
        <Route path="/kart" element={<KartTvPage />} />
        <Route path="/sprint" element={<SprintTvPage />} />
        <Route path="/ski" element={<SkiTvPage />} />
        <Route path="/tamponneuses" element={<TamponTvPage />} />
        <Route path="/moto" element={<MotoTvPage />} />
        {/* feat/decompte-nouvel-an — décompte du Nouvel An à diffuser sur les écrans. */}
        <Route path="/minuit" element={<MinuitPage />} />

        {/* feat/youtube-compliance — pages légales publiques (Privacy/Terms)
            requises par YouTube API Services. Liées depuis footer + signup. */}
        {/* fix/ecran-tv-jamais-vu-avant-la-soiree — apercu visuel de la TV, sans partie */}
        <Route path="/screen/apercu" element={<ScreenApercuPage />} />
        {/* feat/telephone-au-style-tv — apercu visuel du telephone joueur, sans partie */}
        <Route path="/play/apercu" element={<PlayApercuPage />} />
        {/* Conditions et confidentialité du service : réservées aux comptes
            connectés depuis la fermeture du site au public (10/12/2026). */}
        <Route
          path="/privacy"
          element={
            <ProtectedRoute>
              <PrivacyPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/terms"
          element={
            <ProtectedRoute>
              <TermsPage />
            </ProtectedRoute>
          }
        />
        {/* Compat ancien lien footer landing ("/cgu" historiquement). */}
        <Route path="/cgu" element={<Navigate to="/terms" replace />} />

        {/* Inscriptions fermées (Thomas, 10/12/2026) : le site est en développement. */}
        <Route path="/auth/signup" element={<Navigate to="/" replace />} />
        <Route path="/auth/login" element={<LoginPage />} />
        <Route path="/auth/forgot-password" element={<ForgotPasswordPage />} />
        <Route path="/auth/reset-password" element={<ResetPasswordPage />} />

        {/* Espace admin protégé : toutes les sous-routes héritent du layout. */}
        <Route
          path="/admin"
          element={
            <ProtectedRoute>
              <AdminLayout />
            </ProtectedRoute>
          }
        >
          <Route index element={<Navigate to="/admin/dashboard" replace />} />
          <Route path="dashboard" element={<DashboardPage />} />
          <Route path="tracks" element={<TracksPage />} />
          <Route
            path="tracks/:id"
            element={
              <Suspense fallback={null}>
                <PlaylistEditPage />
              </Suspense>
            }
          />
          <Route path="quizz" element={<QuizzPage />} />
          <Route
            path="quizz/:id"
            element={
              <Suspense fallback={null}>
                <QuizzPackEditPage />
              </Suspense>
            }
          />
          <Route path="settings" element={<SettingsPage />} />
          {/* feat/parc-comptes-apple — propriétaire seulement (l'API refuse le
              reste). Invisible pour ceux qui lancent les parties. */}
          <Route path="comptes-apple" element={<ComptesApplePage />} />
          {/* feat/back-office-en-familles — jeux d'arcade en test : la page se
              ferme elle-même aux comptes qui ne sont pas propriétaires. */}
          <Route path="arcade" element={<ArcadePage />} />
          {/* feat/reservation-de-creneaux — le client demande et paie ; le
              propriétaire accepte en fixant le prix. /admin/reserver reste
              ouvert aux comptes EN ATTENTE (cf. AdminLayout). */}
          <Route path="reserver" element={<ReserverPage />} />
          <Route path="reservations" element={<ReservationsPage />} />
          <Route path="account" element={<AccountPage />} />
          <Route path="import-playlist" element={<ImportPlaylistPage />} />
          <Route
            path="sessions/new"
            element={
              <Suspense fallback={null}>
                <SessionConfigPage />
              </Suspense>
            }
          />

          {/* Routes super-admin only — gardées par SuperAdminRouteGuard. */}
          {/* Le backend gate aussi via requireSuperAdmin sur /api/admin/*. */}
          <Route element={<SuperAdminRouteGuard />}>
            <Route path="super-admin" element={<SuperAdminPage />} />
            <Route path="voice-analytics" element={<VoiceAnalyticsPage />} />
            <Route path="aliases" element={<AliasesPage />} />
            <Route path="aliases-artists" element={<ArtistAliasesPage />} />
            <Route path="users" element={<UsersPage />} />
            <Route path="users/:id" element={<UserDetailPage />} />
            <Route path="library" element={<LibraryPage />} />
            <Route path="library/audit" element={<LibraryAuditPage />} />
            <Route path="library/tags" element={<LibraryTagsPage />} />
            <Route path="library/playlists/:id" element={<LibraryPlaylistDetailPage />} />
            <Route path="library/quiz-packs/:id" element={<LibraryQuizPackDetailPage />} />
          </Route>
        </Route>

        {/* Pages session : /host (host iPad) et /play (joueur mobile). */}
        <Route
          path="/host"
          element={
            <ProtectedRoute>
              <Suspense fallback={null}>
                <HostPage />
              </Suspense>
            </ProtectedRoute>
          }
        />
        <Route
          path="/play"
          element={
            <Suspense fallback={null}>
              <PlayPage />
            </Suspense>
          }
        />
        <Route
          path="/screen"
          element={
            <Suspense fallback={null}>
              <AvecRetour>
                <ScreenPage />
              </AvecRetour>
            </Suspense>
          }
        />
        {/* feat/tv-join-code-multidevice — jonction 2e device en mode Écran TV.
            /tv (saisie code) + /tv/:code (accès direct via QR). Public. */}
        <Route
          path="/tv"
          element={
            <Suspense fallback={null}>
              <TvJoinPage />
            </Suspense>
          }
        />
        <Route
          path="/tv/:code"
          element={
            <Suspense fallback={null}>
              <TvJoinPage />
            </Suspense>
          }
        />

        {/* Design system : visible uniquement en dev. */}
        {import.meta.env.DEV && (
          <Route
            path="/_design-system"
            element={
              <Suspense fallback={null}>
                <DesignSystemPage />
              </Suspense>
            }
          />
        )}

        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  );
}

export default App;
