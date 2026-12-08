// @ts-check
import { defineConfig } from 'astro/config';
import mdx from '@astrojs/mdx';
import svelte from '@astrojs/svelte';
import expressiveCode from 'astro-expressive-code';
import { pluginLineNumbers } from '@expressive-code/plugin-line-numbers';
import tailwindcss from '@tailwindcss/vite';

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
});