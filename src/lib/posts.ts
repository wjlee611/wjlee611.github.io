import { getCollection } from 'astro:content';
import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc';

dayjs.extend(utc);

const byDateDesc = (a: { data: { date: Date } }, b: { data: { date: Date } }) =>
  b.data.date.valueOf() - a.data.date.valueOf();

const byIdAsc = (a: { id: string }, b: { id: string }) =>
  a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

/** Every non-draft post, newest first. */
export const getPosts = async () => {
  const posts = await getCollection('posts', (p) => !p.data.draft);
  return posts.sort(byDateDesc);
};

/** Every category, sorted by id ascending. */
export const getCategories = async () => {
  const categories = await getCollection('categories');
  return categories.sort(byIdAsc);
};

/** Posts whose id starts with `<category>/`, newest first. */
export const getCategoryPosts = async (category: string) => {
  const posts = await getPosts();
  return posts.filter((p) => p.id.startsWith(`${category}/`));
};

/** Formats a date in UTC: `YYYY-MM-DD` or `YYYY-MM-DD / HH:mm`. */
export const formatDate = (date: Date, withTime = false) =>
  dayjs(date).utc().format(withTime ? 'YYYY-MM-DD / HH:mm' : 'YYYY-MM-DD');

/** Rough reading time from the raw MDX body: 200 words per minute, at least 1. */
export const readingMinutes = (body: string) => {
  const words = body.split(/\s+/u).filter((word) => word.length > 0).length;
  return Math.max(1, Math.ceil(words / 200));
};

export const postHref = (post: { id: string }) => `/blog/${post.id}`;
export const categoryHref = (id: string) => `/blog/${id}`;