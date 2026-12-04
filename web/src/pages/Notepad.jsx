import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Bold,
  CalendarClock,
  ClipboardCopy,
  Code2,
  Columns2,
  Copy,
  Download,
  Eye,
  Heading1,
  Heading2,
  Italic,
  Link2,
  List,
  ListChecks,
  Loader2,
  Minus,
  NotebookPen,
  PenLine,
  Pin,
  PinOff,
  Plus,
  Quote,
  Search,
  Sparkles,
  Strikethrough,
  Trash2,
  Upload,
} from 'lucide-react';
import { api } from '../lib/api.js';
import { formatDateTime, formatRelative } from '../lib/format.js';
import { useRefresh } from '../context/RefreshContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import { ConfirmDialog } from '../components/Modal.jsx';

/**
 * Notepad
 * -------
 * A Markdown notebook with auto-save. Notes live in the cloud database, so the
 * desktop app, the browser and the phone all see the same text. Everything is
 * edited as Markdown and rendered by the small formatter below (no third-party
 * library, no raw HTML from the note is ever executed).
 */

const COLORS = [
  { value: 'blue', label: 'Blue' },
  { value: 'sky', label: 'Sky' },
  { value: 'teal', label: 'Teal' },
  { value: 'amber', label: 'Amber' },
  { value: 'rose', label: 'Rose' },
  { value: 'slate', label: 'Slate' },
];

const MODES = [
  { value: 'write', label: 'Write', icon: PenLine },
  { value: 'split', label: 'Split', icon: Columns2 },
  { value: 'preview', label: 'Preview', icon: Eye },
];

const escapeHtml = (value) =>
  String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

function inlineMarkdown(text) {
  let out = escapeHtml(text);
  out = out.replace(/`([^`]+)`/g, '<code>$1</code>');
  out = out.replace(
    /\[([^\]]+)\]\((https?:\/\/[^\s)]+|mailto:[^\s)]+)\)/g,
    '<a href="$2" target="_blank" rel="noreferrer">$1</a>',
  );
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
  out = out.replace(/~~([^~]+)~~/g, '<del>$1</del>');
  return out;
}

/** Minimal, safe Markdown renderer (headings, lists, tasks, code, quotes). */
function renderMarkdown(source) {
  const lines = String(source || '')
    .replace(/\r\n/g, '\n')
    .split('\n');
  const html = [];
  let listType = null;
  let inCode = false;
  let paragraph = [];

  const closeList = () => {
    if (listType) {
      html.push(`</${listType}>`);
      listType = null;
    }
  };
  const flushParagraph = () => {
    if (!paragraph.length) return;
    html.push(`<p>${inlineMarkdown(paragraph.join(' '))}</p>`);
    paragraph = [];
  };

  for (const rawLine of lines) {
    const line = rawLine.trimEnd();

    if (/^```/.test(line.trim())) {
      flushParagraph();
      closeList();
      html.push(inCode ? '</code></pre>' : '<pre class="notes-code"><code>');
      inCode = !inCode;
      continue;
    }
    if (inCode) {
      html.push(`${escapeHtml(rawLine)}\n`);
      continue;
    }

    if (!line.trim()) {
      flushParagraph();
      closeList();
      continue;
    }

    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      flushParagraph();
      closeList();
      const level = heading[1].length;
      html.push(`<h${level}>${inlineMarkdown(heading[2])}</h${level}>`);
      continue;
    }

    if (/^(-{3,}|\*{3,}|_{3,})$/.test(line.trim())) {
      flushParagraph();
      closeList();
      html.push('<hr />');
      continue;
    }

    const quote = /^&gt;\s?(.*)$/.exec(escapeHtml(line.trim()));
    if (quote) {
      flushParagraph();
      closeList();
      html.push(`<blockquote>${inlineMarkdown(quote[1])}</blockquote>`);
      continue;
    }

    const task = /^[-*+]\s+\[([ xX])\]\s+(.*)$/.exec(line.trim());
    if (task) {
      flushParagraph();
      if (listType !== 'ul') {
        closeList();
        html.push('<ul class="notes-tasks">');
        listType = 'ul';
      }
      const checked = task[1].toLowerCase() === 'x';
      html.push(
        `<li class="notes-task ${checked ? 'is-done' : ''}"><span class="notes-task__box">${
          checked ? '✓' : ''
        }</span>${inlineMarkdown(task[2])}</li>`,
      );
      continue;
    }

    const bullet = /^[-*+]\s+(.*)$/.exec(line.trim());
    if (bullet) {
      flushParagraph();
      if (listType !== 'ul') {
        closeList();
        html.push('<ul>');
        listType = 'ul';
      }
      html.push(`<li>${inlineMarkdown(bullet[1])}</li>`);
      continue;
    }

    const ordered = /^\d+[.)]\s+(.*)$/.exec(line.trim());
    if (ordered) {
      flushParagraph();
      if (listType !== 'ol') {
        closeList();
        html.push('<ol>');
        listType = 'ol';
      }
      html.push(`<li>${inlineMarkdown(ordered[1])}</li>`);
      continue;
    }

    closeList();
    paragraph.push(line.trim());
  }

  if (inCode) html.push('</code></pre>');
  flushParagraph();
  closeList();
  return html.join('\n');
}

const noteSnippet = (body) =>
  String(body || '')
    .replace(/[*_`~#>|]/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 96);

const noteTitle = (note) => note.title || 'Untitled note';

const sortNotes = (list) =>
  [...list].sort((a, b) => Number(b.pinned) - Number(a.pinned) || new Date(b.updatedAt) - new Date(a.updatedAt));

const safeFileStem = (value) =>
  String(value || '')
    .replace(/[\\/:*?"<>|]+/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80) || 'note';

export function Notepad() {
  const { notifyChanged } = useRefresh();
  const toast = useToast();
  const bodyRef = useRef(null);
  const importRef = useRef(null);
  const activeIdRef = useRef('');

  const [notes, setNotes] = useState([]);
  const [activeId, setActiveId] = useState('');
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [color, setColor] = useState('blue');
  const [pinned, setPinned] = useState(false);
  const [mode, setMode] = useState('split');
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState('idle');
  const [error, setError] = useState('');
  const [savedAt, setSavedAt] = useState('');
  const [deleteState, setDeleteState] = useState(null);
  const [deleteBusy, setDeleteBusy] = useState(false);

  const activeNote = useMemo(() => notes.find((note) => note.id === activeId) || null, [notes, activeId]);

  const visibleNotes = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return notes;
    return notes.filter(
      (note) => noteTitle(note).toLowerCase().includes(needle) || note.body.toLowerCase().includes(needle),
    );
  }, [notes, query]);

  const stats = useMemo(() => {
    const trimmed = body.trim();
    const words = trimmed ? trimmed.split(/\s+/).length : 0;
    return {
      words,
      characters: body.length,
      lines: body ? body.split(/\r?\n/).length : 0,
      readMinutes: Math.max(1, Math.round(words / 200)),
    };
  }, [body]);

  const previewHtml = useMemo(() => renderMarkdown(body), [body]);

  useEffect(() => {
    activeIdRef.current = activeId;
  }, [activeId]);

  const applyNote = useCallback((note) => {
    setActiveId(note.id);
    setTitle(note.title || '');
    setBody(note.body || '');
    setColor(note.color || 'blue');
    setPinned(Boolean(note.pinned));
    setSavedAt(note.updatedAt || '');
    setStatus('saved');
    setError('');
  }, []);

  useEffect(() => {
    let active = true;
    setLoading(true);
    api
      .notes()
      .then((data) => {
        if (!active) return;
        const next = sortNotes(data.notes || []);
        setNotes(next);
        if (next.length) applyNote(next[0]);
      })
      .catch((err) => {
        if (active) setError(err.message);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [applyNote]);

  const persist = useCallback(
    async ({ silent = true } = {}) => {
      if (!activeId) return null;
      setSaving(true);
      setStatus('saving');
      try {
        const result = await api.updateNote(activeId, { title, body, color, pinned });
        setNotes((current) => sortNotes(current.map((note) => (note.id === result.note.id ? result.note : note))));
        // A save can resolve after the user switched notes; only reflect the
        // status when this note is still the open one.
        if (activeIdRef.current === result.note.id) {
          setSavedAt(result.note.updatedAt);
          setStatus('saved');
          setError('');
        }
        if (!silent) toast.success(result.message || 'Note saved.');
        return result.note;
      } catch (err) {
        if (activeIdRef.current === activeId) {
          setStatus('error');
          setError(err.message);
        }
        if (!silent) toast.error(err.message);
        return null;
      } finally {
        setSaving(false);
      }
    },
    [activeId, title, body, color, pinned, toast],
  );

  // Auto-save: any edit is written to the cloud shortly after typing stops.
  useEffect(() => {
    if (!activeNote) return undefined;
    if (
      activeNote.title === title &&
      activeNote.body === body &&
      activeNote.color === color &&
      Boolean(activeNote.pinned) === pinned
    ) {
      return undefined;
    }
    setStatus('dirty');
    const timer = window.setTimeout(() => {
      persist({ silent: true });
    }, 800);
    return () => window.clearTimeout(timer);
  }, [title, body, color, pinned, activeNote, persist]);

  const selectNote = async (note) => {
    if (note.id === activeId) return;
    if (activeNote && status === 'dirty') await persist({ silent: true });
    applyNote(note);
  };

  // Write any pending edits before switching to a new/duplicated note so the
  // auto-save debounce can never drop the last few keystrokes.
  const flushPending = async () => {
    if (!activeNote) return null;
    const changed =
      activeNote.title !== title ||
      activeNote.body !== body ||
      activeNote.color !== color ||
      Boolean(activeNote.pinned) !== pinned;
    if (!changed) return null;
    return persist({ silent: true });
  };

  const createNote = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await flushPending();
      const result = await api.createNote({ title: '', body: '', color: 'blue' });
      setNotes((current) => sortNotes([result.note, ...current]));
      applyNote(result.note);
      notifyChanged();
      toast.success('New note created.');
      window.setTimeout(() => bodyRef.current?.focus(), 60);
    } catch (err) {
      toast.error(err.message);
    } finally {
      setBusy(false);
    }
  };

  const duplicateNote = async () => {
    if (!activeId) return;
    try {
      await flushPending();
      const result = await api.duplicateNote(activeId);
      setNotes((current) => sortNotes([result.note, ...current]));
      applyNote(result.note);
      toast.success(result.message || 'Note duplicated.');
    } catch (err) {
      toast.error(err.message);
    }
  };

  const confirmDelete = async () => {
    if (!deleteState) return;
    setDeleteBusy(true);
    try {
      const result = await api.deleteNote(deleteState.id);
      const remaining = notes.filter((note) => note.id !== deleteState.id);
      setNotes(remaining);
      setDeleteState(null);
      notifyChanged();
      toast.success(result.message || 'Note deleted.');
      if (activeId === result.id || !remaining.some((note) => note.id === activeId)) {
        if (remaining.length) applyNote(remaining[0]);
        else applyNote({ id: '', title: '', body: '', color: 'blue', pinned: false, updatedAt: '' });
      }
    } catch (err) {
      toast.error(err.message);
    } finally {
      setDeleteBusy(false);
    }
  };

  const copyNote = async () => {
    try {
      await navigator.clipboard.writeText(title ? `${title}\n\n${body}` : body);
      toast.success('Note copied to the clipboard.');
    } catch {
      toast.error('The clipboard is not available.');
    }
  };

  const downloadNote = () => {
    const content = body.startsWith('#') ? body : `# ${title || 'Untitled note'}\n\n${body}`;
    const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${safeFileStem(title)}.md`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 3000);
  };

  const importNote = async (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) {
      toast.error('That file is too large to import as a note.');
      return;
    }
    try {
      await flushPending();
      const text = await file.text();
      const result = await api.createNote({
        title: file.name.replace(/\.(md|markdown|txt)$/i, ''),
        body: text,
      });
      setNotes((current) => sortNotes([result.note, ...current]));
      applyNote(result.note);
      notifyChanged();
      toast.success('Note imported.');
    } catch (err) {
      toast.error(err.message);
    }
  };

  /* Markdown helpers -------------------------------------------------------- */

  const insertAtCursor = (text, selectOffset = text.length) => {
    const element = bodyRef.current;
    const start = element ? element.selectionStart : body.length;
    const end = element ? element.selectionEnd : body.length;
    setBody(`${body.slice(0, start)}${text}${body.slice(end)}`);
    window.requestAnimationFrame(() => {
      if (!element) return;
      element.focus();
      element.setSelectionRange(start + selectOffset, start + selectOffset);
    });
  };

  const wrapSelection = (before, after = before, placeholder = 'text') => {
    const element = bodyRef.current;
    const start = element ? element.selectionStart : body.length;
    const end = element ? element.selectionEnd : body.length;
    const selected = body.slice(start, end) || placeholder;
    setBody(`${body.slice(0, start)}${before}${selected}${after}${body.slice(end)}`);
    window.requestAnimationFrame(() => {
      if (!element) return;
      element.focus();
      element.setSelectionRange(start + before.length, start + before.length + selected.length);
    });
  };

  const prefixLine = (prefix) => {
    const element = bodyRef.current;
    const start = element ? element.selectionStart : body.length;
    const lineStart = body.lastIndexOf('\n', Math.max(0, start - 1)) + 1;
    setBody(`${body.slice(0, lineStart)}${prefix}${body.slice(lineStart)}`);
    window.requestAnimationFrame(() => {
      if (!element) return;
      element.focus();
      const caret = start + prefix.length;
      element.setSelectionRange(caret, caret);
    });
  };

  const insertTimestamp = () => {
    const stamp = new Date().toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
    insertAtCursor(`**${stamp}** — `);
  };

  const handleEditorKeyDown = (event) => {
    const mod = event.ctrlKey || event.metaKey;
    const key = event.key.toLowerCase();
    if (mod && key === 's') {
      event.preventDefault();
      persist({ silent: false });
      return;
    }
    if (mod && key === 'b') {
      event.preventDefault();
      wrapSelection('**', '**', 'bold text');
      return;
    }
    if (mod && key === 'i') {
      event.preventDefault();
      wrapSelection('*', '*', 'italic text');
      return;
    }
    if (event.key === 'Tab') {
      event.preventDefault();
      insertAtCursor('  ', 2);
    }
  };

  const tools = [
    { key: 'bold', label: 'Bold (Ctrl+B)', icon: Bold, run: () => wrapSelection('**', '**', 'bold text') },
    { key: 'italic', label: 'Italic (Ctrl+I)', icon: Italic, run: () => wrapSelection('*', '*', 'italic text') },
    { key: 'strike', label: 'Strikethrough', icon: Strikethrough, run: () => wrapSelection('~~', '~~', 'text') },
    { key: 'h1', label: 'Heading 1', icon: Heading1, run: () => prefixLine('# ') },
    { key: 'h2', label: 'Heading 2', icon: Heading2, run: () => prefixLine('## ') },
    { key: 'list', label: 'Bulleted list', icon: List, run: () => prefixLine('- ') },
    { key: 'tasks', label: 'Checklist', icon: ListChecks, run: () => prefixLine('- [ ] ') },
    { key: 'quote', label: 'Quote', icon: Quote, run: () => prefixLine('> ') },
    { key: 'code', label: 'Code block', icon: Code2, run: () => wrapSelection('\n```\n', '\n```\n', 'code') },
    { key: 'link', label: 'Link', icon: Link2, run: () => wrapSelection('[', '](https://)', 'link text') },
    { key: 'rule', label: 'Divider', icon: Minus, run: () => insertAtCursor('\n---\n') },
    { key: 'date', label: 'Insert date and time', icon: CalendarClock, run: insertTimestamp },
  ];

  const statusLabel = saving
    ? 'Saving…'
    : status === 'dirty'
      ? 'Unsaved changes'
      : status === 'error'
        ? 'Save failed'
        : savedAt
          ? `Saved ${formatRelative(savedAt)}`
          : 'Saved';

  return (
    <div className="page notes-page">
      <header className="notes-hero">
        <span className="notes-hero__icon">
          <NotebookPen size={26} />
        </span>
        <div className="notes-hero__copy">
          <p className="notes-hero__eyebrow">
            <Sparkles size={12} /> Quick access
          </p>
          <h1 className="notes-hero__title">Notepad</h1>
          <p className="notes-hero__meta">
            {loading
              ? 'Loading your notes…'
              : `${notes.length} note${notes.length === 1 ? '' : 's'} · saved to your cloud`}
          </p>
        </div>
        <div className="notes-hero__actions">
          <button type="button" className="btn btn--primary" onClick={createNote} disabled={busy}>
            {busy ? <Loader2 size={16} className="spin" /> : <Plus size={16} />} New note
          </button>
          <button type="button" className="btn btn--ghost" onClick={() => importRef.current?.click()}>
            <Upload size={16} /> Import
          </button>
          <input
            ref={importRef}
            type="file"
            accept=".md,.markdown,.txt,text/plain,text/markdown"
            hidden
            onChange={importNote}
          />
        </div>
      </header>

      {error && (
        <div className="notice">
          <p>{error}</p>
        </div>
      )}

      <div className="notes-workspace">
        <aside className="notes-list" aria-label="Saved notes">
          <label className="notes-search">
            <Search size={15} aria-hidden="true" />
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search notes…"
              aria-label="Search notes"
            />
          </label>
          <div className="notes-list__scroll">
            {loading && <span className="skeleton-row" />}
            {!loading && !visibleNotes.length && (
              <p className="notes-list__empty">
                {notes.length ? 'No notes match your search.' : 'No notes yet. Create your first one.'}
              </p>
            )}
            {visibleNotes.map((note) => (
              <button
                key={note.id}
                type="button"
                className={`notes-list__item notes-list__item--${note.color} ${
                  note.id === activeId ? 'is-active' : ''
                }`}
                onClick={() => selectNote(note)}
              >
                <span className="notes-list__head">
                  <span className="notes-list__title">{noteTitle(note)}</span>
                  {note.pinned && <Pin size={12} className="notes-list__pin" aria-label="Pinned" />}
                </span>
                <span className="notes-list__snippet">{noteSnippet(note.body) || 'Empty note'}</span>
                <span className="notes-list__meta">
                  {formatRelative(note.updatedAt)} ·{' '}
                  {note.body.trim() ? `${note.body.trim().split(/\s+/).length} words` : '0 words'}
                </span>
              </button>
            ))}
          </div>
        </aside>

        {activeId ? (
          <section className="notes-editor" aria-label="Note editor" onKeyDown={handleEditorKeyDown}>
            <div className="notes-editor__head">
              <input
                className="notes-title"
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                placeholder="Note title"
                aria-label="Note title"
                maxLength={180}
              />
              <div className="notes-colors" role="group" aria-label="Note colour">
                {COLORS.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    className={`notes-color notes-color--${option.value} ${color === option.value ? 'is-active' : ''}`}
                    onClick={() => setColor(option.value)}
                    title={option.label}
                    aria-label={`${option.label} label`}
                    aria-pressed={color === option.value}
                  />
                ))}
              </div>
              <div className="notes-editor__actions">
                <button
                  type="button"
                  className={`icon-btn ${pinned ? 'is-active' : ''}`}
                  onClick={() => setPinned((value) => !value)}
                  title={pinned ? 'Unpin note' : 'Pin note'}
                  aria-label={pinned ? 'Unpin note' : 'Pin note'}
                >
                  {pinned ? <PinOff size={16} /> : <Pin size={16} />}
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  onClick={duplicateNote}
                  title="Duplicate note"
                  aria-label="Duplicate note"
                >
                  <Copy size={16} />
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  onClick={copyNote}
                  title="Copy note text"
                  aria-label="Copy note text"
                >
                  <ClipboardCopy size={16} />
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  onClick={downloadNote}
                  title="Download as Markdown"
                  aria-label="Download as Markdown"
                >
                  <Download size={16} />
                </button>
                <button
                  type="button"
                  className="icon-btn icon-btn--danger"
                  onClick={() => setDeleteState(activeNote)}
                  title="Delete note"
                  aria-label="Delete note"
                >
                  <Trash2 size={16} />
                </button>
              </div>
            </div>

            <div className="notes-toolbar">
              <div className="notes-toolbar__group" role="group" aria-label="Formatting">
                {tools.map(({ key, label, icon: Icon, run }) => (
                  <button
                    key={key}
                    type="button"
                    className="icon-btn icon-btn--sm"
                    onClick={run}
                    title={label}
                    aria-label={label}
                  >
                    <Icon size={16} />
                  </button>
                ))}
              </div>
              <div className="notes-modes" role="group" aria-label="Editor view">
                {MODES.map(({ value, label, icon: Icon }) => (
                  <button
                    key={value}
                    type="button"
                    className={`notes-mode ${mode === value ? 'is-active' : ''}`}
                    onClick={() => setMode(value)}
                    aria-pressed={mode === value}
                    title={`${label} view`}
                  >
                    <Icon size={14} />
                    <span>{label}</span>
                  </button>
                ))}
              </div>
            </div>

            <div className={`notes-panes notes-panes--${mode}`}>
              {mode !== 'preview' && (
                <textarea
                  ref={bodyRef}
                  className="notes-textarea"
                  value={body}
                  onChange={(event) => setBody(event.target.value)}
                  placeholder={
                    'Start writing…\n\nMarkdown works here: # headings, **bold**, - lists, - [ ] tasks, `code`, > quotes.'
                  }
                  aria-label="Note text"
                  spellCheck="true"
                />
              )}
              {mode !== 'write' && (
                <article className="notes-preview" aria-label="Markdown preview">
                  {body.trim() ? (
                    <div dangerouslySetInnerHTML={{ __html: previewHtml }} />
                  ) : (
                    <p className="notes-preview__empty">Your formatted note appears here.</p>
                  )}
                </article>
              )}
            </div>

            <footer className="notes-status">
              <span className={`notes-status__state is-${saving ? 'saving' : status}`}>
                {saving ? (
                  <Loader2 size={13} className="spin" />
                ) : (
                  <span className="notes-status__dot" aria-hidden="true" />
                )}
                {statusLabel}
              </span>
              <span className="notes-status__stats">
                {stats.words} words · {stats.characters} characters · {stats.lines} lines · ~{stats.readMinutes} min
                read
              </span>
              <span className="notes-status__time">
                {savedAt ? `Last saved ${formatDateTime(savedAt)}` : 'Not saved yet'}
              </span>
            </footer>
          </section>
        ) : (
          <section className="notes-editor notes-editor--empty">
            <span className="notes-editor__empty-icon">
              <NotebookPen size={30} />
            </span>
            <h2>No note selected</h2>
            <p>Create a note to start writing. Everything is auto-saved to your private cloud.</p>
            <button type="button" className="btn btn--primary" onClick={createNote} disabled={busy}>
              <Plus size={16} /> New note
            </button>
          </section>
        )}
      </div>

      <ConfirmDialog
        open={Boolean(deleteState)}
        title={`Delete “${deleteState ? noteTitle(deleteState) : ''}”?`}
        description="This note is removed from your cloud permanently."
        confirmLabel="Delete note"
        busy={deleteBusy}
        onConfirm={confirmDelete}
        onClose={() => {
          if (!deleteBusy) setDeleteState(null);
        }}
      />
    </div>
  );
}
