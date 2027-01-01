import { Hono, type Context, type Next } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import { config } from './config';
import { TwoFactor } from './two-factor';
import { verifyPassword, createSession, verifySession, SESSION_COOKIE, isLocked, recordFailure, clearFailures } from './auth';
import { store, ConflictError } from './store';
import { schema, parse, serialize, fromForm, issuesToText, newUploadsFromForm, arrangeImages, SLUG_RE, type ImgRow } from './person';
import { media, processImage, type ProcessedImage } from './media';
import { loginPage, listPage, editPage, inboxPage, suggestionPage, trafficPage, trafficResearchPage, billingPage, customersPage, customerPage, testPaymentsPage, type TrafficSummary, type Row } from './views';
import * as suggestions from './suggestions';
import { PASSWORD_TOGGLE_CSP } from './password-toggle';
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { createTestPayment, refreshTestPayment, testSettings, isConfigured } from './yookassa-test';
import { normalizeRussianPhone, sendSmsCode } from './sms-ru';
import { billingDb, registeredPhones, validSlug } from './billing-db';
import { isIP } from 'node:net';
import { mailConfigured, messages, sendReply, syncReplies } from './correspondence';

// strict: false — /admin и /admin/ ведут на одну страницу
export const app = new Hono({ strict: false }).basePath('/admin');

// Заголовки безопасности: не индексировать, без встраивания, без внешних скриптов.
app.use('*', async (c, next) => {
  await next();
  c.header('X-Robots-Tag', 'noindex, nofollow');
  c.header('X-Frame-Options', 'DENY');
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('Referrer-Policy', 'same-origin');
  c.header('Cache-Control', 'no-store');
  c.header('Content-Security-Policy', `default-src 'none'; script-src ${PASSWORD_TOGGLE_CSP}; style-src 'unsafe-inline'; img-src 'self' ${config.cdnUrl}; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`);
});

app.get('/healthz', (c) => c.text('ok'));

const clientIp = (c: Context) => (c.req.header('x-forwarded-for')?.split(',')[0] ?? c.req.header('x-real-ip') ?? 'local').trim();

// Защита от CSRF: любой POST должен прийти с нашего же источника.
app.use('*', async (c, next) => {
  if (c.req.method === 'POST') {
    const origin = c.req.header('origin') ?? (c.req.header('referer') ? new URL(c.req.header('referer')!).origin : '');
    if (origin !== config.origin) return c.text('Запрос отклонён (неверный источник)', 403);
  }
  await next();
});

const cookieOpts = {
  path: '/admin',
  httpOnly: true,
  secure: config.cookieSecure,
  sameSite: 'Strict' as const,
  maxAge: config.sessionHours * 3600,
};

const secondFactor = config.twoFactor.required ? new TwoFactor(config.twoFactor) : null;
const renderLogin = (error?: string) => loginPage(error, config.twoFactor.required);
app.get('/login', (c) => c.html(renderLogin()));
app.post('/login', bodyLimit({ maxSize: 8192, onError: (c) => c.text('Слишком большой запрос', 413) }), async (c) => {
  const ip = clientIp(c);
  if (isLocked(ip)) return c.html(renderLogin('Слишком много попыток. Попробуйте через 15 минут.'), 429);
  // Резервируем попытку до первого await: параллельные запросы не обходят лимит.
  recordFailure(ip);
  const { password, code } = await c.req.parseBody();
  const passwordOK = typeof password === 'string' && password.length <= 1024 && verifyPassword(password, config.passwordHash);
  let factorOK = !config.twoFactor.required;
  if (passwordOK && secondFactor) {
    try { factorOK = typeof code === 'string' && await secondFactor.verifyAndConsume(code); }
    catch {
      console.error('admin: хранилище второго фактора недоступно');
      return c.html(renderLogin('Вход временно недоступен. Обратитесь к администратору сервера.'), 503);
    }
  }
  if (passwordOK && factorOK) {
    clearFailures(ip);
    setCookie(c, SESSION_COOKIE, createSession(), cookieOpts);
    return c.redirect('/admin/');
  }
  console.warn(`admin: неудачный вход с ${ip}`);
  return c.html(renderLogin('Неверные данные для входа.'), 401);
});
app.post('/logout', (c) => {
  deleteCookie(c, SESSION_COOKIE, { path: '/admin' });
  return c.redirect('/admin/login');
});

// Всё остальное — только после входа.
const requireAuth = async (c: Context, next: Next) => {
  if (!verifySession(getCookie(c, SESSION_COOKIE))) return c.redirect('/admin/login');
  await next();
};
app.use('/', requireAuth);
app.use('/new', requireAuth);
app.use('/traffic', requireAuth);
app.use('/traffic/unblock', requireAuth);
app.use('/traffic/research', requireAuth);
app.use('/billing', requireAuth);
app.use('/billing/*', requireAuth);
app.use('/billing', async (c, next) => { if (!config.twoFactor.required) return c.text('Раздел доступен только при включённой 2FA.', 403); await next(); });
app.use('/billing/*', async (c, next) => { if (!config.twoFactor.required) return c.text('Раздел доступен только при включённой 2FA.', 403); await next(); });
app.use('/p/*', requireAuth);
app.use('/predlozheniya', requireAuth);
app.use('/predlozheniya/*', requireAuth);

const smsTestAttempts: number[] = [];
app.get('/billing', (c) => c.html(billingPage(Boolean(process.env.SMS_RU_API_ID), c.req.query('sms'))));
app.get('/billing/customers', (c) => c.html(customersPage(billingDb().list(), registeredPhones())));
app.get('/billing/customers/new', (c) => c.html(customerPage(undefined, c.req.query('phone') ?? '')));
app.get('/billing/customers/:id', (c) => {
  const id = Number(c.req.param('id'));
  const customer = Number.isSafeInteger(id) && id > 0 ? billingDb().get(id) : undefined;
  return customer ? c.html(customerPage(customer)) : c.notFound();
});
app.post('/billing/customers/save', bodyLimit({ maxSize: 8192 }), async (c) => {
  const form = await c.req.parseBody();
  const val = (key: string) => typeof form[key] === 'string' ? (form[key] as string).trim() : '';
  const id = val('id') ? Number(val('id')) : undefined;
  const personSlug = val('personSlug');
  if (personSlug && (!validSlug(personSlug) || !(await store.get(personSlug)))) return c.text('Карточка не найдена.', 400);
  try {
    billingDb().save({ id, name: val('name'), phone: val('phone'), personSlug, note: val('note'), periodStart: val('periodStart'), periodEnd: val('periodEnd') });
    return c.redirect('/admin/billing/customers', 303);
  } catch { return c.text('Проверьте данные и даты.', 400); }
});
app.get('/billing/customers/:id/payments', (c) => {
  const id = Number(c.req.param('id'));
  const customer = Number.isSafeInteger(id) && id > 0 ? billingDb().get(id) : undefined;
  if (!customer) return c.notFound();
  return c.html(testPaymentsPage(customer, billingDb().payments(id), isConfigured(testSettings()), randomUUID(), randomUUID(), c.req.query('payment')));
});
app.post('/billing/customers/:id/payments/create', bodyLimit({ maxSize: 1024 }), async (c) => {
  const id = Number(c.req.param('id'));
  if (!Number.isSafeInteger(id) || id < 1 || !billingDb().get(id)) return c.notFound();
  const body = await c.req.parseBody();
  if ((body.purpose !== 'first' && body.purpose !== 'renewal') || typeof body.requestId !== 'string') return c.text('Некорректные данные.', 400);
  try { await createTestPayment(billingDb(), id, body.purpose, body.requestId, testSettings()); return c.redirect(`/admin/billing/customers/${id}/payments?payment=ready`, 303); }
  catch (error) { const result = error instanceof Error && error.message === 'manual_reconciliation' ? 'reconcile' : 'unavailable'; return c.redirect(`/admin/billing/customers/${id}/payments?payment=${result}`, 303); }
});
app.post('/billing/customers/:id/payments/:paymentId/refresh', bodyLimit({ maxSize: 1024 }), async (c) => {
  const id = Number(c.req.param('id')), paymentId = Number(c.req.param('paymentId'));
  if (!Number.isSafeInteger(id) || id < 1 || !Number.isSafeInteger(paymentId) || paymentId < 1 || !billingDb().get(id)) return c.notFound();
  try { await refreshTestPayment(billingDb(), id, paymentId, testSettings()); return c.redirect(`/admin/billing/customers/${id}/payments?payment=refreshed`, 303); }
  catch { return c.redirect(`/admin/billing/customers/${id}/payments?payment=unavailable`, 303); }
});
app.post('/billing/sms-test', bodyLimit({ maxSize: 1024 }), async (c) => {
  if (!process.env.SMS_RU_API_ID) return c.redirect('/admin/billing?sms=unconfigured', 303);
  const now = Date.now();
  while (smsTestAttempts.length && smsTestAttempts[0] <= now - 3600_000) smsTestAttempts.shift();
  if (smsTestAttempts.length >= 5) return c.redirect('/admin/billing?sms=limit', 303);
  const data = await c.req.parseBody();
  const phone = typeof data.phone === 'string' ? normalizeRussianPhone(data.phone) : null;
  if (!phone) return c.redirect('/admin/billing?sms=invalid', 303);
  smsTestAttempts.push(now);
  try {
    await sendSmsCode({ apiId: process.env.SMS_RU_API_ID, sender: process.env.SMS_RU_SENDER || undefined, test: true }, phone, String(randomInt(100000, 1000000)), clientIp(c));
    return c.redirect('/admin/billing?sms=ok', 303);
  } catch {
    return c.redirect('/admin/billing?sms=error', 303);
  }
});

// Кэш разобранных файлов по sha: повторно скачиваются только изменённые.
const cache = new Map<string, Row>();
async function loadRows(): Promise<Row[]> {
  const refs = await store.list();
  const rows = await Promise.all(refs.map(async ({ slug, sha }) => {
    const hit = cache.get(sha);
    if (hit && hit.slug === slug) return hit;
    const file = await store.get(slug);
    const { data } = parse(file?.content ?? '');
    const res = schema.safeParse(data);
    const d = data as Record<string, unknown>;
    const years = [d.birthYear, d.deathYear].some((x) => x !== undefined) ? `${d.birthYear ?? '?'}–${d.deathYear ?? ''}` : '';
    const row: Row = {
      slug, sha: file?.sha ?? sha, name: String(d.name ?? slug), years,
      status: String(d.status ?? 'needs-check'), archived: d.archived === true,
      error: res.success ? undefined : 'ошибка в данных',
    };
    cache.set(row.sha, row);
    return row;
  }));
  return rows.sort((a, b) => a.name.localeCompare(b.name, 'ru'));
}

app.get('/', async (c) => {
  const q = (c.req.query('q') ?? '').trim().toLowerCase();
  const show = c.req.query('show') ?? 'all';
  let rows = await loadRows();
  if (q) rows = rows.filter((r) => r.name.toLowerCase().includes(q) || r.slug.includes(q));
  if (show === 'archived') rows = rows.filter((r) => r.archived);
  if (show === 'published') rows = rows.filter((r) => !r.archived);
  if (show === 'needs-check' || show === 'verified') rows = rows.filter((r) => r.status === show);
  const flash = c.req.query('saved') ? savedMessage(c.req.query('saved')!) : undefined;
  return c.html(listPage(rows, q, show, flash, store.describe()));
});

app.get('/traffic', async (c) => {
  if (!config.twoFactor.required) return c.text('Для просмотра статистики требуется включённая двухфакторная защита.', 403);
  const readPage = (name: string) => {
    const raw = c.req.query(name) ?? '1';
    return /^[0-9]{1,4}$/.test(raw) ? Math.min(3500, Math.max(1, Number(raw))) : 1;
  };
  const selectedPeriod = c.req.query('period') ?? '30d';
  const period = ['30d', '3m', '6m', '12m', 'all'].includes(selectedPeriod) ? selectedPeriod : '30d';
  const params = new URLSearchParams({ period, page: String(readPage('page')), bot_page: String(readPage('bot_page')), search_page: String(readPage('search_page')) });
  try {
    const response = await fetch(`http://traffic:8089/summary?${params}`, { signal: AbortSignal.timeout(2500) });
    if (!response.ok) throw new Error('unavailable');
    const data = await response.json() as TrafficSummary;
    let slugs: Set<string> | null = null;
    try { slugs = new Set((await store.list(AbortSignal.timeout(2500))).map((entry) => entry.slug)); } catch { /* Не объявляем записи отсутствующими при ошибке хранилища. */ }
    return c.html(trafficPage(data, slugs));
  } catch {
    return c.html(trafficPage(null), 503);
  }
});

app.get('/traffic/research', async (c) => {
  if (!config.twoFactor.required) return c.text('Требуется двухфакторная защита.', 403);
  const slug = c.req.query('slug') ?? '';
  if (!/^[a-z0-9-]{1,120}$/.test(slug)) return c.text('Некорректный адрес карточки.', 400);
  try {
    if ((await store.list(AbortSignal.timeout(2500))).some((entry) => entry.slug === slug)) return c.text('Такая запись уже есть в базе.', 409);
  } catch { return c.text('Не удалось проверить наличие записи. Попробуйте позже.', 503); }
  return c.html(trafficResearchPage(slug));
});

app.post('/traffic/unblock', bodyLimit({ maxSize: 1024, onError: (c) => c.text('Слишком большой запрос', 413) }), async (c) => {
  if (!config.twoFactor.required) return c.text('Требуется двухфакторная защита.', 403);
  const body = await c.req.parseBody();
  if (typeof body.ip !== 'string' || !isIP(body.ip)) return c.text('Неверный IP', 400);
  try {
    const response = await fetch('http://traffic:8089/unblock', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ip: body.ip }), signal: AbortSignal.timeout(2500) });
    if (!response.ok) throw new Error('unavailable');
    return c.redirect('/admin/traffic', 303);
  } catch { return c.text('Не удалось снять блокировку.', 503); }
});

const savedMessage = (slug: string) =>
  config.store === 'github'
    ? `Сохранено: ${slug}. Изменение записано в репозиторий; на сайте появится после деплоя (обычно несколько минут).`
    : `Сохранено в файл: ${slug}.`;

async function save(slug: string, content: string, sha: string | null, message: string) {
  const newSha = await store.put(slug, content, sha, message);
  return newSha;
}

// ?name= — предзаполнение из входящего предложения (переносится только имя персоны, без контактов отправителя)
app.get('/new', (c) => c.html(editPage({ isNew: true, data: { status: 'needs-check', era: 'xx', name: (c.req.query('name') ?? '').slice(0, 200) || undefined }, body: '' })));
app.post('/new', async (c) => {
  const f = await c.req.parseBody({ all: true });
  const slug = typeof f.slug === 'string' ? f.slug.trim() : '';
  const { data, body } = fromForm(f, {});
  const errors: string[] = [];
  if (!SLUG_RE.test(slug)) errors.push('slug: только латиница в нижнем регистре, цифры и дефисы');
  const res = schema.safeParse(data);
  if (!res.success) errors.push(...issuesToText(res.error));
  if (!errors.length && (await store.get(slug))) errors.push(`slug: запись «${slug}» уже существует`);
  if (errors.length || !res.success) return c.html(editPage({ isNew: true, slug, data, body, errors }), 400);
  try {
    await save(slug, serialize(res.data, body), null, `admin: add ${slug}`);
  } catch (e) {
    return c.html(editPage({ isNew: true, slug, data, body, errors: [(e as Error).message] }), e instanceof ConflictError ? 409 : 500);
  }
  return c.redirect(`/admin/p/${slug}?saved=1`);
});

app.get('/p/:slug', async (c) => {
  const slug = c.req.param('slug');
  if (!SLUG_RE.test(slug)) return c.notFound();
  const file = await store.get(slug);
  if (!file) return c.notFound();
  const { data, body } = parse(file.content);
  const res = schema.safeParse(data);
  return c.html(editPage({
    slug, sha: file.sha, data, body,
    errors: res.success ? undefined : ['В файле есть ошибки, исправьте их и сохраните:', ...issuesToText(res.error)],
    flash: c.req.query('saved') ? savedMessage(slug) : undefined,
  }));
});

// Правка записи вместе с новыми фото (до 3 файлов по 25 МБ)
app.post('/p/:slug', bodyLimit({ maxSize: 90 * 1024 * 1024, onError: (c) => c.text('Слишком большой запрос: файлов не больше 25 МБ каждый', 413) }), async (c) => {
  const slug = c.req.param('slug');
  if (!SLUG_RE.test(slug)) return c.notFound();
  const f = await c.req.parseBody({ all: true });
  const sha = typeof f.sha === 'string' ? f.sha : '';
  const file = await store.get(slug);
  if (!file) return c.notFound();
  const { data: existing } = parse(file.content);
  const { data, body, rows, mainId } = fromForm(f, existing);
  const fail = (errors: string[], status: 400 | 409 | 500 = 400) => c.html(editPage({ slug, sha, data, body, errors }), status);

  // Новые фото: проверка полей, обработка в память; в хранилище уходят только после успешной проверки записи
  const { uploads, errors: uploadErrors } = newUploadsFromForm(f);
  if (uploads.length && !media) uploadErrors.push('Загрузка фото отключена. Обратитесь к администратору сервера.');
  if (uploadErrors.length) return fail(uploadErrors);
  const processed: ProcessedImage[] = [];
  const newRows: ImgRow[] = [];
  for (const u of uploads) {
    try {
      const img = await processImage(Buffer.from(await u.file.arrayBuffer()), slug);
      processed.push(img);
      newRows.push({ id: u.id, key: img.key, ...u.meta });
    } catch (e) {
      return fail([`Новое фото ${u.id.slice(1)}: ${(e as Error).message}`]);
    }
  }
  if (newRows.length) {
    const arranged = arrangeImages([...rows, ...newRows], mainId);
    data.photo = arranged.photo;
    data.gallery = arranged.gallery;
  }

  const res = schema.safeParse(data);
  if (!res.success) return fail(issuesToText(res.error));
  try {
    for (const img of processed) for (const part of img.files) await media!.put(part.key, part.body);
    await save(slug, serialize(res.data, body), sha, newRows.length ? `admin: update ${slug}, photos +${newRows.length}` : `admin: update ${slug}`);
  } catch (e) {
    return fail([(e as Error).message], e instanceof ConflictError ? 409 : 500);
  }
  return c.redirect(`/admin/p/${slug}?saved=1`);
});

// Быстрые переключатели из списка: архив и статус проверки.
app.post('/p/:slug/toggle', async (c) => {
  const slug = c.req.param('slug');
  if (!SLUG_RE.test(slug)) return c.notFound();
  const { sha, field } = await c.req.parseBody();
  const file = await store.get(slug);
  if (!file) return c.notFound();
  if (file.sha !== sha) return c.text('Запись изменилась с момента загрузки списка. Вернитесь назад и обновите страницу.', 409);
  const { data, body } = parse(file.content);
  if (field === 'archived') data.archived = !(data.archived === true);
  else if (field === 'status') data.status = data.status === 'verified' ? 'needs-check' : 'verified';
  else return c.text('Неизвестное действие', 400);
  const res = schema.safeParse(data);
  if (!res.success) return c.redirect(`/admin/p/${slug}`);
  const verb = field === 'archived' ? (res.data.archived ? 'archive' : 'publish') : (res.data.status === 'verified' ? 'mark verified' : 'mark needs-check');
  try {
    await save(slug, serialize(res.data, body), file.sha, `admin: ${verb} ${slug}`);
  } catch (e) {
    return c.text((e as Error).message, e instanceof ConflictError ? 409 : 500);
  }
  return c.redirect(`/admin/?saved=${encodeURIComponent(slug)}`);
});

// Входящие предложения с публичной формы. Хранятся только в томе на сервере, срок — не более года.
app.get('/predlozheniya', async (c) => {
  const flash = c.req.query('deleted') ? 'Предложение удалено.' : undefined;
  return c.html(inboxPage(await suggestions.list(), flash));
});
app.get('/predlozheniya/:id', async (c) => {
  const s = await suggestions.get(c.req.param('id'));
  return s ? c.html(suggestionPage(s, await messages(s.id), mailConfigured() && config.twoFactor.required, randomBytes(16).toString('hex'), c.req.query('mail'))) : c.notFound();
});
app.post('/predlozheniya/:id/mail/send', bodyLimit({ maxSize: 16 * 1024 }), async (c) => {
  const s = await suggestions.get(c.req.param('id'));
  if (!s) return c.notFound();
  const back = (code: string) => c.redirect(`/admin/predlozheniya/${s.id}?mail=${code}#mail`, 303);
  if (!config.twoFactor.required) return c.text('Для переписки требуется включённая 2FA.', 403);
  if (!mailConfigured()) return back('disabled');
  const form = await c.req.parseBody();
  try { await sendReply(s, typeof form.body === 'string' ? form.body : '', typeof form.requestId === 'string' ? form.requestId : ''); return back('sent'); }
  catch (e) { return back(e instanceof Error && ['invalid', 'duplicate', 'unknown'].includes(e.message) ? e.message : 'error'); }
});
app.post('/predlozheniya/:id/mail/sync', bodyLimit({ maxSize: 1024 }), async (c) => {
  const s = await suggestions.get(c.req.param('id'));
  if (!s) return c.notFound();
  const back = (code: string) => c.redirect(`/admin/predlozheniya/${s.id}?mail=${code}#mail`, 303);
  if (!config.twoFactor.required) return c.text('Для переписки требуется включённая 2FA.', 403);
  if (!mailConfigured()) return back('disabled');
  try { await syncReplies(s); return back('synced'); } catch { return back('syncerror'); }
});
app.post('/predlozheniya/:id/delete', async (c) => {
  await suggestions.remove(c.req.param('id'));
  return c.redirect('/admin/predlozheniya?deleted=1');
});

app.onError((err, c) => {
  console.error(err);
  return c.text('Внутренняя ошибка: ' + err.message, 500);
});

