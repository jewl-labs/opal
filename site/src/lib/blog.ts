import { getCollection } from "astro:content";

export const feed = {
  title: "Opal blog",
  description: "What Opal ships, written by the team that builds it.",
  path: "/blog/rss.xml",
};

export async function getPosts() {
  const posts = await getCollection("blog");
  return posts.sort((a, b) => b.data.date.valueOf() - a.data.date.valueOf());
}
