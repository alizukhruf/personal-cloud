import { createContext, useCallback, useContext, useMemo, useRef, useState } from 'react';
import { uploadFile } from '../lib/api.js';
import { useRefresh } from '../context/RefreshContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import { useLocker } from '../context/LockerContext.jsx';
import { UploadModal } from './UploadModal.jsx';

const UploadContext = createContext(null);

function newId() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
  return `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

/**
 * Buttons often pass their click event straight to the upload helpers. Only a
 * real folder id counts, otherwise the upload would be aimed at a folder
 * called "[object Object]" and fail with "destination folder no longer
 * exists".
 */
function normalizeTarget(folderId, folderName) {
  return {
    id: typeof folderId === 'string' && folderId.trim() ? folderId.trim() : null,
    name: typeof folderName === 'string' && folderName.trim() ? folderName.trim() : 'My Files',
  };
}

export function UploadProvider({ children }) {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState([]);
  const [running, setRunning] = useState(false);
  const [target, setTarget] = useState({ id: null, name: 'My Files' });
  const controllerRef = useRef(null);
  const { notifyChanged } = useRefresh();
  const { token: lockerToken } = useLocker();
  const toast = useToast();

  const patch = useCallback((id, changes) => {
    setItems((list) => list.map((item) => (item.id === id ? { ...item, ...changes } : item)));
  }, []);

  const runQueue = useCallback(
    async (folder, queue) => {
      if (!queue.length) return;
      setRunning(true);
      const controller = new AbortController();
      controllerRef.current = controller;
      let uploaded = 0;
      let failed = 0;
      let autoFiled = 0;

      for (const item of queue) {
        if (controller.signal.aborted) {
          patch(item.id, { status: 'cancelled' });
          continue;
        }
        patch(item.id, { status: 'uploading', progress: 0, error: null });
        try {
          const result = await uploadFile(item.file, folder, {
            signal: controller.signal,
            lockerToken,
            onProgress: (progress) => patch(item.id, { progress }),
          });
          patch(item.id, { status: 'done', progress: 1 });
          uploaded += 1;
          if (result?.autoFiled) autoFiled += result.autoFiled;
        } catch (error) {
          if (error.name === 'AbortError') {
            patch(item.id, { status: 'cancelled' });
          } else {
            patch(item.id, { status: 'error', error: error.message });
            failed += 1;
          }
        }
      }

      controllerRef.current = null;
      setRunning(false);

      if (uploaded > 0) {
        notifyChanged();
        toast.success(
          `${uploaded} ${uploaded === 1 ? 'file' : 'files'} uploaded successfully${
            autoFiled ? ` · ${autoFiled} auto-filed` : ''
          }.`,
        );
      }
      if (failed > 0) {
        toast.error(`${failed} ${failed === 1 ? 'upload' : 'uploads'} failed. Check the list for details.`);
      }
    },
    [lockerToken, notifyChanged, patch, toast],
  );

  const addFiles = useCallback(
    (fileList, folderId = null, folderName = 'My Files') => {
      const files = Array.from(fileList || []).filter(Boolean);
      if (!files.length) return;
      const queue = files.map((file) => ({
        id: newId(),
        file,
        progress: 0,
        status: 'pending',
        error: null,
      }));
      const nextTarget = normalizeTarget(folderId, folderName);
      setTarget(nextTarget);
      setItems((list) => [...list, ...queue]);
      setOpen(true);
      runQueue(nextTarget.id, queue);
    },
    [runQueue],
  );

  const openUpload = useCallback((folderId = null, folderName = 'My Files') => {
    const nextTarget = normalizeTarget(folderId, folderName);
    setTarget(nextTarget);
    setOpen(true);
  }, []);

  const cancelAll = useCallback(() => {
    controllerRef.current?.abort();
    controllerRef.current = null;
    setItems((list) =>
      list.map((item) =>
        item.status === 'pending' || item.status === 'uploading' ? { ...item, status: 'cancelled' } : item,
      ),
    );
  }, []);

  const retryFailed = useCallback(() => {
    const failedItems = items.filter((item) => item.status === 'error' || item.status === 'cancelled');
    if (!failedItems.length) return;
    setItems((list) =>
      list.map((item) =>
        item.status === 'error' || item.status === 'cancelled'
          ? { ...item, status: 'pending', progress: 0, error: null }
          : item,
      ),
    );
    runQueue(
      target.id,
      failedItems.map((item) => ({ ...item, status: 'pending', progress: 0, error: null })),
    );
  }, [items, runQueue, target.id]);

  const clearFinished = useCallback(() => {
    setItems((list) => list.filter((item) => item.status === 'pending' || item.status === 'uploading'));
  }, []);

  const closeModal = useCallback(() => {
    setOpen(false);
    if (!running) {
      setTimeout(
        () => setItems((list) => list.filter((item) => item.status === 'pending' || item.status === 'uploading')),
        250,
      );
    }
  }, [running]);

  const value = useMemo(() => ({ addFiles, openUpload, running }), [addFiles, openUpload, running]);

  return (
    <UploadContext.Provider value={value}>
      {children}
      <UploadModal
        open={open}
        running={running}
        items={items}
        target={target}
        onClose={closeModal}
        onAddFiles={(files) => addFiles(files, target.id, target.name)}
        onCancel={cancelAll}
        onRetry={retryFailed}
        onClearFinished={clearFinished}
      />
    </UploadContext.Provider>
  );
}

export function useUpload() {
  const context = useContext(UploadContext);
  if (!context) throw new Error('useUpload must be used inside UploadProvider');
  return context;
}
