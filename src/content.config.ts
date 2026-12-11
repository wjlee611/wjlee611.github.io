import { defineCollection, z } from 'astro:content';
import { glob } from 'astro/loaders';

// Shared frontmatter schema for both posts and category index pages.
// `tags` may arrive as null or contain null items (YAML `- ` with no value);
// the transform normalizes it to a clean string[].
const sharedSchema = z.object({
  title: z.string(),
  description: z.string().default(''),
  icon: z.string().optional(),
  image: z.string().optional(),
  tags: z
    .array(z.string().nullable())
    .nullable()
    .default([])
    .transform((t) => (t ?? []).filter((x) => !!x)),
  draft: z.boolean().default(false),
  date: z.coerce.date(),
});

// Individual posts: id is exactly `<category>/<file>` (NO slugify), e.g.
// `flutter/001_installation`. `index.mdx` files are excluded here and handled
// by the `categories` collection instead.
const posts = defineCollection({
  loader: glob({
    base: './posts',
    pattern: ['**/*.mdx', '!**/index.mdx'],
    generateId: ({ entry }) => entry.replace(/\\/g, '/').replace(/\.mdx$/, ''),
  }),
  schema: sharedSchema,
});

// Category landing pages: only `<category>/index.mdx`; id is the first path
// segment, e.g. `flutter`.
const categories = defineCollection({
  loader: glob({
    base: './posts',
    pattern: '*/index.mdx',
    generateId: ({ entry }) => entry.replace(/\\/g, '/').split('/')[0],
  }),
  schema: sharedSchema,
});

// Portfolio projects: one MDX file per project rendered on the home page.
// Body = the project summary; optional <details> block carries the detail.
const projects = defineCollection({
  loader: glob({ base: './src/content/projects', pattern: '*.mdx' }),
  schema: z.object({
    name: z.string(),
    icon: z.string().optional(), // e.g. '/images/icon_arkhive.png'; absent → placeholder
    period: z.string(), // verbatim, e.g. '2023.01 ~ '
    active: z.boolean().default(false),
    order: z.number(), // 1 = first; work → oss → school
    category: z.enum(['work', 'oss', 'school']), // work = company, oss = my open source, school = student projects
  }),
});

export const collections = { posts, categories, projects };
