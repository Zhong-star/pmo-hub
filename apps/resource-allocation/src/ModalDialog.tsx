import { useEffect, useId, useRef, type ReactNode } from 'react';
import { XIcon } from '../../shared-ui/src/Icons';

export interface ModalDialogProps {
  /** Visible heading; it also names the dialog for assistive technology. */
  title: ReactNode;
  /** Fixed id for the heading, so a form inside can point aria-labelledby at it. */
  titleId?: string;
  /** Short line under the heading. */
  description?: ReactNode;
  /** Accessible name of the X button in the header. */
  closeLabel?: string;
  /** Called for the X button and Escape. Run any unsaved-changes guard here. */
  onRequestClose: () => void;
  /** Disable the X button and ignore Escape, for example while a save is in flight. */
  closeDisabled?: boolean;
  /** md (default) fits short reason forms; lg fits multi-field editors. */
  size?: 'md' | 'lg';
  /** Element to focus when the dialog closes. Defaults to whatever had focus when it opened. */
  returnFocus?: () => HTMLElement | null;
  /** When this turns true, focus moves to the first form field (use it after async content loads). */
  focusFirstField?: boolean;
  className?: string;
  children: ReactNode;
}

/**
 * Focus the control that opened the dialog. A save often disables it for a moment, and a disabled
 * button cannot take focus, so wait for it to be enabled again (unless focus has moved elsewhere).
 */
function restoreFocus(target: HTMLElement | null) {
  if (!target?.isConnected) return;
  if (!target.matches(':disabled')) {
    target.focus();
    return;
  }
  const observer = new MutationObserver(() => {
    if (target.matches(':disabled')) return;
    observer.disconnect();
    if (target.isConnected && (!document.activeElement || document.activeElement === document.body)) target.focus();
  });
  observer.observe(target, { attributes: true, attributeFilter: ['disabled'] });
  window.setTimeout(() => observer.disconnect(), 5000);
}

const FIELD_SELECTOR = 'form input:not([type="hidden"]):not(:disabled), form select:not(:disabled), form textarea:not(:disabled)';

/**
 * Modal shell for every Tech Resource Allocation operation.
 *
 * It uses the native <dialog> element with showModal(), so the rest of the page is inert and
 * the dialog sits in the top layer. It stays in the React tree where it is rendered, so the
 * form keeps its context and region-scoped queries still find it.
 */
export function ModalDialog({
  title,
  titleId: fixedTitleId,
  description,
  closeLabel = 'Close dialog',
  onRequestClose,
  closeDisabled = false,
  size = 'md',
  returnFocus,
  focusFirstField = true,
  className,
  children,
}: ModalDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const generatedTitleId = useId();
  const titleId = fixedTitleId ?? generatedTitleId;
  const descriptionId = useId();
  const latest = useRef({ onRequestClose, closeDisabled, returnFocus });

  useEffect(() => {
    latest.current = { onRequestClose, closeDisabled, returnFocus };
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

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!focusFirstField || !dialog) return undefined;
    const focusField = () => {
      const field = dialog.querySelector<HTMLElement>(FIELD_SELECTOR);
      field?.focus();
      return Boolean(field);
    };
    if (focusField()) return undefined;
    // The form may arrive after its options load: focus its first field then, unless the person already moved on.
    const observer = new MutationObserver(() => {
      const active = document.activeElement;
      const untouched = !dialog.contains(active) || active === dialog || active?.classList.contains('modal-dialog__close');
      if (!untouched || focusField()) observer.disconnect();
    });
    observer.observe(dialog, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [focusFirstField]);

  function requestClose() {
    if (latest.current.closeDisabled) return;
    latest.current.onRequestClose();
  }

  return (
    <dialog
      ref={dialogRef}
      className={`modal-dialog modal-dialog--${size}${className ? ` ${className}` : ''}`}
      aria-labelledby={titleId}
      aria-describedby={description ? descriptionId : undefined}
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return;
        // Handle Escape here so the browser never closes the dialog behind the unsaved-changes guard.
        event.preventDefault();
        event.stopPropagation();
        requestClose();
      }}
      onCancel={(event) => {
        event.preventDefault();
        requestClose();
      }}
    >
      <header className="modal-dialog__header">
        <div className="modal-dialog__title">
          <h2 id={titleId}>{title}</h2>
          {description && <p id={descriptionId}>{description}</p>}
        </div>
        <button
          type="button"
          className="icon-button ui-inline-btn modal-dialog__close"
          aria-label={closeLabel}
          onClick={requestClose}
          disabled={closeDisabled}
        >
          <XIcon size={15} />
          <span aria-hidden="true">Close</span>
        </button>
      </header>
      <div className="modal-dialog__body">{children}</div>
    </dialog>
  );
}
