import { api, throwApiRequestError, ResourceAllocationApiError } from './apiClient';
import type { ApiProblem, ApiQuery, ApiRequestBody, ApiResponse } from './apiContracts';

export const SUBMISSIONS_QUERY_ROOT = ['resource-allocation-submissions'] as const;
export const SELECTIONS_QUERY_ROOT = ['resource-allocation-selections'] as const;
const API_ROOT = '/api/resource-allocation/v1';

type SelectionPath = {
  groups: '/api/resource-allocation/v1/groups';
  'resource-profiles': '/api/resource-allocation/v1/resource-profiles';
  initiatives: '/api/resource-allocation/v1/initiatives';
};
type SelectionCollectionName = keyof SelectionPath;
type SelectionResponse<C extends SelectionCollectionName> = C extends SelectionCollectionName
  ? ApiResponse<SelectionPath[C], 'get'>
  : never;
type PagedSelectionQuery = ApiQuery<SelectionPath['groups'], 'get'>;

export type RequestCategory = ApiRequestBody<'/api/resource-allocation/v1/submissions', 'post'>['category'];
export type SelectionCollection = SelectionResponse<SelectionCollectionName>;
export type SelectionItem<C extends SelectionCollectionName = SelectionCollectionName> = SelectionResponse<C>['items'][number];
export type SelectionCollectionPage<C extends SelectionCollectionName> = SelectionResponse<C>;
export type SubmissionLineInput = ApiRequestBody<'/api/resource-allocation/v1/submissions', 'post'>['lines'][number];
export type CreateSubmissionInput = ApiRequestBody<'/api/resource-allocation/v1/submissions', 'post'>;
export type SubmissionCollection = ApiResponse<'/api/resource-allocation/v1/submissions', 'get'>;
export type SubmissionSummary = SubmissionCollection['items'][number];
export type SubmissionLineCollection = ApiResponse<'/api/resource-allocation/v1/submissions/{id}/lines', 'get'>;
export type SubmissionLine = SubmissionLineCollection['items'][number];
export type SubmissionCounts = SubmissionSummary['counts'];
export type SubmissionProblem = NonNullable<SubmissionLine['problem']>;
export type SubmissionLineStatus = SubmissionLine['status'];
export type SubmittedConditions = SubmissionLine['submittedConditions'];
export type SubmissionReceipt = ApiResponse<'/api/resource-allocation/v1/submissions', 'post'>;
export type OpenSubmissionFailures = ApiResponse<'/api/resource-allocation/v1/submissions/open-failures', 'get'>;

/** Request batches of one requester; a prefix of every per-batch key below. */
export function submissionsQueryKey(localUserId: string) {
  return [...SUBMISSIONS_QUERY_ROOT, localUserId] as const;
}

/** One request batch (its summary and counts). */
export function submissionQueryKey(localUserId: string, submissionId: string) {
  return [...SUBMISSIONS_QUERY_ROOT, localUserId, submissionId] as const;
}

/** Lines of one request batch. */
export function submissionLinesQueryKey(localUserId: string, submissionId: string) {
  return [...SUBMISSIONS_QUERY_ROOT, localUserId, submissionId, 'lines'] as const;
}

/** Lines of a batch that are still waiting for the worker (received or processing). */
export function pendingLineCount(counts: SubmissionCounts): number {
  return counts.received + counts.processing;
}

/** Requester-wide open failure total. Under SUBMISSIONS_QUERY_ROOT so dismissals and new batches refresh it. */
export function openSubmissionFailuresQueryKey(localUserId: string) {
  return [...SUBMISSIONS_QUERY_ROOT, localUserId, 'open-failures'] as const;
}

export class SubmissionRequestError extends ResourceAllocationApiError {
  constructor(status: number | null, problem: ApiProblem | null) {
    super(status, problem, status === null ? 'The submission service could not be reached.' : `The submission request failed with status ${status}.`, 'SubmissionRequestError');
  }
}

function throwRequestError(error: unknown): never {
  return throwApiRequestError(error, SubmissionRequestError);
}

function headers(localUserId: string) {
  return { 'X-PMO-Local-User-ID': localUserId, 'Cache-Control': 'no-cache' };
}

export async function getSelectionCollection<C extends SelectionCollectionName>(
  collection: C,
  localUserId: string,
  cursor: string | null,
): Promise<SelectionResponse<C>> {
  try {
    const response = await api.get<SelectionResponse<C>>(`${API_ROOT}/${collection}`, {
      headers: headers(localUserId),
      params: { limit: 100, ...(cursor ? { cursor } : {}) } satisfies PagedSelectionQuery,
    });
    return response.data;
  } catch (error) {
    return throwRequestError(error);
  }
}

export async function getSubmissionCollection(localUserId: string, cursor: string | null): Promise<SubmissionCollection> {
  try {
    const response = await api.get<SubmissionCollection>(`${API_ROOT}/submissions`, {
      headers: headers(localUserId),
      params: { limit: 50, ...(cursor ? { cursor } : {}) } satisfies ApiQuery<'/api/resource-allocation/v1/submissions', 'get'>,
    });
    return response.data;
  } catch (error) {
    return throwRequestError(error);
  }
}

/** Lines of the current requester that failed definitively and were neither dismissed nor retried (ADR-028). */
export async function getOpenSubmissionFailures(localUserId: string): Promise<OpenSubmissionFailures> {
  try {
    const response = await api.get<OpenSubmissionFailures>(`${API_ROOT}/submissions/open-failures`, {
      headers: headers(localUserId),
    });
    return response.data;
  } catch (error) {
    return throwRequestError(error);
  }
}

export async function getSubmission(localUserId: string, submissionId: string): Promise<SubmissionSummary> {
  try {
    const response = await api.get<SubmissionSummary>(`${API_ROOT}/submissions/${encodeURIComponent(submissionId)}`, {
      headers: headers(localUserId),
    });
    return response.data;
  } catch (error) {
    return throwRequestError(error);
  }
}

export async function getSubmissionLines(
  localUserId: string,
  submissionId: string,
  cursor: string | null = null,
): Promise<SubmissionLineCollection> {
  try {
    const response = await api.get<SubmissionLineCollection>(
      `${API_ROOT}/submissions/${encodeURIComponent(submissionId)}/lines`,
      {
        headers: headers(localUserId),
        params: { limit: 100, ...(cursor ? { cursor } : {}) } satisfies ApiQuery<'/api/resource-allocation/v1/submissions/{id}/lines', 'get'>,
      },
    );
    return response.data;
  } catch (error) {
    return throwRequestError(error);
  }
}

export async function createSubmission(
  localUserId: string,
  submission: CreateSubmissionInput,
  idempotencyKey: string,
): Promise<SubmissionReceipt> {
  try {
    const response = await api.post<SubmissionReceipt>(`${API_ROOT}/submissions`, submission, {
      headers: { ...headers(localUserId), 'Idempotency-Key': idempotencyKey },
    });
    return response.data;
  } catch (error) {
    return throwRequestError(error);
  }
}

export type SubmissionLineUpdate = ApiRequestBody<'/api/resource-allocation/v1/submissions/{id}/lines/{lineId}', 'patch'>;

/** Dismisses an open definitive failure (ADR-028). Dismissal cannot be undone. */
export async function dismissSubmissionLine(
  localUserId: string,
  submissionId: string,
  line: Pick<SubmissionLine, 'id' | 'version'>,
): Promise<SubmissionLine> {
  try {
    const response = await api.patch<SubmissionLine>(
      `${API_ROOT}/submissions/${encodeURIComponent(submissionId)}/lines/${encodeURIComponent(line.id)}`,
      { closure: 'dismissed' } satisfies SubmissionLineUpdate,
      {
        headers: { ...headers(localUserId), 'If-Match': `"${line.version}"`, 'Content-Type': 'application/merge-patch+json' },
      },
    );
    return response.data;
  } catch (error) {
    return throwRequestError(error);
  }
}
