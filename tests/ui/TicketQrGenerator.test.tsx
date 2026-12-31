// @vitest-environment jsdom
import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe } from 'jest-axe';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../../src/ui/App';

const ANALYTICS_MESSAGE = '[Analytics] User interacted with Ticket QR Code Generator Worker';

function mockJsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers }
  });
}

describe('Ticket QR Code Generator UI (v1)', () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  let consoleLogSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('renders a friendly empty state when GET /v1/qr-jobs returns no items', async () => {
    fetchMock.mockResolvedValueOnce(
      mockJsonResponse({
        items: [],
        pagination: { limit: 20, hasMore: false, nextCursor: null }
      })
    );

    render(<App />);

    expect(await screen.findByRole('heading', { name: /no qr jobs/i })).toBeInTheDocument();
    expect(screen.getByText(/submit a qr generation request/i)).toBeInTheDocument();
  });

  it('submits a QR generation request, shows loading feedback, polls until SUCCEEDED, renders SVG via <img>, and logs the UI-only analytics message', async () => {
    const user = userEvent.setup();

    let resolvePost!: (value: Response) => void;
    const postPromise = new Promise<Response>((resolve) => {
      resolvePost = resolve;
    });

    fetchMock
      // Initial list load
      .mockResolvedValueOnce(
        mockJsonResponse({
          items: [],
          pagination: { limit: 20, hasMore: false, nextCursor: null }
        })
      )
      // POST /v1/qr-jobs (deferred to assert loading feedback)
      .mockImplementationOnce(() => postPromise)
      // Poll 1: PENDING
      .mockResolvedValueOnce(
        mockJsonResponse({
          jobId: 'job_0194abc12345',
          upstreamSourceSystem: 'ticket-core',
          upstreamTicketId: 'tkt_ext_00192837',
          qrVersion: 1,
          artifactFormat: 'SVG',
          status: 'PENDING',
          attemptCount: 0,
          maxAttempts: 5,
          nextAttemptAt: '2026-12-30T05:30:00.000Z',
          artifactAvailable: false,
          artifactMetadataUrl: null,
          lastError: null,
          correlationId: 'corr_123',
          requestedAt: '2026-12-30T05:30:00.000Z',
          completedAt: null,
          updatedAt: '2026-12-30T05:30:00.000Z'
        })
      )
      // Poll 2: SUCCEEDED
      .mockResolvedValueOnce(
        mockJsonResponse({
          jobId: 'job_0194abc12345',
          upstreamSourceSystem: 'ticket-core',
          upstreamTicketId: 'tkt_ext_00192837',
          qrVersion: 1,
          artifactFormat: 'SVG',
          status: 'SUCCEEDED',
          attemptCount: 1,
          maxAttempts: 5,
          nextAttemptAt: null,
          artifactAvailable: true,
          artifactMetadataUrl: '/v1/qr-jobs/job_0194abc12345/artifact',
          lastError: null,
          correlationId: 'corr_123',
          requestedAt: '2026-12-30T05:30:00.000Z',
          completedAt: '2026-12-30T05:30:02.150Z',
          updatedAt: '2026-12-30T05:30:02.150Z'
        })
      )
      // Artifact metadata + short-lived grant
      .mockResolvedValueOnce(
        mockJsonResponse({
          qrAssetId: 'ast_0194def67890',
          jobId: 'job_0194abc12345',
          upstreamSourceSystem: 'ticket-core',
          upstreamTicketId: 'tkt_ext_00192837',
          qrVersion: 1,
          artifactStatus: 'ACTIVE',
          artifactFormat: 'SVG',
          contentChecksum: 'sha256:0123456789abcdef',
          contentSizeBytes: 2480,
          signingKeyId: null,
          retrievalAccess: {
            grantType: 'SHORT_LIVED_GRANT_OPEN_ADR',
            accessUrl: 'https://storage.example.invalid/grants/short-lived-token',
            expiresAt: '2026-12-30T05:35:05.000Z'
          },
          generatedAt: '2026-12-30T05:30:02.100Z',
          correlationId: 'corr_123'
        })
      );

    render(<App />);
    await screen.findByRole('heading', { name: /no qr jobs/i });

    const sourceInput = screen.getByLabelText(/upstream source system/i);
    const ticketInput = screen.getByLabelText(/upstream ticket id/i);
    const submitButton = screen.getByRole('button', { name: /generate qr/i });

    await user.type(sourceInput, 'ticket-core');
    await user.type(ticketInput, 'tkt_ext_00192837');
    await user.click(submitButton);

    // Loading feedback & duplicate-submit protection while POST is in flight
    expect(await screen.findByText(/generating qr code/i)).toBeInTheDocument();
    expect(submitButton).toHaveAttribute('aria-busy', 'true');
    await user.click(submitButton);

    const postCalls = fetchMock.mock.calls.filter(
      ([url, init]) => String(url).endsWith('/v1/qr-jobs') && init?.method === 'POST'
    );
    expect(postCalls).toHaveLength(1);
    const [, postInit] = postCalls[0];
    expect(postInit?.headers).toHaveProperty('Idempotency-Key');
    expect(String(postInit?.body)).not.toContain(ANALYTICS_MESSAGE);

    resolvePost(
      mockJsonResponse(
        {
          jobId: 'job_0194abc12345',
          upstreamSourceSystem: 'ticket-core',
          upstreamTicketId: 'tkt_ext_00192837',
          qrVersion: 1,
          artifactFormat: 'SVG',
          status: 'PENDING',
          attemptCount: 0,
          maxAttempts: 5,
          nextAttemptAt: '2026-12-30T05:30:00.000Z',
          correlationId: 'corr_123',
          requestedAt: '2026-12-30T05:30:00.000Z',
          statusUrl: '/v1/qr-jobs/job_0194abc12345'
        },
        202
      )
    );

    // Exact UI-only console analytics message logged once
    await waitFor(() => {
      expect(consoleLogSpy).toHaveBeenCalledWith(ANALYTICS_MESSAGE);
    });

    // Isolated <img> rendering with meaningful non-secret alt text
    const qrImg = await screen.findByRole('img', { name: /tkt_ext_00192837/i });
    expect(qrImg).toHaveAttribute('src', 'https://storage.example.invalid/grants/short-lived-token');
    expect(qrImg.getAttribute('alt')).not.toContain('short-lived-token');
  });

  it('blocks missing and malformed inputs, links clear field errors, moves focus to error summary, and preserves valid input', async () => {
    const user = userEvent.setup();

    fetchMock.mockResolvedValueOnce(
      mockJsonResponse({
        items: [],
        pagination: { limit: 20, hasMore: false, nextCursor: null }
      })
    );

    render(<App />);
    await screen.findByRole('heading', { name: /no qr jobs/i });

    const sourceInput = screen.getByLabelText(/upstream source system/i);
    const ticketInput = screen.getByLabelText(/upstream ticket id/i);
    const submitButton = screen.getByRole('button', { name: /generate qr/i });

    // Valid source, malformed ticket ID
    await user.type(sourceInput, 'ticket-core');
    await user.type(ticketInput, 'bad ticket!@#');
    await user.click(submitButton);

    // Submission must be blocked (only initial GET /v1/qr-jobs called)
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Error summary receives focus and links to invalid field
    const summary = await screen.findByRole('alert');
    expect(summary).toHaveFocus();
    expect(ticketInput).toHaveAttribute('aria-invalid', 'true');
    expect(ticketInput).toHaveAccessibleDescription(/letters, numbers|allowed characters/i);

    // Valid input is preserved
    expect(sourceInput).toHaveValue('ticket-core');
  });

  it('handles XSS payloads safely without executing scripts or injecting raw HTML', async () => {
    const user = userEvent.setup();
    const xssPayload = '<script>window.__xss=1</script><img src=x onerror=alert(1)>';

    fetchMock.mockResolvedValueOnce(
      mockJsonResponse({
        items: [
          {
            jobId: 'job_xss_1',
            upstreamSourceSystem: 'ticket-core',
            upstreamTicketId: xssPayload,
            qrVersion: 1,
            artifactFormat: 'SVG',
            status: 'FAILED_DLQ',
            attemptCount: 5,
            maxAttempts: 5,
            nextAttemptAt: null,
            artifactAvailable: false,
            correlationId: 'corr_xss',
            requestedAt: '2026-12-30T05:30:00.000Z',
            completedAt: '2026-12-30T05:35:00.000Z',
            updatedAt: '2026-12-30T05:35:00.000Z'
          }
        ],
        pagination: { limit: 20, hasMore: false, nextCursor: null }
      })
    );

    const { container } = render(<App />);

    // Rendered as inert text, never as DOM <script> or onerror attribute
    expect(await screen.findByText(xssPayload)).toBeInTheDocument();
    expect(container.querySelectorAll('script')).toHaveLength(0);
    expect(container.querySelector('[onerror]')).toBeNull();

    // Form also rejects XSS payload safely as text
    const ticketInput = screen.getByLabelText(/upstream ticket id/i);
    await user.type(ticketInput, xssPayload);
    await user.click(screen.getByRole('button', { name: /generate qr/i }));
    expect(container.querySelectorAll('script')).toHaveLength(0);
  });

  it('sanitizes markup before storing text input in component state', async () => {
    fetchMock.mockResolvedValueOnce(
      mockJsonResponse({ items: [], pagination: { limit: 20, hasMore: false, nextCursor: null } })
    );

    render(<App />);
    await screen.findByRole('heading', { name: /no qr jobs/i });

    const ticketInput = screen.getByLabelText(/upstream ticket id/i);
    fireEvent.change(ticketInput, {
      target: { value: '<script>window.__xss=1</script><img src=x onerror=alert(1)>' }
    });

    const sanitizedValue = (ticketInput as HTMLInputElement).value;
    expect(sanitizedValue).not.toContain('<script');
    expect(sanitizedValue).not.toContain('<img');
    expect(sanitizedValue).not.toContain('onerror=');
  });

  it('displays purged-asset notice and disables Print when SUCCEEDED job has artifactAvailable: false', async () => {
    const user = userEvent.setup();

    fetchMock
      .mockResolvedValueOnce(
        mockJsonResponse({
          items: [
            {
              jobId: 'job_purged_1',
              upstreamSourceSystem: 'ticket-core',
              upstreamTicketId: 'tkt_purged_01',
              qrVersion: 1,
              artifactFormat: 'SVG',
              status: 'SUCCEEDED',
              attemptCount: 1,
              maxAttempts: 5,
              nextAttemptAt: null,
              artifactAvailable: false,
              correlationId: 'corr_purged',
              requestedAt: '2026-12-30T05:30:00.000Z',
              completedAt: '2026-12-30T05:30:02.000Z',
              updatedAt: '2026-12-30T05:30:02.000Z'
            }
          ],
          pagination: { limit: 20, hasMore: false, nextCursor: null }
        })
      )
      .mockResolvedValueOnce(
        mockJsonResponse({
          jobId: 'job_purged_1',
          upstreamSourceSystem: 'ticket-core',
          upstreamTicketId: 'tkt_purged_01',
          qrVersion: 1,
          artifactFormat: 'SVG',
          status: 'SUCCEEDED',
          attemptCount: 1,
          maxAttempts: 5,
          nextAttemptAt: null,
          artifactAvailable: false,
          artifactMetadataUrl: null,
          lastError: null,
          correlationId: 'corr_purged',
          requestedAt: '2026-12-30T05:30:00.000Z',
          completedAt: '2026-12-30T05:30:02.000Z',
          updatedAt: '2026-12-30T05:30:02.000Z'
        })
      );

    render(<App />);
    const viewBtn = await screen.findByRole('button', { name: /view qr.*tkt_purged_01/i });
    await user.click(viewBtn);

    expect(await screen.findByText(/purged|no longer available/i)).toBeInTheDocument();
    const printBtn = screen.queryByRole('button', { name: /print/i });
    if (printBtn) {
      expect(printBtn).toBeDisabled();
    }
  });

  it('supports keyboard navigation, accessible labels, and passes axe accessibility checks', async () => {
    const user = userEvent.setup();

    fetchMock.mockResolvedValueOnce(
      mockJsonResponse({
        items: [
          {
            jobId: 'job_a11y_1',
            upstreamSourceSystem: 'ticket-core',
            upstreamTicketId: 'tkt_a11y_01',
            qrVersion: 1,
            artifactFormat: 'SVG',
            status: 'PENDING',
            attemptCount: 0,
            maxAttempts: 5,
            nextAttemptAt: '2026-12-30T05:30:00.000Z',
            artifactAvailable: false,
            correlationId: 'corr_a11y',
            requestedAt: '2026-12-30T05:30:00.000Z',
            completedAt: null,
            updatedAt: '2026-12-30T05:30:00.000Z'
          }
        ],
        pagination: { limit: 20, hasMore: false, nextCursor: null }
      })
    );

    const { container } = render(<App />);
    await screen.findByText('tkt_a11y_01');

    // Semantic landmarks and table headers
    expect(screen.getByRole('main')).toBeInTheDocument();
    const table = screen.getByRole('table');
    expect(within(table).getAllByRole('columnheader').length).toBeGreaterThan(0);

    // Keyboard tab order reaches inputs and submit button
    await user.tab();
    expect(document.activeElement).not.toBe(document.body);

    const results = await axe(container);
    expect(results).toHaveNoViolations();
  });

  it('automatically falls back to browser QR generation and localStorage without displaying network/load errors when fetch fails', async () => {
    const user = userEvent.setup();
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));

    render(<App />);

    // Should load friendly empty state (or empty jobs list from localStorage) without apiError
    expect(await screen.findByRole('heading', { name: /no qr jobs/i })).toBeInTheDocument();
    expect(screen.queryByText(/unable to load qr jobs/i)).toBeNull();
    expect(screen.queryByText(/unable to reach the server/i)).toBeNull();

    // Submit a request in browser-fallback mode
    const sourceInput = screen.getByLabelText(/upstream source system/i);
    const ticketInput = screen.getByLabelText(/upstream ticket id/i);
    const submitButton = screen.getByRole('button', { name: /generate qr/i });

    await user.type(sourceInput, 'fallback-sys');
    await user.type(ticketInput, 'fallback-tkt-123');

    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await user.click(submitButton);

    // Should generate QR in-browser and display result without server errors
    expect(await screen.findByRole('heading', { name: /qr job result/i })).toBeInTheDocument();
    expect(screen.getByRole('img', { name: /fallback-tkt-123/i })).toBeInTheDocument();
    expect(screen.queryByText(/unable to reach the server/i)).toBeNull();
  });
});
