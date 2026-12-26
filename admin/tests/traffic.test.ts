import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.ADMIN_PASSWORD_HASH = 'test';
process.env.ADMIN_SESSION_SECRET = 'x'.repeat(64);
process.env.ADMIN_STORE = 'fs';
const { trafficPage } = await import('../src/views');
const { app } = await import('../src/app');

test('statistics require an authenticated admin session', async () => {
  const r = await app.request('https://irk.name/admin/traffic');
  assert.equal(r.status, 302);
  assert.equal(r.headers.get('location'), '/admin/login');
});

test('statistics render bounded scroll areas and escape labels', async () => {
  const html = String(await trafficPage({ days: 30, since: '2026-12-01', requests: 3, retention_days: 30,
    categories: { '<script>': 3 }, countries: {}, cities: {}, networks: {}, persons: {}, daily_unique_ips: [] }));
  assert.match(html, /traffic-scroll/);
  assert.match(html, /max-height:17rem;overflow:auto/);
  assert.match(html, /&lt;script&gt;/);
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /разные IP/i);
});
