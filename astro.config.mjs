import { defineConfig } from 'astro/config';
import sitemap from '@astrojs/sitemap';
import textSitemap from './scripts/text-sitemap.mjs';

export default defineConfig({
  site: 'https://irk.name',
  trailingSlash: 'always',
  integrations: [
    // служебные страницы (и закрытая памятная /soctrud/) в карту сайта не попадают
    sitemap({ filter: (page) => !page.includes('/predlozhit/spasibo/') && !page.includes('/registraciya/') && !page.endsWith('/404/') && !page.includes('/soctrud/') }),
    textSitemap(),
  ],
});
