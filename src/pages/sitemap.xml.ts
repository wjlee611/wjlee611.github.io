import type { APIRoute } from 'astro';
import {
  categoryHref,
  formatDate,
  getCategories,
  getPosts,
  postHref,
} from '../lib/posts';

// Hand-rolled sitemap (no @astrojs/sitemap): absolute URLs without `.html`
// and without trailing slashes, matching the site's canonical URLs. The 404
// page is deliberately not listed.
export const GET: APIRoute = async (context) => {
  const site = context.site;
  if (!site) {
    return new Response('`site` is not configured in astro.config', {
      status: 500,
    });
  }

  const [posts, categories] = await Promise.all([getPosts(), getCategories()]);

  const urls: Array<{ loc: string; lastmod?: string }> = [
    { loc: '/' },
    { loc: '/blog' },
    { loc: '/blog/posts' },
  ];
  for (const category of categories) {
    urls.push({ loc: categoryHref(category.id) });
  }
  for (const post of posts) {
    urls.push({ loc: postHref(post), lastmod: formatDate(post.data.date) });
  }
  urls.push(
    { loc: '/arkhive' },
    { loc: '/arkhive/privacy' },
    { loc: '/arkhive/beta' },
  );

  const entries = urls
    .map(({ loc, lastmod }) => {
      const absolute = new URL(loc, site).href;
      return [
        '  <url>',
        `    <loc>${absolute}</loc>`,
        ...(lastmod ? [`    <lastmod>${lastmod}</lastmod>`] : []),
        '  </url>',
      ].join('\n');
    })
    .join('\n');

  const xml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    entries,
    '</urlset>',
    '',
  ].join('\n');

  return new Response(xml, {
    headers: { 'Content-Type': 'application/xml; charset=utf-8' },
  });
};
