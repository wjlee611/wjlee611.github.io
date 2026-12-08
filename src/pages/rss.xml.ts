import type { APIRoute } from 'astro';
import rss from '@astrojs/rss';
import { getPosts, postHref } from '../lib/posts';

export const GET: APIRoute = async (context) => {
  const posts = await getPosts();

  return rss({
    title: '웅덩이',
    description: 'wjlee611의 블로그',
    site: context.site,
    // Keep item links without a trailing slash, matching the site's URLs.
    trailingSlash: false,
    customData: '<language>ko</language>',
    items: posts.map((post) => ({
      title: post.data.title,
      description: post.data.description,
      pubDate: post.data.date,
      link: postHref(post),
      categories: post.data.tags,
    })),
  });
};
