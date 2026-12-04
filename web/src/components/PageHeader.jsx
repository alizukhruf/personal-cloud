export function PageHeader({ eyebrow, title, description, actions, className = '', children }) {
  return (
    <header className={`page-head ${className}`}>
      <div className="page-head__copy">
        {eyebrow && <p className="page-head__eyebrow">{eyebrow}</p>}
        <h1 className="page-head__title">{title}</h1>
        {description && <p className="page-head__description">{description}</p>}
        {children}
      </div>
      {actions && <div className="page-head__actions">{actions}</div>}
    </header>
  );
}
