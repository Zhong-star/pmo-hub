import { hasNonBlankText } from './formValidation';
import { useForm } from 'react-hook-form';
import type { RequestQueueItem } from './requestQueueApi';
import { useNavigationFormProtection } from './NavigationProtection';
import { ModalDialog } from '../../shared-ui/src/ModalDialog';

interface DenialActionProps {
  item: RequestQueueItem;
  disabled: boolean;
  open: boolean;
  onToggle: () => void;
  onSubmit: (explanation: string) => Promise<void>;
  /** Error from the last attempt, shown inside the dialog. */
  error?: string | null;
}

interface DenialValues { explanation: string; }

export function DenialAction({ item, disabled, open, onToggle, onSubmit, error }: DenialActionProps) {
  const form = useForm<DenialValues>({ defaultValues: { explanation: '' }, mode: 'onSubmit', reValidateMode: 'onChange' });
  const guardFormClose = useNavigationFormProtection('denial action', form.formState.isDirty, form.formState.isSubmitting);

  const isBlocked = disabled || form.formState.isSubmitting;

  function toggleAction() {
    if (!open) {
      onToggle();
      return;
    }
    guardFormClose(() => {
      form.reset({ explanation: '' });
      onToggle();
    });
  }

  return (
    <div className="request-denial-action">
      <button type="button" className="danger-button" aria-haspopup="dialog" aria-expanded={open} onClick={toggleAction} disabled={isBlocked}>
        Deny request
      </button>
      {open && (
        <ModalDialog
          title="Deny this request"
          description="The requester will receive your explanation and may contest within 14 days."
          onRequestClose={toggleAction}
          closeDisabled={isBlocked}
        >
        {error && <p className="form-error" role="alert">{error}</p>}
        <form className="request-queue-action-form" aria-label={`Deny request ${item.id}`} onSubmit={form.handleSubmit(async ({ explanation }) => onSubmit(explanation.trim()))}>
          <label className="form-field">
            <span>Explanation for denial</span>
            <textarea
              maxLength={2000}
              disabled={isBlocked}
              aria-invalid={Boolean(form.formState.errors.explanation)}
              {...form.register('explanation', {
                required: 'Enter an explanation before denying the request.',
                validate: (value) => hasNonBlankText(value) || 'Enter an explanation before denying the request.',
              })}
            />
            <span className="field-help">Required · up to 2,000 characters.</span>
            {form.formState.errors.explanation?.message && <span className="field-error">{form.formState.errors.explanation.message}</span>}
          </label>
          <div className="form-actions request-queue-action-buttons">
            <button type="button" className="secondary-button" onClick={toggleAction} disabled={isBlocked}>Keep request in queue</button>
            <button type="submit" className="danger-solid-button" disabled={isBlocked}>
              {form.formState.isSubmitting ? 'Denying…' : 'Confirm denial'}
            </button>
          </div>
        </form>
        </ModalDialog>
      )}
    </div>
  );
}
