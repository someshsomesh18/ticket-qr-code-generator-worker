import crypto from 'node:crypto';
import type { SqliteDatabase } from './db';


import QRCode from 'qrcode';

export interface ArtifactStore {
  put(key: string, svg: string): void;
  get(key: string): string | undefined;
}

export function createMemoryArtifactStore(): ArtifactStore {
  const store = new Map<string, string>();
  return {
    put(key: string, svg: string) {
      store.set(key, svg);
    },
    get(key: string) {
      return store.get(key);
    }
  };
}

interface ClaimableJobRow {
  job_id: string;
  external_ticket_ref_id: string;
  qr_version: number;
  attempt_count: number;
  max_attempts: number;
  fencing_token: number;
  job_status: string;
  correlation_id: string;
}

export async function runNextWorkerJob(
  db: SqliteDatabase,
  artifactStore: ArtifactStore,
  workerInstanceId = 'worker-local-1'
): Promise<boolean> {
  const now = new Date();
  const nowIso = now.toISOString();
  const leaseExpiresAt = new Date(now.getTime() + 60_000).toISOString();

  const job = db
    .prepare(
      `SELECT job_id, external_ticket_ref_id, qr_version, attempt_count, max_attempts, fencing_token, job_status, correlation_id
       FROM qr_generation_jobs
       WHERE job_status IN ('PENDING', 'RETRY_WAIT') AND next_attempt_at <= ?
       ORDER BY requested_at ASC, job_id ASC
       LIMIT 1`
    )
    .get(nowIso) as ClaimableJobRow | undefined;

  if (!job) {
    return false;
  }

  const nextAttempt = job.attempt_count + 1;
  const nextFence = job.fencing_token + 1;
  const attemptId = `att_${crypto.randomUUID()}`;

  const claimResult = db
    .prepare(
      `UPDATE qr_generation_jobs
       SET job_status = 'IN_PROGRESS',
           attempt_count = ?,
           fencing_token = ?,
           lease_owner_id = ?,
           lease_expires_at = ?,
           next_attempt_at = NULL,
           updated_at = ?
       WHERE job_id = ? AND fencing_token = ? AND job_status IN ('PENDING', 'RETRY_WAIT')`
    )
    .run(nextAttempt, nextFence, workerInstanceId, leaseExpiresAt, nowIso, job.job_id, job.fencing_token);

  if (claimResult.changes === 0) {
    return false;
  }

  db.prepare(
    `INSERT INTO worker_execution_attempts (
      attempt_id, job_id, attempt_number, fencing_token, worker_instance_id,
      attempt_outcome, correlation_id, started_at
    ) VALUES (?, ?, ?, ?, ?, 'STARTED', ?, ?)`
  ).run(attemptId, job.job_id, nextAttempt, nextFence, workerInstanceId, job.correlation_id, nowIso);

  db.prepare(
    `INSERT INTO generation_audit_events (
      audit_event_id, job_id, event_type, from_status, to_status,
      actor_type, actor_ref, correlation_id, occurred_at
    ) VALUES (?, ?, 'JOB_CLAIMED', ?, 'IN_PROGRESS', 'WORKER', ?, ?, ?)`
  ).run(`aud_${crypto.randomUUID()}`, job.job_id, job.job_status, workerInstanceId, job.correlation_id, nowIso);

  try {
    // Opaque zero-PII QR payload (signing/kid deferred per ADR-P04)
    const opaqueRefHash = crypto
      .createHash('sha256')
      .update(job.external_ticket_ref_id)
      .digest('hex')
      .slice(0, 32);
    const opaquePayload = `v1.${opaqueRefHash}.${job.qr_version}`;

    const svg = await QRCode.toString(opaquePayload, {
      type: 'svg',
      margin: 4,
      errorCorrectionLevel: 'M'
    });

    const storageArtifactKey = `qr-assets/${opaqueRefHash}/v${job.qr_version}.svg`;
    const contentChecksum = `sha256:${crypto.createHash('sha256').update(svg, 'utf8').digest('hex')}`;
    const contentSizeBytes = Buffer.byteLength(svg, 'utf8');

    artifactStore.put(storageArtifactKey, svg);

    const doneIso = new Date().toISOString();
    const assetId = `ast_${crypto.randomUUID()}`;

    const completeResult = db
      .prepare(
        `UPDATE qr_generation_jobs
         SET job_status = 'SUCCEEDED',
             lease_owner_id = NULL,
             lease_expires_at = NULL,
             next_attempt_at = NULL,
             completed_at = ?,
             updated_at = ?
         WHERE job_id = ? AND fencing_token = ? AND job_status = 'IN_PROGRESS'`
      )
      .run(doneIso, doneIso, job.job_id, nextFence);

    if (completeResult.changes === 0) {
      db.prepare(
        `UPDATE worker_execution_attempts
         SET attempt_outcome = 'REJECTED_STALE_FENCE', finished_at = ?
         WHERE attempt_id = ?`
      ).run(doneIso, attemptId);
      return false;
    }

    db.prepare(
      `INSERT INTO qr_asset_metadata (
        qr_asset_id, job_id, external_ticket_ref_id, qr_version, artifact_format,
        storage_artifact_key, content_checksum, content_size_bytes, signing_key_id,
        asset_status, generated_at, status_changed_at
      ) VALUES (?, ?, ?, ?, 'SVG', ?, ?, ?, NULL, 'ACTIVE', ?, ?)`
    ).run(
      assetId,
      job.job_id,
      job.external_ticket_ref_id,
      job.qr_version,
      storageArtifactKey,
      contentChecksum,
      contentSizeBytes,
      doneIso,
      doneIso
    );

    db.prepare(
      `UPDATE worker_execution_attempts
       SET attempt_outcome = 'SUCCEEDED', finished_at = ?
       WHERE attempt_id = ?`
    ).run(doneIso, attemptId);

    db.prepare(
      `INSERT INTO generation_audit_events (
        audit_event_id, job_id, event_type, from_status, to_status,
        actor_type, actor_ref, correlation_id, occurred_at
      ) VALUES (?, ?, 'JOB_SUCCEEDED', 'IN_PROGRESS', 'SUCCEEDED', 'WORKER', ?, ?, ?)`
    ).run(`aud_${crypto.randomUUID()}`, job.job_id, workerInstanceId, job.correlation_id, doneIso);

    return true;
  } catch {
    const failIso = new Date().toISOString();
    const isDlq = nextAttempt >= job.max_attempts;
    const nextStatus = isDlq ? 'FAILED_DLQ' : 'RETRY_WAIT';
    const nextAttemptAt = isDlq ? null : new Date(Date.now() + 5_000).toISOString();
    const completedAt = isDlq ? failIso : null;

    db.prepare(
      `UPDATE qr_generation_jobs
       SET job_status = ?,
           lease_owner_id = NULL,
           lease_expires_at = NULL,
           next_attempt_at = ?,
           sanitized_last_error_code = 'QR_RENDER_FAILED',
           sanitized_last_error_msg = 'QR generation failed during worker execution.',
           completed_at = ?,
           updated_at = ?
       WHERE job_id = ? AND fencing_token = ?`
    ).run(nextStatus, nextAttemptAt, completedAt, failIso, job.job_id, nextFence);

    db.prepare(
      `UPDATE worker_execution_attempts
       SET attempt_outcome = ?, error_category = 'QR_RENDER_FAILED',
           sanitized_error_detail = 'QR generation failed during worker execution.', finished_at = ?
       WHERE attempt_id = ?`
    ).run(isDlq ? 'PERMANENT_FAIL' : 'RETRYABLE_FAIL', failIso, attemptId);

    db.prepare(
      `INSERT INTO generation_audit_events (
        audit_event_id, job_id, event_type, from_status, to_status,
        actor_type, actor_ref, correlation_id, occurred_at
      ) VALUES (?, ?, ?, 'IN_PROGRESS', ?, 'WORKER', ?, ?, ?)`
    ).run(
      `aud_${crypto.randomUUID()}`,
      job.job_id,
      isDlq ? 'DEAD_LETTERED' : 'RETRY_SCHEDULED',
      nextStatus,
      workerInstanceId,
      job.correlation_id,
      failIso
    );

    return false;
  }
}
