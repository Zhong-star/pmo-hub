import type { components } from './generated/lessons-learned-api';

export type LessonStatus = components['schemas']['LessonDraftResponse']['status'];

const statusLabels: Record<LessonStatus, string> = {
  Open: 'Open',
  PMOEvaluation: 'PMO evaluation',
  Approved: 'Approved',
  Closed: 'Closed',
  Archived: 'Archived',
};

/** Readable label for a lesson status. Never show the raw enum. */
export function lessonStatusLabel(status: LessonStatus): string {
  return statusLabels[status] ?? status;
}

/** Status pill classes shared by every lesson table and detail view. */
export function lessonStatusClass(status: LessonStatus): string {
  if (status === 'Approved') return 'lesson-status-pill lesson-status-pill--approved';
  if (status === 'PMOEvaluation') return 'lesson-status-pill lesson-status-pill--evaluation';
  if (status === 'Closed') return 'lesson-status-pill lesson-status-pill--closed';
  if (status === 'Archived') return 'lesson-status-pill lesson-status-pill--archived';
  return 'lesson-status-pill lesson-status-pill--open';
}
