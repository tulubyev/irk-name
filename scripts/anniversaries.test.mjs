import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parsePerson, level, findAnniversaries, renderReport, renderIssueSummary } from './anniversaries.mjs';

const md = `---
name: Иван Иванов
birthYear: 1877
deathYear: 1950
summary: Краевед.
status: verified
countries:
  - Франция
photo:
  key: persons/x.webp
---
текст`;

test('parsePerson читает поля', () => {
  const p = parsePerson('ivan', md);
  assert.equal(p.birthYear, 1877);
  assert.deepEqual(p.countries, ['Франция']);
  assert.equal(p.hasPhoto, true);
  assert.equal(p.status, 'verified');
});

test('уровни юбилеев', () => {
  assert.deepEqual([150, 125, 90, 20, 77].map(level), [3, 2, 1, 0, 0]);
});

test('findAnniversaries и отчёт', () => {
  const p = parsePerson('ivan', md);
  const l = findAnniversaries([p], 2027);
  assert.equal(l.length, 1);
  assert.equal(l[0].kind, 'birth');
  assert.match(renderReport([p], 2027), /150 лет со дня рождения/);
  assert.match(renderReport([p], 2028), /Юбилеев в этом году нет/);
});


test('issue содержит короткую сводку и ссылку на полный отчёт', () => {
  const p = parsePerson('ivan', md);
  const url = 'https://github.com/tulubyev/irk-name/actions/runs/123';
  const summary = renderIssueSummary([p], 2027, url);
  assert.match(summary, /150 лет со дня рождения/);
  assert.match(summary, /Найдено юбилеев: 1/);
  assert.ok(summary.includes(url));
  assert.match(summary, /день и месяц/);
  assert.doesNotMatch(summary, /Предложения по обнародованию/);
});

test('issue укладывается в бюджет на большой базе с длинными именами', () => {
  const p = parsePerson('ivan', md);
  const people = Array.from({ length: 600 }, (_, i) => ({ ...p, slug: `person-${i}`, name: 'Очень длинное имя '.repeat(60) + i }));
  assert.ok(renderReport(people, 2027).length > 65536);
  const summary = renderIssueSummary(people, 2027, 'https://github.com/tulubyev/irk-name/actions/runs/123');
  assert.ok(summary.length <= 12000);
  assert.match(summary, /Найдено юбилеев: 600/);
  assert.match(summary, /Показано: 20 из 600/);
  assert.equal((summary.match(/^- \[.*?\]\(https:\/\/irk.name\/persona\//gm) ?? []).length, 20);
});

test('пустой год и архивные карточки не создают ложную подборку', () => {
  const p = parsePerson('ivan', md);
  const summary = renderIssueSummary([{ ...p, archived: true }], 2027);
  assert.match(summary, /Юбилеев в этом году нет/);
  assert.doesNotMatch(summary, /Иван Иванов/);
});

test('сводка помечает неподтверждённые и приблизительные юбилеи', () => {
  const p = { ...parsePerson('ivan', md), approx: true, status: 'needs-check' };
  assert.match(renderIssueSummary([p], 2027), /требует проверки/);
  assert.match(renderIssueSummary([p], 2027), /приблизительные/);
});


test('CLI пишет полный отчёт и безопасную сводку раздельно на реальных данных', async () => {
  const { mkdtemp, readFile, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const { execFileSync } = await import('node:child_process');
  const dir = await mkdtemp(join(tmpdir(), 'irk-anniversaries-'));
  try {
    const full = join(dir, 'report.md'), issue = join(dir, 'issue.md');
    const url = 'https://github.com/tulubyev/irk-name/actions/runs/123';
    execFileSync(process.execPath, [fileURLToPath(new URL('./anniversaries.mjs', import.meta.url)), '--year', '2026', '--out', full, '--issue-out', issue, '--report-url', url]);
    const report = await readFile(full, 'utf8'), summary = await readFile(issue, 'utf8');
    assert.ok(report.length > 65536);
    assert.ok(summary.length <= 12000);
    assert.ok(summary.includes(url));
    assert.match(report, /Черновик заметки/);
    assert.doesNotMatch(summary, /Черновик заметки/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
