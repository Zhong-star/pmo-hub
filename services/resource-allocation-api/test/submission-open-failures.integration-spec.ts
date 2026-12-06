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
}

describe('Tech Resource Allocation open batch line failures per requester (ADR-028, #132)', () => {
  let container: StartedPostgreSqlContainer | undefined;
  let app: INestApplication | undefined;
  let dataSource: DataSource | undefined;

  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:17-alpine')
      .withDatabase('resource_allocation_open_failures_test')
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
    const initiative = await initiativeRepo.save(initiativeRepo.create({ code: 'ITDM-132', name: 'Open failures', active: true }));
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

  function dismiss(localUserId: string, submissionId: string, lineId: string, ifMatch?: string, body: unknown = { closure: 'dismissed' }) {
    const call = request(app!.getHttpServer())
      .patch(`${root}/${submissionId}/lines/${lineId}`)
      .set('X-PMO-Local-User-ID', localUserId)
      .set('Content-Type', 'application/merge-patch+json');
    if (ifMatch !== undefined) call.set('If-Match', ifMatch);
    return call.send(JSON.stringify(body));
  }

  function openFailures(localUserId: string) {
    return request(app!.getHttpServer())
      .get(`${root}/open-failures`)
      .set('X-PMO-Local-User-ID', localUserId);
  }

  async function openFailureCount(localUserId: string): Promise<number> {
    const response = await openFailures(localUserId).expect(200);
    expect(Object.keys(response.body)).toEqual(['openFailures']);
    return response.body.openFailures as number;
  }

  it('counts only definitive failures without closure, once per line, for the current requester', async () => {
    const fixture = await setup();
    const user = fixture.requester.localUserId;
    expect(await openFailureCount(user)).toBe(0);

    const body = envelope(fixture, [0.04, 40.04, 20]);
    const first = await submit(user, body);
    // Received lines are not failures yet.
    expect(await openFailureCount(user)).toBe(0);
    expect(await app!.get(ResourceAllocationSubmissionWorker).processBatch(3)).toBe(3);
    expect(await openFailureCount(user)).toBe(2);

    // Re-sending the same envelope links the same lines to a second batch; they still count once.
    await submit(user, body);
    expect(await openFailureCount(user)).toBe(2);

    // Lines of another batch that are received or processing do not count.
    const pending = await submit(user, envelope(fixture, [0.04, 40.04]));
    const [, processing] = await linesOf(user, pending.body.id);
    await dataSource!.query(
      `UPDATE resource_submission_lines SET status = 'PROCESSING', claim_token = gen_random_uuid(), claimed_at = clock_timestamp(),
         processing_attempts = processing_attempts + 1 WHERE id = $1`,
      [processing.id],
    );
    expect(await openFailureCount(user)).toBe(2);

    // Another requester has their own count.
    expect(await openFailureCount(fixture.admin.localUserId)).toBe(0);

    const [failed, otherFailed] = (await linesOf(user, first.body.id)).filter((line) => line.status === 'FAILED');
    await dismiss(user, first.body.id, failed.id, `"${failed.version}"`).expect(200);
    expect(await openFailureCount(user)).toBe(1);

    // A line closed as retried is no longer open either.
    await dataSource!.query(
      `UPDATE resource_submission_lines SET closure = 'RETRIED', closed_at = clock_timestamp(), retried_by_line_id = $2, version = version + 1
       WHERE id = $1`,
      [otherFailed.id, processing.id],
    );
    expect(await openFailureCount(user)).toBe(0);
  });

  it('requires an active profile and is not parsed as a batch id', async () => {
    const fixture = await setup();
    await request(app!.getHttpServer()).get(`${root}/open-failures`).expect(401);
    const unknown = await openFailures('unknown-profile').expect(403);
    expect(unknown.body).toMatchObject({ code: 'ACCESS_DENIED' });
    await dataSource!.getRepository(ResourcePerson).update({ id: fixture.requester.id }, { active: false });
    await openFailures(fixture.requester.localUserId).expect(403);
  });
});
