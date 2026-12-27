// Проверка готового статического сайта: node scripts/check-seo.mjs [dist]
import { readFile, readdir } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sitemapLocations } from './text-sitemap.mjs';
const tags = (html, name) => [...html.matchAll(new RegExp(`<${name}\\b(?:[^>"']|"[^"]*"|'[^']*')*>`, 'gi'))].map(m => m[0]);
const attr = (tag, name) => tag.match(new RegExp(`(?:^|\\s)${name}\\s*=\\s*(["'])([\\s\\S]*?)\\1`, 'i'))?.[2];
export function inspectHtml(html, url) {
  const issues = [];
  const meta = tags(html, 'meta');
  const robots = meta.filter(t => attr(t, 'name') === 'robots').map(t => attr(t, 'content') ?? '').join(',');
  const indexable = !/\bnoindex\b/i.test(robots);
  const titles = [...html.matchAll(/<title\b[^>]*>([\s\S]*?)<\/title>/gi)].map(m => m[1].trim());
  const descriptions = meta.filter(t => attr(t, 'name') === 'description').map(t => attr(t, 'content'));
  const canonicals = tags(html, 'link').filter(t => attr(t, 'rel') === 'canonical').map(t => attr(t, 'href'));
  if (titles.length !== 1 || !titles[0]) issues.push('title: нужен один непустой заголовок');
  if (descriptions.length !== 1 || !descriptions[0]) issues.push('description: нужно одно непустое описание');
  if (canonicals.length !== 1 || (indexable && canonicals[0] !== url)) issues.push('canonical: адрес не совпадает с публичным URL');
  if (indexable && tags(html, 'h1').length !== 1) issues.push('h1: нужен один заголовок');
  for (const match of html.matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const data = JSON.parse(match[1]);
      if (!data || typeof data !== 'object' || (!data['@type'] && !data['@graph'])) issues.push('JSON-LD: отсутствует тип');
    } catch { issues.push('JSON-LD: некорректный JSON'); }
  }
  return { issues, indexable, title: titles[0], description: descriptions[0], canonical: canonicals[0] };
}
async function* walk(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(path); else yield path;
  }
}
export async function checkBuiltSite(dir = 'dist') {
  const issues = [], pages = [], sitemap = new Set(), titles = new Map(), descriptions = new Map();
  let textSitemap;
  for await (const path of walk(dir)) {
    const rel = relative(dir, path).replaceAll('\\', '/');
    if (/^sitemap.*\.xml$/.test(rel)) {
      for (const url of sitemapLocations(await readFile(path, 'utf8'))) if (!url.endsWith('.xml')) sitemap.add(url);
    }
    if (rel === 'sitemap.txt') textSitemap = (await readFile(path, 'utf8')).split(/\r?\n/).filter(Boolean);
    if (!rel.endsWith('.html')) continue;
    const route = '/' + rel.replace(/index\.html$/, '');
    const url = new URL(route, 'https://irk.name').href;
    const page = inspectHtml(await readFile(path, 'utf8'), url);
    pages.push({ ...page, path });
    issues.push(...page.issues.map(issue => `${rel}: ${issue}`));
    if (!page.indexable) continue;
    for (const [map, key, label] of [[titles, page.title, 'title'], [descriptions, page.description, 'description']]) {
      if (map.has(key)) issues.push(`${rel}: повторяется ${label} (${map.get(key)})`);
      else map.set(key, rel);
    }
  }
  if (!sitemap.size) issues.push('Sitemap пуст или отсутствует');
  if (!textSitemap?.length) issues.push('sitemap.txt пуст или отсутствует');
  else {
    const textUrls = new Set(textSitemap);
    if (textUrls.size !== textSitemap.length) issues.push('sitemap.txt: повторяющиеся URL');
    for (const url of textUrls) if (!sitemap.has(url)) issues.push(`sitemap.txt: лишний URL ${url}`);
    for (const url of sitemap) if (!textUrls.has(url)) issues.push(`sitemap.txt: отсутствует URL ${url}`);
  }
  for (const page of pages) {
    if (page.indexable && !sitemap.has(page.canonical)) issues.push(`${relative(dir, page.path)}: отсутствует в sitemap`);
    if (!page.indexable && sitemap.has(page.canonical)) issues.push(`${relative(dir, page.path)}: noindex попал в sitemap`);
  }
  for (const url of sitemap) if (/^https:\/\/irk\.name\/(admin(?:\/|$)|api\/|registraciya\/|predlozhit\/spasibo\/)/.test(url)) issues.push(`Служебный URL в sitemap: ${url}`);
  return { pages: pages.length, sitemapUrls: sitemap.size, issues };
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const result = await checkBuiltSite(process.argv[2] ?? 'dist');
  console.log(`SEO: ${result.pages} HTML-страниц, ${result.sitemapUrls} URL в sitemap, проблем: ${result.issues.length}`);
  for (const issue of result.issues) console.error(issue);
  if (result.issues.length) process.exitCode = 1;
}
