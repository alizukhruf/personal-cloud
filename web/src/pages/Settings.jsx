import { useEffect, useRef, useState } from 'react';
import {
  BadgeCheck,
  Camera,
  Check,
  ChevronDown,
  Database,
  Eye,
  EyeOff,
  FolderCog,
  FolderSearch,
  HardDrive,
  ImagePlus,
  KeyRound,
  LayoutGrid,
  List,
  Loader2,
  LockKeyhole,
  Monitor,
  Palette,
  RefreshCw,
  Save,
  Server,
  ShieldCheck,
  Smartphone,
  Trash2,
  UserRound,
} from 'lucide-react';
import { api } from '../lib/api.js';
import { connectedServer, isAndroidShell, openServerPicker } from '../lib/shell.js';
import { formatBytes, formatDateTime, formatRelative, pluralize } from '../lib/format.js';
import { prepareAvatar } from '../lib/images.js';
import { useAuth } from '../context/AuthContext.jsx';
import { useRefresh } from '../context/RefreshContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import { PageHeader } from '../components/PageHeader.jsx';
import { FolderPickerDialog } from '../components/FolderPickerDialog.jsx';
import { Avatar } from '../components/Avatar.jsx';
import { AppearanceStudio } from '../components/AppearanceStudio.jsx';

function SettingsSection({ icon: Icon, title, summary, badge, defaultOpen = false, children, className = '' }) {
  const [open, setOpen] = useState(defaultOpen);

  return (
    <section className={`panel settings-panel settings-dropdown ${open ? 'is-open' : ''} ${className}`.trim()}>
      <button
        type="button"
        className="settings-dropdown__toggle"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
      >
        <span className="settings-dropdown__icon">
          <Icon size={19} />
        </span>
        <span className="settings-dropdown__copy">
          <strong>{title}</strong>
          <small>{summary}</small>
        </span>
        {badge}
        <ChevronDown size={18} className="settings-dropdown__chevron" />
      </button>
      {open && <div className="settings-dropdown__body">{children}</div>}
    </section>
  );
}

function deviceIcon(userAgent = '') {
  return /mobile|android|iphone|ipad/i.test(userAgent) ? Smartphone : Monitor;
}

function formatUptime(totalSeconds) {
  const seconds = Math.max(0, Number(totalSeconds) || 0);
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (days > 0) return `${days} d ${hours} h`;
  if (hours > 0) return `${hours} h ${minutes} min`;
  return `${minutes} min`;
}

export function Settings() {
  const { user, settings, sessionId, setUser, saveSettings, refreshSession } = useAuth();
  const { notifyChanged } = useRefresh();
  const toast = useToast();
  const isAdmin = user?.role === 'admin';
  // The Android build ships a connect screen that stores the server address; only
  // that shell can change it, so the section below is phone-app only.
  const androidShell = isAndroidShell();
  const serverOrigin = connectedServer();

  const [displayName, setDisplayName] = useState(user?.displayName || '');
  const [email, setEmail] = useState(user?.email || '');
  const [avatar, setAvatar] = useState(user?.avatarUrl || '');
  const [avatarBusy, setAvatarBusy] = useState(false);
  const [profileBusy, setProfileBusy] = useState(false);
  const avatarInputRef = useRef(null);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPasswords, setShowPasswords] = useState(false);
  const [passwordBusy, setPasswordBusy] = useState(false);
  const [passwordError, setPasswordError] = useState('');

  const [prefsBusy, setPrefsBusy] = useState('');

  const [sessions, setSessions] = useState([]);
  const [sessionsLoading, setSessionsLoading] = useState(true);
  const [sessionBusy, setSessionBusy] = useState('');

  const [appInfo, setAppInfo] = useState(null);
  const [appLoading, setAppLoading] = useState(true);

  const [storageForm, setStorageForm] = useState({ storageRoot: '', importDir: '', migrate: true });
  const [storageBusy, setStorageBusy] = useState('');
  const [picker, setPicker] = useState('');
  const [limits, setLimits] = useState({ maxUploadMb: '', sessionDays: '' });
  const [limitsBusy, setLimitsBusy] = useState(false);
  const [lockerInfo, setLockerInfo] = useState(null);
  const [lockerPin, setLockerPin] = useState({ currentPin: '', newPin: '', confirmPin: '' });
  const [lockerPinBusy, setLockerPinBusy] = useState(false);

  useEffect(() => {
    setDisplayName(user?.displayName || '');
    setEmail(user?.email || '');
    setAvatar(user?.avatarUrl || '');
  }, [user?.displayName, user?.email, user?.avatarUrl]);

  useEffect(() => {
    let active = true;
    setSessionsLoading(true);
    api
      .sessions()
      .then((data) => {
        if (active) setSessions(data.sessions || []);
      })
      .catch((err) => {
        if (active) toast.error(err.message);
      })
      .finally(() => {
        if (active) setSessionsLoading(false);
      });
    return () => {
      active = false;
    };
  }, [toast]);

  useEffect(() => {
    let active = true;
    setAppLoading(true);
    api
      .appInfo()
      .then((data) => {
        if (!active) return;
        setAppInfo(data);
        setStorageForm((current) => ({
          storageRoot: current.storageRoot || data.storage?.root || '',
          importDir: current.importDir || data.storage?.importFolder || '',
          migrate: current.migrate,
        }));
        setLimits((current) => ({
          maxUploadMb: current.maxUploadMb || String(data.maxUploadMb ?? ''),
          sessionDays: current.sessionDays || String(data.sessionDays ?? ''),
        }));
      })
      .catch(() => {
        if (active) setAppInfo(null);
      })
      .finally(() => {
        if (active) setAppLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    api
      .lockerStatus()
      .then((data) => {
        if (active) setLockerInfo(data.locker || null);
      })
      .catch(() => {
        /* the PIN card simply hides its status if unavailable */
      });
    return () => {
      active = false;
    };
  }, []);

  const chooseAvatar = async (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      toast.error('Choose a PNG, JPG, WebP or GIF image.');
      return;
    }
    setAvatarBusy(true);
    try {
      setAvatar(await prepareAvatar(file));
    } catch (err) {
      toast.error(err.message);
    } finally {
      setAvatarBusy(false);
    }
  };

  const saveProfile = async (event) => {
    event.preventDefault();
    if (profileBusy) return;
    setProfileBusy(true);
    try {
      const result = await api.updateProfile({
        displayName: displayName.trim(),
        email: email.trim(),
        avatarUrl: avatar || null,
      });
      setUser(result.user);
      toast.success(result.message || 'Profile updated.');
    } catch (err) {
      toast.error(err.message);
    } finally {
      setProfileBusy(false);
    }
  };

  const changePassword = async (event) => {
    event.preventDefault();
    if (passwordBusy) return;
    setPasswordError('');
    if (newPassword.length < 8) {
      setPasswordError('Use at least 8 characters for the new password.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordError('The new passwords do not match.');
      return;
    }
    setPasswordBusy(true);
    try {
      const result = await api.changePassword(currentPassword, newPassword);
      toast.success(result.message || 'Password updated.');
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      const data = await api.sessions();
      setSessions(data.sessions || []);
    } catch (err) {
      setPasswordError(err.message);
    } finally {
      setPasswordBusy(false);
    }
  };

  const setPreference = async (patch, key) => {
    if (prefsBusy) return;
    setPrefsBusy(key);
    try {
      const result = await saveSettings(patch);
      toast.success(result.message || 'Preferences saved.');
    } catch (err) {
      toast.error(err.message);
    } finally {
      setPrefsBusy('');
    }
  };

  const revokeSession = async (session) => {
    setSessionBusy(session.id);
    try {
      const result = await api.revokeSession(session.id);
      toast.success(result.message || 'Session revoked.');
      if (result.current) {
        await refreshSession();
        return;
      }
      setSessions((current) => current.filter((item) => item.id !== session.id));
    } catch (err) {
      toast.error(err.message);
    } finally {
      setSessionBusy('');
    }
  };

  const revokeOthers = async () => {
    setSessionBusy('others');
    try {
      const result = await api.revokeOtherSessions();
      toast.success(result.message || 'Other sessions signed out.');
      const data = await api.sessions();
      setSessions(data.sessions || []);
    } catch (err) {
      toast.error(err.message);
    } finally {
      setSessionBusy('');
    }
  };

  const otherSessions = sessions.filter((session) => !session.current);
  const view = settings?.defaultView || 'grid';
  const compact = Boolean(settings?.compact);

  const refreshAppInfo = async () => {
    try {
      const info = await api.appInfo();
      setAppInfo(info);
      setLimits({
        maxUploadMb: String(info.maxUploadMb ?? ''),
        sessionDays: String(info.sessionDays ?? ''),
      });
    } catch {
      /* keep the last known values */
    }
  };

  const setStorageRootValue = (value) => {
    setStorageForm((current) => {
      const oldDefault = `${current.storageRoot}\\db`;
      const followsDefault = !current.importDir || current.importDir.trim().toLowerCase() === oldDefault.toLowerCase();
      return {
        ...current,
        storageRoot: value,
        importDir: followsDefault ? `${value}\\db` : current.importDir,
      };
    });
  };

  const applyPickedFolder = (picked) => {
    if (picker === 'root') setStorageRootValue(picked);
    if (picker === 'import') setStorageForm((current) => ({ ...current, importDir: picked }));
    setPicker('');
  };

  const saveLockerPin = async (event) => {
    event.preventDefault();
    if (lockerPinBusy) return;
    if (!/^\d{4,12}$/.test(lockerPin.newPin)) {
      toast.error('Use a 4–12 digit PIN.');
      return;
    }
    if (lockerPin.newPin !== lockerPin.confirmPin) {
      toast.error('PINs do not match.');
      return;
    }
    setLockerPinBusy(true);
    try {
      const result = await api.changeLockerPin(lockerPin.currentPin, lockerPin.newPin);
      toast.success(result.message || 'PIN updated.');
      setLockerPin({ currentPin: '', newPin: '', confirmPin: '' });
      if (result.locker) setLockerInfo(result.locker);
    } catch (err) {
      toast.error(err.message);
    } finally {
      setLockerPinBusy(false);
    }
  };

  const applyStorageLocation = async (event) => {
    event.preventDefault();
    if (storageBusy) return;
    setStorageBusy('apply');
    try {
      const result = await api.updateStorageLocation({
        storageRoot: storageForm.storageRoot.trim(),
        importDir: storageForm.importDir.trim(),
        migrate: storageForm.migrate,
      });
      toast.success(result.message || 'Storage location updated.');
      setStorageForm((current) => ({
        ...current,
        storageRoot: result.storageRoot || current.storageRoot,
        importDir: result.importDir || current.importDir,
      }));
      notifyChanged();
      await refreshAppInfo();
    } catch (err) {
      toast.error(err.message);
    } finally {
      setStorageBusy('');
    }
  };

  const rescanLibrary = async () => {
    if (storageBusy) return;
    setStorageBusy('rescan');
    try {
      const result = await api.syncImports();
      const total = (result.imported || 0) + (result.indexed || 0);
      if (total > 0) toast.success(result.message || `${total} file(s) indexed.`);
      else toast.info(result.message || 'Nothing new to index.');
      notifyChanged();
      await refreshAppInfo();
    } catch (err) {
      toast.error(err.message);
    } finally {
      setStorageBusy('');
    }
  };

  const saveLimits = async (event) => {
    event.preventDefault();
    if (limitsBusy) return;
    setLimitsBusy(true);
    try {
      const result = await api.updateAdminSettings({
        maxUploadMb: Number(limits.maxUploadMb),
        sessionDays: Number(limits.sessionDays),
      });
      toast.success(result.message || 'Limits saved.');
      setLimits({
        maxUploadMb: String(result.maxUploadMb ?? limits.maxUploadMb),
        sessionDays: String(result.sessionDays ?? limits.sessionDays),
      });
      await refreshAppInfo();
    } catch (err) {
      toast.error(err.message);
    } finally {
      setLimitsBusy(false);
    }
  };

  return (
    <div className="page settings-page">
      <PageHeader
        eyebrow="Settings"
        title="Settings"
        description="Manage your profile, security and how your cloud looks."
      />

      <div className="settings-grid settings-dropdowns">
        <SettingsSection
          icon={UserRound}
          title="Profile & security"
          summary="Your photo, name, password and Locker PIN."
          defaultOpen
          badge={<span className="badge badge--accent">Private account</span>}
        >
          <div className="settings-identity">
            <Avatar user={user} src={avatar} size="xl" alt="Profile picture" />
            <div className="settings-identity__copy">
              <h2>{user?.displayName || user?.username}</h2>
              <p>
                @{user?.username}
                {user?.role && (
                  <span className="badge">
                    <BadgeCheck size={12} /> {user.role}
                  </span>
                )}
              </p>
              <small>
                Joined {formatDateTime(user?.createdAt)} · Last sign-in {formatRelative(user?.lastLoginAt)}
              </small>
            </div>
            <div className="settings-identity__actions">
              <input
                ref={avatarInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif"
                hidden
                onChange={chooseAvatar}
              />
              <button
                type="button"
                className="btn btn--ghost btn--sm"
                onClick={() => avatarInputRef.current?.click()}
                disabled={avatarBusy}
              >
                {avatarBusy ? <Loader2 size={15} className="spin" /> : <Camera size={15} />} Choose photo
              </button>
              {avatar && (
                <button
                  type="button"
                  className="btn btn--ghost btn--sm btn--danger-text"
                  onClick={() => setAvatar('')}
                  disabled={avatarBusy}
                >
                  <Trash2 size={15} /> Remove
                </button>
              )}
            </div>
          </div>

          <div className="settings-subsection">
            <div className="settings-subsection__head">
              <h3>
                <ImagePlus size={16} /> Profile details
              </h3>
              <p>This is how your cloud greets you.</p>
            </div>
            <form className="form settings-profile-form" onSubmit={saveProfile}>
              <label className="field">
                <span className="field__label">Display name</span>
                <input
                  className="input"
                  value={displayName}
                  onChange={(event) => setDisplayName(event.target.value)}
                  maxLength={60}
                  required
                />
              </label>
              <label className="field">
                <span className="field__label">Email (optional)</span>
                <input
                  className="input"
                  type="email"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  placeholder="you@example.com"
                  autoComplete="email"
                />
                <span className="field__hint">Used only for your own reference — nothing is sent.</span>
              </label>
              <label className="field">
                <span className="field__label">Username</span>
                <input className="input" value={user?.username || ''} readOnly disabled />
                <span className="field__hint">The username cannot be changed.</span>
              </label>
              <div className="form__actions">
                <button type="submit" className="btn btn--primary" disabled={profileBusy}>
                  {profileBusy ? <Loader2 size={15} className="spin" /> : <Save size={15} />} Save profile
                </button>
              </div>
            </form>
          </div>

          <div className="settings-subsection">
            <div className="settings-subsection__head">
              <h3>
                <KeyRound size={16} /> Password
              </h3>
              <p>Changing your password signs out every other device.</p>
            </div>
            <form className="form settings-password-form" onSubmit={changePassword}>
              {passwordError && (
                <div className="auth__error" role="alert">
                  {passwordError}
                </div>
              )}
              <label className="field">
                <span className="field__label">Current password</span>
                <input
                  className="input"
                  type={showPasswords ? 'text' : 'password'}
                  value={currentPassword}
                  onChange={(event) => setCurrentPassword(event.target.value)}
                  autoComplete="current-password"
                  required
                />
              </label>
              <label className="field">
                <span className="field__label">New password</span>
                <input
                  className="input"
                  type={showPasswords ? 'text' : 'password'}
                  value={newPassword}
                  onChange={(event) => setNewPassword(event.target.value)}
                  autoComplete="new-password"
                  minLength={8}
                  required
                />
                <span className="field__hint">At least 8 characters.</span>
              </label>
              <label className="field">
                <span className="field__label">Confirm new password</span>
                <input
                  className="input"
                  type={showPasswords ? 'text' : 'password'}
                  value={confirmPassword}
                  onChange={(event) => setConfirmPassword(event.target.value)}
                  autoComplete="new-password"
                  minLength={8}
                  required
                />
              </label>
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={showPasswords}
                  onChange={(event) => setShowPasswords(event.target.checked)}
                />
                <span>{showPasswords ? <EyeOff size={14} /> : <Eye size={14} />} Show passwords</span>
              </label>
              <div className="form__actions">
                <button
                  type="submit"
                  className="btn btn--primary"
                  disabled={passwordBusy || !currentPassword || !newPassword}
                >
                  {passwordBusy ? <Loader2 size={15} className="spin" /> : <KeyRound size={15} />} Update password
                </button>
              </div>
            </form>
          </div>

          {isAdmin && (
            <div className="settings-subsection">
              <div className="settings-subsection__head">
                <h3>
                  <LockKeyhole size={16} /> Locker PIN
                </h3>
                <p>
                  {lockerInfo?.usingDefaultPin
                    ? 'Initial PIN is 1234. Change it here.'
                    : 'A custom PIN protects the Locker.'}
                </p>
              </div>
              <form className="form admin-form admin-form--locker" onSubmit={saveLockerPin}>
                <label className="field">
                  <span className="field__label">Current PIN</span>
                  <input
                    className="input"
                    type="password"
                    inputMode="numeric"
                    autoComplete="off"
                    value={lockerPin.currentPin}
                    onChange={(event) =>
                      setLockerPin((current) => ({
                        ...current,
                        currentPin: event.target.value.replace(/\D/g, '').slice(0, 12),
                      }))
                    }
                    maxLength={12}
                    disabled={lockerPinBusy}
                    required
                  />
                </label>
                <label className="field">
                  <span className="field__label">New PIN</span>
                  <input
                    className="input"
                    type="password"
                    inputMode="numeric"
                    autoComplete="off"
                    value={lockerPin.newPin}
                    onChange={(event) =>
                      setLockerPin((current) => ({
                        ...current,
                        newPin: event.target.value.replace(/\D/g, '').slice(0, 12),
                      }))
                    }
                    maxLength={12}
                    disabled={lockerPinBusy}
                    required
                  />
                  <span className="field__hint">4–12 digits.</span>
                </label>
                <label className="field">
                  <span className="field__label">Confirm new PIN</span>
                  <input
                    className="input"
                    type="password"
                    inputMode="numeric"
                    autoComplete="off"
                    value={lockerPin.confirmPin}
                    onChange={(event) =>
                      setLockerPin((current) => ({
                        ...current,
                        confirmPin: event.target.value.replace(/\D/g, '').slice(0, 12),
                      }))
                    }
                    maxLength={12}
                    disabled={lockerPinBusy}
                    required
                  />
                </label>
                <div className="form__actions">
                  <button
                    type="submit"
                    className="btn btn--primary"
                    disabled={lockerPinBusy || !lockerPin.currentPin || !lockerPin.newPin || !lockerPin.confirmPin}
                  >
                    {lockerPinBusy ? <Loader2 size={15} className="spin" /> : <Save size={15} />} Save PIN
                  </button>
                </div>
              </form>
            </div>
          )}
        </SettingsSection>

        <SettingsSection
          icon={Palette}
          title="Appearance"
          summary="Theme, accent colour, background and density."
          defaultOpen
        >
          <AppearanceStudio />
          <div className="studio__divider" role="presentation" />
          <span className="field__label">Default view</span>
          <div className="option-group" role="radiogroup" aria-label="Default view">
            <button
              type="button"
              role="radio"
              aria-checked={view === 'grid'}
              className={`option-card ${view === 'grid' ? 'is-active' : ''}`}
              onClick={() => setPreference({ defaultView: 'grid' }, 'view')}
              disabled={Boolean(prefsBusy)}
            >
              <LayoutGrid size={20} />
              <span className="option-card__title">Grid</span>
              <span className="option-card__text">Large thumbnails, best for photos.</span>
              {view === 'grid' && <Check size={16} className="option-card__check" />}
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={view === 'list'}
              className={`option-card ${view === 'list' ? 'is-active' : ''}`}
              onClick={() => setPreference({ defaultView: 'list' }, 'view')}
              disabled={Boolean(prefsBusy)}
            >
              <List size={20} />
              <span className="option-card__title">List</span>
              <span className="option-card__text">Compact rows with details.</span>
              {view === 'list' && <Check size={16} className="option-card__check" />}
            </button>
          </div>
          <label className="toggle-row">
            <span>
              <span className="toggle-row__title">Compact density</span>
              <span className="toggle-row__text">Tighter spacing across the app.</span>
            </span>
            <input
              type="checkbox"
              className="toggle"
              checked={compact}
              onChange={(event) => setPreference({ compact: event.target.checked }, 'compact')}
              disabled={Boolean(prefsBusy)}
            />
          </label>
        </SettingsSection>

        {isAdmin && (
          <SettingsSection
            icon={FolderCog}
            title="Admin controls"
            summary="Storage, Update DB folder, and installation limits."
            badge={
              <span className="badge badge--accent">
                <ShieldCheck size={12} /> Admin only
              </span>
            }
          >
            <form className="form admin-form" onSubmit={applyStorageLocation}>
              <label className="field">
                <span className="field__label">Storage location</span>
                <div className="path-field">
                  <input
                    className="input"
                    value={storageForm.storageRoot}
                    onChange={(event) => setStorageRootValue(event.target.value)}
                    placeholder="D:\\MyCloudStorage"
                    spellCheck={false}
                    disabled={Boolean(storageBusy)}
                    required
                  />
                  <button
                    type="button"
                    className="btn btn--ghost btn--sm path-field__browse"
                    onClick={() => setPicker('root')}
                    disabled={Boolean(storageBusy)}
                  >
                    <FolderSearch size={15} /> Browse
                  </button>
                </div>
                <span className="field__hint">
                  Created automatically, including <code>My Files</code>, <code>db</code> and <code>blobs</code>. The
                  folder must be on a drive this PC can write to.
                </span>
              </label>
              <label className="field">
                <span className="field__label">Drop folder for Update DB</span>
                <div className="path-field">
                  <input
                    className="input"
                    value={storageForm.importDir}
                    onChange={(event) => setStorageForm((current) => ({ ...current, importDir: event.target.value }))}
                    placeholder={`${storageForm.storageRoot || 'D:\\MyCloudStorage'}\\db`}
                    spellCheck={false}
                    disabled={Boolean(storageBusy)}
                  />
                  <button
                    type="button"
                    className="btn btn--ghost btn--sm path-field__browse"
                    onClick={() => setPicker('import')}
                    disabled={Boolean(storageBusy)}
                  >
                    <FolderSearch size={15} /> Browse
                  </button>
                </div>
                <span className="field__hint">
                  Files pasted here are moved into Photos, Videos, Documents, Audio or My Files when you press Update
                  DB.
                </span>
              </label>
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={storageForm.migrate}
                  onChange={(event) => setStorageForm((current) => ({ ...current, migrate: event.target.checked }))}
                  disabled={Boolean(storageBusy)}
                />
                <span>Move existing files to the new storage location</span>
              </label>
              <div className="form__actions">
                <button
                  type="submit"
                  className="btn btn--primary"
                  disabled={Boolean(storageBusy) || !storageForm.storageRoot.trim()}
                >
                  {storageBusy === 'apply' ? <Loader2 size={15} className="spin" /> : <Save size={15} />} Apply location
                </button>
                <button
                  type="button"
                  className="btn btn--ghost"
                  onClick={rescanLibrary}
                  disabled={Boolean(storageBusy)}
                >
                  {storageBusy === 'rescan' ? <Loader2 size={15} className="spin" /> : <RefreshCw size={15} />} Update
                  DB / rescan library
                </button>
              </div>
            </form>
            <div className="admin-panel__divider" />

            <form className="form admin-form admin-form--limits" onSubmit={saveLimits}>
              <label className="field">
                <span className="field__label">Maximum upload size (MB)</span>
                <input
                  className="input"
                  type="number"
                  min="1"
                  max="20480"
                  value={limits.maxUploadMb}
                  onChange={(event) => setLimits((current) => ({ ...current, maxUploadMb: event.target.value }))}
                  disabled={limitsBusy}
                  required
                />
                <span className="field__hint">Between 1 MB and 20480 MB (20 GB) per file.</span>
              </label>
              <label className="field">
                <span className="field__label">Session length (days)</span>
                <input
                  className="input"
                  type="number"
                  min="1"
                  max="365"
                  value={limits.sessionDays}
                  onChange={(event) => setLimits((current) => ({ ...current, sessionDays: event.target.value }))}
                  disabled={limitsBusy}
                  required
                />
                <span className="field__hint">How long a sign-in lasts before it must be renewed.</span>
              </label>
              <div className="form__actions">
                <button
                  type="submit"
                  className="btn btn--primary"
                  disabled={limitsBusy || !limits.maxUploadMb || !limits.sessionDays}
                >
                  {limitsBusy ? <Loader2 size={15} className="spin" /> : <Save size={15} />} Save limits
                </button>
              </div>
            </form>

            <div className="admin-panel__divider" />

            <dl className="about-grid admin-paths">
              <div>
                <dt>
                  <HardDrive size={14} /> Library folder
                </dt>
                <dd>
                  <code>{appInfo?.storage?.libraryRoot || '—'}</code>
                </dd>
              </div>
              <div>
                <dt>
                  <Database size={14} /> Drop folder
                </dt>
                <dd>
                  <code>{appInfo?.storage?.importFolder || '—'}</code>
                </dd>
              </div>
            </dl>
            <p className="field__hint admin-panel__db">
              Metadata database: <code>{appInfo?.database?.path || '—'}</code> · changes apply immediately, no restart
              needed.
            </p>
          </SettingsSection>
        )}

        <SettingsSection
          icon={ShieldCheck}
          title="Active sessions"
          summary={`${sessions.length} signed-in ${sessions.length === 1 ? 'device' : 'devices'}.`}
          badge={
            otherSessions.length > 0 ? <span className="badge badge--warn">{otherSessions.length} other</span> : null
          }
        >
          <div className="settings-subsection__head settings-sessions-head">
            <p>Devices currently signed in to your cloud.</p>
            <button
              type="button"
              className="btn btn--ghost btn--sm"
              onClick={revokeOthers}
              disabled={otherSessions.length === 0 || Boolean(sessionBusy)}
            >
              {sessionBusy === 'others' ? <Loader2 size={14} className="spin" /> : null} Sign out other devices
            </button>
          </div>
          {sessionsLoading ? (
            <div className="sessions-list">
              <span className="skeleton-row" />
              <span className="skeleton-row" />
            </div>
          ) : sessions.length === 0 ? (
            <p className="panel__empty">No active sessions found.</p>
          ) : (
            <ul className="sessions-list">
              {sessions.map((session) => {
                const DeviceIcon = deviceIcon(session.userAgent);
                const isCurrent = session.current || session.id === sessionId;
                const busy = sessionBusy === session.id;
                return (
                  <li key={session.id} className={`session-row ${isCurrent ? 'is-current' : ''}`}>
                    <span className="session-row__icon">
                      <DeviceIcon size={18} />
                    </span>
                    <span className="session-row__body">
                      <span className="session-row__title">
                        {session.userAgent}
                        {isCurrent && <span className="badge badge--accent">This device</span>}
                      </span>
                      <span className="session-row__meta">
                        {session.ip} · started {formatRelative(session.createdAt)} · last seen{' '}
                        {formatRelative(session.lastSeenAt)}
                      </span>
                    </span>
                    <button
                      type="button"
                      className="btn btn--ghost btn--sm"
                      onClick={() => revokeSession(session)}
                      disabled={busy}
                    >
                      {busy ? <Loader2 size={14} className="spin" /> : null} {isCurrent ? 'Sign out' : 'Revoke'}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </SettingsSection>

        <SettingsSection
          icon={Server}
          title="About this cloud"
          summary="Runtime details from the machine hosting your files."
          badge={appInfo ? <span className="badge badge--accent">v{appInfo.version}</span> : null}
        >
          {appLoading ? (
            <div className="about-grid">
              <span className="skeleton-block" />
              <span className="skeleton-block" />
              <span className="skeleton-block" />
              <span className="skeleton-block" />
            </div>
          ) : appInfo ? (
            <>
              <dl className="about-grid">
                <div>
                  <dt>
                    <HardDrive size={14} /> Storage
                  </dt>
                  <dd>
                    {formatBytes(appInfo.storage.diskFreeBytes)} free of {formatBytes(appInfo.storage.diskTotalBytes)}
                  </dd>
                </div>
                <div>
                  <dt>
                    <Database size={14} /> Database
                  </dt>
                  <dd>
                    {appInfo.database.sizeBytes != null ? formatBytes(appInfo.database.sizeBytes) : '—'} ·{' '}
                    {appInfo.database.status}
                  </dd>
                </div>
                <div>
                  <dt>
                    <Server size={14} /> Runtime
                  </dt>
                  <dd>
                    Node {appInfo.nodeVersion} · up {formatUptime(appInfo.uptimeSeconds)}
                  </dd>
                </div>
                <div>
                  <dt>
                    <ShieldCheck size={14} /> Upload limit
                  </dt>
                  <dd>
                    {formatBytes(appInfo.maxUploadMb * 1024 * 1024)} per file · {appInfo.environment}
                  </dd>
                </div>
              </dl>
              <div className="about-paths">
                <p>
                  <span>Storage root</span>
                  <code>{appInfo.storage.root}</code>
                  <span className={`badge ${appInfo.storage.writable ? 'badge--ok' : 'badge--warn'}`}>
                    {appInfo.storage.writable ? 'writable' : 'read-only'}
                  </span>
                </p>
                <p>
                  <span>Library folder</span>
                  <code>{appInfo.storage.libraryRoot || `${appInfo.storage.root}\\My Files`}</code>
                </p>
                <p>
                  <span>Drop folder</span>
                  <code>{appInfo.storage.importFolder}</code>
                </p>
                <p>
                  <span>Database file</span>
                  <code>{appInfo.database.path}</code>
                </p>
                <p>
                  <span>Server time</span>
                  <code>{formatDateTime(appInfo.serverTime)}</code>
                  <span className="badge">{pluralize(sessions.length, 'session')}</span>
                </p>
              </div>
            </>
          ) : (
            <p className="panel__empty">Could not load runtime details.</p>
          )}
        </SettingsSection>

        {androidShell && (
          <SettingsSection
            icon={Smartphone}
            title="Phone app server"
            summary="The Personal Cloud this app opens when you launch it."
            badge={<span className="badge badge--accent">Android app</span>}
          >
            <div className="settings-subsection">
              <div className="settings-subsection__head">
                <h3>
                  <Server size={14} /> Server address
                </h3>
                <button type="button" className="btn btn--ghost btn--sm" onClick={openServerPicker}>
                  <RefreshCw size={14} /> Change address
                </button>
              </div>
              <p className="field__hint">
                This app is connected to <code>{serverOrigin}</code>. Changing the address takes you back to the connect
                screen where the new server is entered and remembered for the next launch - sign in again afterwards,
                because sessions belong to the server you were connected to.
              </p>
            </div>
          </SettingsSection>
        )}
      </div>

      <FolderPickerDialog
        open={Boolean(picker)}
        title={picker === 'import' ? 'Choose the Update DB drop folder' : 'Choose the storage location'}
        initialPath={picker === 'import' ? storageForm.importDir || storageForm.storageRoot : storageForm.storageRoot}
        onClose={() => setPicker('')}
        onSelect={applyPickedFolder}
      />
    </div>
  );
}
