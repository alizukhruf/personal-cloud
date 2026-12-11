import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { App } from './App.jsx';
import { AuthProvider } from './context/AuthContext.jsx';
import { AppearanceProvider } from './context/AppearanceContext.jsx';
import { ToastProvider } from './context/ToastContext.jsx';
import { RefreshProvider } from './context/RefreshContext.jsx';
import { LockerProvider } from './context/LockerContext.jsx';
import { UploadProvider } from './components/UploadProvider.jsx';
import './theme.css';
// Loaded after the theme on purpose: it removes the effects that cost the most
// per frame (blurred backdrops, animated glows) while keeping the same look.
import './perf.css';
// Screen-edge handling for the phone shell (camera cutout, gesture bar); it has
// to come last so its insets win over the theme's fixed offsets.
import './mobile.css';
// Finalized silver design for web, desktop and mobile. It must stay last.
import './silver.css';

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <BrowserRouter>
      <AuthProvider>
        <AppearanceProvider>
          <ToastProvider>
            <RefreshProvider>
              <LockerProvider>
                <UploadProvider>
                  <App />
                </UploadProvider>
              </LockerProvider>
            </RefreshProvider>
          </ToastProvider>
        </AppearanceProvider>
      </AuthProvider>
    </BrowserRouter>
  </StrictMode>,
);
