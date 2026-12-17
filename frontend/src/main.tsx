import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import App from './App';
import { AuthProvider } from './auth/AuthContext';
import { SettingsProvider, SettingsSync } from './settings/SettingsContext';
import { markIncompleteOnLoad } from './upload/uploadManager';
import { registerServiceWorker } from './lib/installPrompt';
import { ApiError } from './api/client';
import './index.css';

markIncompleteOnLoad();
registerServiceWorker();

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // Retry once for network/5xx blips, never for 4xx: a 404 or 403
      // won't change on a second try, it just delays the error UI.
      retry: (count, err) => !(err instanceof ApiError && err.status >= 400 && err.status < 500) && count < 1,
      refetchOnWindowFocus: false,
    },
  },
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <SettingsProvider>
      <QueryClientProvider client={queryClient}>
        <BrowserRouter>
          <AuthProvider>
            <SettingsSync />
            <App />
          </AuthProvider>
        </BrowserRouter>
      </QueryClientProvider>
    </SettingsProvider>
  </StrictMode>,
);
