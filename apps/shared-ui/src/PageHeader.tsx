import type { ReactNode } from 'react';

export interface PageHeaderProps {
  /** Page title, rendered as the page's only h1. */
  title: ReactNode;
  /** Id of the h1, so a region can point aria-labelledby at it. */
  titleId?: string;
  /** One or two plain sentences under the title. */
  description?: ReactNode;
  /** Page-level actions: at most one primary button. */
  actions?: ReactNode;
  /** Content above the title, such as a back link. */
  before?: ReactNode;
  className?: string;
}

/** The page header every module uses: back link, h1 title, description and actions on the right. */
export function PageHeader({ title, titleId = 'page-title', description, actions, before, className }: PageHeaderProps) {
  return (
    <div className={`page-header${className ? ` ${className}` : ''}`}>
      {before && <div className="page-header__before">{before}</div>}
      <div className="page-header__row">
        <div className="page-header__text">
          <h1 id={titleId} tabIndex={-1}>{title}</h1>
          {description && <p className="page-header__description">{description}</p>}
        </div>
        {actions && <div className="page-header__actions">{actions}</div>}
      </div>
    </div>
  );
}
