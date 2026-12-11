import { LogoMark } from './Logo.jsx';

/**
 * Compatibility wrapper for older call sites. The finalized silver UI uses
 * the static PC logo everywhere, including the header, hero and login page.
 */
export function LogoReveal({ size = 120, className = '', title }) {
  return <LogoMark size={size} className={className} title={title} />;
}

export default LogoReveal;
