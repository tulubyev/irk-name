import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
function decodeXml(value) {
  return value.replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, entity) => {
    if (entity[0] !== '#') return entities[entity.toLowerCase()];
    const n = entity[1].toLowerCase() === 'x' ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
    return String.fromCodePoint(n);
  });
}
export function sitemapLocations(xml) {
  return [...xml.matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/g)].map(match => decodeXml(match[1]));
}

/** Формирует текстовую карту из уже созданных файлов @astrojs/sitemap. */
export async function writeTextSitemap(directory, site = 'https://irk.name') {
  const files = (await readdir(directory)).filter(name => /^sitemap-\d+\.xml$/.test(name)).sort();
  if (!files.length) throw new Error('Не найдены XML-файлы карты сайта');
  const origin = new URL(site).origin;
  const urls = new Set();
  for (const file of files) {
    const xml = await readFile(join(directory, file), 'utf8');
    for (const value of sitemapLocations(xml)) {
      const url = new URL(value);
      if (url.origin !== origin || url.username || url.password || url.search || url.hash) throw new Error(`Недопустимый URL в ${file}`);
      urls.add(url.href);
    }
  }
  if (!urls.size) throw new Error('Карта сайта пуста');
  const contents = [...urls].sort().join('\n') + '\n';
  if (urls.size > 50_000 || Buffer.byteLength(contents, 'utf8') > 50 * 1024 * 1024) throw new Error('sitemap.txt превышает допустимый размер');
  await writeFile(join(directory, 'sitemap.txt'), contents, 'utf8');
  return urls.size;
}

export default function textSitemap() {
  return {
    name: 'text-sitemap',
    hooks: {
      'astro:build:done': async ({ dir, logger }) => {
        const count = await writeTextSitemap(fileURLToPath(dir));
        logger.info(`Создан sitemap.txt: ${count} URL`);
      },
    },
  };
}
