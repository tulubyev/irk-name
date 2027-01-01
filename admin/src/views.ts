import { html, raw } from 'hono/html';
import type { HtmlEscapedString } from 'hono/utils/html';
import { SPHERES, ERAS, CONNECTIONS, DISTRICTS } from '../../src/lib/taxonomy';
import { placesToText, sourcesToText, imagesOf, NEW_SLOTS, MAX_UPLOAD_BYTES, type PersonData } from './person';
import { mediaUrl, sizedKey, media } from './media';
import { FIELDS, RETENTION_DAYS, type Suggestion } from './suggestions';
import { PASSWORD_TOGGLE_SCRIPT } from './password-toggle';
import type { Message } from './correspondence';
import { FIRST_YEAR_RUB, RENEWAL_RUB, type Customer, type TestPayment } from './billing-db';

type H = HtmlEscapedString | Promise<HtmlEscapedString>;

const CSS = `
fieldset.photos{border:1px solid var(--border);border-radius:.5rem;padding:.2rem 1rem 1rem;margin:1.2rem 0;background:#fff}fieldset.photos legend{font-weight:600;padding:0 .4rem}
.img{display:grid;grid-template-columns:7rem 1fr;gap:1rem;padding:.8rem 0;border-bottom:1px solid var(--border)}.img:last-of-type{border-bottom:0}.img img{width:100%;height:auto;border-radius:.3rem;background:#eee;display:block}
.img .f{display:grid;grid-template-columns:1fr 1fr;gap:.2rem .8rem}.img .f label{margin:.3rem 0 .1rem;font-size:.85rem}.img .f .w{grid-column:1/-1}@media(max-width:40rem){.img{grid-template-columns:1fr}.img .f{grid-template-columns:1fr}}
.inline-check{display:flex;gap:.3rem;align-items:center;font-weight:400;margin:.3rem 1rem .3rem 0}.snippet{font-family:ui-monospace,monospace;font-size:.8rem}
details.slot{margin:.6rem 0;border:1px dashed var(--border);border-radius:.4rem;padding:.4rem .8rem}details.slot summary{cursor:pointer;font-weight:600}

:root{--bg:#fbf8f3;--fg:#1f1b16;--muted:#6a6258;--accent:#7a2e2e;--border:#e4ddd0;--warn:#fff4d6;--ok:#e3f3e6;--err:#fde2e2;color-scheme:light}
*{box-sizing:border-box}body{margin:0;font:15px/1.5 system-ui,sans-serif;background:var(--bg);color:var(--fg)}
header{display:flex;gap:1rem;align-items:center;padding:.7rem 1rem;border-bottom:1px solid var(--border);background:#fff;flex-wrap:wrap}
header a{color:var(--fg);text-decoration:none;font-weight:600}header .sp{flex:1}
main{max-width:70rem;margin:0 auto;padding:1rem}
a{color:var(--accent)}h1{font-size:1.4rem;margin:.5rem 0 1rem}
table{width:100%;border-collapse:collapse;background:#fff}th,td{padding:.4rem .5rem;border-bottom:1px solid var(--border);text-align:left;vertical-align:top}
.badge{font-size:.75rem;border-radius:.3rem;padding:.05rem .4rem;white-space:nowrap}.warn{background:var(--warn)}.ok{background:var(--ok)}.arch{background:#e8e4ef}
form.inline{display:inline}button,.btn{font:inherit;border:1px solid var(--border);background:#fff;border-radius:.4rem;padding:.3rem .7rem;cursor:pointer;color:var(--fg);text-decoration:none;display:inline-block}
button.primary,.btn.primary{background:var(--accent);color:#fff;border-color:var(--accent)}
button[hidden]{display:none}
label{display:block;font-weight:600;margin:.8rem 0 .2rem}.hint{font-weight:400;color:var(--muted);font-size:.85rem}
input[type=text],input[type=url],input[type=password],input[type=search],input[type=number],select,textarea{width:100%;font:inherit;padding:.4rem .5rem;border:1px solid var(--border);border-radius:.4rem;background:#fff}
.password-field{position:relative}.password-field input{padding-right:3.25rem}.password-field .password-toggle{position:absolute;right:.15rem;top:50%;transform:translateY(-50%);display:flex;align-items:center;justify-content:center;width:2.75rem;height:2.75rem;padding:.5rem;border:0;background:transparent;color:var(--muted)}.password-field .password-toggle[hidden]{display:none}.password-toggle svg{width:1.35rem;height:1.35rem}.password-toggle[aria-pressed=false] .eye-slash{display:none}.password-toggle:focus-visible{outline:2px solid var(--accent);outline-offset:-3px}
textarea{min-height:6rem;font-family:ui-monospace,monospace;font-size:.85rem}
.checks{display:flex;flex-wrap:wrap;gap:.3rem 1rem}.checks label{font-weight:400;margin:0;display:flex;gap:.3rem;align-items:center}
.row{display:grid;grid-template-columns:1fr 1fr 1fr;gap:1rem}@media(max-width:40rem){.row{grid-template-columns:1fr}}
.msg{padding:.6rem .8rem;border-radius:.4rem;margin:0 0 1rem}.msg.ok{background:var(--ok)}.msg.err{background:var(--err)}
.toolbar{display:flex;gap:.5rem;flex-wrap:wrap;align-items:center;margin-bottom:1rem}.toolbar input{max-width:20rem}
.muted{color:var(--muted)}.actions{display:flex;gap:.3rem;flex-wrap:wrap}
.traffic-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,20rem),1fr));gap:1rem}.traffic-box{background:#fff;border:1px solid var(--border);border-radius:.5rem;padding:.8rem;min-width:0}.traffic-scroll{max-height:17rem;overflow:auto;overscroll-behavior:contain}.traffic-box h2{font-size:1.05rem;margin:.1rem 0 .6rem}.traffic-events td{min-width:9rem;max-width:28rem;overflow-wrap:anywhere}.traffic-events td:nth-child(3),.traffic-events td:nth-child(4),.traffic-events td:nth-child(5){min-width:18rem}
`;

export function page(title: string, body: H, opts: { authed?: boolean } = {}): H {
  return html`<!doctype html>
<html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow"><title>${title} — Панель администратора irk.name</title><style>${raw(CSS)}</style></head>
<body><header><a href="/admin/">irk.name · Панель администратора</a><span class="sp"></span>
${opts.authed ? html`<a href="/admin/predlozheniya">Предложения</a><a href="/admin/traffic">Посещаемость</a><a href="/admin/billing">Платные биографии</a><a href="/admin/new">+ Новая запись</a><a href="/" target="_blank" rel="noopener">Сайт ↗</a>
<form class="inline" method="post" action="/admin/logout"><button>Выйти</button></form>` : ''}
</header><main>${body}</main></body></html>`;
}

export function loginPage(error?: string, requireSecondFactor = false): H {
  return page('Вход', html`<h1>Вход</h1>
${error ? html`<p class="msg err">${error}</p>` : ''}
<form method="post" action="/admin/login" style="max-width:22rem">
<label for="password">Пароль</label><div class="password-field"><input id="password" name="password" type="password" autocomplete="current-password" required autofocus>
<button id="show-password" class="password-toggle" type="button" aria-label="Показать пароль" title="Показать пароль" aria-controls="password" aria-pressed="false" hidden><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/><path class="eye-slash" d="M4 4l16 16"/></svg></button></div>
${requireSecondFactor ? html`<label for="code">Код из приложения или резервный код</label>
<input id="code" name="code" type="text" autocomplete="one-time-code" maxlength="80" spellcheck="false" required>
<p class="hint">Введите шестизначный код из приложения-аутентификатора. Если телефон недоступен, используйте один из резервных кодов.</p>` : ''}
<p><button class="primary">Войти</button></p></form><script>${raw(PASSWORD_TOGGLE_SCRIPT)}</script>`);
}

export interface Row { slug: string; sha: string; name: string; years: string; status: string; archived: boolean; error?: string }

export function listPage(rows: Row[], q: string, show: string, flash: string | undefined, storeDesc: string): H {
  const filters: [string, string][] = [['all', 'Все'], ['published', 'Опубликованные'], ['archived', 'Архив'], ['needs-check', 'Требуют проверки'], ['verified', 'Проверены']];
  return page('Записи', html`<h1>Записи (${rows.length})</h1>
${flash ? html`<p class="msg ok">${flash}</p>` : ''}
<form class="toolbar" method="get" action="/admin/">
<input type="search" name="q" value="${q}" placeholder="Поиск по имени или slug">
<select name="show">${filters.map(([v, l]) => html`<option value="${v}" ${v === show ? 'selected' : ''}>${l}</option>`)}</select>
<button>Показать</button><span class="muted">Хранилище: ${storeDesc}</span></form>
<table><thead><tr><th>Имя</th><th>Годы</th><th>Статус</th><th>Действия</th></tr></thead><tbody>
${rows.map((r) => html`<tr>
<td><a href="/admin/p/${r.slug}">${r.name}</a><br><span class="muted">${r.slug}</span>${r.error ? html`<br><span class="badge" style="background:var(--err)">${r.error}</span>` : ''}</td>
<td>${r.years}</td>
<td>${r.status === 'verified' ? html`<span class="badge ok">проверено</span>` : html`<span class="badge warn">требует проверки</span>`}
${r.archived ? html` <span class="badge arch">архив</span>` : ''}</td>
<td class="actions">
<form class="inline" method="post" action="/admin/p/${r.slug}/toggle"><input type="hidden" name="sha" value="${r.sha}"><input type="hidden" name="field" value="archived">
<button>${r.archived ? 'Опубликовать' : 'В архив'}</button></form>
<form class="inline" method="post" action="/admin/p/${r.slug}/toggle"><input type="hidden" name="sha" value="${r.sha}"><input type="hidden" name="field" value="status">
<button>${r.status === 'verified' ? 'Снять «проверено»' : 'Отметить «проверено»'}</button></form>
${r.archived ? '' : html`<a class="btn" href="/persona/${r.slug}/" target="_blank" rel="noopener">На сайте ↗</a>`}
</td></tr>`)}
</tbody></table>`, { authed: true });
}

export function editPage(opts: {
  slug?: string; sha?: string; data: Partial<PersonData> & Record<string, unknown>; body: string; errors?: string[]; flash?: string; isNew?: boolean;
}): H {
  const d = opts.data;
  const has = (arr: unknown, v: string) => Array.isArray(arr) && arr.includes(v);
  const action = opts.isNew ? '/admin/new' : `/admin/p/${opts.slug}`;
  return page(opts.isNew ? 'Новая запись' : String(d.name ?? opts.slug), html`
<p><a href="/admin/">← Все записи</a></p>
<h1>${opts.isNew ? 'Новая запись' : d.name}</h1>
${opts.flash ? html`<p class="msg ok">${opts.flash}</p>` : ''}
${opts.errors?.length ? html`<div class="msg err"><strong>Запись не сохранена:</strong><ul>${opts.errors.map((e) => html`<li>${e}</li>`)}</ul></div>` : ''}
<form method="post" action="${action}" enctype="multipart/form-data">
${opts.isNew
  ? html`<label for="slug">Адрес (slug) <span class="hint">— транслит имени латиницей через дефис, например ivan-ivanov; потом не меняется</span></label>
<input type="text" id="slug" name="slug" value="${opts.slug ?? ''}" required pattern="[a-z0-9]+(-[a-z0-9]+)*">`
  : html`<input type="hidden" name="sha" value="${opts.sha}"><p class="muted">Адрес: /persona/${opts.slug}/</p>`}
<label for="name">Имя</label><input type="text" id="name" name="name" value="${d.name ?? ''}" required>
<div class="row">
<div><label for="birthYear">Год рождения</label><input type="number" id="birthYear" name="birthYear" value="${d.birthYear ?? ''}"></div>
<div><label for="deathYear">Год смерти</label><input type="number" id="deathYear" name="deathYear" value="${d.deathYear ?? ''}"></div>
<div><label for="era">Век</label><select id="era" name="era">${Object.entries(ERAS).map(([k, l]) => html`<option value="${k}" ${d.era === k ? 'selected' : ''}>${l}</option>`)}</select></div>
</div>
<div class="checks" style="margin-top:.5rem"><label><input type="checkbox" name="datesApproximate" ${d.datesApproximate ? 'checked' : ''}> годы приблизительные (≈)</label></div>
<label>Виды деятельности</label><div class="checks">${Object.entries(SPHERES).map(([k, l]) => html`<label><input type="checkbox" name="spheres" value="${k}" ${has(d.spheres, k) ? 'checked' : ''}> ${l}</label>`)}</div>
<label for="summary">Кратко <span class="hint">— до 300 символов, показывается в карточке</span></label><textarea id="summary" name="summary" maxlength="300" style="min-height:4rem;font-family:inherit">${d.summary ?? ''}</textarea>
<label>Связь с регионом</label><div class="checks">${Object.entries(CONNECTIONS).map(([k, l]) => html`<label><input type="checkbox" name="connection" value="${k}" ${has(d.connection, k) ? 'checked' : ''}> ${l}</label>`)}</div>
<label for="connectionNote">Комментарий о связи</label><textarea id="connectionNote" name="connectionNote" style="min-height:4rem;font-family:inherit">${d.connectionNote ?? ''}</textarea>
<label for="places">Места <span class="hint">— одно на строку: Название | Населённый пункт | район | широта | долгота. Районы: ${Object.keys(DISTRICTS).join(', ')}</span></label>
<textarea id="places" name="places">${placesToText(d.places as PersonData['places'])}</textarea>
<label for="countries">Страна за рубежом <span class="hint">— одна страна вне России, где человек скончался или живёт сейчас; такие записи попадают в подборку «Иркутяне за рубежом». Необязательно.</span></label>
<input type="text" id="countries" name="countries" value="${(Array.isArray(d.countries) ? d.countries.join(', ') : '')}">
<label for="links">Подробнее о жизни и деятельности <span class="hint">— статьи, книги, музейные страницы о человеке. Одна строка: Название | https://ссылка. Необязательно.</span></label>
<textarea id="links" name="links">${sourcesToText(d.links as PersonData['links'])}</textarea>
<label for="sources">Источники <span class="hint">— одна строка: Название | https://ссылка. Минимум один.</span></label>
<textarea id="sources" name="sources" required>${sourcesToText(d.sources as PersonData['sources'])}</textarea>
<label for="body">Статья (Markdown) <span class="hint">— развёрнутая биография; показывается на странице персоны под кратким описанием</span></label><textarea id="body" name="body" style="min-height:12rem">${opts.body}</textarea>
${photosSection(d, opts.isNew === true)}
<div class="row">
<div><label for="status">Проверка</label><select id="status" name="status">
<option value="needs-check" ${d.status !== 'verified' ? 'selected' : ''}>Требует проверки</option>
<option value="verified" ${d.status === 'verified' ? 'selected' : ''}>Проверено по источникам</option></select></div>
<div><label>Публикация</label><div class="checks"><label><input type="checkbox" name="archived" ${d.archived ? 'checked' : ''}> в архиве (не показывать на сайте)</label></div></div>
</div>
<p style="margin-top:1.5rem"><button class="primary">Сохранить</button> <a href="/admin/">Отмена</a></p>
</form>`, { authed: true });
}

const imgField = (label: string, name: string, value: string | undefined, opts: { wide?: boolean; required?: boolean; hint?: string; type?: string } = {}) =>
  html`<div class="${opts.wide ? 'w' : ''}"><label for="${name}">${label}${opts.hint ? html` <span class="hint">— ${opts.hint}</span>` : ''}</label><input type="${opts.type ?? 'text'}" id="${name}" name="${name}" value="${value ?? ''}" ${opts.required ? 'required' : ''}></div>`;

function photosSection(d: Record<string, unknown>, isNew: boolean): H {
  if (isNew) return html`<fieldset class="photos"><legend>Фотографии</legend><p class="muted">Фото добавляются после создания записи: сохраните её, и на этой странице появится загрузка.</p></fieldset>`;
  const imgs = imagesOf(d);
  const slot = (n: number) => html`<details class="slot" ${n === 1 ? 'open' : ''}><summary>Новое фото ${n}</summary>
<label for="new_file_${n}">Файл <span class="hint">— JPEG, PNG, WebP или TIFF до ${MAX_UPLOAD_BYTES / 1024 / 1024} МБ; сервер сам сделает три размера</span></label>
<input type="file" id="new_file_${n}" name="new_file_${n}" accept="image/jpeg,image/png,image/webp,image/tiff">
<div class="f" style="display:grid;grid-template-columns:1fr 1fr;gap:.2rem .8rem">
${imgField('Описание для скринридера', `new_alt_${n}`, '', { wide: true, hint: 'кто или что на снимке' })}
${imgField('Подпись под фото', `new_caption_${n}`, '', { wide: true, hint: 'необязательно, например «Н. Ф. Насонов, 1910-е»' })}
${imgField('Автор', `new_author_${n}`, '', { hint: 'фотограф, студия или «из семейного архива»' })}
${imgField('Лицензия или условия', `new_license_${n}`, '', { hint: 'например «Публикуется с разрешения владельца архива»' })}
${imgField('Страница лицензии (URL)', `new_licenseUrl_${n}`, '', { type: 'url' })}
${imgField('Источник (URL)', `new_sourceUrl_${n}`, '', { type: 'url', hint: 'если есть в интернете' })}
</div>
<label class="inline-check"><input type="radio" name="main" value="n${n}"> сделать главным (миниатюра в карточке)</label></details>`;
  return html`<fieldset class="photos"><legend>Фотографии</legend>
<p class="muted">Главное фото показывается в карточке и вверху страницы, остальные идут галереей под статьёй. Чтобы поставить снимок внутри статьи, скопируйте строку из поля «В статью» в текст выше. Всё применяется кнопкой «Сохранить» внизу.</p>
<input type="hidden" name="img_count" value="${imgs.length}">
${imgs.map((img, i) => html`<div class="img"><div><img src="${mediaUrl(sizedKey(img.key, '-160'))}" alt="" loading="lazy"></div><div>
<div class="f">
${imgField('Описание для скринридера', `img_alt_${i}`, img.alt, { wide: true, required: true })}
${imgField('Подпись под фото', `img_caption_${i}`, img.caption, { wide: true })}
${imgField('Автор', `img_author_${i}`, img.author, { required: true })}
${imgField('Лицензия или условия', `img_license_${i}`, img.license, { required: true })}
${imgField('Страница лицензии (URL)', `img_licenseUrl_${i}`, img.licenseUrl, { type: 'url' })}
${imgField('Источник (URL)', `img_sourceUrl_${i}`, img.sourceUrl, { type: 'url' })}
</div>
<input type="hidden" name="img_key_${i}" value="${img.key}">
<label for="snip_${i}" style="font-size:.85rem">В статью <span class="hint">— скопируйте и вставьте в текст</span></label>
<input type="text" id="snip_${i}" class="snippet" readonly value="![${img.alt.replace(/[\[\]]/g, '')}](${mediaUrl(sizedKey(img.key, '-640'))})">
<label class="inline-check"><input type="radio" name="main" value="i${i}" ${i === 0 ? 'checked' : ''}> главное</label>
<label class="inline-check"><input type="checkbox" name="img_del_${i}"> убрать из записи <span class="hint">(файл в хранилище остаётся)</span></label>
</div></div>`)}
${media
  ? html`<h3 style="margin:1rem 0 .3rem;font-size:1rem">Добавить фото</h3>${NEW_SLOTS.map(slot)}<p class="muted">Хранилище: ${media.describe()}.</p>`
  : html`<p class="msg err">Загрузка фото отключена. Обратитесь к администратору сервера.</p>`}
</fieldset>`;
}

const fmtDate = (iso: string) => new Date(iso).toLocaleString('ru-RU', { timeZone: 'Asia/Irkutsk', dateStyle: 'short', timeStyle: 'short' });

export function inboxPage(items: Suggestion[], flash?: string): H {
  return page('Предложения', html`<h1>Предложения посетителей (${items.length})</h1>
${flash ? html`<p class="msg ok">${flash}</p>` : ''}
<p class="muted">Хранятся только на сервере и удаляются автоматически через ${RETENTION_DAYS} дней. Рассмотренные удаляйте сразу. Контакты отправителей не переносите в записи справочника.</p>
${items.length ? html`<table><thead><tr><th>Дата</th><th>Персона</th><th>Чем известен</th></tr></thead><tbody>
${items.map((s) => html`<tr><td style="white-space:nowrap">${fmtDate(s.createdAt)}</td>
<td><a href="/admin/predlozheniya/${s.id}">${s.personName}</a>${s.years ? html`<br><span class="muted">${s.years}</span>` : ''}</td>
<td>${s.about.length > 160 ? s.about.slice(0, 160) + '…' : s.about}</td></tr>`)}
</tbody></table>` : html`<p>Новых предложений нет.</p>`}`, { authed: true });
}

export function suggestionPage(s: Suggestion, mail: Message[] = [], mailEnabled = false, requestId = '', flash?: string): H {
  const rows = (Object.keys(FIELDS) as (keyof typeof FIELDS)[]).filter((k) => k !== 'senderPhone' && s[k]);
  const notices: Record<string, string> = {
    sent: 'Письмо передано почтовому серверу.', synced: 'Почтовый ящик проверен.', disabled: 'Почтовый сервис ещё не настроен.',
    invalid: 'Проверьте адрес и текст письма.', duplicate: 'Этот запрос уже обработан; повторно письмо не отправлено.',
    unknown: 'Не удалось определить результат отправки. Проверьте ящик перед повторной отправкой.',
    syncerror: 'Не удалось проверить почтовый ящик.', error: 'Не удалось выполнить операцию. Попробуйте позже.',
  };
  return page(s.personName, html`<p><a href="/admin/predlozheniya">← Все предложения</a></p>
<h1>${s.personName}</h1><p class="muted">Получено ${fmtDate(s.createdAt)}</p>${s.paidInterest ? html`<p class="msg warn">Заявителя интересует платная подготовка биографии. Это не оплата и не решение редакции.</p>` : ''}
<table>${rows.map((k) => html`<tr><th style="width:12rem">${FIELDS[k][0]}</th><td style="white-space:pre-wrap">${s[k]}</td></tr>`)}</table>
<h2>Телефон для связи</h2>
<table><tr><th style="width:12rem">Телефон</th><td>${s.senderPhone || 'Не указан'}</td></tr>
<tr><th>Подтверждение</th><td>${!s.senderPhone ? 'Нет номера' : s.senderPhoneVerified === true ? 'Подтверждён по SMS' : 'Отметка о подтверждении не сохранена'}</td></tr></table>
<section id="mail"><h2>Переписка по электронной почте</h2>
${flash && notices[flash] ? html`<p class="msg">${notices[flash]}</p>` : ''}
${mail.length ? mail.map(m => html`<div style="border:1px solid var(--border);background:#fff;border-radius:.4rem;padding:.7rem;margin:.5rem 0"><strong>${m.direction === 'out' ? 'Ответ редакции' : 'Письмо отправителя'}</strong> · ${fmtDate(m.createdAt)}${m.status === 'unknown' || m.status === 'sending' ? ' · результат отправки неизвестен' : ''}<div style="white-space:pre-wrap">${m.body}</div></div>`) : html`<p class="muted">Писем пока нет.</p>`}
${!s.senderEmail ? html`<p>В предложении не указан e-mail; отправить ответ нельзя.</p>` : !mailEnabled ? html`<p>Почтовый сервис ещё не настроен.</p>` : html`
<p>Адрес получателя: ${s.senderEmail}. По кнопке загружаются ответы на последние 20 писем редакции; письма остаются в почтовом ящике.</p>
<form method="post" action="/admin/predlozheniya/${s.id}/mail/sync"><button>Проверить ответы</button></form>
<form method="post" action="/admin/predlozheniya/${s.id}/mail/send"><input type="hidden" name="requestId" value="${requestId}"><label for="reply-body">Ваш ответ</label><textarea id="reply-body" name="body" maxlength="6000" required></textarea><p><button class="primary">Отправить письмо</button></p></form>`}
</section>
<div class="actions" style="margin-top:1rem">
<a class="btn primary" href="/admin/new?name=${encodeURIComponent(s.personName)}">Создать запись</a>
<form class="inline" method="post" action="/admin/predlozheniya/${s.id}/delete"><button>Удалить предложение</button></form></div>
<p class="muted">«Создать запись» переносит только имя персоны. Факты переносите вручную после проверки по источникам.</p>`, { authed: true });
}


export interface TrafficSummary {
  days: number; since: string; requests: number; retention_days: number; period: string; first_day: string | null;
  categories: Record<string, number>; countries: Record<string, number>;
  cities: Record<string, number>; networks: Record<string, number>; persons: Record<string, number>;
  daily_unique_ips: Array<{ day: string; count: number }>;
  detail_days: number; detail_limit: number; event_total: number; event_page: number;
  events: Array<{ at: string; ip: string; url: string; referer: string; agent: string; category: string; country: string; network: string }>;
  bot_events: Array<{ at: string; ip: string; url: string; referer: string; agent: string; category: string; country: string; network: string }>;
  search_events: TrafficSummary['events']; search_total: number; normal_countries: Record<string, number>; normal_networks: Record<string, number>; normal_daily: Array<{ day: string; count: number }>;
  bot_total: number; bot_page: number; search_page: number; blocks: Array<{ ip: string; started: string; expires: string; window: number; active: boolean }>;
}

export function trafficPage(data: TrafficSummary | null, personSlugs: Set<string> | null = null): H {
  const box = (title: string, rows: Array<[string, number]>) => html`<section class="traffic-box"><h2>${title}</h2><div class="traffic-scroll" tabindex="0" role="region" aria-label="${title}">${rows.length ? html`<table><thead><tr><th>Название</th><th>Количество</th></tr></thead><tbody>${rows.map(([label, count]) => html`<tr><td>${label}</td><td>${count}</td></tr>`)}</tbody></table>` : html`<p class="muted">Пока нет данных.</p>`}</div></section>`;
  const eventTable = (events: TrafficSummary['events'], search = false) => html`<table class="traffic-events"><thead><tr><th>Время (UTC)</th><th>IP</th><th>Полный адрес и параметры</th>${search ? '' : html`<th>Источник перехода</th>`}<th>Клиент</th><th>${search ? 'Робот' : 'Категория'}</th><th>Страна</th><th>Сеть</th></tr></thead><tbody>${events.map((event) => html`<tr><td>${event.at}</td><td>${event.ip || 'не определён'}</td><td>${event.url || '—'}</td>${search ? '' : html`<td>${event.referer || 'не передан'}</td>`}<td>${event.agent || 'не передан'}</td><td>${search ? (event.category.startsWith('Google:') ? 'Google' : 'Яндекс') : event.category}</td><td>${event.country}</td><td>${event.network}</td></tr>`)}</tbody></table>`;
  const personBox = (title: string, rows: Array<[string, number]>, missing: boolean) => html`<section class="traffic-box"><h2>${title}</h2><div class="traffic-scroll" tabindex="0" role="region" aria-label="${title}">${rows.length ? html`<table><thead><tr><th>Адрес</th><th>Запросов</th>${missing ? html`<th>Поиск</th>` : ''}</tr></thead><tbody>${rows.map(([slug, count]) => html`<tr><td>${slug}</td><td>${count}</td>${missing && /^[a-z0-9-]{1,120}$/.test(slug) ? html`<td><a href="/admin/traffic/research?slug=${encodeURIComponent(slug)}">Подготовить</a></td>` : missing ? html`<td>—</td>` : ''}</tr>`)}</tbody></table>` : html`<p class="muted">Пока нет данных.</p>`}</div></section>`;
  if (!data) return page('Посещаемость', html`<h1>Посещаемость</h1><p class="msg err">Статистика временно недоступна. Проверьте состояние сервиса сбора.</p>`, { authed: true });
  return page('Посещаемость', html`<h1>Посещаемость</h1>
<form method="get" action="/admin/traffic" class="toolbar"><label for="period">Период сводки</label><select id="period" name="period">${[['30d', '30 дней'], ['3m', '3 месяца'], ['6m', '6 месяцев'], ['12m', '12 месяцев'], ['all', 'Всё время']].map(([value, label]) => html`<option value="${value}" ${value === data.period ? 'selected' : ''}>${label}</option>`)}</select><button>Показать</button></form>
<p><strong>${data.requests} запросов к публичным маршрутам сайта</strong>${data.period === 'all' ? '' : html` с ${data.since}`}.</p><p class="muted">Доступные агрегаты начинаются ${data.first_day ?? 'после начала сбора'}. Данные, удалённые ранее по старому сроку хранения, восстановить нельзя.</p>
<p class="muted">Общие сводки включают все запросы, в том числе роботов. Форма, админка, CDN и ресурсы /_astro/ в эту статистику не входят. Сводные данные хранятся без установленного срока; подробные записи и защищённые метки IP удаляются по отдельным срокам. Сбор приблизительный; в сводке выводятся до 1000 строк, отдельно учитываются не более 5000 разных адресов персон в сутки.</p>
<h2>Остальные запросы за 7 дней</h2><p class="muted">Исключены подтверждённые поисковые роботы, известные автоматические клиенты и запросы, сработавшие на правило. Оставшиеся запросы не обязательно сделаны людьми: ботов нельзя определить со стопроцентной точностью.</p>
<div class="traffic-grid">${box('Страны без срабатываний', Object.entries(data.normal_countries))}${box('Сети без срабатываний', Object.entries(data.normal_networks))}</div>
<h2>Все запросы за выбранный период</h2><div class="traffic-grid">
${box('Категории клиентов', Object.entries(data.categories))}
${box('Страны', Object.entries(data.countries))}
${box('Города (приблизительно)', Object.entries(data.cities))}
${box('Сети', Object.entries(data.networks))}
</div>
<h2>Запросы к адресам персон</h2><p class="muted">Сопоставление по точному адресу записи в хранилище, включая архивные записи; состояние на сайте после последнего деплоя может отличаться. Запросы могут исходить от ботов, а адрес — содержать опечатку. Счётчик не подтверждает интерес реальных людей и не устанавливает личность персоны.</p>
${personSlugs === null ? html`<p class="msg err">Не удалось получить список записей: разделение временно недоступно.</p>` : html`<div class="traffic-grid">${personBox('Есть в базе', Object.entries(data.persons).filter(([slug]) => personSlugs.has(slug)), false)}${personBox('Нет в базе', Object.entries(data.persons).filter(([slug]) => !personSlugs.has(slug)), true)}</div>`}

<section class="traffic-box" style="margin-top:1rem"><h2>Подтверждённые поисковые роботы</h2><p class="muted">Запросы подтверждённых роботов Google и Яндекса за последние ${data.detail_days} дней: ${data.search_total}. Обозначение в таблице: Google или Яндекс; принадлежность проверена по DNS.</p><div class="traffic-scroll" tabindex="0" role="region" aria-label="Поисковые роботы">${eventTable(data.search_events, true)}</div><p class="actions">${data.search_page > 1 ? html`<a class="btn" href="/admin/traffic?period=${encodeURIComponent(data.period)}&search_page=${data.search_page - 1}">← Новее</a>` : ''}<span>Страница ${data.search_page}</span>${data.search_page * 100 < data.search_total ? html`<a class="btn" href="/admin/traffic?period=${encodeURIComponent(data.period)}&search_page=${data.search_page + 1}">Старее →</a>` : ''}</p></section>
<section class="traffic-box" style="margin-top:1rem"><h2>Боты и сканеры</h2><p class="muted">Здесь показаны известные автоматические клиенты и запросы, сработавшие на правило; не каждый адрес заблокирован. Более 10 запросов за 3 секунды или более 25 за 60 секунд: ограничение на 15 минут. Правило может сработать и на обычных посетителей с общим IP; подтверждённые поисковые роботы исключаются. Всего записей: ${data.bot_total}.</p><div class="traffic-scroll" tabindex="0" role="region" aria-label="Боты и сканеры">${eventTable(data.bot_events)}</div><p class="actions">${data.bot_page > 1 ? html`<a class="btn" href="/admin/traffic?period=${encodeURIComponent(data.period)}&bot_page=${data.bot_page - 1}">← Новее</a>` : ''}<span>Страница ${data.bot_page}</span>${data.bot_page * 100 < data.bot_total ? html`<a class="btn" href="/admin/traffic?period=${encodeURIComponent(data.period)}&bot_page=${data.bot_page + 1}">Старее →</a>` : ''}</p></section>
<section class="traffic-box" style="margin-top:1rem"><h2>Список блокировок</h2><div class="traffic-scroll" tabindex="0" role="region" aria-label="Список блокировок"><table><thead><tr><th>IP</th><th>С начала (UTC)</th><th>До (UTC)</th><th>Правило</th><th>Статус</th><th>Действие</th></tr></thead><tbody>${data.blocks.map((block) => html`<tr><td>${block.ip}</td><td>${block.started}</td><td>${block.expires}</td><td>${block.window === 60 ? '>25 за 60 с' : '>10 за 3 с'}</td><td>${block.active ? 'Активна' : 'Завершена'}</td><td>${block.active ? html`<form method="post" action="/admin/traffic/unblock"><input type="hidden" name="ip" value="${block.ip}"><button>Разблокировать</button></form>` : ''}</td></tr>`)}</tbody></table></div></section>
<section class="traffic-box" style="margin-top:1rem"><h2>Остальные запросы</h2>
<p class="muted">Последние ${data.detail_days} дней; не более ${data.detail_limit} подробных записей в сутки. Адреса и источники могут содержать персональные данные. Время указано в UTC. Строка источника может отсутствовать или быть сокращена браузером. Записи: ${data.event_total}.</p>
<div class="traffic-scroll" tabindex="0" role="region" aria-label="Остальные запросы">${eventTable(data.events)}</div>
<p class="actions">${data.event_page > 1 ? html`<a class="btn" href="/admin/traffic?period=${encodeURIComponent(data.period)}&page=${data.event_page - 1}">← Новее</a>` : ''}<span>Страница ${data.event_page}</span>${data.event_page * 100 < data.event_total ? html`<a class="btn" href="/admin/traffic?period=${encodeURIComponent(data.period)}&page=${data.event_page + 1}">Старее →</a>` : ''}</p></section>`, { authed: true });
}

export function trafficResearchPage(slug: string): H {
  const prompt = `Исследуй адрес карточки ${slug} из статистики сайта irk.name. Адрес может содержать ошибку или быть запросом бота: не считай его именем человека или доказательством интереса посетителей. Выясни возможную личность и её связь с Иркутской областью, сравни однофамильцев и существующие карточки, приведи надёжные источники со ссылками. Укажи сомнения и предложи решение редакции. Ничего не публикуй автоматически.`;
  return page('Запрос для исследования', html`<p><a href="/admin/traffic">← К статистике</a></p><h1>Запрос для исследования</h1><p>Скопируйте текст и отправьте в чат с агентом. Данные не отправляются автоматически; IP и история посещений в запрос не включены.</p><label for="research-prompt">Текст запроса</label><textarea id="research-prompt" readonly rows="10">${prompt}</textarea>`, { authed: true });
}

export function billingPage(smsConfigured: boolean, status?: string): H {
  const messages: Record<string, string> = {
    ok: 'SMS.ru принял тестовый запрос. Сообщение не отправлено, баланс не расходуется.',
    invalid: 'Укажите российский мобильный номер.',
    limit: 'Достигнут лимит тестовых запросов. Повторите позже.',
    unconfigured: 'Ключ SMS.ru не настроен.',
    error: 'SMS.ru отклонил запрос или недоступен. Проверьте настройки в личном кабинете.',
  };
  const message = status ? messages[status] : undefined;
  return page('Оплата и сроки', html`<h1>Оплата и сроки размещения</h1>
<p>Закрытый раздел для подготовки платных биографий. Доступен только администратору при включённой 2FA.</p>
<h2>SMS.ru</h2><p>Ключ: ${smsConfigured ? 'задан' : 'не задан'}. Проверка выполняется в тестовом режиме SMS.ru и не подтверждает доставку сообщения.</p>
${message ? html`<p class="msg ${status === 'ok' ? 'ok' : 'err'}">${message}</p>` : ''}
<form method="post" action="/admin/billing/sms-test" style="max-width:24rem">
<label for="phone">Российский мобильный номер для проверки</label><input id="phone" name="phone" type="text" autocomplete="off" required maxlength="30" placeholder="+7 999 123-45-67">
<p><button ${smsConfigured ? '' : 'disabled'}>Проверить SMS.ru без отправки</button></p></form>
<h2>Оплата и размещение</h2><p>Первый год — ${FIRST_YEAR_RUB} ₽, продление на год — ${RENEWAL_RUB} ₽. Срок начинается с публикации.</p>
<p>Подготовлен только тестовый режим ЮKassa. Даты в учёте вводятся вручную и сами по себе не подтверждают оплату.</p>
<p><a class="btn" href="/admin/billing/customers">Пользователи и карточки</a> <a class="btn" href="/admin/traffic">Статистика карточек</a></p>`, { authed: true });
}

export function customersPage(items: Customer[], phones: { id: number; phone: string }[] = []): H {
  return page('Пользователи', html`<h1>Пользователи платных биографий</h1><p><a class="btn primary" href="/admin/billing/customers/new">Добавить пользователя</a></p>
<p class="muted">Даты задаются вручную; наличие записи не подтверждает оплату. Сведения доступны только администратору.</p>
<table><thead><tr><th>Имя</th><th>Карточка</th><th>Период</th></tr></thead><tbody>${items.map((s) => html`<tr><td><a href="/admin/billing/customers/${s.id}">${s.name}</a></td><td>${s.person_slug ? html`<a href="/admin/p/${s.person_slug}">${s.person_slug}</a>` : 'Не привязана'}</td><td>${s.period_start && s.period_end ? `${s.period_start} — ${s.period_end}` : 'Не указан'}</td></tr>`)}</tbody></table>
<h2>Подтверждённые номера</h2><p class="muted">Регистрация не означает оплату. Чтобы привязать карточку, создайте или отредактируйте запись пользователя.</p>
<table><thead><tr><th>Номер</th><th>Действие</th></tr></thead><tbody>${phones.map((p) => html`<tr><td>+${p.phone}</td><td><a href="/admin/billing/customers/new?phone=${encodeURIComponent(p.phone)}">Создать запись пользователя</a></td></tr>`)}</tbody></table>`, { authed: true });
}

export function customerPage(s?: Customer, prefilledPhone = ''): H {
  return page('Пользователь', html`<p><a href="/admin/billing/customers">← Пользователи</a></p><h1>${s ? 'Редактировать пользователя' : 'Новый пользователь'}</h1>
<form method="post" action="/admin/billing/customers/save" style="max-width:38rem">
${s ? html`<input type="hidden" name="id" value="${s.id}">` : ''}
<label for="name">Имя</label><input id="name" name="name" type="text" maxlength="200" required value="${s?.name ?? ''}">
<label for="phone">Телефон</label><input id="phone" name="phone" type="text" maxlength="30" value="${s?.phone ?? prefilledPhone.slice(0, 30)}">
<label for="personSlug">Адрес существующей карточки (slug)</label><input id="personSlug" name="personSlug" type="text" maxlength="120" value="${s?.person_slug ?? ''}">
${s?.person_slug ? html`<p><a href="/admin/p/${s.person_slug}">Редактировать карточку персоны</a></p>` : ''}
${s ? html`<p><a class="btn" href="/admin/billing/customers/${s.id}/payments">Тестовые платежи</a></p>` : ''}
<label for="periodStart">Начало размещения</label><input id="periodStart" name="periodStart" type="date" value="${s?.period_start ?? ''}">
<label for="periodEnd">Окончание размещения</label><input id="periodEnd" name="periodEnd" type="date" value="${s?.period_end ?? ''}"><p class="hint">Обе даты или ни одной. Даты не подтверждают оплату.</p>
<label for="note">Примечание</label><textarea id="note" name="note" maxlength="1000">${s?.note ?? ''}</textarea>
<p><button class="primary">Сохранить</button></p></form>`, { authed: true });
}



export function testPaymentsPage(customer: Customer, payments: TestPayment[], configured: boolean, firstRequestId: string, renewalRequestId: string, notice?: string): H {
  const messages: Record<string, string> = {
    ready: 'Тестовый платёж создан или ранее созданный платёж открыт.',
    refreshed: 'Статус тестового платежа обновлён.',
    unavailable: 'Не удалось проверить тестовый магазин или платёж. Повторите с той же попыткой; при неопределённом результате проверьте магазин.',
    reconcile: 'Срок безопасного повтора истёк. Проверьте платёж в личном кабинете ЮKassa вручную.',
  };
  const statusLabels: Record<string, string> = { initiating: 'Создаётся', unknown: 'Результат неизвестен', pending: 'Ожидает оплаты', waiting_for_capture: 'Ожидает подтверждения', succeeded: 'Тестовый платёж завершён', canceled: 'Отменён' };
  const create = (purpose: string, requestId: string, label: string) => html`<form method="post" action="/admin/billing/customers/${customer.id}/payments/create" class="inline"><input type="hidden" name="purpose" value="${purpose}"><input type="hidden" name="requestId" value="${requestId}"><button ${configured ? '' : 'disabled'}>${label}</button></form>`;
  return page('Тестовые платежи', html`<p><a href="/admin/billing/customers/${customer.id}">← Клиент</a></p><h1>Тестовые платежи: ${customer.name}</h1>
<p>Доступен только тестовый магазин ЮKassa. Принимаются только ключи с префиксом test_; ответ ЮKassa дополнительно проверяется на признак тестовой операции. Тестовые платежи не активируют размещение и не изменяют даты.</p>
<p class="muted">Настройки тестового магазина: ${configured ? 'заданы; результат операции дополнительно проверяется' : 'не заданы или тестовый режим выключен'}.</p>
${notice && messages[notice] ? html`<p class="msg ${notice === 'ready' || notice === 'refreshed' ? 'ok' : 'err'}">${messages[notice]}</p>` : ''}
<div class="actions">${create('first', firstRequestId, `Тест: первый год — ${FIRST_YEAR_RUB} ₽`)} ${create('renewal', renewalRequestId, `Тест: продление — ${RENEWAL_RUB} ₽`)}</div>
<p class="muted">Для проверки статуса используйте кнопку обновления. Переход на страницу после оплаты сам по себе не подтверждает платёж. Автоматические уведомления и реальные платежи пока не включены.</p>
<div class="traffic-scroll" tabindex="0" role="region" aria-label="Тестовые платежи"><table><thead><tr><th>Номер</th><th>Назначение</th><th>Сумма</th><th>Статус</th><th>Действие</th></tr></thead><tbody>${payments.map((p) => html`<tr><td>${p.id}</td><td>${p.purpose === 'first' ? 'Первый год' : 'Продление'}</td><td>${p.amount_rub} ₽</td><td>${statusLabels[p.status] ?? 'Неизвестный статус'}</td><td><div class="actions">${p.confirmation_url ? html`<a class="btn" href="${p.confirmation_url}" target="_blank" rel="noopener noreferrer">Открыть тестовую оплату</a>` : ''}${p.provider_id ? html`<form method="post" action="/admin/billing/customers/${customer.id}/payments/${p.id}/refresh"><button>Обновить статус</button></form>` : (p.status === 'unknown' || p.status === 'initiating') ? html`<form method="post" action="/admin/billing/customers/${customer.id}/payments/create"><input type="hidden" name="purpose" value="${p.purpose}"><input type="hidden" name="requestId" value="${p.request_id}"><button ${configured ? '' : 'disabled'}>Повторить ту же попытку</button></form>` : ''}</div></td></tr>`)}</tbody></table></div>`, { authed: true });
}
