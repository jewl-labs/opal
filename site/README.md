# Opal website

The website at [opalhq.xyz](https://opalhq.xyz): an Astro site with a landing page, the docs at `/docs`, a blog at `/blog` and a Contact page at `/contact`. Its words are in [`GLOSSARY.md`](GLOSSARY.md), and the program's words it uses, such as Question and Answer, in the root [`GLOSSARY.md`](../GLOSSARY.md). How it looks and reads, and why, is in [`DESIGN.md`](DESIGN.md).

## Local Development

From `site/`, with Node 24 and npm, which the site uses with `package-lock.json`:

```
npm install
npm run dev
```

Before pushing, run what CI runs: a build of the whole site, then a check of every link in it.

```
npm run build
npm run links
```

The site has no unit or end-to-end tests. The built site is the one test target, and every PR is reviewed by eye on its preview.

## Layout

- `src/pages/`: the landing page, Contact, the Blog and the Artwork review, a page kept off the public site. `src/pages/icons/[name].svg.ts` serves icons as CSS masks.
- `src/content/docs/docs/`: the docs, as Markdown. Starlight lays them out, and `astro.config.mjs` sets their sidebar.
- `src/content/blog/`: the posts, as Markdown, each with a title, a description and a date.
- `src/layouts/Base.astro`: the layout of every page outside the docs, with the head, nav, skip link and Footer.
- `src/components/`: the landing page's sections and the shared components.
- `src/styles/tokens.css`: the site's shared values, which the docs load too. `docs.css` maps them onto Starlight's colours.
- `src/lib/`: the icon registry, the Adobe kit's address, the feed and the blog helpers.
- `public/`: the logo, the Hero artwork, the share image and the Hugeicons licence.

## Fonts and Icons

Prose is set in Alegreya Sans and code, handles and technical labels in Geist Mono, both self-hosted through Fontsource. Headings and controls are set in Basic Sans, the one font loaded from Adobe Fonts, in both `Base.astro` and Starlight's head.

Icons come from [Hugeicons Free Stroke](https://github.com/hugeicons/hugeicons), whose [MIT notice](public/hugeicons-license.txt) ships with the build. Register an icon in `src/lib/icons.ts` and use it as `<StrokeIcon name="book" />`.

## Hosting

Cloudflare Workers serves the built site, as `wrangler.jsonc` sets out.

- `.github/workflows/site-ci.yml` builds the site and checks its links on every PR commit, and keeps the built files for a day.
- `.github/workflows/site-preview.yml` runs after Site CI passes on a PR and uploads those files as the PR's preview, linked in a comment it shares with Demo Preview through `.github/scripts/update-preview-comment.sh`.
- `.github/workflows/site-cd.yml` deploys `main` to opalhq.xyz on every push.

A PR from a fork gets no secrets, so Site CI builds without them. Site Preview always runs `main`'s copy of itself, with the secrets, and runs none of the PR's code. It gives a PR a preview only if the PR's author can push to `jewl-labs/opal`, which it asks GitHub directly, because a PR's `author_association` can't see private org membership. Deploys and previews need two repository secrets, `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`.

A new page goes live by merging it: an Astro page at `/x` that builds and passes the link check is deployed to opalhq.xyz/x.
