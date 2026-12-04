export function StorageBar({
  used = 0,
  total = 0,
  percent: forcedPercent,
  tone = 'azure',
  showLabels = false,
  freeLabel,
}) {
  const percent =
    forcedPercent !== undefined
      ? Math.max(0, Math.min(100, forcedPercent))
      : total > 0
        ? Math.max(0, Math.min(100, (used / total) * 100))
        : 0;

  return (
    <div className={`storage-bar storage-bar--${tone}`}>
      {showLabels && (
        <div className="storage-bar__labels">
          <span>{Math.round(percent)}% used</span>
          {freeLabel && <span>{freeLabel}</span>}
        </div>
      )}
      <div
        className="storage-bar__track"
        role="progressbar"
        aria-valuenow={Math.round(percent)}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <span className="storage-bar__fill" style={{ width: `${Math.max(percent, used > 0 ? 2 : 0)}%` }} />
      </div>
    </div>
  );
}
