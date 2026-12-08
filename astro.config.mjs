// @ts-check
import { defineConfig } from 'astro/config';
import mdx from '@astrojs/mdx';
import expressiveCode from 'astro-expressive-code';
import { pluginLineNumbers } from '@expressive-code/plugin-line-numbers';
import tailwindcss from '@tailwindcss/vite';
import remarkBreaks from 'remark-breaks';
import remarkMath from 'remark-math';
import rehypeSlug from 'rehype-slug';
import rehypeAutolinkHeadings from 'rehype-autolink-headings';
import rehypeKatex from 'rehype-katex';

export default defineConfig({
  site: 'https://wjlee611.github.io',
  output: 'static',
  trailingSlash: 'never',
  build: { format: 'file' },
  // The dev toolbar floats over the page and interferes with view-transition
  // snapshots during development; not needed here.
  devToolbar: { enabled: false },
  // Prefetch every internal link on hover; `clientPrerender` upgrades the
  // prefetch to a full Speculation Rules prerender where supported, so the
  // next page is ready before the click (flicker-free navigation).
  prefetch: { prefetchAll: true, defaultStrategy: 'hover' },
  experimental: { clientPrerender: true },
  integrations: [
    expressiveCode({
      plugins: [pluginLineNumbers()],
      defaultProps: { showLineNumbers: false },
      // Code blocks follow the site's `.dark` class instead of the OS setting.
      themes: ['github-light', 'github-dark'],
      useDarkModeMediaQuery: false,
      themeCssSelector: (theme) => (theme.type === 'dark' ? '.dark' : ':root:not(.dark)'),
      styleOverrides: {
        codeFontFamily: 'var(--font-mono)',
        codeFontSize: '0.875rem',
        borderRadius: '0px',
        borderColor: 'var(--line)',
      },
    }),
    mdx(),
  ],
  vite: { plugins: [tailwindcss()] },
  markdown: {
    // Astro 7 enables smart punctuation by default, but the legacy (Next.js)
    // build did not. Smart punctuation rewrites "--" to an en dash, which
    // changes heading slugs (e.g. "--org" -> "org") and would break heading-id
    // parity with the live site, so it is turned off here. GFM stays built in.
    smartypants: false,
    remarkPlugins: [remarkBreaks, remarkMath],
    rehypePlugins: [
      rehypeSlug,
      [rehypeAutolinkHeadings, { properties: { className: ['anchor'] } }],
      rehypeKatex,
    ],
  },
});