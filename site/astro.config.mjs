import { defineConfig } from "astro/config";
import starlight from "@astrojs/starlight";
import { feed } from "./src/lib/feed.ts";

export default defineConfig({
  site: "https://opalhq.xyz",
  output: "static",
  integrations: [
    starlight({
      title: "Opal",
      description: "How to integrate Opal: create a Question, read its Answer and settle your market.",
      favicon: "/favicon.svg",
      // The site has its own pages outside /docs, so Starlight shouldn't claim
      // the 404 route for all of them.
      disable404Route: true,
      head: [
        { tag: "link", attrs: { rel: "preconnect", href: "https://use.typekit.net", crossorigin: "anonymous" } },
        { tag: "link", attrs: { rel: "stylesheet", href: "https://use.typekit.net/dxs8xrg.css" } },
        { tag: "meta", attrs: { property: "og:image", content: "https://opalhq.xyz/share.png" } },
        { tag: "meta", attrs: { property: "og:image:width", content: "1200" } },
        { tag: "meta", attrs: { property: "og:image:height", content: "630" } },
        { tag: "meta", attrs: { name: "twitter:site", content: "@opal_hq" } },
        {
          tag: "link",
          attrs: { rel: "alternate", type: "application/rss+xml", title: feed.title, href: feed.path },
        },
      ],
      social: [{ icon: "github", label: "Opal on GitHub", href: "https://github.com/jewl-labs/opal" }],
      customCss: [
        "./src/styles/tokens.css",
        "./src/styles/docs.css",
      ],
      components: {
        SocialIcons: "./src/components/DocsNav.astro",
        ThemeSelect: "./src/components/DocsThemeSwitch.astro",
      },
      sidebar: [
        { label: "Overview", link: "/docs/" },
        {
          label: "Integrating",
          items: [
            "docs/create-a-question",
            "docs/specification",
            "docs/read-a-question",
          ],
        },
        {
          label: "How Opal works",
          items: ["docs/question-lifecycle", "docs/admin-and-fee"],
        },
      ],
      expressiveCode: {
        themes: ["github-dark", "github-light"],
        styleOverrides: { borderRadius: "0.75rem" },
      },
    }),
  ],
});
