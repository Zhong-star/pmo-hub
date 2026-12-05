import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { StarIcon, XIcon } from '../../shared-ui/src/Icons';
import type { CancelLessonBody, LessonDetails, LessonDraft, RejectLessonBody } from './api';
import { LessonCommentsSection } from './LessonCommentsSection';
import { useDialogBackdropClose, useDialogFocus } from './useDialogFocus';
import './DraftEditor.css';

import { formatTimestamp } from '../../shared-ui/src/format';
import { lessonStatusClass, lessonStatusLabel } from './labels';
type CancelLessonDialogProps = {
  draft: LessonDraft;
  onClose: () => void;
  onReload: (lessonId: number) => Promise<LessonDraft>;
  onConfirm: (lessonId: number, input: CancelLessonBody) => Promise<LessonDraft>;
  onRegisterNavigationCloseRequest?: (requestClose: (() => boolean) | null) => void;
};

function getReasonFieldError(error: unknown): string | null {
  if (typeof error !== 'object' || error === null || !('response' in error)) return null;
  const response = error.response;
  if (typeof response !== 'object' || response === null || !('data' in response)) return null;
  const data = response.data;
  if (typeof data !== 'object' || data === null || !('fieldErrors' in data)) return null;
  const fieldErrors = data.fieldErrors;
  if (typeof fieldErrors !== 'object' || fieldErrors === null || !('reason' in fieldErrors)) return null;
  return typeof fieldErrors.reason === 'string' ? fieldErrors.reason : null;
}

function getApiErrorCode(error: unknown): string | null {
  if (typeof error !== 'object' || error === null) return null;
  if ('response' in error) {
    const response = error.response;
    if (typeof response === 'object' && response !== null && 'data' in response) {
      const data = response.data;
      if (typeof data === 'object' && data !== null && 'code' in data && typeof data.code === 'string') {
        return data.code;
      }
    }
  }
  return 'code' in error && typeof error.code === 'string' ? error.code : null;
}

function formatTimestampUtc(value: string): string {
  return formatTimestamp(value);
}

export function CancelLessonDialog({ draft, onClose, onReload, onConfirm, onRegisterNavigationCloseRequest }: CancelLessonDialogProps) {
  const [currentDraft, setCurrentDraft] = useState(draft);
  const [version, setVersion] = useState(draft.version);
  const [reason, setReason] = useState('');
  const [reasonError, setReasonError] = useState<string | null>(null);
  const [requestError, setRequestError] = useState<string | null>(null);
  const [hasVersionConflict, setHasVersionConflict] = useState(false);
  const [isDraftOpen, setIsDraftOpen] = useState(true);
  const [isReloading, setIsReloading] = useState(false);
  const [completedReloads, setCompletedReloads] = useState(0);
  const [isCancelling, setIsCancelling] = useState(false);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const reasonRef = useRef<HTMLTextAreaElement>(null);

  useDialogFocus(dialogRef, reasonRef);

  useEffect(() => {
    if (completedReloads > 0 && !isReloading) reasonRef.current?.focus();
  }, [completedReloads, isReloading]);

  const requestClose = useCallback(() => {
    if (isCancelling || isReloading) return false;
    if (reason.length > 0 && !window.confirm('Discard your cancellation reason?')) return false;
    onClose();
    return true;
  }, [isCancelling, isReloading, onClose, reason]);

  const backdropHandlers = useDialogBackdropClose(requestClose);

  useEffect(() => {
    onRegisterNavigationCloseRequest?.(requestClose);
    return () => onRegisterNavigationCloseRequest?.(null);
  }, [onRegisterNavigationCloseRequest, requestClose]);

  async function reloadCurrentDraft() {
    if (isReloading || isCancelling) return;
    setIsReloading(true);
    setRequestError(null);
    try {
      const latest = await onReload(currentDraft.id);
      setCurrentDraft(latest);
      setVersion(latest.version);
      setHasVersionConflict(false);
      setIsDraftOpen(true);
      setRequestError('Review the current lesson and confirm cancellation again. Your reason is still here.');
    } catch (error) {
      if (getApiErrorCode(error) === 'LESSON_NOT_OPEN') {
        setIsDraftOpen(false);
        setRequestError('This lesson is no longer Open and cannot be cancelled. Your reason is still here.');
      } else {
        setRequestError('The latest draft could not be loaded. Your reason is still here; try reloading again.');
      }
    } finally {
      setIsReloading(false);
      setCompletedReloads((reloads) => reloads + 1);
    }
  }

  async function confirmCancellation(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isCancelling || isReloading || hasVersionConflict || !isDraftOpen) return;
    if (!reason.trim()) {
      setReasonError('Enter a reason for cancelling this lesson.');
      setRequestError(null);
      reasonRef.current?.focus();
      return;
    }

    setIsCancelling(true);
    setReasonError(null);
    setRequestError(null);
    try {
      await onConfirm(currentDraft.id, { version, reason, ...(currentDraft.etag ? { etag: currentDraft.etag } : {}) });
      onClose();
    } catch (error) {
      setReasonError(getReasonFieldError(error));
      const errorCode = getApiErrorCode(error);
      if (errorCode === 'STALE_LESSON_VERSION') {
        setHasVersionConflict(true);
        setRequestError('This draft changed after you opened it. Reload the current version before confirming again. Your reason is still here.');
      } else if (errorCode === 'LESSON_NOT_OPEN') {
        setIsDraftOpen(false);
        setRequestError('This lesson is no longer Open and cannot be cancelled. Your reason is still here.');
      } else {
        setRequestError('The lesson could not be cancelled. Your reason is still here; try again.');
      }
    } finally {
      setIsCancelling(false);
    }
  }

  return createPortal(
    <dialog
      ref={dialogRef}
      className="draft-editor-dialog draft-editor-dialog--compact"
      aria-modal="true"
      aria-labelledby="cancel-lesson-title"
      aria-describedby="cancel-lesson-explanation"
      {...backdropHandlers}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          requestClose();
        }
      }}
      onCancel={(event) => {
        event.preventDefault();
        requestClose();
      }}
    >
      <form className="draft-editor-form" noValidate onSubmit={(event) => void confirmCancellation(event)}>
        <div className="draft-editor-heading">
          <div className="draft-editor-heading__meta">
            <h2 id="cancel-lesson-title">Cancel lesson</h2>
            <p className="draft-editor-meta">Draft #{currentDraft.id} · Open</p>
          </div>
          <button className="draft-editor-close" type="button" aria-label="Close cancellation" disabled={isCancelling || isReloading} onClick={requestClose}>
            <XIcon size={18} />
          </button>
        </div>
        <div className="draft-editor-body">
          <p id="cancel-lesson-explanation">This will archive “{currentDraft.title}”. The lesson will stay in My submissions as read-only.</p>
          <div className="draft-editor-field">
            <div className="draft-editor-field-header">
              <label htmlFor="lesson-cancellation-reason">Reason for cancellation</label>
              {!reasonError && (
                <p id="lesson-cancellation-reason-count" className="draft-editor-counter">{reason.length}/1,000 characters</p>
              )}
            </div>
            <textarea
              ref={reasonRef}
              id="lesson-cancellation-reason"
              required
              maxLength={1000}
              value={reason}
              aria-invalid={reasonError ? 'true' : undefined}
              aria-describedby={reasonError ? 'lesson-cancellation-reason-error' : 'lesson-cancellation-reason-count'}
              disabled={isCancelling || isReloading}
              onChange={(event) => {
                setReason(event.target.value);
                setReasonError(null);
                setRequestError(null);
              }}
            />
            {reasonError && (
              <p id="lesson-cancellation-reason-error" className="draft-editor-error" role="alert">{reasonError}</p>
            )}
          </div>
          {requestError && <p className="draft-editor-error" role="alert">{requestError}</p>}
          {hasVersionConflict && isDraftOpen && (
            <button className="draft-editor-secondary" type="button" disabled={isCancelling || isReloading} onClick={() => void reloadCurrentDraft()}>
              {isReloading ? 'Reloading…' : 'Reload current version'}
            </button>
          )}
        </div>
        <div className="draft-editor-actions">
          <button className="draft-editor-secondary" type="button" disabled={isCancelling || isReloading} onClick={requestClose}>Keep draft</button>
          <button className="draft-editor-primary draft-editor-danger" type="submit" disabled={isCancelling || isReloading || hasVersionConflict || !isDraftOpen}>
            {isCancelling ? 'Cancelling…' : 'Confirm cancellation'}
          </button>
        </div>
      </form>
    </dialog>,
    document.body,
  );
}

type RejectLessonDialogProps = {
  draft: LessonDraft;
  onClose: () => void;
  onReload: (lessonId: number) => Promise<LessonDraft>;
  onConfirm: (lessonId: number, input: RejectLessonBody) => Promise<LessonDraft>;
  onRegisterNavigationCloseRequest?: (requestClose: (() => boolean) | null) => void;
};

export function RejectLessonDialog({ draft, onClose, onReload, onConfirm, onRegisterNavigationCloseRequest }: RejectLessonDialogProps) {
  const [currentDraft, setCurrentDraft] = useState(draft);
  const [version, setVersion] = useState(draft.version);
  const [reason, setReason] = useState('');
  const [reasonError, setReasonError] = useState<string | null>(null);
  const [requestError, setRequestError] = useState<string | null>(null);
  const [hasVersionConflict, setHasVersionConflict] = useState(false);
  const [isAwaitingEvaluation, setIsAwaitingEvaluation] = useState(true);
  const [isReloading, setIsReloading] = useState(false);
  const [completedReloads, setCompletedReloads] = useState(0);
  const [isRejecting, setIsRejecting] = useState(false);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const reasonRef = useRef<HTMLTextAreaElement>(null);

  useDialogFocus(dialogRef, reasonRef);

  useEffect(() => {
    if (completedReloads > 0 && !isReloading) reasonRef.current?.focus();
  }, [completedReloads, isReloading]);

  const requestClose = useCallback(() => {
    if (isRejecting || isReloading) return false;
    if (reason.length > 0 && !window.confirm('Discard your rejection reason?')) return false;
    onClose();
    return true;
  }, [isRejecting, isReloading, onClose, reason]);

  const backdropHandlers = useDialogBackdropClose(requestClose);

  useEffect(() => {
    onRegisterNavigationCloseRequest?.(requestClose);
    return () => onRegisterNavigationCloseRequest?.(null);
  }, [onRegisterNavigationCloseRequest, requestClose]);

  async function reloadCurrentEvaluation() {
    if (isReloading || isRejecting) return;
    setIsReloading(true);
    setRequestError(null);
    try {
      const latest = await onReload(currentDraft.id);
      setCurrentDraft(latest);
      setVersion(latest.version);
      setHasVersionConflict(false);
      setIsAwaitingEvaluation(true);
      setRequestError('Review the current lesson and confirm rejection again. Your reason is still here.');
    } catch (error) {
      if (getApiErrorCode(error) === 'LESSON_NOT_AWAITING_EVALUATION') {
        setIsAwaitingEvaluation(false);
        setRequestError('This lesson no longer awaits PMO evaluation and cannot be rejected. Your reason is still here.');
      } else {
        setRequestError('The latest evaluation could not be loaded. Your reason is still here; try reloading again.');
      }
    } finally {
      setIsReloading(false);
      setCompletedReloads((reloads) => reloads + 1);
    }
  }

  async function confirmRejection(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isRejecting || isReloading || hasVersionConflict || !isAwaitingEvaluation) return;
    if (!reason.trim()) {
      setReasonError('Enter a reason for rejecting this lesson.');
      setRequestError(null);
      reasonRef.current?.focus();
      return;
    }

    setIsRejecting(true);
    setReasonError(null);
    setRequestError(null);
    try {
      await onConfirm(currentDraft.id, { version, reason, ...(currentDraft.etag ? { etag: currentDraft.etag } : {}) });
      onClose();
    } catch (error) {
      setReasonError(getReasonFieldError(error));
      const errorCode = getApiErrorCode(error);
      if (errorCode === 'STALE_LESSON_VERSION') {
        setHasVersionConflict(true);
        setRequestError('This lesson changed after you opened it. Reload the current version before confirming again. Your reason is still here.');
      } else if (errorCode === 'LESSON_NOT_AWAITING_EVALUATION') {
        setIsAwaitingEvaluation(false);
        setRequestError('This lesson no longer awaits PMO evaluation and cannot be rejected. Your reason is still here.');
      } else {
        setRequestError('The lesson could not be rejected. Your reason is still here; try again.');
      }
    } finally {
      setIsRejecting(false);
    }
  }

  return createPortal(
    <dialog
      ref={dialogRef}
      className="draft-editor-dialog draft-editor-dialog--compact"
      aria-modal="true"
      aria-labelledby="reject-lesson-title"
      aria-describedby="reject-lesson-explanation"
      {...backdropHandlers}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          requestClose();
        }
      }}
      onCancel={(event) => {
        event.preventDefault();
        requestClose();
      }}
    >
      <form className="draft-editor-form" noValidate onSubmit={(event) => void confirmRejection(event)}>
        <div className="draft-editor-heading">
          <div className="draft-editor-heading__meta">
            <h2 id="reject-lesson-title">Reject lesson</h2>
            <p className="draft-editor-meta">Lesson #{currentDraft.id} · PMO evaluation</p>
          </div>
          <button className="draft-editor-close" type="button" aria-label="Close rejection" disabled={isRejecting || isReloading} onClick={requestClose}>
            <XIcon size={18} />
          </button>
        </div>
        <div className="draft-editor-body">
          <p id="reject-lesson-explanation">This will archive “{currentDraft.title}”. The author can read the reason in My submissions.</p>
          <div className="draft-editor-field">
            <div className="draft-editor-field-header">
              <label htmlFor="lesson-rejection-reason">Reason for rejection</label>
              {!reasonError && (
                <p id="lesson-rejection-reason-count" className="draft-editor-counter">{reason.length}/1,000 characters</p>
              )}
            </div>
            <textarea
              ref={reasonRef}
              id="lesson-rejection-reason"
              required
              maxLength={1000}
              value={reason}
              aria-invalid={reasonError ? 'true' : undefined}
              aria-describedby={reasonError ? 'lesson-rejection-reason-error' : 'lesson-rejection-reason-count'}
              disabled={isRejecting || isReloading}
              onChange={(event) => {
                setReason(event.target.value);
                setReasonError(null);
                setRequestError(null);
              }}
            />
            {reasonError && (
              <p id="lesson-rejection-reason-error" className="draft-editor-error" role="alert">{reasonError}</p>
            )}
          </div>
          {requestError && <p className="draft-editor-error" role="alert">{requestError}</p>}
          {(hasVersionConflict || !isAwaitingEvaluation) && (
            <button className="draft-editor-secondary" type="button" disabled={isRejecting || isReloading} onClick={() => void reloadCurrentEvaluation()}>
              {isReloading ? 'Reloading…' : 'Reload current version'}
            </button>
          )}
        </div>
        <div className="draft-editor-actions">
          <button className="draft-editor-secondary" type="button" disabled={isRejecting || isReloading} onClick={requestClose}>Keep review</button>
          <button className="draft-editor-primary draft-editor-danger" type="submit" disabled={isRejecting || isReloading || hasVersionConflict || !isAwaitingEvaluation}>
            {isRejecting ? 'Rejecting…' : 'Confirm rejection'}
          </button>
        </div>
      </form>
    </dialog>,
    document.body,
  );
}

type LessonSubmissionDetailsDialogProps = {
  lessonId: number;
  details?: LessonDetails;
  isLoading: boolean;
  hasError: boolean;
  errorStatus?: number | null;
  canEdit?: boolean;
  onEdit?: () => void;
  onRetry: () => void;
  onClose: () => void;
  onReturn?: (lesson: LessonDetails) => void;
  /** Opens the rejection confirmation. Only the evaluation queue passes it. */
  onReject?: (lesson: LessonDetails) => void;
  canApprove?: boolean;
  onApprove?: (lesson: LessonDetails) => void;
  canClose?: boolean;
  onCloseLesson?: (lesson: LessonDetails) => void;
  isLibrarySurface?: boolean;
  onToggleVote?: (lesson: LessonDetails) => void;
  isVotePending?: boolean;
  voteError?: string | null;
  onOpenAuthorProfile?: (authorId: string) => void;
  profileId?: string;
  isPmo?: boolean;
  onPublicCommentCountChange?: (lessonId: number, publicCommentCount: number) => void;
};

export function LessonSubmissionDetailsDialog({
  lessonId,
  details: lessonData,
  isLoading,
  hasError,
  errorStatus,
  canEdit = false,
  onEdit,
  onRetry,
  onClose,
  onReturn,
  onReject,
  canApprove = false,
  onApprove,
  canClose = false,
  onCloseLesson,
  isLibrarySurface = false,
  onToggleVote,
  isVotePending = false,
  voteError = null,
  onOpenAuthorProfile,
  profileId,
  isPmo = false,
  onPublicCommentCountChange,
}: LessonSubmissionDetailsDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const closeGuardRef = useRef<(() => boolean) | null>(null);
  const lesson = hasError ? undefined : lessonData;
  const isPublished = Boolean(
    lesson && (lesson.status === 'Approved' || lesson.status === 'Closed') && lesson.approvedAt,
  );

  useDialogFocus(dialogRef, closeRef);

  function requestClose() {
    if (closeGuardRef.current?.() !== false) onClose();
  }

  const backdropHandlers = useDialogBackdropClose(requestClose);

  const metadataItems: Array<{ label: string; value: string; isStatus?: boolean; isAuthor?: boolean }> = lesson ? [
    { label: 'Status', value: lessonStatusLabel(lesson.status), isStatus: true },
    { label: 'Lesson type', value: lesson.lessonType ?? 'Not provided' },
    { label: 'Project', value: lesson.projectName ?? 'No project' },
    { label: 'Project category', value: lesson.projectCategory ?? 'Not provided' },
    { label: 'Project phase', value: lesson.projectPhase ?? 'Not provided' },
    { label: 'Author', value: lesson.authorName ?? lesson.authorId, isAuthor: true },
    { label: 'Updated by', value: lesson.updatedByName ?? lesson.updatedBy },
  ] : [];

  const narrativeItems: Array<{ label: string; value: string; highlight?: boolean }> = lesson ? [
    { label: 'Situation observed', value: lesson.situationObserved ?? 'Not provided' },
    ...(lesson.rootCause?.trim() ? [{ label: 'Root cause', value: lesson.rootCause }] : []),
    { label: 'Impact', value: lesson.impact ?? 'Not provided' },
    { label: 'Recommendation', value: lesson.recommendation ?? 'Not provided', highlight: true },
    { label: 'Applicability', value: lesson.applicability ?? 'Not provided' },
  ] : [];

  const dates: Array<[string, string]> = lesson ? [
    ['Created', lesson.createdAt],
    ['Last updated', lesson.updatedAt],
    ...(lesson.approvedAt ? [['Approved', lesson.approvedAt] as [string, string]] : []),
  ] : [];

  const hasFooterActions = Boolean(
    (lesson && lesson.status === 'PMOEvaluation' && (onReturn || onReject))
    || (canApprove && lesson?.status === 'PMOEvaluation' && onApprove)
    || (canEdit && onEdit)
    || (canClose && lesson?.status === 'Approved' && onCloseLesson),
  );

  return createPortal(
    <dialog
      ref={dialogRef}
      className="draft-editor-dialog"
      aria-modal="true"
      aria-labelledby="lesson-details-title"
      {...backdropHandlers}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          requestClose();
        }
      }}
      onCancel={(event) => {
        event.preventDefault();
        requestClose();
      }}
    >
      <div className="draft-editor-form">
        <div className="draft-editor-heading">
          <div className="draft-editor-heading__meta">
            <h2 id="lesson-details-title">{isLibrarySurface ? 'Published lesson details' : 'Lesson details'}</h2>
            <p className="draft-editor-meta">{isLibrarySurface ? 'Published lesson' : 'Lesson'} #{lesson?.id ?? lessonId}</p>
          </div>
          <button ref={closeRef} className="draft-editor-close" type="button" aria-label={isLibrarySurface ? 'Close published lesson details' : 'Close lesson details'} onClick={requestClose}>
            <XIcon size={18} />
          </button>
        </div>
        <div className="draft-editor-body">
          {isLoading && <p role="status">Loading lesson details…</p>}
          {hasError && (
            <div className="draft-error" role="alert">
              {errorStatus === 404 && <strong>Lesson not found</strong>}
              {(errorStatus === 401 || errorStatus === 403) && <strong>Access denied</strong>}
              <p>Lesson details and history could not be loaded.</p>
              <button className="draft-cancel" type="button" onClick={onRetry}>Retry</button>
            </div>
          )}
          {lesson && (
            <>
              <div className="lesson-detail-hero">
                <dl className="lesson-detail-title-group">
                  <div>
                    <dt className="visually-hidden">Title</dt>
                    <dd className="lesson-detail-title">{lesson.title}</dd>
                  </div>
                </dl>
                {isPublished && onToggleVote && (
                  <div className="lesson-detail-vote">
                    <button
                      type="button"
                      className={lesson.hasVoted ? 'vote-button is-voted' : 'vote-button'}
                      aria-pressed={lesson.hasVoted}
                      aria-label={lesson.hasVoted
                        ? `Remove vote for ${lesson.title} (${lesson.votesCount})`
                        : `Vote for ${lesson.title} (${lesson.votesCount})`}
                      disabled={isVotePending}
                      onClick={() => onToggleVote(lesson)}
                    >
                      <StarIcon filled={lesson.hasVoted} size={15} />
                      <span>{lesson.hasVoted ? 'Voted' : 'Vote'}</span>
                      <span className="vote-count">{lesson.votesCount}</span>
                    </button>
                  </div>
                )}
              </div>
              {isPublished && onToggleVote && voteError && (
                <p className="draft-error" role="alert">{voteError}</p>
              )}

              <div className="lesson-detail-meta-card">
                <dl className="lesson-detail-meta-grid">
                  {metadataItems.map((item) => (
                    <div key={item.label}>
                      <dt>{item.label}</dt>
                      {item.isStatus ? (
                        <dd className={lessonStatusClass(lesson.status)}>{item.value}</dd>
                      ) : (
                        <dd>
                          {item.isAuthor && onOpenAuthorProfile ? (
                            <button
                              type="button"
                              className="author-profile-link"
                              aria-label={`View profile of ${item.value}`}
                              onClick={() => onOpenAuthorProfile(lesson.authorId)}
                            >
                              {item.value}
                            </button>
                          ) : item.value}
                        </dd>
                      )}
                    </div>
                  ))}
                </dl>
                <dl className="lesson-detail-dates-grid">
                  {dates.map(([label, value]) => (
                    <div key={label}>
                      <dt>{label}</dt>
                      <dd><time dateTime={value}>{formatTimestampUtc(value)}</time></dd>
                    </div>
                  ))}
                </dl>
              </div>

              <dl className="lesson-detail-narrative">
                {narrativeItems.map((item) => (
                  <div
                    key={item.label}
                    className={item.highlight
                      ? 'lesson-detail-section lesson-detail-section--highlight'
                      : 'lesson-detail-section'}
                  >
                    <dt>{item.label}</dt>
                    <dd>{item.value}</dd>
                  </div>
                ))}
              </dl>

              {lesson.history.length > 0 && (
                <section className="submission-history" aria-labelledby="lesson-history-title">
                  <h3 id="lesson-history-title">History</h3>
                  <ol>
                    {lesson.history.map((event) => (
                      <li key={event.id}>
                        <p><strong>{event.eventType}</strong> · {event.previousStatus ? `${lessonStatusLabel(event.previousStatus)} → ` : ''}{lessonStatusLabel(event.newStatus)}</p>
                        <p>{event.actorName ?? event.actorId} · <time dateTime={event.occurredAt}>{formatTimestampUtc(event.occurredAt)}</time></p>
                        {event.reason && <p>{getHistoryReasonLabel(event.eventType)}: {event.reason}</p>}
                      </li>
                    ))}
                  </ol>
                </section>
              )}
              {profileId && (
                <LessonCommentsSection
                  lessonId={lesson.id}
                  profileId={profileId}
                  isPmo={isPmo}
                  initialPublicCommentCount={lesson.commentCount ?? 0}
                  onPublicCommentCountChange={onPublicCommentCountChange}
                  closeGuardRef={closeGuardRef}
                />
              )}
            </>
          )}
        </div>
        {hasFooterActions && (
          <div className="draft-editor-actions">
            {canClose && lesson?.status === 'Approved' && onCloseLesson && (
              <button className="draft-editor-secondary draft-editor-actions__leading" type="button" onClick={() => onCloseLesson(lesson)}>
                Close this lesson…
              </button>
            )}
            {lesson && lesson.status === 'PMOEvaluation' && onReject && (
              <button className="draft-editor-secondary draft-editor-danger-outline draft-editor-actions__leading" type="button" onClick={() => onReject(lesson)}>
                Reject…
              </button>
            )}
            {lesson && lesson.status === 'PMOEvaluation' && onReturn && (
              <button className="draft-editor-secondary" type="button" onClick={() => onReturn(lesson)}>
                Return for changes
              </button>
            )}
            {canApprove && lesson?.status === 'PMOEvaluation' && onApprove && (
              <button className="draft-editor-primary" type="button" onClick={() => onApprove(lesson)}>
                Approve and publish
              </button>
            )}
            {canEdit && onEdit && (
              <button className="draft-editor-primary" type="button" onClick={onEdit}>Edit lesson</button>
            )}
          </div>
        )}
      </div>
    </dialog>,
    document.body,
  );
}


function getHistoryReasonLabel(eventType: string): string {
  switch (eventType) {
    case 'Cancelled': return 'Cancellation reason';
    case 'Returned': return 'PMO guidance';
    case 'Rejected': return 'Rejection reason';
    default: return 'Reason';
  }
}
