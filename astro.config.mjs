// @ts-check
import { defineConfig } from 'astro/config';
import mdx from '@astrojs/mdx';
import svelte from '@astrojs/svelte';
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
  integrations: [
    expressiveCode({
      plugins: [pluginLineNumbers()],
      defaultProps: { showLineNumbers: false },
    }),
    mdx(),
    svelte(),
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