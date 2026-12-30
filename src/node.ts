import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { createApp } from './app';
import { SECURITY_HEADERS } from './ui';

const nodeApp = new Hono();

nodeApp.get('/sample/events.json', (c) => {
  const raw = readFileSync(resolve(process.cwd(), 'data/events.json'), 'utf8');
  return c.body(raw, 200, {
    'Content-Type': 'application/json; charset=utf-8',
    ...SECURITY_HEADERS,
  });
});

nodeApp.get('/sample/night-logs.md', (c) => {
  const raw = readFileSync(resolve(process.cwd(), 'data/night-logs.md'), 'utf8');
  return c.body(raw, 200, {
    'Content-Type': 'text/markdown; charset=utf-8',
    ...SECURITY_HEADERS,
  });
});

nodeApp.route('/', createApp());

const port = Number(process.env.PORT ?? 8787);

const server = serve({
  fetch: nodeApp.fetch,
  port,
});

console.log(
  JSON.stringify({
    timestamp: new Date().toISOString(),
    level: 'info',
    stage: 'node_server_started',
    port,
  }),
);

process.on('SIGINT', () => {
  server.close();
  process.exit(0);
});

process.on('SIGTERM', () => {
  server.close((err) => {
    if (err) {
      console.error(err);
      process.exit(1);
    }
    process.exit(0);
  });
});
