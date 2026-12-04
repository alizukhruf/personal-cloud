import { useEffect, useMemo, useState } from 'react';
import { FolderInput, HardDrive } from 'lucide-react';
import { api } from '../lib/api.js';
import { useToast } from '../context/ToastContext.jsx';
import { Modal } from './Modal.jsx';

function collectDescendants(tree, folderId) {
  const ids = new Set([folderId]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const folder of tree) {
      if (folder.parentId && ids.has(folder.parentId) && !ids.has(folder.id)) {
        ids.add(folder.id);
        changed = true;
      }
    }
  }
  return ids;
}

export function MoveDialog({ open, item, onClose, onMoved }) {
  const [tree, setTree] = useState([]);
  const [loading, setLoading] = useState(false);
  const [target, setTarget] = useState('');
  const [busy, setBusy] = useState(false);
  const toast = useToast();

  useEffect(() => {
    if (!open || !item) return undefined;
    let active = true;
    setLoading(true);
    setTarget('');
    api
      .folderTree()
      .then((data) => {
        if (active) setTree(data.folders || []);
      })
      .catch((error) => {
        if (active) toast.error(error.message);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, item?.id]);

  const blocked = useMemo(() => {
    if (!item) return new Set();
    if (item.type !== 'folder') return new Set();
    return collectDescendants(tree, item.id);
  }, [item, tree]);

  const options = useMemo(
    () =>
      tree.filter((folder) => {
        if (blocked.has(folder.id)) return false;
        const currentParent = item?.type === 'folder' ? item.parentId : item?.folderId;
        return folder.id !== (currentParent || null);
      }),
    [tree, blocked, item],
  );

  const submit = async () => {
    if (!item) return;
    setBusy(true);
    try {
      if (item.type === 'folder') {
        await api.updateFolder(item.id, { parent_id: target || null });
      } else {
        await api.updateFile(item.id, { folder_id: target || null });
      }
      toast.success(`Moved “${item.name}”.`);
      onMoved?.();
      onClose?.();
    } catch (error) {
      toast.error(error.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={busy ? undefined : onClose}
      title={`Move “${item?.name || ''}”`}
      subtitle="Pick a destination folder."
      size="sm"
      footer={
        <>
          <button type="button" className="btn btn--ghost" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="button" className="btn btn--primary" onClick={submit} disabled={busy || loading}>
            {busy ? 'Moving…' : 'Move here'}
          </button>
        </>
      }
    >
      <div className="move-list" role="radiogroup" aria-label="Destination folder">
        <button
          type="button"
          role="radio"
          aria-checked={target === ''}
          className={`move-option ${target === '' ? 'is-selected' : ''}`}
          onClick={() => setTarget('')}
        >
          <HardDrive size={18} />
          <span className="move-option__text">
            <span className="move-option__name">My Files</span>
            <span className="move-option__path">Root folder</span>
          </span>
        </button>
        {loading && <p className="move-empty">Loading folders…</p>}
        {!loading && options.length === 0 && <p className="move-empty">No other folders available.</p>}
        {options.map((folder) => (
          <button
            key={folder.id}
            type="button"
            role="radio"
            aria-checked={target === folder.id}
            className={`move-option ${target === folder.id ? 'is-selected' : ''}`}
            onClick={() => setTarget(folder.id)}
          >
            <FolderInput size={18} />
            <span className="move-option__text">
              <span className="move-option__name">{folder.name}</span>
              <span className="move-option__path">{folder.path}</span>
            </span>
          </button>
        ))}
      </div>
    </Modal>
  );
}
