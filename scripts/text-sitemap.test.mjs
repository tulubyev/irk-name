import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sitemapLocations, writeTextSitemap } from './text-sitemap.mjs';
import { checkBuiltSite } from './check-seo.mjs';

test('text sitemap contains each XML URL once in a stable order', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'irk-sitemap-'));
  try {
    await writeFile(join(dir, 'sitemap-0.xml'), '<urlset><url><loc>https://irk.name/z/</loc></url><url><loc>https://irk.name/a/</loc></url></urlset>');
    await writeFile(join(dir, 'sitemap-1.xml'), '<urlset><url><loc>https://irk.name/a/</loc></url></urlset>');
    assert.equal(await writeTextSitemap(dir), 2);
    assert.equal(await readFile(join(dir, 'sitemap.txt'), 'utf8'), 'https://irk.name/a/\nhttps://irk.name/z/\n');
    await writeFile(join(dir, 'sitemap-0.xml'), '<urlset><url><loc>https://other.example/</loc></url></urlset>');
    await assert.rejects(writeTextSitemap(dir), /Недопустимый URL/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('XML entities are decoded before comparing sitemap URLs', () => {
  assert.deepEqual(sitemapLocations('<urlset><loc>https://irk.name/a&amp;b/</loc></urlset>'), ['https://irk.name/a&b/']);
});

test('SEO check detects a missing URL and duplicates in the text sitemap', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'irk-sitemap-check-'));
  try {
    await writeFile(join(dir, 'sitemap-0.xml'), '<urlset><url><loc>https://irk.name/a/</loc></url><url><loc>https://irk.name/b/</loc></url></urlset>');
    await writeFile(join(dir, 'sitemap.txt'), 'https://irk.name/a/\nhttps://irk.name/a/\n');
    const result = await checkBuiltSite(dir);
    assert.ok(result.issues.some(i => i.includes('повторяющиеся URL')));
    assert.ok(result.issues.some(i => i.includes('отсутствует URL https://irk.name/b/')));
  } finally { await rm(dir, { recursive: true, force: true }); }
});
