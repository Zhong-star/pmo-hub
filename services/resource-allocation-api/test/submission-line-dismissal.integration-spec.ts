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
  submittedConditions: { weeklyHours: number };
}

describe('Tech Resource Allocation batch line dismissal (ADR-028, #130)', () => {
  let container: StartedPostgreSqlContainer | undefined;
  let app: INestApplication | undefined;
  let dataSource: DataSource | undefined;

  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:17-alpine')
      .withDatabase('resource_allocation_line_dismissal_test')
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
    const initiative = await initiativeRepo.save(initiativeRepo.create({ code: 'ITDM-130', name: 'Line dismissal', active: true }));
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

  async function submit(localUserId: string, body: object, key = randomUUID()) {
    return request(app!.getHttpServer())
      .post(root)
      .set('X-PMO-Local-User-ID', localUserId)
      .set('Idempotency-Key', key)
      .send(body)
      .expect(202);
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

  async function collectionItem(localUserId: string, submissionId: string) {
    const response = await request(app!.getHttpServer())
      .get(root)
      .set('X-PMO-Local-User-ID', localUserId)
      .expect(200);
    return (response.body.items as Array<{ id: string; openFailures: number }>).find((item) => item.id === submissionId);
  }

  function dismiss(localUserId: string, submissionId: string, lineId: string, ifMatch?: string, body: unknown = { closure: 'dismissed' }) {
    const call = request(app!.getHttpServer())
      .patch(`${root}/${submissionId}/lines/${lineId}`)
      .set('X-PMO-Local-User-ID', localUserId)
      .set('Content-Type', 'application/merge-patch+json');
    if (ifMatch !== undefined) call.set('If-Match', ifMatch);
    return call.send(JSON.stringify(body));
  }

  it('dismisses an open definitive failure with If-Match and reports open failures per batch and in the collection', async () => {
    const fixture = await setup();
    const user = fixture.requester.localUserId;
    const accepted = await submit(user, envelope(fixture, [0.04, 40.04, 20]));
    expect(accepted.body.openFailures).toBe(0);
    expect(await app!.get(ResourceAllocationSubmissionWorker).processBatch(3)).toBe(3);

    const before = await linesOf(user, accepted.body.id);
    const [failed, otherFailed] = before.filter((line) => line.status === 'FAILED');
    const succeeded = before.find((line) => line.status === 'SUCCEEDED')!;
    expect(failed.closure).toBeUndefined();
    expect(Number.isInteger(failed.version)).toBe(true);
    expect(await summary(user, accepted.body.id)).toMatchObject({ openFailures: 2, counts: { failed: 2, succeeded: 1 } });
    expect(await collectionItem(user, accepted.body.id)).toMatchObject({ openFailures: 2 });

    const missingIfMatch = await dismiss(user, accepted.body.id, failed.id).expect(400);
    expect(missingIfMatch.body).toMatchObject({ code: 'VALIDATION_ERROR' });
    await dismiss(user, accepted.body.id, failed.id, `"${failed.version}"`, { closure: 'retried' }).expect(400);
    await dismiss(user, accepted.body.id, failed.id, `"${failed.version}"`, {}).expect(400);

    const stale = await dismiss(user, accepted.body.id, failed.id, `"${failed.version + 7}"`).expect(412);
    expect(stale.body).toMatchObject({ code: 'PRECONDITION_FAILED' });

    const dismissed = await dismiss(user, accepted.body.id, failed.id, `"${failed.version}"`).expect(200);
    expect(dismissed.headers.etag).toBe(`"${failed.version + 1}"`);
    expect(dismissed.body).toMatchObject({
      id: failed.id,
      status: 'FAILED',
      closure: 'dismissed',
      version: failed.version + 1,
      problem: { code: 'INVALID_WEEKLY_HOURS' },
    });
    expect(Date.parse(dismissed.body.closedAt)).not.toBeNaN();
    expect(dismissed.body).not.toHaveProperty('retriedByLineId');

    const alreadyClosed = await dismiss(user, accepted.body.id, failed.id, `"${failed.version + 1}"`).expect(422);
    expect(alreadyClosed.body).toMatchObject({ code: 'INVALID_STATE_TRANSITION', title: 'Batch line cannot be dismissed' });
    await dismiss(user, accepted.body.id, succeeded.id, `"${succeeded.version}"`).expect(422);

    const after = await linesOf(user, accepted.body.id);
    expect(after.find((line) => line.id === failed.id)).toMatchObject({ closure: 'dismissed', version: failed.version + 1 });
    expect(after.find((line) => line.id === otherFailed.id)?.closure).toBeUndefined();
    expect(await summary(user, accepted.body.id)).toMatchObject({ openFailures: 1, counts: { failed: 2 } });
    expect(await collectionItem(user, accepted.body.id)).toMatchObject({ openFailures: 1 });

    const stored = await dataSource!.query('SELECT closure, closed_at, retried_by_line_id FROM resource_submission_lines WHERE id = $1', [failed.id]);
    expect(stored[0]).toMatchObject({ closure: 'DISMISSED', retried_by_line_id: null });
  });

  it('hides another requester’s line and lines outside the addressed batch as not found', async () => {
    const fixture = await setup();
    const user = fixture.requester.localUserId;
    const first = await submit(user, envelope(fixture, [0.04]));
    const second = await submit(user, envelope(fixture, [40.04]));
    await app!.get(ResourceAllocationSubmissionWorker).processBatch(2);
    const [line] = await linesOf(user, first.body.id);

    const foreign = await dismiss(fixture.admin.localUserId, first.body.id, line.id, `"${line.version}"`).expect(404);
    expect(foreign.body).toMatchObject({ code: 'RESOURCE_NOT_FOUND' });
    await dismiss(user, second.body.id, line.id, `"${line.version}"`).expect(404);
    await dismiss(user, first.body.id, randomUUID(), `"${line.version}"`).expect(404);
    await dismiss(user, first.body.id, 'not-a-uuid', `"${line.version}"`).expect(400);
    expect((await linesOf(user, first.body.id))[0].closure).toBeUndefined();
  });

  it('refuses to dismiss received, processing, and uncertain lines', async () => {
    const fixture = await setup();
    const user = fixture.requester.localUserId;
    const accepted = await submit(user, envelope(fixture, [0.04, 40.04]));
    const [received, uncertain] = await linesOf(user, accepted.body.id);
    expect(received.status).toBe('RECEIVED');
    const receivedResponse = await dismiss(user, accepted.body.id, received.id, `"${received.version}"`).expect(422);
    expect(receivedResponse.body).toMatchObject({ code: 'INVALID_STATE_TRANSITION' });

    // A worker that hit an uncertain error leaves the line PROCESSING with its claim until it is retried.
    await dataSource!.query(
      `UPDATE resource_submission_lines SET status = 'PROCESSING', claim_token = gen_random_uuid(), claimed_at = clock_timestamp(),
         processing_attempts = processing_attempts + 1 WHERE id = ANY($1::uuid[])`,
      [[received.id, uncertain.id]],
    );
    for (const line of [received, uncertain]) {
      await dismiss(user, accepted.body.id, line.id, `"${line.version}"`).expect(422);
    }
    expect(await summary(user, accepted.body.id)).toMatchObject({ openFailures: 0, counts: { processing: 2 } });
  });

  it('counts a line shared by two batches once per batch and closes it in both', async () => {
    const fixture = await setup();
    const user = fixture.requester.localUserId;
    const body = envelope(fixture, [0.04]);
    const first = await submit(user, body);
    await app!.get(ResourceAllocationSubmissionWorker).processBatch(1);
    const resent = await submit(user, body);
    expect(resent.body).toMatchObject({ openFailures: 1, counts: { failed: 1 } });
    expect(await summary(user, first.body.id)).toMatchObject({ openFailures: 1 });

    const [line] = await linesOf(user, resent.body.id);
    await dismiss(user, resent.body.id, line.id, `"${line.version}"`).expect(200);
    expect(await summary(user, first.body.id)).toMatchObject({ openFailures: 0, counts: { failed: 1 } });
    expect(await summary(user, resent.body.id)).toMatchObject({ openFailures: 0 });
    expect((await linesOf(user, first.body.id))[0].closure).toBe('dismissed');
  });

  it('adds openFailures to receipts replayed from before the closure model', async () => {
    const fixture = await setup();
    const user = fixture.requester.localUserId;
    const body = envelope(fixture, [0.04]);
    const key = randomUUID();
    const first = await submit(user, body, key);
    await app!.get(ResourceAllocationSubmissionWorker).processBatch(1);
    await dataSource!.query(
      `UPDATE resource_allocation_operation_receipts
       SET response_body = jsonb_set(response_body, '{value}', (response_body->'value') - 'openFailures')
       WHERE operation = 'submission.create'`,
    );
    const replay = await request(app!.getHttpServer())
      .post(root)
      .set('X-PMO-Local-User-ID', user)
      .set('Idempotency-Key', key)
      .send(body)
      .expect('Idempotency-Replayed', 'true')
      .expect(202);
    expect(replay.body).toMatchObject({ id: first.body.id, openFailures: 1 });
  });

  it('keeps failed lines that existed before the migration open', async () => {
    const fixture = await setup();
    const user = fixture.requester.localUserId;
    const accepted = await submit(user, envelope(fixture, [0.04]));
    await app!.get(ResourceAllocationSubmissionWorker).processBatch(1);
    const migration = '2026120600000';
    const applied = await dataSource!.query('SELECT name FROM migrations ORDER BY timestamp DESC') as Array<{ name: string }>;
    expect(applied.some((row) => row.name.includes(migration))).toBe(true);

    // Undo the closure migration and any later one (later migrations build on its columns).
    for (const row of applied) {
      await dataSource!.undoLastMigration();
      if (row.name.includes(migration)) break;
    }
    const columns = await dataSource!.query(
      "SELECT column_name FROM information_schema.columns WHERE table_name = 'resource_submission_lines' AND column_name IN ('closure', 'version')",
    );
    expect(columns).toHaveLength(0);
    await dataSource!.runMigrations();

    const rows = await dataSource!.query('SELECT status, closure, closed_at, version FROM resource_submission_lines');
    expect(rows).toEqual([{ status: 'FAILED', closure: null, closed_at: null, version: 1 }]);
    expect(await summary(user, accepted.body.id)).toMatchObject({ openFailures: 1 });
    const [line] = await linesOf(user, accepted.body.id);
    await dismiss(user, accepted.body.id, line.id, '"1"').expect(200);
  });
});
