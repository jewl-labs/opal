import rss from "@astrojs/rss";
import type { APIRoute } from "astro";
import { feed, getPosts } from "../../lib/blog";

// Feed readers don't resolve links against the site, so links and images that
// start with "/" are made absolute.
const absolute = (html: string, site: URL) =>
  html.replace(/(\s(?:href|src))="\/(?!\/)/g, `$1="${site.origin}/`);

export const GET: APIRoute = async ({ site }) =>
  rss({
    title: feed.title,
    description: feed.description,
    site: new URL("/blog", site),
    trailingSlash: false,
    items: (await getPosts()).map((post) => ({
      title: post.data.title,
      description: post.data.description,
      pubDate: post.data.date,
      link: `/blog/${post.id}`,
      content: post.rendered?.html && absolute(post.rendered.html, site!),
    })),
  });
