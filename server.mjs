import express from 'express';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createServer as createViteServer } from 'vite';

const vite = await createViteServer({
  server: { middlewareMode: true },
  appType: 'custom'
});

const { createApp } = await vite.ssrLoadModule('/src/api/app.ts');
const app = createApp({ sqlitePath: process.env.SQLITE_PATH || ':memory:' });

app.use(vite.middlewares);
app.use(async (req, res, next) => {
  if (req.method !== 'GET' || req.path.startsWith('/v1/') || req.path.startsWith('/health/')) {
    next();
    return;
  }

  try {
    const template = await readFile(resolve(process.cwd(), 'index.html'), 'utf8');
    const html = await vite.transformIndexHtml(req.originalUrl, template);
    res.status(200).type('html').send(html);
  } catch (error) {
    vite.ssrFixStacktrace(error);
    next(error);
  }
});

const port = Number(process.env.PORT || 5173);
const server = app.listen(port, '127.0.0.1', () => {
  console.log(`Ticket QR Code Generator Worker running at http://127.0.0.1:${port}`);
});

let workerRunning = false;
const workerTimer = setInterval(async () => {
  if (workerRunning) return;
  workerRunning = true;
  try {
    await app.locals.runNextWorkerJob();
  } catch {
    // Worker failures are recorded by the worker; keep the local demo alive.
  } finally {
    workerRunning = false;
  }
}, 50);

async function shutdown() {
  clearInterval(workerTimer);
  server.close();
  await vite.close();
}

process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);


