import { useEffect, useState } from 'react';
import { Download } from 'lucide-react';
import { api } from '../lib/api.js';
import { typeLabel } from '../lib/format.js';
import { FileKindIcon } from './FileKindIcon.jsx';

export function PreviewBody({ file, lockerToken }) {
  const previewUrl = api.previewUrl(file.id, lockerToken);
  const isTextual = file.preview === 'text' || file.preview === 'csv';
  const [text, setText] = useState(null);
  const [textError, setTextError] = useState('');
  const [loadingText, setLoadingText] = useState(isTextual);

  useEffect(() => {
    if (!isTextual) return undefined;
    let active = true;
    setLoadingText(true);
    setText(null);
    setTextError('');
    fetch(previewUrl, { credentials: 'same-origin' })
      .then(async (response) => {
        if (!response.ok) throw new Error(`Could not load this file (${response.status}).`);
        const body = await response.text();
        if (active) setText(body.length > 400000 ? `${body.slice(0, 400000)}\n\n… preview truncated …` : body);
      })
      .catch((error) => {
        if (active) setTextError(error.message);
      })
      .finally(() => {
        if (active) setLoadingText(false);
      });
    return () => {
      active = false;
    };
  }, [file.id, isTextual, previewUrl]);

  if (file.preview === 'image') {
    return (
      <div className="preview__media preview__media--image">
        <img src={previewUrl} alt={file.name} />
      </div>
    );
  }

  if (file.preview === 'pdf') {
    return <iframe className="preview__pdf" src={previewUrl} title={file.name} />;
  }

  if (file.preview === 'video') {
    return (
      <div className="preview__media">
        <video src={previewUrl} controls playsInline preload="metadata">
          Your browser cannot play this video.
        </video>
      </div>
    );
  }

  if (file.preview === 'audio') {
    return (
      <div className="preview__audio">
        <FileKindIcon item={file} size={96} />
        <p className="preview__audio-name">{file.name}</p>
        <audio src={previewUrl} controls preload="metadata">
          Your browser cannot play this audio.
        </audio>
      </div>
    );
  }

  if (isTextual) {
    if (loadingText) return <p className="preview__note">Loading preview…</p>;
    if (textError) return <p className="preview__note preview__note--error">{textError}</p>;
    if (text === null) return null;

    if (file.preview === 'csv') {
      const rows = csvToTable(text);
      return (
        <div className="preview__table-wrap">
          <table className="preview__table">
            <tbody>
              {rows.map((row, rowIndex) => (
                <tr key={rowIndex}>
                  {row.map((cell, cellIndex) =>
                    rowIndex === 0 ? <th key={cellIndex}>{cell}</th> : <td key={cellIndex}>{cell}</td>,
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    }

    return (
      <pre className="preview__text">
        <code>{text || '(empty file)'}</code>
      </pre>
    );
  }

  return (
    <div className="preview__fallback">
      <FileKindIcon item={file} size={96} />
      <p className="preview__fallback-title">No preview available</p>
      <p className="preview__fallback-text">
        {typeLabel(file)} files can’t be shown in the browser. Download the file to open it on your device.
      </p>
      <a className="btn btn--primary" href={api.downloadUrl(file.id, lockerToken)} download={file.name}>
        <Download size={16} /> Download {file.ext ? `.${file.ext}` : 'file'}
      </a>
    </div>
  );
}

function csvToTable(text) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (inQuotes) {
      if (char === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += char;
      }
    } else if (char === '"') {
      inQuotes = true;
    } else if (char === ',' || char === '\t') {
      row.push(field);
      field = '';
    } else if (char === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      if (rows.length >= 200) break;
    } else if (char !== '\r') {
      field += char;
    }
  }
  if (field.length || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.slice(0, 200);
}
