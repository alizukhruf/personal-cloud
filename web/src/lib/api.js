const BASE = '/api';

export class ApiError extends Error {
  constructor(message, status = 0, code = 'request_failed') {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

function notifyUnauthorized() {
  window.dispatchEvent(new CustomEvent('mpc:unauthorized'));
}

async function request(path, options = {}) {
  const { method = 'GET', body, signal, headers: extraHeaders } = options;
  const headers = { Accept: 'application/json', ...(extraHeaders || {}) };
  const init = { method, credentials: 'same-origin', headers, signal };

  if (body instanceof FormData) {
    init.body = body;
  } else if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }

  let response;
  try {
    response = await fetch(`${BASE}${path}`, init);
  } catch (error) {
    if (error.name === 'AbortError') throw error;
    throw new ApiError('Cannot reach the server. Check that Personal Cloud is running.', 0, 'network_error');
  }

  const text = await response.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }

  if (response.status === 401) notifyUnauthorized();

  if (!response.ok) {
    throw new ApiError(
      data?.error?.message || `Request failed (${response.status}).`,
      response.status,
      data?.error?.code || 'request_failed',
    );
  }

  return data || {};
}

function queryString(params = {}) {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === '' || value === false) continue;
    search.set(key, String(value));
  }
  const text = search.toString();
  return text ? `?${text}` : '';
}

export const api = {
  // Authentication
  me: () => request('/auth/me'),
  login: (username, password) => request('/auth/login', { method: 'POST', body: { username, password } }),
  logout: () => request('/auth/logout', { method: 'POST' }),
  updateProfile: (payload) => request('/auth/profile', { method: 'PATCH', body: payload }),
  changePassword: (currentPassword, newPassword) =>
    request('/auth/password', { method: 'POST', body: { currentPassword, newPassword } }),
  sessions: () => request('/auth/sessions'),
  revokeSession: (id) => request(`/auth/sessions/${id}`, { method: 'DELETE' }),
  revokeOtherSessions: () => request('/auth/sessions/revoke-others', { method: 'POST' }),

  // Browsing
  browse: (params) => request(`/browse${queryString(params)}`),
  folderTree: () => request('/folders/tree'),
};

api.file = (id) => request(`/files/${id}`);
api.updateFile = (id, payload) => request(`/files/${id}`, { method: 'PATCH', body: payload });
api.trashFile = (id) => request(`/files/${id}`, { method: 'DELETE' });
api.restoreFile = (id) => request(`/files/${id}/restore`, { method: 'POST' });
api.deleteFile = (id) => request(`/files/${id}/permanent`, { method: 'DELETE' });
api.copyFile = (id) => request(`/files/${id}/copy`, { method: 'POST' });
api.bulkFiles = (action, ids) => request('/files/bulk', { method: 'POST', body: { action, ids } });
api.bulkDownload = (ids) =>
  fetch(`${BASE}/files/bulk-download`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ids }),
  });

api.createFolder = (name, parentId) =>
  request('/folders', { method: 'POST', body: { name, parent_id: parentId || null } });
api.updateFolder = (id, payload) => request(`/folders/${id}`, { method: 'PATCH', body: payload });
api.trashFolder = (id) => request(`/folders/${id}`, { method: 'DELETE' });
api.bulkFolders = (action, ids) => request('/folders/bulk', { method: 'POST', body: { action, ids } });

api.trash = () => request('/trash');
api.restoreTrashItem = (type, id) => request(`/trash/restore/${type}/${id}`, { method: 'POST' });
api.deleteTrashItem = (type, id) => request(`/trash/${type}/${id}`, { method: 'DELETE' });
api.emptyTrash = () => request('/trash/empty', { method: 'POST' });

api.stats = () => request('/system/stats');
api.storageInfo = () => request('/system/storage');
api.syncImports = (payload) => request('/system/import', { method: 'POST', body: payload });
api.importInfo = () => request('/system/import');
api.storageLocation = () => request('/system/storage-root');
api.updateStorageLocation = (payload) => request('/system/storage-root', { method: 'POST', body: payload });
api.updateAdminSettings = (payload) => request('/system/admin-settings', { method: 'PATCH', body: payload });
api.settings = () => request('/system/settings');
api.updateSettings = (payload) => request('/system/settings', { method: 'PATCH', body: payload });
api.activity = (limit = 20) => request(`/system/activity${queryString({ limit })}`);
api.downloads = (limit = 40) => request(`/system/downloads${queryString({ limit })}`);
api.appInfo = () => request('/system/app-info');
api.listDirectories = (path) => request(`/system/directories${queryString({ path })}`);
api.createDirectory = (parent, name) => request('/system/directories', { method: 'POST', body: { parent, name } });

api.lockerStatus = () => request('/locker');
api.unlockLocker = (pin) => request('/locker/unlock', { method: 'POST', body: { pin } });
api.lockerFiles = (lockerToken) => request('/locker/files', { headers: { 'X-Locker-Token': lockerToken } });
// Re-index encrypted files that are on disk but have no database row yet.
api.lockerRescan = (lockerToken) =>
  request('/locker/rescan', {
    method: 'POST',
    headers: { 'X-Locker-Token': lockerToken },
    body: { lockerToken },
  });
api.moveToLocker = (ids, lockerToken) =>
  request('/locker/files', {
    method: 'POST',
    headers: { 'X-Locker-Token': lockerToken },
    body: { ids, lockerToken },
  });
api.restoreLockerFile = (id, folderId, lockerToken) =>
  request(`/locker/${id}/restore`, {
    method: 'POST',
    headers: { 'X-Locker-Token': lockerToken },
    body: { folderId: folderId || null, lockerToken },
  });
api.deleteLockerFile = (id, lockerToken) =>
  request(`/locker/${id}`, {
    method: 'DELETE',
    headers: { 'X-Locker-Token': lockerToken },
  });
api.changeLockerPin = (currentPin, newPin) => request('/locker/pin', { method: 'PATCH', body: { currentPin, newPin } });
api.renameLockerFile = (id, name, lockerToken) =>
  request(`/locker/${id}/rename`, {
    method: 'PATCH',
    headers: { 'X-Locker-Token': lockerToken },
    body: { name, lockerToken },
  });

// Notepad
api.notes = (params) => request(`/notes${queryString(params)}`);
api.createNote = (payload = {}) => request('/notes', { method: 'POST', body: payload });
api.updateNote = (id, payload = {}) => request(`/notes/${id}`, { method: 'PATCH', body: payload });
api.duplicateNote = (id) => request(`/notes/${id}/duplicate`, { method: 'POST' });
api.deleteNote = (id) => request(`/notes/${id}`, { method: 'DELETE' });

api.previewUrl = (id, lockerToken) =>
  `${BASE}/files/${id}/preview${lockerToken ? `?locker=${encodeURIComponent(lockerToken)}` : ''}`;
api.downloadUrl = (id, lockerToken) =>
  `${BASE}/files/${id}/download${lockerToken ? `?locker=${encodeURIComponent(lockerToken)}` : ''}`;

export function uploadFile(file, folderId, { onProgress, signal, lockerToken } = {}) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `${BASE}/upload`);
    xhr.withCredentials = true;
    xhr.responseType = 'text';

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && onProgress) onProgress(event.loaded / event.total);
    };

    xhr.onload = () => {
      let data = null;
      try {
        data = xhr.responseText ? JSON.parse(xhr.responseText) : null;
      } catch {
        data = null;
      }
      if (xhr.status === 401) notifyUnauthorized();
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(data || {});
      } else {
        reject(
          new ApiError(
            data?.error?.message || `Upload failed (${xhr.status}).`,
            xhr.status,
            data?.error?.code || 'upload_failed',
          ),
        );
      }
    };

    xhr.onerror = () => reject(new ApiError('Upload failed because the connection was lost.', 0, 'network_error'));
    xhr.onabort = () => reject(new DOMException('Upload cancelled', 'AbortError'));

    const form = new FormData();
    form.append('files', file);
    if (folderId) form.append('folder_id', folderId);
    if (lockerToken) form.append('locker_token', lockerToken);

    if (signal) {
      if (signal.aborted) {
        reject(new DOMException('Upload cancelled', 'AbortError'));
        return;
      }
      signal.addEventListener('abort', () => xhr.abort(), { once: true });
    }

    xhr.send(form);
  });
}

export async function downloadZip(ids, filename = 'Personal Cloud.zip') {
  const response = await api.bulkDownload(ids);
  if (!response.ok) {
    let message = 'Could not prepare the ZIP download.';
    try {
      const data = await response.json();
      message = data?.error?.message || message;
    } catch {
      /* ignore */
    }
    if (response.status === 401) notifyUnauthorized();
    throw new ApiError(message, response.status, 'zip_failed');
  }
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
