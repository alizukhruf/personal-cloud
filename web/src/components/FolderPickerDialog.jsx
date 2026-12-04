import { useEffect, useState } from 'react';
import { ArrowUp, Folder, FolderSearch, HardDrive, Loader2, Plus } from 'lucide-react';
import { api } from '../lib/api.js';
import { Modal } from './Modal.jsx';

export function FolderPickerDialog({ open, title, initialPath, onClose, onSelect }) {
  const [pathValue, setPathValue] = useState('');
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [newName, setNewName] = useState('');
  const [creating, setCreating] = useState(false);

  const browse = async (target) => {
    setLoading(true);
    setError('');
    try {
      const result = await api.listDirectories(target || undefined);
      setData(result);
      setPathValue(result.path);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    setData(null);
    setError('');
    setNewName('');
    setPathValue(initialPath || '');
    browse(initialPath || undefined);
  }, [open, initialPath]);

  const createFolder = async (event) => {
    event.preventDefault();
    if (!data?.path || !newName.trim() || creating) return;
    setCreating(true);
    setError('');
    try {
      const result = await api.createDirectory(data.path, newName.trim());
      setData(result);
      setPathValue(result.path);
      setNewName('');
    } catch (err) {
      setError(err.message);
    } finally {
      setCreating(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={title || 'Choose a folder'}
      subtitle="Browse this PC and pick the folder to use."
      size="lg"
      className="folder-picker-modal"
      footer={
        <>
          <button type="button" className="btn btn--ghost" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn--primary"
            onClick={() => {
              const chosen = pathValue.trim() || data?.path;
              if (chosen) onSelect(chosen);
            }}
            disabled={loading || !(pathValue.trim() || data?.path)}
          >
            <FolderSearch size={16} /> Use this folder
          </button>
        </>
      }
    >
      <form
        className="folder-picker__path"
        onSubmit={(event) => {
          event.preventDefault();
          if (pathValue.trim()) browse(pathValue.trim());
        }}
      >
        <HardDrive size={16} />
        <input
          className="input"
          value={pathValue}
          onChange={(event) => setPathValue(event.target.value)}
          spellCheck={false}
          placeholder="D:\MyCloudStorage"
        />
        <button type="submit" className="btn btn--ghost btn--sm" disabled={loading}>
          Go
        </button>
      </form>

      {data?.roots?.length > 1 && (
        <div className="folder-picker__roots">
          {data.roots.map((root) => (
            <button key={root.path} type="button" className="chip" onClick={() => browse(root.path)}>
              {root.name}
            </button>
          ))}
        </div>
      )}

      <div className="folder-picker__bar">
        <button
          type="button"
          className="btn btn--ghost btn--sm"
          onClick={() => data?.parent && browse(data.parent)}
          disabled={!data?.parent || loading}
        >
          <ArrowUp size={15} /> Up
        </button>
        <form className="folder-picker__new" onSubmit={createFolder}>
          <input
            className="input"
            value={newName}
            onChange={(event) => setNewName(event.target.value)}
            placeholder="New folder name"
            maxLength={80}
          />
          <button type="submit" className="btn btn--ghost btn--sm" disabled={!newName.trim() || creating}>
            {creating ? <Loader2 size={15} className="spin" /> : <Plus size={15} />} New folder
          </button>
        </form>
      </div>

      {error && <p className="folder-picker__error">{error}</p>}

      <div className="folder-picker__list" role="listbox" aria-label="Folders">
        {loading && <p className="folder-picker__empty">Loading folders…</p>}
        {!loading && data && data.entries.length === 0 && (
          <p className="folder-picker__empty">This folder has no subfolders. Choose it with “Use this folder”.</p>
        )}
        {!loading &&
          data?.entries.map((entry) => (
            <button
              key={entry.path}
              type="button"
              role="option"
              aria-selected={false}
              className="folder-picker__item"
              onClick={() => browse(entry.path)}
              title={entry.path}
            >
              <Folder size={17} />
              <span>{entry.name}</span>
            </button>
          ))}
      </div>
    </Modal>
  );
}
