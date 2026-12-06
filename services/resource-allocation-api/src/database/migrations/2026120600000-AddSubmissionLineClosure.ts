import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * ADR-028: a definitively failed batch line can be closed by dismissal or by a retry. Closure is kept
 * apart from the processing status. Existing FAILED lines stay open (closure IS NULL). Expand-only.
 */
export class AddSubmissionLineClosure2026120600000 implements MigrationInterface {
  name = 'AddSubmissionLineClosure2026120600000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE resource_submission_lines
      ADD COLUMN version INTEGER NOT NULL DEFAULT 1,
      ADD COLUMN closure VARCHAR(20),
      ADD COLUMN closed_at TIMESTAMPTZ,
      ADD COLUMN retried_by_line_id UUID REFERENCES resource_submission_lines(id) ON DELETE RESTRICT,
      ADD CONSTRAINT resource_submission_lines_version_positive CHECK (version > 0),
      ADD CONSTRAINT resource_submission_lines_closure_shape CHECK (
        (closure IS NULL AND closed_at IS NULL AND retried_by_line_id IS NULL)
        OR (closure = 'DISMISSED' AND status = 'FAILED' AND closed_at IS NOT NULL AND retried_by_line_id IS NULL)
        OR (closure = 'RETRIED' AND status = 'FAILED' AND closed_at IS NOT NULL AND retried_by_line_id IS NOT NULL)
      ),
      ADD CONSTRAINT resource_submission_lines_not_self_retry CHECK (retried_by_line_id IS NULL OR retried_by_line_id <> id)
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX resource_submission_lines_retried_by_uq
      ON resource_submission_lines (retried_by_line_id)
      WHERE retried_by_line_id IS NOT NULL
    `);
    await queryRunner.query(`
      CREATE INDEX resource_submission_lines_open_failures_idx
      ON resource_submission_lines (requester_id)
      WHERE status = 'FAILED' AND closure IS NULL
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP INDEX resource_submission_lines_open_failures_idx');
    await queryRunner.query('DROP INDEX resource_submission_lines_retried_by_uq');
    await queryRunner.query(`
      ALTER TABLE resource_submission_lines
      DROP CONSTRAINT resource_submission_lines_not_self_retry,
      DROP CONSTRAINT resource_submission_lines_closure_shape,
      DROP CONSTRAINT resource_submission_lines_version_positive,
      DROP COLUMN retried_by_line_id,
      DROP COLUMN closed_at,
      DROP COLUMN closure,
      DROP COLUMN version
    `);
  }
}
