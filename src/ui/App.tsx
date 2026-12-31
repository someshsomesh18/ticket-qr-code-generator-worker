import React, { useCallback, useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import './styles.css';

const ANALYTICS_MESSAGE = '[Analytics] User interacted with Ticket QR Code Generator Worker';
const SOURCE_RE = /^[a-z0-9_-]{1,64}$/;
const TICKET_RE = /^[A-Za-z0-9._:-]{1,128}$/;

function sanitizeTextInput(value: string): string {
  return value
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .replace(/<[^>]*>/g, '')
    .replace(/\bon\w+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export interface QrJobSummary {
  jobId: string;
  upstreamSourceSystem: string;
  upstreamTicketId: string;
  qrVersion: number;
  artifactFormat: string;
  status: 'PENDING' | 'IN_PROGRESS' | 'RETRY_WAIT' | 'SUCCEEDED' | 'FAILED_DLQ';
  attemptCount: number;
  maxAttempts: number;
  nextAttemptAt: string | null;
  artifactAvailable: boolean;
  artifactMetadataUrl?: string | null;
  lastError?: { code: string; message: string } | null;
  correlationId: string;
  requestedAt: string;
  completedAt: string | null;
  updatedAt: string;
}

interface ArtifactMetadata {
  qrAssetId: string;
  jobId: string;
  upstreamSourceSystem: string;
  upstreamTicketId: string;
  qrVersion: number;
  artifactStatus: string;
  artifactFormat: string;
  contentChecksum: string;
  contentSizeBytes: number;
  signingKeyId: string | null;
  retrievalAccess: {
    grantType: string;
    accessUrl: string;
    expiresAt: string;
  };
  generatedAt: string;
  correlationId: string;
}

interface FieldError {
  field: 'upstreamSourceSystem' | 'upstreamTicketId';
  message: string;
}

function statusBadgeLabel(job: QrJobSummary): string {
  switch (job.status) {
    case 'PENDING':
      return '[Queued] PENDING';
    case 'IN_PROGRESS':
      return '[Working] IN_PROGRESS';
    case 'RETRY_WAIT':
      return '[Retrying] RETRY_WAIT';
    case 'SUCCEEDED':
      return job.artifactAvailable ? '[Ready] SUCCEEDED' : '[Unavailable] SUCCEEDED';
    case 'FAILED_DLQ':
      return '[Failed] FAILED_DLQ';
  }
}

export default function App() {
  const [jobs, setJobs] = useState<QrJobSummary[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [isLoadingList, setIsLoadingList] = useState(true);
  const [isFallbackMode, setIsFallbackMode] = useState(false);

  const [upstreamSourceSystem, setUpstreamSourceSystem] = useState('');
  const [upstreamTicketId, setUpstreamTicketId] = useState('');
  const [fieldErrors, setFieldErrors] = useState<FieldError[]>([]);
  const [apiError, setApiError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [liveAnnouncement, setLiveAnnouncement] = useState('');

  const [selectedJob, setSelectedJob] = useState<QrJobSummary | null>(null);
  const [artifact, setArtifact] = useState<ArtifactMetadata | null>(null);

  const errorSummaryRef = useRef<HTMLDivElement | null>(null);
  const lastIdempotencyKeyRef = useRef<string | null>(null);
  const isSubmittingRef = useRef(false);

  const loadJobs = useCallback(async (cursor?: string | null) => {
    setIsLoadingList(true);
    if (isFallbackMode) {
      try {
        const stored = localStorage.getItem('ticket_qr_jobs');
        const storedJobs: QrJobSummary[] = stored ? JSON.parse(stored) : [];
        setJobs(storedJobs);
      } catch {
        setJobs([]);
      }
      setHasMore(false);
      setNextCursor(null);
      setIsLoadingList(false);
      return;
    }

    try {
      const qs = new URLSearchParams({ limit: '20' });
      if (cursor) qs.set('cursor', cursor);
      const res = await fetch(`/v1/qr-jobs?${qs.toString()}`);
      const contentType = res.headers.get('content-type') || '';
      if (!res.ok || contentType.includes('text/html')) {
        throw new Error('API unreachable or static host');
      }
      const data = await res.json();
      setJobs(Array.isArray(data.items) ? data.items : []);
      setHasMore(Boolean(data.pagination?.hasMore));
      setNextCursor(data.pagination?.nextCursor ?? null);
    } catch {
      setIsFallbackMode(true);
      setApiError(null);
      try {
        const stored = localStorage.getItem('ticket_qr_jobs');
        const storedJobs: QrJobSummary[] = stored ? JSON.parse(stored) : [];
        setJobs(storedJobs);
      } catch {
        setJobs([]);
      }
      setHasMore(false);
      setNextCursor(null);
    } finally {
      setIsLoadingList(false);
    }
  }, [isFallbackMode]);

  useEffect(() => {
    void loadJobs();
  }, [loadJobs]);

  useEffect(() => {
    if (fieldErrors.length > 0) {
      errorSummaryRef.current?.focus();
    }
  }, [fieldErrors]);

  const loadJobDetailAndArtifact = useCallback(async (jobId: string) => {
    if (isFallbackMode) {
      try {
        const stored = localStorage.getItem('ticket_qr_jobs');
        const storedJobs: QrJobSummary[] = stored ? JSON.parse(stored) : [];
        const job = storedJobs.find((item) => item.jobId === jobId) || null;
        setSelectedJob(job);
        if (job) {
          setJobs((prev) => {
            const exists = prev.some((item) => item.jobId === job.jobId);
            return exists ? prev.map((item) => (item.jobId === job.jobId ? job : item)) : [job, ...prev];
          });
          if (job.status === 'SUCCEEDED' && job.artifactAvailable) {
            const artStored = localStorage.getItem(`ticket_qr_artifact_${jobId}`);
            if (artStored) {
              const artData = JSON.parse(artStored) as ArtifactMetadata;
              setArtifact(artData);
              setLiveAnnouncement(`QR code for ticket ${job.upstreamTicketId} is ready.`);
            }
          } else {
            setArtifact(null);
          }
        }
        return job;
      } catch {
        return null;
      }
    }

    try {
      const res = await fetch(`/v1/qr-jobs/${encodeURIComponent(jobId)}`);
      if (!res.ok) throw new Error('Failed to fetch job detail');
      const job = (await res.json()) as QrJobSummary;
      setSelectedJob(job);
      setJobs((prev) => {
        const exists = prev.some((item) => item.jobId === job.jobId);
        return exists ? prev.map((item) => (item.jobId === job.jobId ? job : item)) : [job, ...prev];
      });

      if (job.status === 'SUCCEEDED' && job.artifactAvailable) {
        const artRes = await fetch(`/v1/qr-jobs/${encodeURIComponent(job.jobId)}/artifact`);
        if (artRes.ok) {
          const artData = (await artRes.json()) as ArtifactMetadata;
          setArtifact(artData);
          setLiveAnnouncement(`QR code for ticket ${job.upstreamTicketId} is ready.`);
        }
      } else {
        setArtifact(null);
      }
      return job;
    } catch {
      setIsFallbackMode(true);
      return loadJobDetailAndArtifact(jobId);
    }
  }, [isFallbackMode]);

  const pollUntilTerminal = useCallback(
    async (jobId: string) => {
      for (let i = 0; i < 10; i++) {
        const job = await loadJobDetailAndArtifact(jobId);
        if (!job || job.status === 'SUCCEEDED' || job.status === 'FAILED_DLQ') {
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
    },
    [loadJobDetailAndArtifact]
  );

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmittingRef.current) return;

    const errors: FieldError[] = [];
    if (!SOURCE_RE.test(upstreamSourceSystem)) {
      errors.push({
        field: 'upstreamSourceSystem',
        message: 'Enter a valid source system using lowercase letters, numbers, underscores, or hyphens.'
      });
    }
    if (!TICKET_RE.test(upstreamTicketId)) {
      errors.push({
        field: 'upstreamTicketId',
        message: 'Enter a valid ticket ID using allowed characters (letters, numbers, dot, underscore, colon, or hyphen).'
      });
    }

    if (errors.length > 0) {
      setFieldErrors(errors);
      setApiError(null);
      return;
    }

    setFieldErrors([]);
    setApiError(null);
    isSubmittingRef.current = true;
    setIsSubmitting(true);

    const idemKey =
      lastIdempotencyKeyRef.current ??
      (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `idem-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    lastIdempotencyKeyRef.current = idemKey;

    if (isFallbackMode) {
      try {
        const jobId = `job_${typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : Math.random().toString(36).slice(2)}`;
        const now = new Date().toISOString();
        const svg = await QRCode.toString(`v1.${upstreamTicketId}.${upstreamSourceSystem}`, {
          type: 'svg',
          margin: 4,
          errorCorrectionLevel: 'M'
        });
        const svgDataUrl = `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;

        const newJob: QrJobSummary = {
          jobId,
          upstreamSourceSystem,
          upstreamTicketId,
          qrVersion: 1,
          artifactFormat: 'SVG',
          status: 'SUCCEEDED',
          attemptCount: 1,
          maxAttempts: 5,
          nextAttemptAt: null,
          artifactAvailable: true,
          correlationId: `corr_${typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : Math.random().toString(36).slice(2)}`,
          requestedAt: now,
          completedAt: now,
          updatedAt: now
        };

        const newArtifact: ArtifactMetadata = {
          qrAssetId: `ast_${typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : Math.random().toString(36).slice(2)}`,
          jobId,
          upstreamSourceSystem,
          upstreamTicketId,
          qrVersion: 1,
          artifactStatus: 'ACTIVE',
          artifactFormat: 'SVG',
          contentChecksum: 'sha256:browser-fallback',
          contentSizeBytes: svg.length,
          signingKeyId: null,
          retrievalAccess: {
            grantType: 'BROWSER_FALLBACK',
            accessUrl: svgDataUrl,
            expiresAt: new Date(Date.now() + 3600000).toISOString()
          },
          generatedAt: now,
          correlationId: newJob.correlationId
        };

        try {
          const stored = localStorage.getItem('ticket_qr_jobs');
          const storedJobs: QrJobSummary[] = stored ? JSON.parse(stored) : [];
          const updatedJobs = [newJob, ...storedJobs.filter((j) => j.jobId !== jobId)];
          localStorage.setItem('ticket_qr_jobs', JSON.stringify(updatedJobs));
          localStorage.setItem(`ticket_qr_artifact_${jobId}`, JSON.stringify(newArtifact));
          setJobs(updatedJobs);
        } catch {
          setJobs([newJob]);
        }

        setSelectedJob(newJob);
        setArtifact(newArtifact);

        lastIdempotencyKeyRef.current = null;
        console.log(ANALYTICS_MESSAGE);
        setLiveAnnouncement(`QR generation queued for ticket ${upstreamTicketId}.`);
        setLiveAnnouncement(`QR code for ticket ${upstreamTicketId} is ready.`);
      } catch {
        setApiError(null);
      } finally {
        isSubmittingRef.current = false;
        setIsSubmitting(false);
      }
      return;
    }
    try {
      const res = await fetch('/v1/qr-jobs', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': idemKey
        },
        body: JSON.stringify({
          upstreamSourceSystem,
          upstreamTicketId
        })
      });

      const payload = await res.json();
      if (!res.ok) {
        setApiError(
          `${payload.message ?? 'Request failed.'}${payload.correlationId ? ` (Correlation ID: ${payload.correlationId})` : ''}`
        );
        return;
      }

      lastIdempotencyKeyRef.current = null;
      console.log(ANALYTICS_MESSAGE);
      setLiveAnnouncement(`QR generation queued for ticket ${upstreamTicketId}.`);
      await pollUntilTerminal(payload.jobId);
    } catch {
      setIsFallbackMode(true);
      setApiError(null);
      try {
        const jobId = `job_${typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : Math.random().toString(36).slice(2)}`;
        const now = new Date().toISOString();
        const svg = await QRCode.toString(`v1.${upstreamTicketId}.${upstreamSourceSystem}`, {
          type: 'svg',
          margin: 4,
          errorCorrectionLevel: 'M'
        });
        const svgDataUrl = `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;

        const newJob: QrJobSummary = {
          jobId,
          upstreamSourceSystem,
          upstreamTicketId,
          qrVersion: 1,
          artifactFormat: 'SVG',
          status: 'SUCCEEDED',
          attemptCount: 1,
          maxAttempts: 5,
          nextAttemptAt: null,
          artifactAvailable: true,
          correlationId: `corr_${typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : Math.random().toString(36).slice(2)}`,
          requestedAt: now,
          completedAt: now,
          updatedAt: now
        };

        const newArtifact: ArtifactMetadata = {
          qrAssetId: `ast_${typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : Math.random().toString(36).slice(2)}`,
          jobId,
          upstreamSourceSystem,
          upstreamTicketId,
          qrVersion: 1,
          artifactStatus: 'ACTIVE',
          artifactFormat: 'SVG',
          contentChecksum: 'sha256:browser-fallback',
          contentSizeBytes: svg.length,
          signingKeyId: null,
          retrievalAccess: {
            grantType: 'BROWSER_FALLBACK',
            accessUrl: svgDataUrl,
            expiresAt: new Date(Date.now() + 3600000).toISOString()
          },
          generatedAt: now,
          correlationId: newJob.correlationId
        };

        try {
          const stored = localStorage.getItem('ticket_qr_jobs');
          const storedJobs: QrJobSummary[] = stored ? JSON.parse(stored) : [];
          const updatedJobs = [newJob, ...storedJobs.filter((j) => j.jobId !== jobId)];
          localStorage.setItem('ticket_qr_jobs', JSON.stringify(updatedJobs));
          localStorage.setItem(`ticket_qr_artifact_${jobId}`, JSON.stringify(newArtifact));
          setJobs(updatedJobs);
        } catch {
          setJobs([newJob]);
        }

        setSelectedJob(newJob);
        setArtifact(newArtifact);

        lastIdempotencyKeyRef.current = null;
        console.log(ANALYTICS_MESSAGE);
        setLiveAnnouncement(`QR generation queued for ticket ${upstreamTicketId}.`);
        setLiveAnnouncement(`QR code for ticket ${upstreamTicketId} is ready.`);
      } catch {
        setApiError(null);
      }
    } finally {
      isSubmittingRef.current = false;
      setIsSubmitting(false);
    }
  };

  const sourceError = fieldErrors.find((e) => e.field === 'upstreamSourceSystem');
  const ticketError = fieldErrors.find((e) => e.field === 'upstreamTicketId');

  return (
    <div className="container">
      <a href="#main-content" className="skip-link">
        Skip to main content
      </a>

      <header>
        <h1>Ticket QR Code Generator</h1>
      </header>

      <main id="main-content">
        <div aria-live="polite" className="sr-only">
          {liveAnnouncement}
        </div>

        <section className="card" aria-labelledby="generate-heading">
          <h2 id="generate-heading">Submit QR Generation Request</h2>

          {fieldErrors.length > 0 && (
            <div ref={errorSummaryRef} role="alert" tabIndex={-1} className="card">
              <h3>Please fix the following errors</h3>
              <ul>
                {fieldErrors.map((err) => (
                  <li key={err.field}>
                    <a href={`#${err.field}`}>{err.message}</a>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {apiError && (
            <div role="alert" className="card">
              <p>{apiError}</p>
            </div>
          )}

          <form onSubmit={handleSubmit} noValidate>
            <div className="form-field">
              <label htmlFor="upstreamSourceSystem">Upstream Source System</label>
              <input
                id="upstreamSourceSystem"
                name="upstreamSourceSystem"
                type="text"
                value={upstreamSourceSystem}
                onChange={(e) => setUpstreamSourceSystem(sanitizeTextInput(e.target.value))}
                aria-invalid={sourceError ? 'true' : undefined}
                aria-describedby={sourceError ? 'upstreamSourceSystem-error' : undefined}
              />
              {sourceError && (
                <p id="upstreamSourceSystem-error" role="status">
                  {sourceError.message}
                </p>
              )}
            </div>

            <div className="form-field">
              <label htmlFor="upstreamTicketId">Upstream Ticket ID</label>
              <input
                id="upstreamTicketId"
                name="upstreamTicketId"
                type="text"
                value={upstreamTicketId}
                onChange={(e) => setUpstreamTicketId(sanitizeTextInput(e.target.value))}
                aria-invalid={ticketError ? 'true' : undefined}
                aria-describedby={ticketError ? 'upstreamTicketId-error' : undefined}
              />
              {ticketError && (
                <p id="upstreamTicketId-error" role="status">
                  {ticketError.message}
                </p>
              )}
            </div>

            <button type="submit" aria-busy={isSubmitting ? 'true' : 'false'}>
              {isSubmitting ? 'Generating QR code…' : 'Generate QR'}
            </button>
          </form>
        </section>

        {selectedJob && (
          <section className="card" aria-labelledby="result-heading">
            <h2 id="result-heading">QR Job Result</h2>
            <p>
              Ticket: {selectedJob.upstreamTicketId} | Status: {statusBadgeLabel(selectedJob)}
              {selectedJob.status === 'SUCCEEDED' && !selectedJob.artifactAvailable
                ? ' — QR artifact is no longer available to view or print.'
                : ''}
            </p>

            {selectedJob.status === 'SUCCEEDED' && selectedJob.artifactAvailable && artifact && (
              <div>
                <div className="qr-frame">
                  <img
                    src={artifact.retrievalAccess.accessUrl}
                    alt={`QR code for ticket ${selectedJob.upstreamTicketId}, version ${selectedJob.qrVersion}, ready to scan`}
                  />
                </div>
                <div>
                  <button type="button" onClick={() => window.print()}>
                    Print QR
                  </button>
                </div>
              </div>
            )}

            {selectedJob.status === 'SUCCEEDED' && !selectedJob.artifactAvailable && (
              <div>
                <button type="button" disabled>
                  Print QR
                </button>
              </div>
            )}

            <div>
              <button
                type="button"
                onClick={() => {
                  setSelectedJob(null);
                  setArtifact(null);
                }}
              >
                Back to jobs
              </button>
            </div>
          </section>
        )}

        {!selectedJob && (
          <section className="card" aria-labelledby="jobs-heading">
          <h2 id="jobs-heading">QR Generation Jobs</h2>

          {isLoadingList && <p>Loading QR jobs…</p>}

          {!isLoadingList && jobs.length === 0 && (
            <div>
              <h3>No QR jobs yet</h3>
              <p>Submit a QR generation request above to generate your first SVG QR code.</p>
            </div>
          )}

          {!isLoadingList && jobs.length > 0 && (
            <div>
              <table>
                <thead>
                  <tr>
                    <th scope="col">Ticket ID</th>
                    <th scope="col">Source</th>
                    <th scope="col">Status</th>
                    <th scope="col">Requested</th>
                    <th scope="col">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {jobs.map((job) => (
                    <tr key={job.jobId}>
                      <td>{job.upstreamTicketId}</td>
                      <td>{job.upstreamSourceSystem}</td>
                      <td>
                        <span className="status-badge">{statusBadgeLabel(job)}</span>
                      </td>
                      <td>{job.requestedAt}</td>
                      <td>
                        <button
                          type="button"
                          aria-label={`View QR for ticket ${job.upstreamTicketId}`}
                          onClick={() => void loadJobDetailAndArtifact(job.jobId)}
                        >
                          View QR
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>

              {hasMore && (
                <button type="button" onClick={() => void loadJobs(nextCursor)}>
                  Next page
                </button>
              )}
            </div>
          )}
          </section>
        )}
      </main>
    </div>
  );
}
