import type { APIRoute } from "astro";
import { feedDescription, feedTitle, getPosts } from "../../lib/blog";

// RSS 2.0, written by hand: @astrojs/rss only escapes its fields from its
// latest minor on, which the site's pinning rule doesn't install.
const escape = (text: string) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");

export const GET: APIRoute = async ({ site }) => {
  const blog = new URL("/blog", site).href;
  const self = new URL("/blog/rss.xml", site).href;

  const items = (await getPosts()).map((post) => {
    const link = new URL(`/blog/${post.id}`, site).href;
    const content = post.rendered?.html;
    return `
    <item>
      <title>${escape(post.data.title)}</title>
      <link>${link}</link>
      <guid isPermaLink="true">${link}</guid>
      <pubDate>${post.data.date.toUTCString()}</pubDate>
      <description>${escape(post.data.description)}</description>${
        content ? `\n      <content:encoded>${escape(content)}</content:encoded>` : ""
      }
    </item>`;
  });

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:content="http://purl.org/rss/1.0/modules/content/">
  <channel>
    <title>${feedTitle}</title>
    <link>${blog}</link>
    <description>${feedDescription}</description>
    <language>en</language>
    <atom:link href="${self}" rel="self" type="application/rss+xml"/>${items.join("")}
  </channel>
</rss>
`;

  return new Response(xml, { headers: { "Content-Type": "application/rss+xml; charset=utf-8" } });
};
