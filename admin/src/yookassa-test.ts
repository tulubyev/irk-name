import { BillingDb, type PaymentPurpose, type PaymentStatus, type TestPayment } from './billing-db';

const API = 'https://api.yookassa.ru/v3';
const RETRY_WINDOW_MS = 23 * 60 * 60 * 1000;
type PaymentObject = { id: string; status: PaymentStatus; test: true; paid?: boolean; amount: { value: string; currency: string }; metadata: { customer_id: string; request_id: string; purpose: string }; confirmation?: { confirmation_url?: string } };
export type TestSettings = { enabled: boolean; shopId: string; secret: string; origin: string; fetcher?: typeof fetch };

export function testSettings(env = process.env): TestSettings {
  return { enabled: env.YOOKASSA_TEST_ENABLED === 'true', shopId: env.YOOKASSA_TEST_SHOP_ID ?? '', secret: env.YOOKASSA_TEST_SECRET_KEY ?? '', origin: env.ADMIN_ORIGIN ?? 'https://irk.name' };
}
export function isConfigured(settings: TestSettings): boolean {
  try { return settings.enabled && /^[0-9]{1,20}$/.test(settings.shopId) && settings.secret.startsWith('test_') && settings.secret.length >= 10 && !settings.secret.includes(':') && new URL(settings.origin).origin === settings.origin && settings.origin.startsWith('https://'); } catch { return false; }
}
async function call(settings: TestSettings, method: 'GET' | 'POST', endpoint: string, payload?: object, key?: string): Promise<unknown> {
  if (!isConfigured(settings)) throw new Error('test_unavailable');
  const headers: Record<string, string> = { Authorization: 'Basic ' + Buffer.from(`${settings.shopId}:${settings.secret}`).toString('base64') };
  if (payload) headers['Content-Type'] = 'application/json';
  if (key) headers['Idempotence-Key'] = key;
  let response: Response;
  try { response = await (settings.fetcher ?? globalThis.fetch)(API + endpoint, { method, headers, body: payload ? JSON.stringify(payload) : undefined, redirect: 'error', signal: AbortSignal.timeout(10_000) }); }
  catch { throw new Error('provider_unavailable'); }
  if (!response.ok) throw new Error('provider_unavailable');
  const size = Number(response.headers.get('content-length') ?? '0');
  if (Number.isFinite(size) && size > 1_000_000) throw new Error('provider_invalid');
  if (!response.body) throw new Error('provider_invalid');
  const reader = response.body.getReader(), chunks: Uint8Array[] = [];
  let received = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      received += part.value.byteLength;
      if (received > 1_000_000) { await reader.cancel(); throw new Error('provider_invalid'); }
      chunks.push(part.value);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch { throw new Error('provider_invalid'); }

}
function confirmationUrl(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || value.length > 4096) throw new Error('provider_invalid');
  let url: URL;
  try { url = new URL(value); } catch { throw new Error('provider_invalid'); }
  const host = url.hostname.toLowerCase();
  if (url.protocol !== 'https:' || url.username || url.password || url.port || !(host === 'yoomoney.ru' || host.endsWith('.yoomoney.ru') || host === 'yookassa.ru' || host.endsWith('.yookassa.ru'))) throw new Error('provider_invalid');
  return url.href;
}
function checked(value: unknown, attempt: TestPayment): { payment: PaymentObject; url: string | null } {
  const p = value as PaymentObject;
  if (!p || typeof p !== 'object' || p.test !== true || !/^[a-zA-Z0-9-]{1,100}$/.test(p.id ?? '') || !['pending', 'waiting_for_capture', 'succeeded', 'canceled'].includes(p.status) || p.amount?.value !== `${attempt.amount_rub}.00` || p.amount?.currency !== 'RUB' || p.metadata?.customer_id !== String(attempt.customer_id) || p.metadata?.request_id !== attempt.request_id || p.metadata?.purpose !== attempt.purpose || (p.status === 'succeeded' && p.paid !== true) || (attempt.provider_id && p.id !== attempt.provider_id)) throw new Error('provider_invalid');
  const url = confirmationUrl(p.confirmation?.confirmation_url);
  if (p.status === 'pending' && !url && !attempt.confirmation_url) throw new Error('provider_invalid');
  return { payment: p, url: url ?? attempt.confirmation_url };
}

export async function createTestPayment(db: BillingDb, customerId: number, purpose: PaymentPurpose, requestId: string, settings: TestSettings, now = Date.now()): Promise<TestPayment> {
  if (!isConfigured(settings)) throw new Error('test_unavailable');
  const attempt = db.startPayment(customerId, purpose, requestId, now);
  if (attempt.status === 'pending' || attempt.status === 'waiting_for_capture' || attempt.status === 'succeeded' || attempt.status === 'canceled') return attempt;
  if (now - attempt.created_ms >= RETRY_WINDOW_MS) throw new Error('manual_reconciliation');
  try {
    const value = await call(settings, 'POST', '/payments', {
      amount: { value: `${attempt.amount_rub}.00`, currency: 'RUB' },
      capture: true,
      confirmation: { type: 'redirect', return_url: `${settings.origin}/admin/billing/customers/${customerId}/payments` },
      description: purpose === 'first' ? 'Тест: биография, первый год' : 'Тест: продление биографии',
      metadata: { customer_id: String(customerId), request_id: attempt.request_id, purpose },
    }, attempt.request_id);
    const { payment, url } = checked(value, attempt);
    db.updatePayment(attempt.id, payment.status, payment.id, url, now);
  } catch (e) { db.markUnknown(attempt.id, now); throw e; }
  return db.payment(attempt.id)!;
}

export async function refreshTestPayment(db: BillingDb, customerId: number, attemptId: number, settings: TestSettings): Promise<TestPayment> {
  const attempt = db.payment(attemptId);
  if (!attempt || attempt.customer_id !== customerId || !attempt.provider_id) throw new Error('invalid');
  const value = await call(settings, 'GET', `/payments/${encodeURIComponent(attempt.provider_id)}`);
  const { payment, url } = checked(value, attempt);
  db.updatePayment(attempt.id, payment.status, payment.id, url);
  return db.payment(attempt.id)!;
}
