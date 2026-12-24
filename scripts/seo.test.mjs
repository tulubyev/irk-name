import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectHtml } from './check-seo.mjs';
import { serializeJsonLd } from '../src/lib/structured-data.ts';
import { personDates } from '../src/lib/person-dates.ts';
const url = 'https://irk.name/yubilei/';
const html = `<html><head><title>Юбилейные даты — Иркутяне</title><meta name="description" content="Круглые даты рождения и памяти иркутян."><meta name="robots" content="index,follow"><link rel="canonical" href="${url}"><script type="application/ld+json">{"@context":"https://schema.org","@type":"CollectionPage"}</script></head><body><h1>Юбилеи</h1></body></html>`;
test('indexable HTML has title, description, canonical, h1 and valid JSON-LD', () => {
  assert.deepEqual(inspectHtml(html, url).issues, []);
  assert.ok(inspectHtml(html.replace('<title>', '<title></title><title>'), url).issues.length > 0);
  assert.ok(inspectHtml(html.replace('name="description"', 'name="other"'), url).issues.length > 0);
  assert.ok(inspectHtml(html.replace('https://irk.name/yubilei/', 'https://example.org/'), url).issues.length > 0);
  assert.ok(inspectHtml(html.replace('<h1>', '<h2>').replace('</h1>', '</h2>'), url).issues.length > 0);
  assert.ok(inspectHtml(html.replace('"CollectionPage"', 'broken-json'), url).issues.length > 0);
});
test('service pages are identified as noindex', () => {
  assert.equal(inspectHtml(html.replace('index,follow', 'noindex,nofollow'), url).indexable, false);
});
test('JSON-LD safely escapes script terminators without changing source data', () => {
  const value = { '@type': 'Person', name: '</script><img src=x onerror=alert(1)>', description: '\u2028\u2029' };
  const json = serializeJsonLd(value);
  assert.ok(!json.includes('<'));
  assert.deepEqual(JSON.parse(json), value);
});

test('only verified, non-approximate years become structured dates', () => {
  assert.deepEqual(personDates({ status: 'verified', datesApproximate: false, birthYear: 1790, deathYear: 1860 }), { birthDate: '1790', deathDate: '1860' });
  assert.deepEqual(personDates({ status: 'verified', datesApproximate: true, birthYear: 1790 }), {});
  assert.deepEqual(personDates({ status: 'needs-check', datesApproximate: false, birthYear: 1790 }), {});
  assert.deepEqual(personDates({ status: 'verified', datesApproximate: false, birthYear: -1, deathYear: 10000 }), {});
});

test('attributes preserve apostrophes, opposite quotes and quoted angle brackets', () => {
  const withApostrophe = html.replace('Круглые даты рождения и памяти иркутян.', "O'Brien > O'Connor — биографии.");
  assert.equal(inspectHtml(withApostrophe, url).description, "O'Brien > O'Connor — биографии.");
  const singleQuoted = html.replace('content="Круглые даты рождения и памяти иркутян."', `content='Текст "в кавычках"'`);
  assert.equal(inspectHtml(singleQuoted, url).description, 'Текст "в кавычках"');
});
