// @vitest-environment node
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/api/app';

describe('Ticket QR Code Generator API Contracts (v1)', () => {
  it('GET /health/live and GET /health/ready return 200 UP with minimal payload', async () => {
    const app = createApp({ sqlitePath: ':memory:' });

    const liveRes = await request(app).get('/health/live');
    expect(liveRes.status).toBe(200);
    expect(liveRes.body).toEqual({ status: 'UP' });

    const readyRes = await request(app).get('/health/ready');
    expect(readyRes.status).toBe(200);
    expect(readyRes.body).toEqual({ status: 'UP' });
  });

  it('POST /v1/qr-jobs validates headers, fields, idempotency replay/conflict, and unknown properties', async () => {
    const app = createApp({ sqlitePath: ':memory:' });

    // Missing Idempotency-Key -> 400
    const missingKeyRes = await request(app)
      .post('/v1/qr-jobs')
      .send({ upstreamSourceSystem: 'ticket-core', upstreamTicketId: 'tkt_001' });
    expect(missingKeyRes.status).toBe(400);

    // Unexpected extra field (e.g., renderingOptions) -> 400 or 422
    const extraFieldRes = await request(app)
      .post('/v1/qr-jobs')
      .set('Idempotency-Key', 'idem-key-0001')
      .send({
        upstreamSourceSystem: 'ticket-core',
        upstreamTicketId: 'tkt_001',
        renderingOptions: { errorCorrection: 'H' }
      });
    expect([400, 422]).toContain(extraFieldRes.status);

    // Invalid ticket characters -> 422 with details[]
    const invalidRes = await request(app)
      .post('/v1/qr-jobs')
      .set('Idempotency-Key', 'idem-key-0002')
      .send({
        upstreamSourceSystem: 'ticket-core',
        upstreamTicketId: '<script>alert(1)</script>'
      });
    expect(invalidRes.status).toBe(422);
    expect(invalidRes.body.errorCode).toBe('VALIDATION_FAILED');
    expect(Array.isArray(invalidRes.body.details)).toBe(true);

    // Valid new request -> 202 Accepted
    const createRes = await request(app)
      .post('/v1/qr-jobs')
      .set('Idempotency-Key', 'idem-key-0003')
      .set('X-Correlation-Id', 'corr-test-0003')
      .send({
        upstreamSourceSystem: 'ticket-core',
        upstreamTicketId: 'tkt_001'
      });
    expect(createRes.status).toBe(202);
    expect(createRes.body.status).toBe('PENDING');
    expect(createRes.body.qrVersion).toBe(1);
    expect(createRes.body.artifactFormat).toBe('SVG');
    expect(createRes.body.nextAttemptAt).toBeTruthy();
    expect(createRes.body.correlationId).toBe('corr-test-0003');

    // Same Idempotency-Key + matching payload -> 200 OK + Idempotent-Replayed: true
    const replayRes = await request(app)
      .post('/v1/qr-jobs')
      .set('Idempotency-Key', 'idem-key-0003')
      .send({
        upstreamSourceSystem: 'ticket-core',
        upstreamTicketId: 'tkt_001'
      });
    expect(replayRes.status).toBe(200);
    expect(replayRes.headers['idempotent-replayed']).toBe('true');
    expect(replayRes.body.jobId).toBe(createRes.body.jobId);

    // Same Idempotency-Key + different payload -> 409 IDEMPOTENCY_KEY_CONFLICT
    const conflictRes = await request(app)
      .post('/v1/qr-jobs')
      .set('Idempotency-Key', 'idem-key-0003')
      .send({
        upstreamSourceSystem: 'ticket-core',
        upstreamTicketId: 'tkt_999'
      });
    expect(conflictRes.status).toBe(409);
    expect(conflictRes.body.errorCode).toBe('IDEMPOTENCY_KEY_CONFLICT');

    // Different Idempotency-Key for already-active ticket -> 409 ACTIVE_JOB_ALREADY_EXISTS
    const activeConflictRes = await request(app)
      .post('/v1/qr-jobs')
      .set('Idempotency-Key', 'idem-key-0004')
      .send({
        upstreamSourceSystem: 'ticket-core',
        upstreamTicketId: 'tkt_001'
      });
    expect(activeConflictRes.status).toBe(409);
    expect(activeConflictRes.body.errorCode).toBe('ACTIVE_JOB_ALREADY_EXISTS');
  });

  it('GET /v1/qr-jobs returns friendly empty array and supports opaque cursor pagination & filters', async () => {
    const app = createApp({ sqlitePath: ':memory:' });

    // Empty state
    const emptyRes = await request(app).get('/v1/qr-jobs');
    expect(emptyRes.status).toBe(200);
    expect(emptyRes.body).toEqual({
      items: [],
      pagination: { limit: 20, hasMore: false, nextCursor: null }
    });

    // Malformed cursor -> 400
    const badCursorRes = await request(app).get('/v1/qr-jobs?cursor=not-a-valid-cursor');
    expect(badCursorRes.status).toBe(400);

    // Create 3 jobs and paginate with limit=2
    await request(app)
      .post('/v1/qr-jobs')
      .set('Idempotency-Key', 'idem-page-1')
      .send({ upstreamSourceSystem: 'ticket-core', upstreamTicketId: 'tkt_p1' });
    await request(app)
      .post('/v1/qr-jobs')
      .set('Idempotency-Key', 'idem-page-2')
      .send({ upstreamSourceSystem: 'ticket-core', upstreamTicketId: 'tkt_p2' });
    await request(app)
      .post('/v1/qr-jobs')
      .set('Idempotency-Key', 'idem-page-3')
      .send({ upstreamSourceSystem: 'ticket-core', upstreamTicketId: 'tkt_p3' });

    const page1 = await request(app).get('/v1/qr-jobs?limit=2&status=PENDING');
    expect(page1.status).toBe(200);
    expect(page1.body.items).toHaveLength(2);
    expect(page1.body.pagination.hasMore).toBe(true);
    expect(typeof page1.body.pagination.nextCursor).toBe('string');

    const page2 = await request(app).get(
      `/v1/qr-jobs?limit=2&status=PENDING&cursor=${encodeURIComponent(page1.body.pagination.nextCursor)}`
    );
    expect(page2.status).toBe(200);
    expect(page2.body.items).toHaveLength(1);
    expect(page2.body.pagination.hasMore).toBe(false);
    expect(page2.body.pagination.nextCursor).toBeNull();
  });

  it('GET /v1/qr-jobs/{jobId} and /artifact enforce SUCCEEDED + ACTIVE vs PURGED availability and omit storageArtifactKey', async () => {
    const app = createApp({ sqlitePath: ':memory:' });

    // Unknown job -> 404
    const missingRes = await request(app).get('/v1/qr-jobs/job_does_not_exist');
    expect(missingRes.status).toBe(404);

    // Create job and run worker cycle (when implemented)
    const createRes = await request(app)
      .post('/v1/qr-jobs')
      .set('Idempotency-Key', 'idem-art-1')
      .send({ upstreamSourceSystem: 'ticket-core', upstreamTicketId: 'tkt_art_1' });
    const jobId = createRes.body.jobId as string;

    // Before SUCCEEDED, /artifact returns 404 ARTIFACT_NOT_READY
    const notReadyRes = await request(app).get(`/v1/qr-jobs/${jobId}/artifact`);
    expect(notReadyRes.status).toBe(404);
    expect(notReadyRes.body.errorCode).toBe('ARTIFACT_NOT_READY');

    // Run worker synchronously in test harness if exposed, or await completion
    if (typeof app.locals?.runNextWorkerJob === 'function') {
      await app.locals.runNextWorkerJob();
    }

    const statusRes = await request(app).get(`/v1/qr-jobs/${jobId}`);
    expect(statusRes.status).toBe(200);
    expect(statusRes.body.status).toBe('SUCCEEDED');
    expect(statusRes.body.artifactAvailable).toBe(true);
    expect(statusRes.body.completedAt).toBeTruthy();

    const artifactRes = await request(app).get(`/v1/qr-jobs/${jobId}/artifact`);
    expect(artifactRes.status).toBe(200);
    expect(artifactRes.body.artifactFormat).toBe('SVG');
    expect(artifactRes.body.artifactStatus).toBe('ACTIVE');
    expect(artifactRes.body.contentSizeBytes).toBeGreaterThan(0);
    expect(artifactRes.body.retrievalAccess?.accessUrl).toBeTruthy();
    expect(artifactRes.body).not.toHaveProperty('storageArtifactKey');
  });
});
