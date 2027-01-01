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

test('selected aggregate period is passed through to the collector', async () => {
  const before = config.twoFactor.required, originalFetch = globalThis.fetch;
  config.twoFactor.required = true;
  let requested = '';
  globalThis.fetch = async (input) => {
    requested = String(input);
    return Response.json({ period: '12m', first_day: '2026-01-01', since: '2025-12-01', days: 365, requests: 2, retention_days: 30, categories: {}, countries: {}, cities: {}, networks: {}, persons: {}, daily_unique_ips: [], detail_days: 7, detail_limit: 50000, event_page: 1, event_total: 0, bot_total: 0, bot_page: 1, bot_events: [], search_total: 0, search_page: 1, search_events: [], normal_countries: {}, normal_networks: {}, normal_daily: [], blocks: [], events: [] });
  };
  try {
    const response = await app.request('https://irk.name/admin/traffic?period=12m&bot_page=2', { headers: { cookie: `irkadmin=${createSession()}` } });
    assert.equal(response.status, 200);
    assert.equal(new URL(requested).searchParams.get('period'), '12m');
    assert.equal(new URL(requested).searchParams.get('bot_page'), '2');
  } finally { config.twoFactor.required = before; globalThis.fetch = originalFetch; }
});

test('statistics render bounded scroll areas and escape labels', async () => {
  const html = String(await trafficPage({ days: 30, period: '3m', first_day: '2026-12-01', since: '2026-12-01', requests: 3, retention_days: 30,
    categories: { '<script>': 3 }, countries: {}, cities: {}, networks: {}, persons: {}, daily_unique_ips: [], detail_days: 7, detail_limit: 50000, event_page: 1, event_total: 1, bot_total: 0, bot_page: 1, bot_events: [], search_total: 1, search_page: 1, search_events: [{ at: '2026-12-26', ip: '192.0.2.2', url: '/persona/name/', referer: 'https://secret.example/', agent: 'Googlebot', category: 'Google: подтверждён', country: 'RU', network: 'test' }], normal_countries: {}, normal_networks: {}, normal_daily: [], blocks: [], events: [{ at: '2026-12-26', ip: '192.0.2.1', url: '/?x=<script>', referer: '<script>', agent: 'test', category: 'прочие', country: 'RU', network: 'test' }] }));
  assert.match(html, /traffic-scroll/);
  assert.match(html, /max-height:17rem;overflow:auto/);
  assert.match(html, /&lt;script&gt;/);
  assert.doesNotMatch(html, /<script>/);
  assert.doesNotMatch(html, /Разные IP по дням/i);
  assert.match(html, /3 месяца/);
  const section = html.split('<h2>Подтверждённые поисковые роботы</h2>')[1].split('</section>')[0];
  assert.doesNotMatch(section, /Источник перехода/);
  assert.match(section, /<th>Робот<\/th>/);
  assert.match(section, /<td>Google<\/td>/);
  assert.doesNotMatch(section, /secret\.example|Google: подтверждён/);
  assert.match(html, /value="3m" selected/);
  assert.match(html, /Источник перехода/);
  assert.match(html, /Боты и сканеры/);
  assert.match(html, /Список блокировок/);
  assert.match(html, /192\.0\.2\.1/);
  assert.doesNotMatch(html, /<script>/);
});

test('person addresses are split by exact current catalog membership', async () => {
  const data = { days: 30, period: '30d', first_day: null, since: '2026-01-01', requests: 4, retention_days: 30,
    categories: {}, countries: {}, cities: {}, networks: {}, persons: { 'known-person': 3, 'missing-person': 1 }, daily_unique_ips: [], detail_days: 7, detail_limit: 10, event_page: 1, event_total: 0, bot_total: 0, bot_page: 1, bot_events: [], search_total: 0, search_page: 1, search_events: [], normal_countries: {}, normal_networks: {}, normal_daily: [], blocks: [], events: [] };
  const html = String(await trafficPage(data, new Set(['known-person'])));
  const known = html.split('<h2>Есть в базе</h2>')[1].split('</section>')[0];
  const missing = html.split('<h2>Нет в базе</h2>')[1].split('</section>')[0];
  assert.match(known, /known-person/);
  assert.match(html, /aria-label="Есть в базе"/);
  assert.match(html, /aria-label="Нет в базе"/);
  assert.doesNotMatch(known, /missing-person/);
  assert.match(missing, /missing-person/);
  assert.doesNotMatch(missing, /known-person/);
  assert.match(missing, /\/admin\/traffic\/research\?slug=missing-person/);
  const unavailable = String(await trafficPage(data, null));
  assert.match(unavailable, /разделение временно недоступно/);
  assert.doesNotMatch(unavailable, /<h2>Нет в базе<\/h2>/);
});

test('research prompt requires login and 2FA and checks catalog membership', async () => {
  const { store } = await import('../src/store');
  const before = config.twoFactor.required, original = store.list;
  const headers = () => ({ cookie: `irkadmin=${createSession()}` });
  try {
    assert.equal((await app.request('https://irk.name/admin/traffic/research?slug=missing-person')).status, 302);
    config.twoFactor.required = false;
    assert.equal((await app.request('https://irk.name/admin/traffic/research?slug=missing-person', { headers: headers() })).status, 403);
    config.twoFactor.required = true;
    store.list = async () => [{ slug: 'known-person', sha: '123' }];
    assert.equal((await app.request('https://irk.name/admin/traffic/research?slug=known-person', { headers: headers() })).status, 409);
    const response = await app.request('https://irk.name/admin/traffic/research?slug=missing-person', { headers: headers() });
    assert.equal(response.status, 200);
    const text = await response.text();
    assert.match(text, /missing-person/);
    assert.match(text, /Ничего не публикуй автоматически/);
    assert.doesNotMatch(text, /192\.0\.2\.1/);
    assert.equal((await app.request('https://irk.name/admin/traffic/research?slug=%3Cscript%3E', { headers: headers() })).status, 400);
    store.list = async (signal) => { assert.ok(signal instanceof AbortSignal); throw new Error('unavailable'); };
    assert.equal((await app.request('https://irk.name/admin/traffic/research?slug=missing-person', { headers: headers() })).status, 503);
  } finally { config.twoFactor.required = before; store.list = original; }
});
