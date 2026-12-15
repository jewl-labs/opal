import { fileURLToPath } from "node:url";
import { defineConfig } from "astro/config";
import sitemap from "@astrojs/sitemap";
import starlight from "@astrojs/starlight";
import { adobeKit } from "./src/lib/fonts.ts";
import { feed } from "./src/lib/feed.ts";

export default defineConfig({
  site: "https://opalhq.xyz",
  output: "static",
  // Starlight imports its icon renderer directly, outside the component overrides.
  vite: {
    plugins: [
      {
        name: "opal-starlight-icons",
        enforce: "pre",
        resolveId(source, importer) {
          if (source === "../user-components/Icon.astro" && importer?.includes("/@astrojs/starlight/")) {
            return fileURLToPath(new URL("./src/components/StrokeIcon.astro", import.meta.url));
          }
        },
      },
    ],
  },
  integrations: [
    // Starlight adds its own sitemap unless the site does. This one leaves out
    // the artwork review, which stays off the public site.
    sitemap({ filter: (page) => new URL(page).pathname !== "/artwork/" }),
    starlight({
      title: "Opal",
      description: "How to integrate Opal: create a Question, read its Answer and settle your market.",
      favicon: "/favicon.png",
      // The site has its own pages outside /docs, so Starlight shouldn't claim
      // the 404 route for all of them.
      disable404Route: true,
      head: [
        { tag: "link", attrs: { rel: "preconnect", href: adobeKit.origin, crossorigin: "" } },
        { tag: "link", attrs: { rel: "stylesheet", href: adobeKit.href } },
        { tag: "meta", attrs: { property: "og:image", content: "https://opalhq.xyz/share.jpg" } },
        { tag: "meta", attrs: { property: "og:image:width", content: "1200" } },
        { tag: "meta", attrs: { property: "og:image:height", content: "630" } },
        { tag: "meta", attrs: { name: "twitter:site", content: "@opal_hq" } },
        {
          tag: "link",
          attrs: { rel: "alternate", type: "application/rss+xml", title: feed.title, href: feed.path },
        },
      ],
      social: [{ icon: "github", label: "Opal on GitHub", href: "https://github.com/jewl-labs/opal" }],
      customCss: ["./src/styles/tokens.css", "./src/styles/docs.css"],
      components: {
        SiteTitle: "./src/components/DocsSiteTitle.astro",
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
            "docs/trusted-attester",
          ],
        },
        {
          label: "How Opal works",
          items: ["docs/question-lifecycle", "docs/admin-and-fee"],
        },
      ],
      expressiveCode: {
        themes: ["github-dark", "github-light"],
        // --radius-md. Expressive Code breaks its stylesheet's link on a var() here.
        styleOverrides: { borderRadius: "0.75rem" },
      },
    }),
  ],
});
