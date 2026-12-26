import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.ADMIN_PASSWORD_HASH = 'test';
process.env.ADMIN_SESSION_SECRET = 'x'.repeat(64);
process.env.ADMIN_STORE = 'fs';
const { trafficPage } = await import('../src/views');
const { app } = await import('../src/app');
const { createSession } = await import('../src/auth');
const { config } = await import('../src/config');

test('statistics require an authenticated admin session', async () => {
  const r = await app.request('https://irk.name/admin/traffic');
  assert.equal(r.status, 302);
  assert.equal(r.headers.get('location'), '/admin/login');
});

test('statistics refuse access if second factor is disabled', async () => {
  const r = await app.request('https://irk.name/admin/traffic', { headers: { cookie: `irkadmin=${createSession()}` } });
  assert.equal(r.status, 403);
});

test('unblock requires authentication and rejects cross-origin requests', async () => {
  const url = 'https://irk.name/admin/traffic/unblock';
  const request = (origin: string) => app.request(url, { method: 'POST', headers: { origin }, body: new URLSearchParams({ ip: '192.0.2.1' }) });
  assert.equal((await request('https://irk.name')).status, 302);
  assert.equal((await request('https://example.org')).status, 403);
});

test('unblock requires second factor and forwards only a valid IP', async () => {
  const before = config.twoFactor.required;
  const originalFetch = globalThis.fetch;
  let received = '';
  config.twoFactor.required = true;
  globalThis.fetch = async (_url, init) => { received = String(init?.body ?? ''); return new Response(null, { status: 204 }); };
  try {
    const request = (ip: string) => app.request('https://irk.name/admin/traffic/unblock', { method: 'POST', headers: { origin: 'https://irk.name', cookie: `irkadmin=${createSession()}` }, body: new URLSearchParams({ ip }) });
    assert.equal((await request('not-an-ip')).status, 400);
    assert.equal(received, '');
    assert.equal((await request('192.0.2.1')).status, 303);
    assert.deepEqual(JSON.parse(received), { ip: '192.0.2.1' });
  } finally { config.twoFactor.required = before; globalThis.fetch = originalFetch; }
});

test('statistics render bounded scroll areas and escape labels', async () => {
  const html = String(await trafficPage({ days: 30, since: '2026-12-01', requests: 3, retention_days: 30,
    categories: { '<script>': 3 }, countries: {}, cities: {}, networks: {}, persons: {}, daily_unique_ips: [], detail_days: 7, detail_limit: 50000, event_page: 1, event_total: 1, bot_total: 0, bot_page: 1, bot_events: [], search_total: 0, search_page: 1, search_events: [], normal_countries: {}, normal_networks: {}, normal_daily: [], blocks: [], events: [{ at: '2026-12-26', ip: '192.0.2.1', url: '/?x=<script>', referer: '<script>', agent: 'test', category: 'прочие', country: 'RU', network: 'test' }] }));
  assert.match(html, /traffic-scroll/);
  assert.match(html, /max-height:17rem;overflow:auto/);
  assert.match(html, /&lt;script&gt;/);
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /разные IP/i);
  assert.match(html, /Источник перехода/);
  assert.match(html, /Боты и сканеры/);
  assert.match(html, /Список блокировок/);
  assert.match(html, /192\.0\.2\.1/);
  assert.doesNotMatch(html, /<script>/);
});
