import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * ADR-028: a retried attempt keeps the batch line it was retried from, so a retry chain can be read
 * from either end. The origin's closure (RETRIED + retried_by_line_id) is the authority; this is the
 * back link. Expand-only: existing lines have no origin.
 */
export class AddSubmissionLineRetryOrigin2026120600001 implements MigrationInterface {
  name = 'AddSubmissionLineRetryOrigin2026120600001';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE resource_submission_lines
      ADD COLUMN retry_of_line_id UUID REFERENCES resource_submission_lines(id) ON DELETE RESTRICT,
      ADD CONSTRAINT resource_submission_lines_not_self_origin CHECK (retry_of_line_id IS NULL OR retry_of_line_id <> id)
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX resource_submission_lines_retry_of_uq
      ON resource_submission_lines (retry_of_line_id)
      WHERE retry_of_line_id IS NOT NULL
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP INDEX resource_submission_lines_retry_of_uq');
    await queryRunner.query(`
      ALTER TABLE resource_submission_lines
      DROP CONSTRAINT resource_submission_lines_not_self_origin,
      DROP COLUMN retry_of_line_id
    `);
  }
}
