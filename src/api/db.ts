import { createRequire } from 'node:module';
import type { DatabaseSync } from 'node:sqlite';

export type SqliteDatabase = DatabaseSync;

const require = createRequire(import.meta.url);
const { Database: SqliteDatabaseCtor } = require('node:sqlite') as {
  Database: new (location: string) => SqliteDatabase;
};

export function openDatabase(sqlitePath = ':memory:'): SqliteDatabase {
  const db = new SqliteDatabaseCtor(sqlitePath);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(`
    CREATE TABLE IF NOT EXISTS external_ticket_refs (
      external_ticket_ref_id TEXT PRIMARY KEY,
      upstream_source_system TEXT NOT NULL,
      upstream_ticket_id TEXT NOT NULL,
      first_seen_at TEXT NOT NULL,
      last_seen_at TEXT NOT NULL,
      CONSTRAINT uq_ext_ticket_refs_source_ticket UNIQUE (upstream_source_system, upstream_ticket_id),
      CONSTRAINT ck_ext_ticket_refs_times CHECK (last_seen_at >= first_seen_at)
    );

    CREATE TABLE IF NOT EXISTS qr_generation_jobs (
      job_id TEXT PRIMARY KEY,
      external_ticket_ref_id TEXT NOT NULL REFERENCES external_ticket_refs(external_ticket_ref_id) ON DELETE RESTRICT,
      qr_version INTEGER NOT NULL DEFAULT 1 CHECK (qr_version = 1),
      artifact_format TEXT NOT NULL DEFAULT 'SVG' CHECK (artifact_format IN ('SVG')),
      idempotency_key TEXT NOT NULL,
      request_payload_digest TEXT NOT NULL,
      job_status TEXT NOT NULL DEFAULT 'PENDING' CHECK (job_status IN ('PENDING', 'IN_PROGRESS', 'RETRY_WAIT', 'SUCCEEDED', 'FAILED_DLQ')),
      attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
      max_attempts INTEGER NOT NULL DEFAULT 5 CHECK (max_attempts >= 1),
      fencing_token INTEGER NOT NULL DEFAULT 0 CHECK (fencing_token >= 0),
      lease_owner_id TEXT NULL,
      lease_expires_at TEXT NULL,
      next_attempt_at TEXT NULL,
      correlation_id TEXT NOT NULL,
      sanitized_last_error_code TEXT NULL,
      sanitized_last_error_msg TEXT NULL,
      requested_at TEXT NOT NULL,
      completed_at TEXT NULL,
      updated_at TEXT NOT NULL,
      CONSTRAINT uq_jobs_idempotency_key UNIQUE (idempotency_key),
      CONSTRAINT uq_jobs_id_ticket_version UNIQUE (job_id, external_ticket_ref_id, qr_version)
    );

    CREATE UNIQUE INDEX IF NOT EXISTS uq_jobs_active_ticket_version
      ON qr_generation_jobs (external_ticket_ref_id, qr_version)
      WHERE job_status IN ('PENDING', 'IN_PROGRESS', 'RETRY_WAIT');

    CREATE INDEX IF NOT EXISTS idx_jobs_list_newest
      ON qr_generation_jobs (requested_at DESC, job_id DESC);

    CREATE INDEX IF NOT EXISTS idx_jobs_status_newest
      ON qr_generation_jobs (job_status, requested_at DESC, job_id DESC);

    CREATE INDEX IF NOT EXISTS idx_jobs_claim_ready
      ON qr_generation_jobs (job_status, next_attempt_at, requested_at)
      WHERE job_status IN ('PENDING', 'RETRY_WAIT');

    CREATE INDEX IF NOT EXISTS idx_jobs_lease_expiry
      ON qr_generation_jobs (lease_expires_at)
      WHERE job_status = 'IN_PROGRESS';

    CREATE INDEX IF NOT EXISTS idx_jobs_ticket_version
      ON qr_generation_jobs (external_ticket_ref_id, qr_version);

    CREATE INDEX IF NOT EXISTS idx_jobs_correlation_id
      ON qr_generation_jobs (correlation_id);

    CREATE TABLE IF NOT EXISTS qr_asset_metadata (
      qr_asset_id TEXT PRIMARY KEY,
      job_id TEXT NOT NULL,
      external_ticket_ref_id TEXT NOT NULL REFERENCES external_ticket_refs(external_ticket_ref_id) ON DELETE RESTRICT,
      qr_version INTEGER NOT NULL DEFAULT 1 CHECK (qr_version = 1),
      artifact_format TEXT NOT NULL DEFAULT 'SVG' CHECK (artifact_format IN ('SVG')),
      storage_artifact_key TEXT NOT NULL,
      content_checksum TEXT NOT NULL,
      content_size_bytes INTEGER NOT NULL CHECK (content_size_bytes > 0),
      signing_key_id TEXT NULL,
      asset_status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (asset_status IN ('ACTIVE', 'PURGED')),
      generated_at TEXT NOT NULL,
      status_changed_at TEXT NOT NULL,
      purged_at TEXT NULL,
      CONSTRAINT uq_assets_job_id UNIQUE (job_id),
      CONSTRAINT uq_assets_ticket_version UNIQUE (external_ticket_ref_id, qr_version),
      CONSTRAINT uq_assets_storage_key UNIQUE (storage_artifact_key),
      CONSTRAINT fk_assets_job_composite FOREIGN KEY (job_id, external_ticket_ref_id, qr_version)
        REFERENCES qr_generation_jobs (job_id, external_ticket_ref_id, qr_version) ON DELETE RESTRICT
    );

    CREATE INDEX IF NOT EXISTS idx_assets_ticket_active
      ON qr_asset_metadata (external_ticket_ref_id, asset_status, qr_version);

    CREATE TABLE IF NOT EXISTS worker_execution_attempts (
      attempt_id TEXT PRIMARY KEY,
      job_id TEXT NOT NULL REFERENCES qr_generation_jobs(job_id) ON DELETE RESTRICT,
      attempt_number INTEGER NOT NULL CHECK (attempt_number >= 1),
      fencing_token INTEGER NOT NULL CHECK (fencing_token >= 1),
      worker_instance_id TEXT NOT NULL,
      attempt_outcome TEXT NOT NULL CHECK (attempt_outcome IN ('STARTED', 'SUCCEEDED', 'RETRYABLE_FAIL', 'PERMANENT_FAIL', 'LEASE_EXPIRED', 'REJECTED_STALE_FENCE')),
      error_category TEXT NULL,
      sanitized_error_detail TEXT NULL,
      correlation_id TEXT NOT NULL,
      started_at TEXT NOT NULL,
      finished_at TEXT NULL,
      CONSTRAINT uq_attempts_job_number UNIQUE (job_id, attempt_number),
      CONSTRAINT uq_attempts_job_fencing UNIQUE (job_id, fencing_token)
    );

    CREATE TABLE IF NOT EXISTS generation_audit_events (
      audit_event_id TEXT PRIMARY KEY,
      job_id TEXT NOT NULL REFERENCES qr_generation_jobs(job_id) ON DELETE RESTRICT,
      event_type TEXT NOT NULL CHECK (event_type IN ('JOB_CREATED', 'IDEMPOTENT_REPLAY', 'IDEMPOTENCY_CONFLICT', 'JOB_CLAIMED', 'JOB_SUCCEEDED', 'RETRY_SCHEDULED', 'DEAD_LETTERED')),
      from_status TEXT NULL,
      to_status TEXT NULL,
      actor_type TEXT NOT NULL CHECK (actor_type IN ('CALLER_SERVICE', 'WORKER', 'SYSTEM')),
      actor_ref TEXT NOT NULL,
      reason TEXT NULL,
      correlation_id TEXT NOT NULL,
      occurred_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_audit_job_time
      ON generation_audit_events (job_id, occurred_at);

    CREATE INDEX IF NOT EXISTS idx_audit_correlation_time
      ON generation_audit_events (correlation_id, occurred_at);
  `);
  return db;
}
