import { Routes, Route } from 'react-router-dom';
import { LoginPage } from './pages/LoginPage';
import { AcceptInvitePage } from './pages/AcceptInvitePage';
import { DrivePage } from './pages/DrivePage';
import { BinPage } from './pages/BinPage';
import { SharedWithMePage } from './pages/SharedWithMePage';
import { AdminInvitesPage } from './pages/AdminInvitesPage';
import { SettingsPage } from './pages/SettingsPage';
import { SharePage } from './pages/SharePage';
import { LinkDevicePage } from './pages/LinkDevicePage';
import { ComputersPage } from './pages/ComputersPage';
import { RequireAuth, RequireAdmin } from './components/RequireAuth';

export default function App() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/accept-invite" element={<AcceptInvitePage />} />
      {/* Public download page for "anyone with the link" shares: no sign-in. */}
      <Route path="/s/:token" element={<SharePage />} />
      <Route
        path="/"
        element={
          <RequireAuth>
            <DrivePage />
          </RequireAuth>
        }
      />
      <Route
        path="/drive/:folderId"
        element={
          <RequireAuth>
            <DrivePage />
          </RequireAuth>
        }
      />
      <Route
        path="/computers"
        element={
          <RequireAuth>
            <ComputersPage />
          </RequireAuth>
        }
      />
      <Route
        path="/bin"
        element={
          <RequireAuth>
            <BinPage />
          </RequireAuth>
        }
      />
      <Route
        path="/shared"
        element={
          <RequireAuth>
            <SharedWithMePage />
          </RequireAuth>
        }
      />
      <Route
        path="/shared/:folderId"
        element={
          <RequireAuth>
            <SharedWithMePage />
          </RequireAuth>
        }
      />
      <Route
        path="/link"
        element={
          <RequireAuth>
            <LinkDevicePage />
          </RequireAuth>
        }
      />
      <Route
        path="/settings"
        element={
          <RequireAuth>
            <SettingsPage />
          </RequireAuth>
        }
      />
      <Route
        path="/admin/invites"
        element={
          <RequireAuth>
            <RequireAdmin>
              <AdminInvitesPage />
            </RequireAdmin>
          </RequireAuth>
        }
      />
    </Routes>
  );
}
