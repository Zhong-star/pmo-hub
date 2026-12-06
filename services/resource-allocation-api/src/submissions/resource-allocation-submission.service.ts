import { Inject, Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { DataSource, type EntityManager } from 'typeorm';
import { RESOURCE_ALLOCATION_DATA_SOURCE, RESOURCE_ALLOCATION_DATABASE_CONFIGURED } from '../database/database.module';
import { ResourceAllocationException, translateResourceAllocationDatabaseError } from '../access/resource-allocation-problem';
import { parseStrongVersionIfMatch, parseUuidHeader } from '../access/request-headers';
import { decodeOpaqueCursor, encodeOpaqueCursor } from '../common/opaque-cursor';
import { ResourcePerson } from '../people/resource-person.entity';
import { ResourceSubmission } from './resource-submission.entity';
import { ResourceSubmissionLine } from './resource-submission-line.entity';
import { ResourceSubmissionEntry } from './resource-submission-entry.entity';
import { CreateResourceSubmissionRequestDto, UpdateSubmissionLineRequestDto } from './submission-request.dto';
import { ResourceSubmissionLineClosure, ResourceSubmissionLineStatus } from './submission-category';
import { openFailurePredicate, submissionLineClosureFields, toStoredClosure, type ClosureSource } from './submission-line-closure';
import { runIdempotentOperation } from '../administration/idempotency/run-idempotent-operation';

const submissionOperation = 'submission.create';
const defaultPageSize = 50;
const maximumPageSize = 100;
const cursorVersion = 1;

interface CursorValue {
  version: number;
  kind: 'submissions' | 'submission-lines';
  receivedAt?: string;
  id: string;
  lineNumber?: number;
  submissionId?: string;
}

interface PageQuery {
  limit?: string;
  cursor?: string;
}

@Injectable()
export class ResourceAllocationSubmissionService {
  constructor(
    @Inject(RESOURCE_ALLOCATION_DATA_SOURCE)
    private readonly dataSource: DataSource,
    @Inject(RESOURCE_ALLOCATION_DATABASE_CONFIGURED)
    private readonly databaseConfigured: boolean,
  ) {}

  async receive(
    localUserId: string | undefined,
    idempotencyKey: string | undefined,
    correlationId: string | undefined,
    input: CreateResourceSubmissionRequestDto,
  ) {
    this.ensureDatabaseAvailable();
    const correlation = parseUuidHeader(correlationId, 'X-Correlation-ID');
    const attemptKeys = input.lines.map((line) => line.attemptKey.toLowerCase());
    if (new Set(attemptKeys).size !== attemptKeys.length) {
      throw this.validationError('Each line in an envelope must have a distinct attemptKey.');
    }
    const retryOrigins = input.lines.flatMap((line) => (line.retryOfLineId ? [line.retryOfLineId.toLowerCase()] : []));
    if (new Set(retryOrigins).size !== retryOrigins.length) {
      throw this.validationError('Each line in an envelope must retry a distinct retryOfLineId.');
    }
    try {
      return await this.dataSource.transaction(async (manager) => {
        const actor = await this.requireActiveRequester(manager, localUserId);
        const operation = await runIdempotentOperation(manager, {
          actorId: actor.id,
          operation: submissionOperation,
          key: idempotencyKey,
          payload: this.normalizeEnvelope(input),
        }, async () => {
          const receiptTimes = await manager.query('SELECT clock_timestamp() AS received_at') as Array<{ received_at: Date }>;
          const submissions = manager.getRepository(ResourceSubmission);
          const submission = await submissions.save(submissions.create({
            requesterId: actor.id,
            category: input.category,
            lineCount: input.lines.length,
            correlationId: correlation,
            receivedAt: receiptTimes[0].received_at,
          }));
          const lines = manager.getRepository(ResourceSubmissionLine);
          const entries = manager.getRepository(ResourceSubmissionEntry);
          for (const [lineNumber, inputLine] of input.lines.entries()) {
            const submittedConditions = {
              initiativeId: input.initiativeId.toLowerCase(),
              category: input.category,
              attemptKey: inputLine.attemptKey.toLowerCase(),
              groupId: inputLine.groupId.toLowerCase(),
              resourceProfileId: inputLine.resourceProfileId.toLowerCase(),
              startDate: inputLine.startDate,
              endDate: inputLine.endDate,
              weeklyHours: inputLine.weeklyHours,
              ...(inputLine.comment === undefined ? {} : { comment: inputLine.comment }),
            };
            const retryOfLineId = inputLine.retryOfLineId?.toLowerCase();
            // The origin is part of the attempt: replaying the attemptKey with another origin conflicts.
            const attemptPayloadHash = this.hashPayload(
              retryOfLineId === undefined ? submittedConditions : { ...submittedConditions, retryOfLineId },
            );
            let line = await lines.findOne({
              where: { requesterId: actor.id, attemptKey: inputLine.attemptKey.toLowerCase() },
            });
            if (line) {
              if (line.attemptPayloadHash !== attemptPayloadHash) {
                throw new ResourceAllocationException('RESOURCE_CONFLICT', 'Attempt key already used', 409, 'This attemptKey was already used with different line content.');
              }
            } else {
              if (retryOfLineId !== undefined) await this.lockRetryOrigin(manager, actor.id, retryOfLineId);
              line = await lines.save(lines.create({
                submissionId: submission.id,
                requesterId: actor.id,
                attemptKey: inputLine.attemptKey.toLowerCase(),
                attemptPayloadHash,
                lineNumber,
                submittedConditions,
                status: ResourceSubmissionLineStatus.Received,
                requestId: null,
                problem: null,
                requestOutcome: null,
                claimToken: null,
                claimedAt: null,
                receivedAt: submission.receivedAt,
                completedAt: null,
                retryOfLineId: retryOfLineId ?? null,
              }));
              if (retryOfLineId !== undefined) await this.closeRetryOrigin(manager, retryOfLineId, line.id);
            }
            await entries.insert({ submissionId: submission.id, lineId: line.id, lineNumber });
          }
          return this.toSubmissionResponse(submission, await this.countsForSubmission(manager, submission.id));
        });
        if (operation.replayed && typeof (operation.result as { openFailures?: unknown }).openFailures !== 'number') {
          // Receipts stored before ADR-028 lack openFailures; report the current count.
          const counts = await this.countsForSubmission(manager, operation.result.id);
          return { ...operation, result: { ...operation.result, openFailures: counts.openFailures } };
        }
        return operation;
      });
    } catch (error) {
      if (this.isUniqueViolation(error)) {
        throw new ResourceAllocationException('RESOURCE_CONFLICT', 'Attempt key already used', 409, 'An attemptKey was already used for another submission.');
      }
      throw translateResourceAllocationDatabaseError(error);
    }
  }

  async list(localUserId: string | undefined, query: PageQuery) {
    const actor = await this.requireActiveRequesterOutsideTransaction(localUserId);
    const page = this.parsePage(query, 'submissions');
    const repository = this.dataSource.getRepository(ResourceSubmission);
    const builder = repository.createQueryBuilder('submission')
      .where('submission.requester_id = :requesterId', { requesterId: actor.id })
      .orderBy('submission.received_at', 'DESC')
      .addOrderBy('submission.id', 'DESC');
    if (page.after) {
      builder.andWhere('(submission.received_at, submission.id) < (:receivedAt, :id)', {
        receivedAt: page.after.receivedAt,
        id: page.after.id,
      });
    }
    const found = await builder.take(page.limit + 1).getMany();
    const hasNext = found.length > page.limit;
    const submissions = found.slice(0, page.limit);
    const items = await Promise.all(submissions.map(async (submission) => this.toSubmissionResponse(
      submission,
      await this.countsForSubmission(this.dataSource.manager, submission.id),
    )));
    return {
      items,
      page: {
        nextCursor: hasNext && submissions.length > 0
          ? this.encodeCursor({
            version: cursorVersion,
            kind: 'submissions',
            receivedAt: submissions[submissions.length - 1].receivedAt.toISOString(),
            id: submissions[submissions.length - 1].id,
          })
          : null,
        limit: page.limit,
      },
    };
  }

  async get(localUserId: string | undefined, id: string) {
    const actor = await this.requireActiveRequesterOutsideTransaction(localUserId);
    const submission = await this.dataSource.getRepository(ResourceSubmission).findOne({
      where: { id, requesterId: actor.id },
    });
    if (!submission) throw this.notFound('Submission');
    return this.toSubmissionResponse(submission, await this.countsForSubmission(this.dataSource.manager, submission.id));
  }

  async listLines(localUserId: string | undefined, submissionId: string, query: PageQuery) {
    const actor = await this.requireActiveRequesterOutsideTransaction(localUserId);
    const submission = await this.dataSource.getRepository(ResourceSubmission).findOne({
      where: { id: submissionId, requesterId: actor.id },
      select: { id: true },
    });
    if (!submission) throw this.notFound('Submission');
    const page = this.parsePage(query, 'submission-lines', submission.id);
    const parameters: unknown[] = [submission.id, actor.id];
    let cursorFilter = '';
    if (page.after) {
      if (page.after.submissionId !== submission.id || page.after.lineNumber === undefined) {
        throw this.validationError('cursor is invalid for this submission.');
      }
      parameters.push(page.after.lineNumber, page.after.id);
      cursorFilter = 'AND (entry.line_number, line.id) > ($3, $4::uuid)';
    }
    parameters.push(page.limit + 1);
    const found = await this.dataSource.query(`
      SELECT line.*, entry.line_number AS entry_line_number,
        request.decision_state AS current_decision_state,
        request.requested_conditions AS current_requested_conditions,
        retry_batch.id AS retried_in_submission_id,
        retry_batch.received_at AS retried_in_submission_received_at
      FROM resource_submission_entries AS entry
      INNER JOIN resource_submission_lines AS line ON line.id = entry.line_id
      LEFT JOIN resource_requests AS request ON request.id = line.request_id AND request.removed_at IS NULL
      LEFT JOIN resource_submission_lines AS retry ON retry.id = line.retried_by_line_id
      LEFT JOIN resource_submissions AS retry_batch ON retry_batch.id = retry.submission_id
      WHERE entry.submission_id = $1 AND line.requester_id = $2 ${cursorFilter}
      ORDER BY entry.line_number ASC, line.id ASC
      LIMIT $${parameters.length}
    `, parameters) as Array<Record<string, unknown>>;
    const hasNext = found.length > page.limit;
    const lines = found.slice(0, page.limit).map((row) => ({
      lineNumber: Number(row.entry_line_number),
      response: this.toLineResponseFromDatabaseRow(row),
      id: String(row.id),
    }));
    return {
      items: lines.map(({ response }) => response),
      page: {
        nextCursor: hasNext && lines.length > 0
          ? this.encodeCursor({
            version: cursorVersion,
            kind: 'submission-lines',
            submissionId: submission.id,
            lineNumber: lines[lines.length - 1].lineNumber,
            id: lines[lines.length - 1].id,
          })
          : null,
        limit: page.limit,
      },
    };
  }

  /** Total open failures of the current requester across all of their batches (ADR-028). */
  async countOpenFailures(localUserId: string | undefined) {
    const actor = await this.requireActiveRequesterOutsideTransaction(localUserId);
    try {
      const rows = await this.dataSource.query(
        `SELECT count(*)::integer AS open_failures
         FROM resource_submission_lines AS line
         WHERE line.requester_id = $1 AND ${openFailurePredicate}`,
        [actor.id],
      ) as Array<{ open_failures: number }>;
      return { openFailures: Number(rows[0]?.open_failures ?? 0) };
    } catch (error) {
      throw translateResourceAllocationDatabaseError(error);
    }
  }

  /**
   * Closes an open definitive failure as dismissed (ADR-028). Dismissal is final. A line of another
   * requester is reported as not found, like the other submission resources.
   */
  async updateLine(
    localUserId: string | undefined,
    submissionId: string,
    lineId: string,
    ifMatch: string | undefined,
    input: UpdateSubmissionLineRequestDto,
  ) {
    this.ensureDatabaseAvailable();
    const expectedVersion = parseStrongVersionIfMatch(ifMatch);
    try {
      return await this.dataSource.transaction(async (manager) => {
        const actor = await this.requireActiveRequester(manager, localUserId);
        const found = await manager.query(`
          SELECT line.status, line.closure, line.version
          FROM resource_submission_lines AS line
          WHERE line.id = $1 AND line.requester_id = $2
            AND EXISTS (
              SELECT 1 FROM resource_submission_entries AS entry
              INNER JOIN resource_submissions AS submission ON submission.id = entry.submission_id
              WHERE entry.line_id = line.id AND entry.submission_id = $3 AND submission.requester_id = $2
            )
          FOR UPDATE OF line
        `, [lineId, actor.id, submissionId]) as Array<{ status: string; closure: string | null; version: number }>;
        if (found.length === 0) throw this.notFound('Batch line');
        const line = found[0];
        if (line.status !== ResourceSubmissionLineStatus.Failed || line.closure !== null) {
          throw new ResourceAllocationException(
            'INVALID_STATE_TRANSITION',
            'Batch line cannot be dismissed',
            422,
            line.status === ResourceSubmissionLineStatus.Failed
              ? 'This batch line failure is already closed.'
              : 'Only a batch line that failed definitively can be dismissed.',
          );
        }
        if (Number(line.version) !== expectedVersion) {
          throw new ResourceAllocationException('PRECONDITION_FAILED', 'Precondition failed', 412, 'The batch line changed. Reload it before dismissing.');
        }
        const updated = await manager.query(`
          WITH changed AS (
            UPDATE resource_submission_lines
            SET closure = $1, closed_at = clock_timestamp(), version = version + 1
            WHERE id = $2
            RETURNING *
          )
          SELECT * FROM changed
        `, [toStoredClosure(input.closure), lineId]) as Array<Record<string, unknown>>;
        return this.toLineResponseFromDatabaseRow(updated[0]);
      });
    } catch (error) {
      throw translateResourceAllocationDatabaseError(error);
    }
  }

  /**
   * Locks the failed line a new attempt retries (ADR-028). Only the requester's own definitive
   * failures can be retried, and only once: a line already closed by another attempt conflicts. A
   * dismissed line can still be retried. Any error here rolls back the whole batch.
   */
  private async lockRetryOrigin(manager: EntityManager, requesterId: string, originId: string) {
    const found = await manager.query(`
      SELECT line.status, line.closure
      FROM resource_submission_lines AS line
      WHERE line.id = $1 AND line.requester_id = $2
      FOR UPDATE
    `, [originId, requesterId]) as Array<{ status: string; closure: string | null }>;
    if (found.length === 0) throw this.notFound('Retried batch line');
    const origin = found[0];
    if (origin.status !== ResourceSubmissionLineStatus.Failed) {
      throw new ResourceAllocationException(
        'INVALID_STATE_TRANSITION',
        'Batch line cannot be retried',
        422,
        'Only a batch line that failed definitively can be retried.',
      );
    }
    if (origin.closure === ResourceSubmissionLineClosure.Retried) {
      throw new ResourceAllocationException(
        'RESOURCE_CONFLICT',
        'Batch line already retried',
        409,
        'Another attempt already retried this batch line. Retry from the newest attempt instead.',
      );
    }
  }

  /** Closes a locked origin as retried by the new attempt; the newest attempt is the only one that can stay open. */
  private async closeRetryOrigin(manager: EntityManager, originId: string, newLineId: string) {
    await manager.query(`
      UPDATE resource_submission_lines
      SET closure = $1, closed_at = clock_timestamp(), retried_by_line_id = $2, version = version + 1
      WHERE id = $3
    `, [ResourceSubmissionLineClosure.Retried, newLineId, originId]);
  }

  private async requireActiveRequesterOutsideTransaction(localUserId: string | undefined) {
    this.ensureDatabaseAvailable();
    try {
      return await this.requireActiveRequester(this.dataSource.manager, localUserId);
    } catch (error) {
      throw translateResourceAllocationDatabaseError(error);
    }
  }

  private async requireActiveRequester(manager: EntityManager, localUserId: string | undefined): Promise<ResourcePerson> {
    if (process.env.RESOURCE_ALLOCATION_LOCAL_AUTH_ENABLED === 'false' || process.env.NODE_ENV === 'production' && process.env.RESOURCE_ALLOCATION_LOCAL_AUTH_ENABLED !== 'true') {
      throw new ResourceAllocationException('DEPENDENCY_UNAVAILABLE', 'Local access disabled', 503, 'Local simulated access is not enabled for this runtime.');
    }
    if (!localUserId?.trim() || localUserId.length > 200) {
      throw new ResourceAllocationException('AUTHENTICATION_REQUIRED', 'Local profile required', 401, 'Select an active local profile before submitting requests.');
    }
    const repository = manager.getRepository(ResourcePerson);
    const requester = manager.queryRunner?.isTransactionActive
      ? await repository.createQueryBuilder('person')
        .setLock('pessimistic_write')
        .where('person.localUserId = :localUserId AND person.active = TRUE', { localUserId })
        .getOne()
      : await repository.findOne({ where: { localUserId, active: true } });
    if (!requester) {
      throw new ResourceAllocationException('ACCESS_DENIED', 'Access denied', 403, 'An active Tech Resource Allocation profile is required.');
    }
    return requester;
  }

  private async countsForSubmission(manager: EntityManager, submissionId: string) {
    const rows = await manager.query(
      `SELECT line.status, count(DISTINCT line.id)::integer AS count,
         count(DISTINCT line.id) FILTER (WHERE ${openFailurePredicate})::integer AS open_failures
       FROM resource_submission_entries AS entry
       INNER JOIN resource_submission_lines AS line ON line.id = entry.line_id
       WHERE entry.submission_id = $1
       GROUP BY line.status`,
      [submissionId],
    ) as Array<{ status: string; count: number; open_failures: number }>;
    const counts = { received: 0, processing: 0, succeeded: 0, failed: 0, openFailures: 0 };
    for (const row of rows) {
      const key = row.status.toLowerCase() as 'received' | 'processing' | 'succeeded' | 'failed';
      counts[key] = Number(row.count);
      counts.openFailures += Number(row.open_failures);
    }
    return counts;
  }

  private toSubmissionResponse(
    submission: ResourceSubmission,
    counts: { received: number; processing: number; succeeded: number; failed: number; openFailures: number },
  ) {
    return {
      id: submission.id,
      receivedAt: submission.receivedAt.toISOString(),
      lineCount: submission.lineCount,
      counts: {
        received: counts.received,
        processing: counts.processing,
        succeeded: counts.succeeded,
        failed: counts.failed,
      },
      openFailures: counts.openFailures,
    };
  }

  private toLineResponseFromDatabaseRow(line: Record<string, unknown>) {
    const receivedAt = line.received_at instanceof Date ? line.received_at : new Date(String(line.received_at));
    const completedAt = line.completed_at === null || line.completed_at === undefined
      ? undefined
      : line.completed_at instanceof Date ? line.completed_at : new Date(String(line.completed_at));
    return {
      id: String(line.id),
      attemptKey: String(line.attempt_key),
      submittedConditions: line.submitted_conditions as Record<string, unknown>,
      status: String(line.status),
      ...(line.request_id ? { requestId: String(line.request_id) } : {}),
      ...(line.problem ? { problem: line.problem as { code: string; message: string; detail?: string; title?: string } } : {}),
      receivedAt: receivedAt.toISOString(),
      ...(completedAt ? { completedAt: completedAt.toISOString() } : {}),
      ...(line.request_outcome ? { requestOutcome: this.currentRequestOutcome(line) } : {}),
      ...submissionLineClosureFields({
        version: Number(line.version),
        closure: (line.closure ?? null) as ClosureSource['closure'],
        closedAt: (line.closed_at ?? null) as ClosureSource['closedAt'],
        retriedByLineId: (line.retried_by_line_id ?? null) as ClosureSource['retriedByLineId'],
        retryOfLineId: (line.retry_of_line_id ?? null) as ClosureSource['retryOfLineId'],
        retriedInSubmissionId: (line.retried_in_submission_id ?? null) as ClosureSource['retriedInSubmissionId'],
        retriedInSubmissionReceivedAt: (line.retried_in_submission_received_at ?? null) as ClosureSource['retriedInSubmissionReceivedAt'],
      }),
    };
  }

  /**
   * The outcome stored on the line is a snapshot taken when the worker created the request (or when
   * it was removed). While the request is still in operation, report its current decision state and
   * conditions instead, so a batch line never shows a stale status.
   */
  private currentRequestOutcome(line: Record<string, unknown>): Record<string, unknown> {
    const stored = line.request_outcome as Record<string, unknown>;
    if (stored.status === 'REMOVED' || !line.current_decision_state) return stored;
    return {
      ...stored,
      decisionState: String(line.current_decision_state),
      ...(line.current_requested_conditions ? { requestedConditions: line.current_requested_conditions } : {}),
    };
  }

  private normalizeEnvelope(input: CreateResourceSubmissionRequestDto) {
    return {
      initiativeId: input.initiativeId.toLowerCase(),
      category: input.category,
      lines: input.lines.map((line) => ({
        attemptKey: line.attemptKey.toLowerCase(),
        groupId: line.groupId.toLowerCase(),
        resourceProfileId: line.resourceProfileId.toLowerCase(),
        startDate: line.startDate,
        endDate: line.endDate,
        weeklyHours: line.weeklyHours,
        ...(line.comment === undefined ? {} : { comment: line.comment }),
        ...(line.retryOfLineId === undefined ? {} : { retryOfLineId: line.retryOfLineId.toLowerCase() }),
      })),
    };
  }

  private hashPayload(payload: unknown): string {
    return createHash('sha256').update(canonicalJson(payload)).digest('hex');
  }

  private parsePage(query: PageQuery, kind: CursorValue['kind'], submissionId?: string) {
    const limit = query.limit === undefined ? defaultPageSize : Number(query.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > maximumPageSize) {
      throw this.validationError('limit must be an integer between 1 and 100.');
    }
    const after = query.cursor === undefined ? undefined : this.decodeCursor(query.cursor, kind, submissionId);
    return { limit, after };
  }

  private decodeCursor(value: string, kind: CursorValue['kind'], submissionId?: string): CursorValue {
    try {
      const decoded = decodeOpaqueCursor<CursorValue>(value);
      if (!decoded || decoded.version !== cursorVersion || decoded.kind !== kind ||
        !/^[0-9a-f-]{36}$/i.test(decoded.id) ||
        (kind === 'submissions' && (!decoded.receivedAt || Number.isNaN(Date.parse(decoded.receivedAt)))) ||
        (kind === 'submission-lines' && (!Number.isInteger(decoded.lineNumber) || decoded.submissionId !== submissionId))) {
        throw new Error('Invalid cursor fields.');
      }
      return decoded;
    } catch {
      throw this.validationError('cursor is invalid for this collection.');
    }
  }

  private encodeCursor(value: CursorValue): string {
    return encodeOpaqueCursor(value);
  }


  private ensureDatabaseAvailable(): void {
    if (!this.databaseConfigured || !this.dataSource.isInitialized) {
      throw new ResourceAllocationException('DEPENDENCY_UNAVAILABLE', 'Dependency unavailable', 503, 'The Resource Allocation database is not configured or available.');
    }
  }

  private notFound(resource: string): ResourceAllocationException {
    return new ResourceAllocationException('RESOURCE_NOT_FOUND', 'Resource not found', 404, `${resource} was not found.`);
  }

  private validationError(detail: string): ResourceAllocationException {
    return new ResourceAllocationException('VALIDATION_ERROR', 'Request validation failed', 400, detail);
  }

  private isUniqueViolation(error: unknown): boolean {
    let cause = error;
    for (let depth = 0; depth < 4 && cause; depth += 1) {
      if (typeof cause !== 'object') return false;
      const value = cause as { code?: unknown; driverError?: unknown; cause?: unknown };
      if (value.code === '23505') return true;
      cause = value.driverError ?? value.cause;
    }
    return false;
  }

}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  const object = value as Record<string, unknown>;
  return `{${Object.keys(object).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(object[key])}`).join(',')}}`;
}
