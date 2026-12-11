/**
 * Filled silver Mac-style folder used by the finalized silver UI. It keeps
 * the same size/class API shape as the Lucide icons it replaces.
 */
export function FolderIcon({ size = 24, className = '' }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      className={`folder-icon ${className}`.trim()}
      aria-hidden="true"
      focusable="false"
    >
      <path d="M3 6a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v1.6H3z" fill="#8f9aa6" />
      <path
        d="M2.8 9.2h18.4l-1.3 9A2.3 2.3 0 0 1 17.6 20H6.4a2.3 2.3 0 0 1-2.3-1.8z"
        fill="#e8edf1"
        stroke="#66717d"
        strokeWidth="1.1"
      />
      <path d="M4.4 11.1h15.2" stroke="#fff" strokeWidth="1.2" opacity="0.85" />
    </svg>
  );
}

export default FolderIcon;
