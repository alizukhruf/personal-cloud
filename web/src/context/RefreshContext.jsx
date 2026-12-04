import { createContext, useCallback, useContext, useMemo, useState } from 'react';

const RefreshContext = createContext(null);

/**
 * A tiny broadcast used to keep the sidebar counters, dashboard and file
 * lists in sync after uploads, moves or deletions.
 */
export function RefreshProvider({ children }) {
  const [version, setVersion] = useState(0);
  const notifyChanged = useCallback(() => setVersion((current) => current + 1), []);
  const value = useMemo(() => ({ version, notifyChanged }), [version, notifyChanged]);
  return <RefreshContext.Provider value={value}>{children}</RefreshContext.Provider>;
}

export function useRefresh() {
  const context = useContext(RefreshContext);
  if (!context) throw new Error('useRefresh must be used inside RefreshProvider');
  return context;
}
