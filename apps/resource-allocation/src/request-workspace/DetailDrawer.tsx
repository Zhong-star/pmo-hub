import { useEffect, useRef, type ReactNode } from 'react';
import { XIcon } from '../../../shared-ui/src/Icons';
import { restoreFocus } from '../../../shared-ui/src/ModalDialog';

export interface DetailDrawerProps {
  /** Visible heading; it also names the drawer for assistive technology. */
  title: ReactNode;
  /** Id of the heading, so content inside can point aria-labelledby at it. */
  titleId: string;
  /** Short line under the heading. */
  description?: ReactNode;
  /** Accessible name of the X button in the header. */
  closeLabel?: string;
  /** Called for the X button, Escape and a click outside the drawer. Run any unsaved-changes guard here. */
  onRequestClose: () => void;
  /** Element to focus when the drawer closes, such as the row that opened it. Defaults to whatever had focus when it opened. */
  returnFocus?: () => HTMLElement | null;
  /** Controls placed before the title, for example a Back button when one drawer leads to another. */
  headerStart?: ReactNode;
  className?: string;
  children: ReactNode;
}

/**
 * Right-hand drawer for viewing one record over a list (a view, not an operation).
 *
 * It is a native <dialog> opened with showModal(): it sits in the top layer over the list, so the
 * list keeps its width; the page behind is inert; Escape, the X button and a click outside close
 * it. Operations keep using ModalDialog, which stacks on top of it and returns focus into it.
 * It stays where it is rendered in the React tree, so region-scoped queries still find its content.
 */
export function DetailDrawer({
  title,
  titleId,
  description,
  closeLabel = 'Close drawer',
  onRequestClose,
  returnFocus,
  headerStart,
  className,
  children,
}: DetailDrawerProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const pointerStartedOutside = useRef(false);
  const latest = useRef({ onRequestClose, returnFocus });
  const descriptionId = `${titleId}-description`;

  useEffect(() => {
    latest.current = { onRequestClose, returnFocus };
  });

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return undefined;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (!dialog.open) dialog.showModal();
    return () => {
      if (dialog.open) dialog.close();
      restoreFocus(latest.current.returnFocus?.() ?? opener);
    };
  }, []);

  return (
    <dialog
      ref={dialogRef}
      className={`detail-drawer${className ? ` ${className}` : ''}`}
      aria-labelledby={titleId}
      aria-describedby={description ? descriptionId : undefined}
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return;
        // Handle Escape here so the browser never closes the drawer behind an unsaved-changes guard.
        event.preventDefault();
        event.stopPropagation();
        latest.current.onRequestClose();
      }}
      onCancel={(event) => {
        event.preventDefault();
        latest.current.onRequestClose();
      }}
      onPointerDown={(event) => {
        // The drawer fills its box, so a press on the <dialog> itself is a press on the backdrop.
        pointerStartedOutside.current = event.target === dialogRef.current;
      }}
      onClick={(event) => {
        const outside = event.target === dialogRef.current && pointerStartedOutside.current;
        pointerStartedOutside.current = false;
        if (outside) latest.current.onRequestClose();
      }}
    >
      <div className="detail-drawer__panel">
        <header className="detail-drawer__header">
          {headerStart && <div className="detail-drawer__header-start">{headerStart}</div>}
          <div className="detail-drawer__title">
            <h2 id={titleId}>{title}</h2>
            {description && <p id={descriptionId}>{description}</p>}
          </div>
          <button
            type="button"
            className="detail-drawer__close"
            aria-label={closeLabel}
            onClick={() => latest.current.onRequestClose()}
          >
            <XIcon size={18} />
          </button>
        </header>
        <div className="detail-drawer__body">{children}</div>
      </div>
    </dialog>
  );
}
