import { getCollection } from "astro:content";

export const feedTitle = "Opal blog";
export const feedDescription = "What Opal ships, written by the team that builds it.";

export async function getPosts() {
  const posts = await getCollection("blog");
  return posts.sort((a, b) => b.data.date.valueOf() - a.data.date.valueOf());
}

// Dates are written as days, so they are shown in UTC to stay on the same day
// wherever the site is built.
const dayFormat = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});

export function formatDate(date: Date) {
  return dayFormat.format(date);
}
