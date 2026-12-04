import { Fragment } from 'react';
import { Check, Star } from 'lucide-react';
import { api } from '../lib/api.js';
import { formatDate, typeLabel } from '../lib/format.js';
import { AnimatedBytes, AnimatedPlural } from './AnimatedNumber.jsx';
import { FileThumb } from './FileKindIcon.jsx';
import { Menu } from './Menu.jsx';

export function SelectBox({ checked, onChange, label }) {
  return (
    <button
      type="button"
      className={`select-box ${checked ? 'is-checked' : ''}`}
      aria-pressed={checked}
      aria-label={label || (checked ? 'Deselect item' : 'Select item')}
      onClick={(event) => {
        event.stopPropagation();
        onChange();
      }}
    >
      {checked && <Check size={12} strokeWidth={3.2} />}
    </button>
  );
}

export function FileGrid({
  items,
  groups = null,
  view = 'grid',
  selected,
  onSelect,
  onOpen,
  menuFor,
  emptyState,
  selectable = true,
  previewToken = '',
}) {
  const grouped = Array.isArray(groups) && groups.length > 0;
  if (!items.length && !grouped) return emptyState || null;

  const renderRows = (rows, offset = 0) =>
    rows.map((item, index) => (
      <FileRow
        key={`${item.type}-${item.id}`}
        item={item}
        index={offset + index}
        selected={selected.has(item.id)}
        onSelect={onSelect}
        onOpen={onOpen}
        menuItems={menuFor(item)}
        selectable={selectable}
        previewToken={previewToken}
      />
    ));

  const renderCards = (rows, offset = 0) =>
    rows.map((item, index) => (
      <FileCard
        key={`${item.type}-${item.id}`}
        item={item}
        index={offset + index}
        selected={selected.has(item.id)}
        onSelect={onSelect}
        onOpen={onOpen}
        menuItems={menuFor(item)}
        selectable={selectable}
        previewToken={previewToken}
      />
    ));

  if (view === 'list') {
    return (
      <div className="file-table" role="table" aria-label="Files and folders">
        <div className="file-table__head" role="row">
          <span className="file-table__cell file-table__cell--check" role="columnheader">
            <span className="sr-only">Select</span>
          </span>
          <span className="file-table__cell file-table__cell--name" role="columnheader">
            Name
          </span>
          <span className="file-table__cell file-table__cell--type" role="columnheader">
            Type
          </span>
          <span className="file-table__cell file-table__cell--size" role="columnheader">
            Size
          </span>
          <span className="file-table__cell file-table__cell--modified" role="columnheader">
            Modified
          </span>
          <span className="file-table__cell file-table__cell--actions" role="columnheader">
            <span className="sr-only">Actions</span>
          </span>
        </div>
        {renderRows(items)}
        {grouped &&
          groups.map((group) => (
            <Fragment key={group.key}>
              <div className="file-group__head" role="row">
                <span className="file-group__label">{group.label}</span>
                <span className="file-group__count">
                  <AnimatedPlural count={group.items.length} singular="file" duration={600} />
                </span>
              </div>
              {renderRows(group.items)}
            </Fragment>
          ))}
      </div>
    );
  }

  return (
    <div className={grouped ? 'file-groups' : undefined}>
      {items.length > 0 && <div className="file-grid">{renderCards(items)}</div>}
      {grouped &&
        groups.map((group, groupIndex) => (
          <section className="file-group" key={group.key}>
            <h3 className="file-group__title">
              <span>{group.label}</span>
              <AnimatedPlural count={group.items.length} singular="file" duration={600} />
            </h3>
            <div className="file-grid">
              {renderCards(
                group.items,
                groups.slice(0, groupIndex).reduce((sum, item) => sum + item.items.length, 0),
              )}
            </div>
          </section>
        ))}
    </div>
  );
}

function FileCard({ item, index = 0, selected, onSelect, onOpen, menuItems, selectable = true, previewToken = '' }) {
  return (
    <article
      className={`item-card item-card--${item.type} ${selected ? 'is-selected' : ''}`}
      style={{ '--i': Math.min(index, 12) }}
      role="button"
      tabIndex={0}
      aria-label={`${item.name}, ${typeLabel(item)}`}
      aria-pressed={selected}
      onClick={(event) => onSelect(item, event)}
      onDoubleClick={() => onOpen(item)}
      onKeyDown={(event) => {
        if (event.key === 'Enter') onOpen(item);
        if (event.key === ' ') {
          event.preventDefault();
          onSelect(item, { ctrlKey: true });
        }
      }}
    >
      <div className="item-card__controls">
        {selectable && (
          <SelectBox
            checked={selected}
            onChange={() => onSelect(item, { ctrlKey: true })}
            label={`Select ${item.name}`}
          />
        )}
        <Menu items={menuItems} label={`Actions for ${item.name}`} />
      </div>
      <div className="item-card__visual">
        {item.type === 'file' && item.kind === 'image' && item.canPreview ? (
          <span className="item-card__preview">
            <img src={api.previewUrl(item.id, previewToken)} alt="" loading="lazy" draggable="false" />
          </span>
        ) : (
          <FileThumb item={item} size={item.type === 'folder' ? 58 : 54} previewToken={previewToken} />
        )}
        {item.starred && (
          <span className="item-card__star" title="Starred">
            <Star size={12} fill="currentColor" />
          </span>
        )}
      </div>
      <div className="item-card__body">
        <span className="item-card__name" title={item.name}>
          {item.name}
        </span>
        <span className="item-card__meta">
          {item.type === 'folder' ? (
            <>
              <AnimatedPlural count={item.itemCount || 0} singular="item" duration={650} /> ·{' '}
              {formatDate(item.updatedAt)}
            </>
          ) : (
            <>
              <AnimatedBytes value={item.size} duration={650} /> · {formatDate(item.updatedAt)}
            </>
          )}
        </span>
      </div>
    </article>
  );
}

function FileRow({ item, index = 0, selected, onSelect, onOpen, menuItems, selectable = true, previewToken = '' }) {
  return (
    <div
      className={`file-row file-row--${item.type} ${selected ? 'is-selected' : ''}`}
      style={{ '--i': Math.min(index, 12) }}
      role="row"
      tabIndex={0}
      aria-label={`${item.name}, ${typeLabel(item)}`}
      onClick={(event) => onSelect(item, event)}
      onDoubleClick={() => onOpen(item)}
      onKeyDown={(event) => {
        if (event.key === 'Enter') onOpen(item);
        if (event.key === ' ') {
          event.preventDefault();
          onSelect(item, { ctrlKey: true });
        }
      }}
    >
      <span className="file-row__cell file-row__cell--check" role="cell">
        {selectable && (
          <SelectBox
            checked={selected}
            onChange={() => onSelect(item, { ctrlKey: true })}
            label={`Select ${item.name}`}
          />
        )}
      </span>
      <span className="file-row__cell file-row__cell--name" role="cell">
        <FileThumb item={item} size={34} previewToken={previewToken} />
        <span className="file-row__name-copy">
          <span className="file-row__label" title={item.name}>
            {item.name}
          </span>
          <span className="file-row__mobile-meta">
            {typeLabel(item)} ·{' '}
            {item.type === 'folder' ? (
              <AnimatedPlural count={item.itemCount || 0} singular="item" duration={650} />
            ) : (
              <AnimatedBytes value={item.size} duration={650} />
            )}{' '}
            · {formatDate(item.updatedAt)}
          </span>
        </span>
        {item.starred && <Star size={12} className="file-row__star" fill="currentColor" aria-label="Starred" />}
      </span>
      <span className="file-row__cell file-row__cell--muted file-row__cell--type" role="cell">
        {typeLabel(item)}
      </span>
      <span className="file-row__cell file-row__cell--muted file-row__cell--size" role="cell">
        {item.type === 'folder' ? (
          <AnimatedPlural count={item.itemCount || 0} singular="item" duration={650} />
        ) : (
          <AnimatedBytes value={item.size} duration={650} />
        )}
      </span>
      <span className="file-row__cell file-row__cell--muted file-row__cell--modified" role="cell">
        {formatDate(item.updatedAt)}
      </span>
      <span className="file-row__cell file-row__cell--actions" role="cell">
        <Menu items={menuItems} label={`Actions for ${item.name}`} />
      </span>
    </div>
  );
}
