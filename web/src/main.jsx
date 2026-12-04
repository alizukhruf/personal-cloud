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
