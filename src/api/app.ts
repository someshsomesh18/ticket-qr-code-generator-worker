import crypto from 'node:crypto';
import express, { type Request, type Response } from 'express';
import { openDatabase } from './db';
import { createMemoryArtifactStore, runNextWorkerJob } from './worker';



export interface CreateAppOptions {
  sqlitePath?: string;
  ephemeralSecret?: string;
}

const SOURCE_RE = /^[a-z0-9_-]{1,64}$/;
const TICKET_RE = /^[A-Za-z0-9._:-]{1,128}$/;
const CORR_RE = /^[A-Za-z0-9._:-]{1,128}$/;
const IDEMPOTENCY_RE = /^[\x21-\x7E]{8,128}$/;
const JOB_ID_RE = /^[A-Za-z0-9._:-]{1,128}$/;
const ALLOWED_STATUSES = new Set(['PENDING', 'IN_PROGRESS', 'RETRY_WAIT', 'SUCCEEDED', 'FAILED_DLQ']);
const ALLOWED_POST_KEYS = new Set(['upstreamSourceSystem', 'upstreamTicketId', 'qrVersion']);

interface JobJoinedRow {
  job_id: string;
  upstream_source_system: string;
  upstream_ticket_id: string;
  qr_version: number;
  artifact_format: string;
  job_status: string;
  attempt_count: number;
  max_attempts: number;
  next_attempt_at: string | null;
  correlation_id: string;
  sanitized_last_error_code: string | null;
  sanitized_last_error_msg: string | null;
  requested_at: string;
  completed_at: string | null;
  updated_at: string;
  asset_status: string | null;
}

function sendError(
  res: Response,
  status: number,
  errorCode: string,
  message: string,
  correlationId: string,
  retryable: boolean,
  details?: Array<{ field: string; code: string; message: string }>
) {
  return res.status(status).json({
    errorCode,
    message,
    correlationId,
    retryable,
    timestamp: new Date().toISOString(),
    ...(details ? { details } : {})
  });
}

function getCorrelationId(req: Request, res: Response): string {
  const raw = req.header('X-Correlation-Id');
  const correlationId = raw && CORR_RE.test(raw) ? raw : `corr_${crypto.randomUUID()}`;
  res.setHeader('X-Correlation-Id', correlationId);
  return correlationId;
}

function encodeCursor(requestedAt: string, jobId: string, secret: string): string {
  const payload = Buffer.from(JSON.stringify({ requestedAt, jobId }), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function decodeCursor(cursor: string, secret: string): { requestedAt: string; jobId: string } | null {
  const parts = cursor.split('.');
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  if (!payload || !sig) return null;
  const expected = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (typeof parsed?.requestedAt === 'string' && typeof parsed?.jobId === 'string') {
      return { requestedAt: parsed.requestedAt, jobId: parsed.jobId };
    }
    return null;
  } catch {
    return null;
  }
}

function signGrant(jobId: string, secret: string, expiresAtMs: number): string {
  const payload = Buffer.from(JSON.stringify({ jobId, exp: expiresAtMs }), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function verifyGrant(token: string, secret: string): { jobId: string; exp: number } | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  if (!payload || !sig) return null;
  const expected = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (typeof parsed?.jobId === 'string' && typeof parsed?.exp === 'number' && parsed.exp > Date.now()) {
      return { jobId: parsed.jobId, exp: parsed.exp };
    }
    return null;
  } catch {
    return null;
  }
}

function mapJobSummary(row: JobJoinedRow) {
  const artifactAvailable = row.job_status === 'SUCCEEDED' && row.asset_status === 'ACTIVE';
  return {
    jobId: row.job_id,
    upstreamSourceSystem: row.upstream_source_system,
    upstreamTicketId: row.upstream_ticket_id,
    qrVersion: row.qr_version,
    artifactFormat: row.artifact_format,
    status: row.job_status,
    attemptCount: row.attempt_count,
    maxAttempts: row.max_attempts,
    nextAttemptAt: row.next_attempt_at,
    artifactAvailable,
    correlationId: row.correlation_id,
    requestedAt: row.requested_at,
    completedAt: row.completed_at,
    updatedAt: row.updated_at
  };
}

export function createApp(options: CreateAppOptions = {}) {
  const db = openDatabase(options.sqlitePath ?? ':memory:');
  const artifactStore = createMemoryArtifactStore();
  // Ephemeral runtime secret (no hardcoded secret)
  const runtimeSecret = options.ephemeralSecret ?? crypto.randomBytes(32).toString('hex');

  const app = express();
  app.use(express.json({ limit: '64kb' }));

  app.locals.db = db;
  app.locals.artifactStore = artifactStore;
  app.locals.runNextWorkerJob = () => runNextWorkerJob(db, artifactStore);

  app.get('/health/live', (_req, res) => {
    res.status(200).json({ status: 'UP' });
  });

  app.get('/health/ready', (_req, res) => {
    try {
      db.prepare('SELECT 1').get();
      res.status(200).json({ status: 'UP' });
    } catch {
      res.status(503).json({ status: 'DEGRADED' });
    }
  });

  app.post('/v1/qr-jobs', (req, res) => {
    const correlationId = getCorrelationId(req, res);

    if (!req.is('application/json')) {
      return sendError(res, 415, 'UNSUPPORTED_MEDIA_TYPE', 'Content-Type must be application/json.', correlationId, false);
    }

    const idempotencyKey = req.header('Idempotency-Key');
    if (!idempotencyKey || !IDEMPOTENCY_RE.test(idempotencyKey)) {
      return sendError(
        res,
        400,
        'MISSING_OR_INVALID_IDEMPOTENCY_KEY',
        'A valid Idempotency-Key header is required.',
        correlationId,
        false
      );
    }

    const body = req.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return sendError(res, 400, 'VALIDATION_FAILED', 'Request body must be a JSON object.', correlationId, false);
    }

    const unknownKeys = Object.keys(body).filter((k) => !ALLOWED_POST_KEYS.has(k));
    if (unknownKeys.length > 0) {
      return sendError(
        res,
        400,
        'VALIDATION_FAILED',
        `Unexpected properties are not allowed: ${unknownKeys.join(', ')}.`,
        correlationId,
        false
      );
    }

    const details: Array<{ field: string; code: string; message: string }> = [];
    const upstreamSourceSystem = body.upstreamSourceSystem;
    const upstreamTicketId = body.upstreamTicketId;
    const qrVersion = body.qrVersion === undefined ? 1 : body.qrVersion;

    if (typeof upstreamSourceSystem !== 'string' || !SOURCE_RE.test(upstreamSourceSystem)) {
      details.push({
        field: 'upstreamSourceSystem',
        code: 'INVALID_CHARACTERS',
        message: 'upstreamSourceSystem must be 1-64 lowercase alphanumeric, underscore, or hyphen characters.'
      });
    }

    if (typeof upstreamTicketId !== 'string' || !TICKET_RE.test(upstreamTicketId)) {
      details.push({
        field: 'upstreamTicketId',
        code: 'INVALID_CHARACTERS',
        message: 'upstreamTicketId contains disallowed characters or invalid length.'
      });
    }

    if (qrVersion !== 1) {
      details.push({
        field: 'qrVersion',
        code: 'UNSUPPORTED_QR_VERSION',
        message: 'qrVersion must equal 1 in v1.'
      });
    }

    if (details.length > 0) {
      return sendError(res, 422, 'VALIDATION_FAILED', 'One or more request fields failed validation.', correlationId, false, details);
    }

    const normalizedPayload = JSON.stringify({
      upstreamSourceSystem,
      upstreamTicketId,
      qrVersion: 1
    });
    const requestDigest = crypto.createHash('sha256').update(normalizedPayload).digest('hex');

    const existingIdem = db
      .prepare(
        `SELECT j.*, r.upstream_source_system, r.upstream_ticket_id, a.asset_status
         FROM qr_generation_jobs j
         JOIN external_ticket_refs r ON r.external_ticket_ref_id = j.external_ticket_ref_id
         LEFT JOIN qr_asset_metadata a ON a.job_id = j.job_id
         WHERE j.idempotency_key = ?`
      )
      .get(idempotencyKey) as (JobJoinedRow & { request_payload_digest: string }) | undefined;

    const nowIso = new Date().toISOString();

    if (existingIdem) {
      if (existingIdem.request_payload_digest !== requestDigest) {
        db.prepare(
          `INSERT INTO generation_audit_events (
            audit_event_id, job_id, event_type, actor_type, actor_ref, correlation_id, occurred_at
          ) VALUES (?, ?, 'IDEMPOTENCY_CONFLICT', 'CALLER_SERVICE', ?, ?, ?)`
        ).run(`aud_${crypto.randomUUID()}`, existingIdem.job_id, upstreamSourceSystem, correlationId, nowIso);

        return sendError(
          res,
          409,
          'IDEMPOTENCY_KEY_CONFLICT',
          'The supplied Idempotency-Key was already used with a different request payload.',
          correlationId,
          false
        );
      }

      db.prepare(
        `INSERT INTO generation_audit_events (
          audit_event_id, job_id, event_type, actor_type, actor_ref, correlation_id, occurred_at
        ) VALUES (?, ?, 'IDEMPOTENT_REPLAY', 'CALLER_SERVICE', ?, ?, ?)`
      ).run(`aud_${crypto.randomUUID()}`, existingIdem.job_id, upstreamSourceSystem, correlationId, nowIso);

      res.setHeader('Idempotent-Replayed', 'true');
      return res.status(200).json(mapJobSummary(existingIdem));
    }

    let ticketRef = db
      .prepare(
        `SELECT external_ticket_ref_id FROM external_ticket_refs
         WHERE upstream_source_system = ? AND upstream_ticket_id = ?`
      )
      .get(upstreamSourceSystem, upstreamTicketId) as { external_ticket_ref_id: string } | undefined;

    if (ticketRef) {
      const activeJob = db
        .prepare(
          `SELECT job_id FROM qr_generation_jobs
           WHERE external_ticket_ref_id = ? AND qr_version = 1
             AND job_status IN ('PENDING', 'IN_PROGRESS', 'RETRY_WAIT')`
        )
        .get(ticketRef.external_ticket_ref_id);
      if (activeJob) {
        return sendError(
          res,
          409,
          'ACTIVE_JOB_ALREADY_EXISTS',
          'An active QR generation job already exists for this ticket and version.',
          correlationId,
          false
        );
      }

      const existingAsset = db
        .prepare(
          `SELECT qr_asset_id FROM qr_asset_metadata
           WHERE external_ticket_ref_id = ? AND qr_version = 1`
        )
        .get(ticketRef.external_ticket_ref_id);
      if (existingAsset) {
        return sendError(
          res,
          409,
          'ASSET_ALREADY_EXISTS',
          'A QR asset record already exists for this ticket and version.',
          correlationId,
          false
        );
      }

      db.prepare(`UPDATE external_ticket_refs SET last_seen_at = ? WHERE external_ticket_ref_id = ?`).run(
        nowIso,
        ticketRef.external_ticket_ref_id
      );
    } else {
      const newRefId = `ref_${crypto.randomUUID()}`;
      db.prepare(
        `INSERT INTO external_ticket_refs (
          external_ticket_ref_id, upstream_source_system, upstream_ticket_id, first_seen_at, last_seen_at
        ) VALUES (?, ?, ?, ?, ?)`
      ).run(newRefId, upstreamSourceSystem, upstreamTicketId, nowIso, nowIso);
      ticketRef = { external_ticket_ref_id: newRefId };
    }

    const jobId = `job_${crypto.randomUUID()}`;
    db.prepare(
      `INSERT INTO qr_generation_jobs (
        job_id, external_ticket_ref_id, qr_version, artifact_format, idempotency_key,
        request_payload_digest, job_status, attempt_count, max_attempts, fencing_token,
        next_attempt_at, correlation_id, requested_at, updated_at
      ) VALUES (?, ?, 1, 'SVG', ?, ?, 'PENDING', 0, 5, 0, ?, ?, ?, ?)`
    ).run(jobId, ticketRef.external_ticket_ref_id, idempotencyKey, requestDigest, nowIso, correlationId, nowIso, nowIso);

    db.prepare(
      `INSERT INTO generation_audit_events (
        audit_event_id, job_id, event_type, from_status, to_status,
        actor_type, actor_ref, correlation_id, occurred_at
      ) VALUES (?, ?, 'JOB_CREATED', NULL, 'PENDING', 'CALLER_SERVICE', ?, ?, ?)`
    ).run(`aud_${crypto.randomUUID()}`, jobId, upstreamSourceSystem, correlationId, nowIso);

    return res.status(202).json({
      jobId,
      upstreamSourceSystem,
      upstreamTicketId,
      qrVersion: 1,
      artifactFormat: 'SVG',
      status: 'PENDING',
      attemptCount: 0,
      maxAttempts: 5,
      nextAttemptAt: nowIso,
      correlationId,
      requestedAt: nowIso,
      statusUrl: `/v1/qr-jobs/${jobId}`
    });
  });

  app.get('/v1/qr-jobs', (req, res) => {
    const correlationId = getCorrelationId(req, res);

    const rawLimit = req.query.limit;
    let limit = 20;
    if (rawLimit !== undefined) {
      const parsed = Number(rawLimit);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 100) {
        return sendError(res, 422, 'VALIDATION_FAILED', 'limit must be an integer between 1 and 100.', correlationId, false, [
          { field: 'limit', code: 'OUT_OF_RANGE', message: 'limit must be between 1 and 100.' }
        ]);
      }
      limit = parsed;
    }

    const statusFilter = req.query.status;
    if (statusFilter !== undefined && (typeof statusFilter !== 'string' || !ALLOWED_STATUSES.has(statusFilter))) {
      return sendError(res, 422, 'VALIDATION_FAILED', 'Invalid status filter.', correlationId, false, [
        { field: 'status', code: 'INVALID_ENUM', message: 'status is not an allowed job status.' }
      ]);
    }

    const sourceFilter = req.query.upstreamSourceSystem;
    if (sourceFilter !== undefined && (typeof sourceFilter !== 'string' || !SOURCE_RE.test(sourceFilter))) {
      return sendError(res, 422, 'VALIDATION_FAILED', 'Invalid upstreamSourceSystem filter.', correlationId, false);
    }

    const ticketFilter = req.query.upstreamTicketId;
    if (ticketFilter !== undefined && (typeof ticketFilter !== 'string' || !TICKET_RE.test(ticketFilter))) {
      return sendError(res, 422, 'VALIDATION_FAILED', 'Invalid upstreamTicketId filter.', correlationId, false);
    }

    const rawCursor = req.query.cursor;
    let cursorData: { requestedAt: string; jobId: string } | null = null;
    if (rawCursor !== undefined) {
      if (typeof rawCursor !== 'string' || rawCursor.length > 256) {
        return sendError(res, 400, 'INVALID_CURSOR', 'Malformed pagination cursor.', correlationId, false);
      }
      cursorData = decodeCursor(rawCursor, runtimeSecret);
      if (!cursorData) {
        return sendError(res, 400, 'INVALID_CURSOR', 'Malformed pagination cursor.', correlationId, false);
      }
    }

    const where: string[] = [];
    const params: Array<string | number> = [];

    if (statusFilter) {
      where.push('j.job_status = ?');
      params.push(statusFilter);
    }
    if (sourceFilter) {
      where.push('r.upstream_source_system = ?');
      params.push(sourceFilter);
    }
    if (ticketFilter) {
      where.push('r.upstream_ticket_id = ?');
      params.push(ticketFilter);
    }
    if (cursorData) {
      where.push('(j.requested_at < ? OR (j.requested_at = ? AND j.job_id < ?))');
      params.push(cursorData.requestedAt, cursorData.requestedAt, cursorData.jobId);
    }

    const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const rows = db
      .prepare(
        `SELECT j.*, r.upstream_source_system, r.upstream_ticket_id, a.asset_status
         FROM qr_generation_jobs j
         JOIN external_ticket_refs r ON r.external_ticket_ref_id = j.external_ticket_ref_id
         LEFT JOIN qr_asset_metadata a ON a.job_id = j.job_id
         ${whereSql}
         ORDER BY j.requested_at DESC, j.job_id DESC
         LIMIT ?`
      )
      .all(...params, limit + 1) as unknown as JobJoinedRow[];

    const hasMore = rows.length > limit;
    const pageRows = hasMore ? rows.slice(0, limit) : rows;
    const lastRow = pageRows[pageRows.length - 1];
    const nextCursor = hasMore && lastRow ? encodeCursor(lastRow.requested_at, lastRow.job_id, runtimeSecret) : null;

    return res.status(200).json({
      items: pageRows.map(mapJobSummary),
      pagination: {
        limit,
        hasMore,
        nextCursor
      }
    });
  });

  app.get('/v1/qr-jobs/:jobId', (req, res) => {
    const correlationId = getCorrelationId(req, res);
    const { jobId } = req.params;
    if (!JOB_ID_RE.test(jobId)) {
      return sendError(res, 400, 'INVALID_JOB_ID', 'Malformed jobId.', correlationId, false);
    }

    const row = db
      .prepare(
        `SELECT j.*, r.upstream_source_system, r.upstream_ticket_id, a.asset_status
         FROM qr_generation_jobs j
         JOIN external_ticket_refs r ON r.external_ticket_ref_id = j.external_ticket_ref_id
         LEFT JOIN qr_asset_metadata a ON a.job_id = j.job_id
         WHERE j.job_id = ?`
      )
      .get(jobId) as unknown as JobJoinedRow | undefined;

    if (!row) {
      return sendError(res, 404, 'JOB_NOT_FOUND', 'QR generation job not found.', correlationId, false);
    }

    const summary = mapJobSummary(row);
    return res.status(200).json({
      ...summary,
      artifactMetadataUrl: summary.artifactAvailable ? `/v1/qr-jobs/${row.job_id}/artifact` : null,
      lastError: row.sanitized_last_error_code
        ? { code: row.sanitized_last_error_code, message: row.sanitized_last_error_msg ?? '' }
        : null
    });
  });

  app.get('/v1/qr-jobs/:jobId/artifact', (req, res) => {
    const correlationId = getCorrelationId(req, res);
    const { jobId } = req.params;
    if (!JOB_ID_RE.test(jobId)) {
      return sendError(res, 400, 'INVALID_JOB_ID', 'Malformed jobId.', correlationId, false);
    }

    const row = db
      .prepare(
        `SELECT a.*, j.job_status, j.correlation_id AS job_correlation_id, r.upstream_source_system, r.upstream_ticket_id
         FROM qr_generation_jobs j
         JOIN external_ticket_refs r ON r.external_ticket_ref_id = j.external_ticket_ref_id
         LEFT JOIN qr_asset_metadata a ON a.job_id = j.job_id
         WHERE j.job_id = ?`
      )
      .get(jobId) as
      | {
          qr_asset_id: string | null;
          job_status: string;
          job_correlation_id: string;
          upstream_source_system: string;
          upstream_ticket_id: string;
          qr_version: number | null;
          artifact_format: string | null;
          content_checksum: string | null;
          content_size_bytes: number | null;
          signing_key_id: string | null;
          asset_status: string | null;
          generated_at: string | null;
        }
      | undefined;

    if (!row || row.job_status !== 'SUCCEEDED' || row.asset_status !== 'ACTIVE' || !row.qr_asset_id) {
      return sendError(res, 404, 'ARTIFACT_NOT_READY', 'QR artifact is not available.', correlationId, false);
    }

    const expiresAtMs = Date.now() + 300_000;
    const grantToken = signGrant(jobId, runtimeSecret, expiresAtMs);

    return res.status(200).json({
      qrAssetId: row.qr_asset_id,
      jobId,
      upstreamSourceSystem: row.upstream_source_system,
      upstreamTicketId: row.upstream_ticket_id,
      qrVersion: row.qr_version,
      artifactStatus: 'ACTIVE',
      artifactFormat: row.artifact_format,
      contentChecksum: row.content_checksum,
      contentSizeBytes: row.content_size_bytes,
      signingKeyId: row.signing_key_id,
      retrievalAccess: {
        grantType: 'SHORT_LIVED_GRANT_OPEN_ADR',
        accessUrl: `/v1/artifacts/grants/${grantToken}`,
        expiresAt: new Date(expiresAtMs).toISOString()
      },
      generatedAt: row.generated_at,
      correlationId: row.job_correlation_id
    });
  });

  app.get('/v1/artifacts/grants/:token', (req, res) => {
    const verified = verifyGrant(req.params.token, runtimeSecret);
    if (!verified) {
      return res.status(403).json({ errorCode: 'INVALID_OR_EXPIRED_GRANT', message: 'Grant is invalid or expired.' });
    }

    const asset = db
      .prepare(`SELECT storage_artifact_key, asset_status FROM qr_asset_metadata WHERE job_id = ?`)
      .get(verified.jobId) as { storage_artifact_key: string; asset_status: string } | undefined;

    if (!asset || asset.asset_status !== 'ACTIVE') {
      return res.status(404).json({ errorCode: 'ARTIFACT_NOT_READY', message: 'QR artifact is not available.' });
    }

    const svg = artifactStore.get(asset.storage_artifact_key);
    if (!svg) {
      return res.status(404).json({ errorCode: 'ARTIFACT_NOT_READY', message: 'QR artifact is not available.' });
    }

    res.setHeader('Content-Type', 'image/svg+xml; charset=utf-8');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, max-age=300');
    return res.status(200).send(svg);
  });

  return app;
}
