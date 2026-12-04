import { initials } from '../lib/format.js';

/**
 * Shared account avatar. Falls back to initials when the user has not added a
 * profile picture yet, so the header, sidebar and Settings always match.
 */
export function Avatar({ user, name, src, size = '', className = '', online = false, alt = '' }) {
  const label = name || user?.displayName || user?.username || 'Account';
  const image = src ?? user?.avatarUrl ?? '';

  return (
    <span className={`avatar ${size ? `avatar--${size}` : ''} ${className}`.trim()}>
      {image ? <img className="avatar__img" src={image} alt={alt} draggable="false" /> : initials(label)}
      {online && <span className="avatar__online" aria-hidden="true" />}
    </span>
  );
}
