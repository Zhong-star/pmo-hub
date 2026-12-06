import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { Test } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/configure-app';
import { RESOURCE_ALLOCATION_DATA_SOURCE } from '../src/database/database.module';
import { ResourceAllocationRole } from '../src/people/resource-allocation-role';
import { ResourcePerson } from '../src/people/resource-person.entity';
import { ResourceGroup } from '../src/groups/resource-group.entity';
import { ResourceProfile } from '../src/resource-profiles/resource-profile.entity';
import { ResourceInitiative } from '../src/initiatives/resource-initiative.entity';
import { ResourceAllocationSubmissionWorker } from '../src/submissions/resource-allocation-submission.worker';

const root = '/api/resource-allocation/v1/submissions';

interface LineBody {
  id: string;
  status: string;
  version: number;
  closure?: string;
  closedAt?: string;
  retriedByLineId?: string;
  retriedIn?: { submissionId: string; receivedAt: string };
  retryOfLineId?: string;
  submittedConditions: { weeklyHours: number };
}

describe('Tech Resource Allocation batch line retry closure (ADR-028, #131)', () => {
  let container: StartedPostgreSqlContainer | undefined;
  let app: INestApplication | undefined;
  let dataSource: DataSource | undefined;

  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:17-alpine')
      .withDatabase('resource_allocation_line_retry_test')
      .withUsername('resource_allocation_test')
      .withPassword('test_only_password')
      .start();

    const moduleRef = await Test.createTestingModule({
      imports: [AppModule.register(container.getConnectionUri())],
    }).compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
    dataSource = app.get<DataSource>(RESOURCE_ALLOCATION_DATA_SOURCE);
    await dataSource.runMigrations();
  }, 120_000);

  afterAll(async () => {
    try {
      await app?.close();
    } finally {
      await container?.stop();
    }
  }, 120_000);

  beforeEach(async () => {
    await dataSource?.query('TRUNCATE TABLE resource_people, resource_initiatives RESTART IDENTITY CASCADE');
  });

  async function setup() {
    const people = dataSource!.getRepository(ResourcePerson);
    const admin = await people.save(people.create({
      localUserId: 'allocation-admin', displayName: 'Admin One', email: 'admin@example.test',
      role: ResourceAllocationRole.Admin, active: true, coveredGroupIds: [], groupId: null,
    }));
    const requester = await people.save(people.create({
      localUserId: 'allocation-requester', displayName: 'Requester One', email: 'requester@example.test',
      role: ResourceAllocationRole.User, active: true, coveredGroupIds: [], groupId: null,
    }));
    const groupRepo = dataSource!.getRepository(ResourceGroup);
    const group = await groupRepo.save(groupRepo.create({
      name: 'Engineering', active: true, supervisorId: admin.id, managerId: admin.id,
    }));
    const profileRepo = dataSource!.getRepository(ResourceProfile);
    const profile = await profileRepo.save(profileRepo.create({ name: 'Developer', active: true, groupId: group.id }));
    const initiativeRepo = dataSource!.getRepository(ResourceInitiative);
    const initiative = await initiativeRepo.save(initiativeRepo.create({ code: 'ITDM-131', name: 'Line retry', active: true }));
    return { admin, requester, group, profile, initiative };
  }

  function futureDate(daysFromToday: number): string {
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
    const [year, month, day] = today.split('-').map(Number);
    return new Date(Date.UTC(year, month - 1, day + daysFromToday)).toISOString().slice(0, 10);
  }

  function envelope(fixture: Awaited<ReturnType<typeof setup>>, weeklyHours: number[]) {
    return {
      initiativeId: fixture.initiative.id,
      category: 'EXECUTION_PROJECT',
      lines: weeklyHours.map((hours) => ({
        attemptKey: randomUUID(),
        groupId: fixture.group.id,
        resourceProfileId: fixture.profile.id,
        startDate: futureDate(2),
        endDate: futureDate(14),
        weeklyHours: hours,
      })),
    };
  }

  function post(localUserId: string, body: object, key = randomUUID()) {
    return request(app!.getHttpServer())
      .post(root)
      .set('X-PMO-Local-User-ID', localUserId)
      .set('Idempotency-Key', key)
      .send(body);
  }

  async function submit(localUserId: string, body: object, key = randomUUID()) {
    return post(localUserId, body, key).expect(202);
  }

  /** The "Edit and retry" envelope: one corrected line that names the failed line it retries. */
  function retryEnvelope(fixture: Awaited<ReturnType<typeof setup>>, originId: string, weeklyHours: number) {
    const body = envelope(fixture, [weeklyHours]);
    return { ...body, lines: body.lines.map((line) => ({ ...line, retryOfLineId: originId })) };
  }

  async function failedLine(fixture: Awaited<ReturnType<typeof setup>>, weeklyHours = 0.04) {
    const user = fixture.requester.localUserId;
    const accepted = await submit(user, envelope(fixture, [weeklyHours]));
    await app!.get(ResourceAllocationSubmissionWorker).processBatch(10);
    const [line] = await linesOf(user, accepted.body.id);
    expect(line.status).toBe('FAILED');
    return { batchId: accepted.body.id as string, line };
  }

  async function requesterOpenFailures(requesterId: string): Promise<number> {
    const rows = await dataSource!.query(
      `SELECT count(DISTINCT line.id)::integer AS open FROM resource_submission_lines AS line
       WHERE line.requester_id = $1 AND line.status = 'FAILED' AND line.closure IS NULL`,
      [requesterId],
    ) as Array<{ open: number }>;
    return Number(rows[0].open);
  }

  async function submissionCount(): Promise<number> {
    const rows = await dataSource!.query('SELECT count(*)::integer AS total FROM resource_submissions') as Array<{ total: number }>;
    return Number(rows[0].total);
  }

  async function linesOf(localUserId: string, submissionId: string): Promise<LineBody[]> {
    const response = await request(app!.getHttpServer())
      .get(`${root}/${submissionId}/lines`)
      .set('X-PMO-Local-User-ID', localUserId)
      .expect(200);
    return response.body.items as LineBody[];
  }

  async function summary(localUserId: string, submissionId: string) {
    const response = await request(app!.getHttpServer())
      .get(`${root}/${submissionId}`)
      .set('X-PMO-Local-User-ID', localUserId)
      .expect(200);
    return response.body as { openFailures: number; counts: Record<string, number> };
  }

  function dismiss(localUserId: string, submissionId: string, lineId: string, ifMatch?: string, body: unknown = { closure: 'dismissed' }) {
    const call = request(app!.getHttpServer())
      .patch(`${root}/${submissionId}/lines/${lineId}`)
      .set('X-PMO-Local-User-ID', localUserId)
      .set('Content-Type', 'application/merge-patch+json');
    if (ifMatch !== undefined) call.set('If-Match', ifMatch);
    return call.send(JSON.stringify(body));
  }


  it('closes the origin as retried when the new batch is received and links the newer attempt', async () => {
    const fixture = await setup();
    const user = fixture.requester.localUserId;
    const origin = await failedLine(fixture);
    expect(await summary(user, origin.batchId)).toMatchObject({ openFailures: 1 });

    const retry = await submit(user, retryEnvelope(fixture, origin.line.id, 20));
    const [newLine] = await linesOf(user, retry.body.id);
    expect(newLine).toMatchObject({ status: 'RECEIVED', retryOfLineId: origin.line.id });
    expect(newLine.closure).toBeUndefined();

    const [closed] = await linesOf(user, origin.batchId);
    expect(closed).toMatchObject({
      id: origin.line.id,
      status: 'FAILED',
      closure: 'retried',
      retriedByLineId: newLine.id,
      retriedIn: { submissionId: retry.body.id, receivedAt: retry.body.receivedAt },
      version: origin.line.version + 1,
    });
    expect(Date.parse(closed.closedAt!)).not.toBeNaN();
    expect(await summary(user, origin.batchId)).toMatchObject({ openFailures: 0, counts: { failed: 1 } });
    expect(await requesterOpenFailures(fixture.requester.id)).toBe(0);

    // A retried line can no longer be dismissed: it is already closed.
    await dismiss(user, origin.batchId, closed.id, `"${closed.version}"`).expect(422);

    await app!.get(ResourceAllocationSubmissionWorker).processBatch(1);
    expect((await linesOf(user, retry.body.id))[0]).toMatchObject({ status: 'SUCCEEDED', retryOfLineId: origin.line.id });
    const stored = await dataSource!.query(
      'SELECT closure, retried_by_line_id, retry_of_line_id FROM resource_submission_lines WHERE id = ANY($1::uuid[]) ORDER BY received_at',
      [[origin.line.id, newLine.id]],
    );
    expect(stored).toEqual([
      { closure: 'RETRIED', retried_by_line_id: newLine.id, retry_of_line_id: null },
      { closure: null, retried_by_line_id: null, retry_of_line_id: origin.line.id },
    ]);
  });

  it('answers 409 without creating a batch when another attempt already retried the origin', async () => {
    const fixture = await setup();
    const user = fixture.requester.localUserId;
    const origin = await failedLine(fixture);
    const first = await submit(user, retryEnvelope(fixture, origin.line.id, 20));
    const batches = await submissionCount();

    const conflict = await post(user, retryEnvelope(fixture, origin.line.id, 24)).expect(409);
    expect(conflict.body).toMatchObject({ code: 'RESOURCE_CONFLICT', title: 'Batch line already retried' });
    expect(await submissionCount()).toBe(batches);
    const [closed] = await linesOf(user, origin.batchId);
    expect(closed.retriedIn?.submissionId).toBe(first.body.id);
    const lineRows = await dataSource!.query('SELECT count(*)::integer AS total FROM resource_submission_lines') as Array<{ total: number }>;
    expect(Number(lineRows[0].total)).toBe(2);
  });

  it('replays an accepted retry idempotently, with the same key or the same attempt in a new envelope', async () => {
    const fixture = await setup();
    const user = fixture.requester.localUserId;
    const origin = await failedLine(fixture);
    const body = retryEnvelope(fixture, origin.line.id, 20);
    const key = randomUUID();
    const first = await submit(user, body, key);
    const replay = await post(user, body, key).expect('Idempotency-Replayed', 'true').expect(202);
    expect(replay.body.id).toBe(first.body.id);

    // Recovery with a fresh Idempotency-Key reuses the same attempt; the origin stays retried by it.
    const resent = await submit(user, body);
    const [line] = await linesOf(user, resent.body.id);
    expect(line.retryOfLineId).toBe(origin.line.id);
    expect((await linesOf(user, origin.batchId))[0]).toMatchObject({ closure: 'retried', retriedByLineId: line.id });

    // The origin is part of the attempt: the same attemptKey with another origin is a conflict.
    const other = await failedLine(fixture, 40.04);
    const changed = { ...body, lines: body.lines.map((item) => ({ ...item, retryOfLineId: other.line.id })) };
    const conflict = await post(user, changed).expect(409);
    expect(conflict.body).toMatchObject({ code: 'RESOURCE_CONFLICT', title: 'Attempt key already used' });
    expect((await linesOf(user, other.batchId))[0].closure).toBeUndefined();
  });

  it('hides another requester’s or an unknown origin as not found without creating a batch', async () => {
    const fixture = await setup();
    const origin = await failedLine(fixture);
    const batches = await submissionCount();

    const foreign = await post(fixture.admin.localUserId, retryEnvelope(fixture, origin.line.id, 20)).expect(404);
    expect(foreign.body).toMatchObject({ code: 'RESOURCE_NOT_FOUND' });
    await post(fixture.requester.localUserId, retryEnvelope(fixture, randomUUID(), 20)).expect(404);
    await post(fixture.requester.localUserId, retryEnvelope(fixture, 'not-a-uuid', 20)).expect(400);
    expect(await submissionCount()).toBe(batches);
    expect((await linesOf(fixture.requester.localUserId, origin.batchId))[0].closure).toBeUndefined();
  });

  it('refuses to retry a line that did not fail definitively', async () => {
    const fixture = await setup();
    const user = fixture.requester.localUserId;
    const accepted = await submit(user, envelope(fixture, [20]));
    const [received] = await linesOf(user, accepted.body.id);
    const notFailed = await post(user, retryEnvelope(fixture, received.id, 24)).expect(422);
    expect(notFailed.body).toMatchObject({ code: 'INVALID_STATE_TRANSITION', title: 'Batch line cannot be retried' });

    await app!.get(ResourceAllocationSubmissionWorker).processBatch(1);
    const [succeeded] = await linesOf(user, accepted.body.id);
    expect(succeeded.status).toBe('SUCCEEDED');
    await post(user, retryEnvelope(fixture, succeeded.id, 24)).expect(422);

    const origin = await failedLine(fixture);
    const twice = envelope(fixture, [20, 24]);
    const duplicated = { ...twice, lines: twice.lines.map((line) => ({ ...line, retryOfLineId: origin.line.id })) };
    await post(user, duplicated).expect(400);
    expect((await linesOf(user, origin.batchId))[0].closure).toBeUndefined();
  });

  it('retries a dismissed line and moves it from dismissed to retried', async () => {
    const fixture = await setup();
    const user = fixture.requester.localUserId;
    const origin = await failedLine(fixture);
    const dismissed = await dismiss(user, origin.batchId, origin.line.id, `"${origin.line.version}"`).expect(200);
    expect(dismissed.body).toMatchObject({ closure: 'dismissed' });

    const retry = await submit(user, retryEnvelope(fixture, origin.line.id, 20));
    const [newLine] = await linesOf(user, retry.body.id);
    expect((await linesOf(user, origin.batchId))[0]).toMatchObject({
      closure: 'retried',
      retriedByLineId: newLine.id,
      retriedIn: { submissionId: retry.body.id },
      version: origin.line.version + 2,
    });
    expect(await summary(user, origin.batchId)).toMatchObject({ openFailures: 0 });
  });

  it('counts only the newest attempt of a chain whose retry also fails, once', async () => {
    const fixture = await setup();
    const user = fixture.requester.localUserId;
    const origin = await failedLine(fixture);
    const retry = await submit(user, retryEnvelope(fixture, origin.line.id, 40.04));
    await app!.get(ResourceAllocationSubmissionWorker).processBatch(1);
    const [second] = await linesOf(user, retry.body.id);
    expect(second).toMatchObject({ status: 'FAILED', retryOfLineId: origin.line.id });
    expect(second.closure).toBeUndefined();

    expect(await summary(user, origin.batchId)).toMatchObject({ openFailures: 0, counts: { failed: 1 } });
    expect(await summary(user, retry.body.id)).toMatchObject({ openFailures: 1, counts: { failed: 1 } });
    expect(await requesterOpenFailures(fixture.requester.id)).toBe(1);
    const collection = await request(app!.getHttpServer()).get(root).set('X-PMO-Local-User-ID', user).expect(200);
    const total = (collection.body.items as Array<{ openFailures: number }>).reduce((sum, item) => sum + item.openFailures, 0);
    expect(total).toBe(1);

    // Only the newest attempt can be retried; the closed origin conflicts.
    await post(user, retryEnvelope(fixture, origin.line.id, 20)).expect(409);
    const third = await submit(user, retryEnvelope(fixture, second.id, 20));
    expect(await summary(user, retry.body.id)).toMatchObject({ openFailures: 0 });
    expect(await requesterOpenFailures(fixture.requester.id)).toBe(0);
    expect((await linesOf(user, retry.body.id))[0]).toMatchObject({ closure: 'retried', retriedIn: { submissionId: third.body.id } });
  });
});
