# Opal website: agent guide

The website for opalhq.xyz: an Astro site with a landing page, docs at `/docs`, a blog at `/blog` and a Contact page at `/contact`.

## Spec and words

[jewl-labs/opal#60](https://github.com/jewl-labs/opal/issues/60) specifies the site, and its sub-issues are the tickets. Read #60 and the ticket before starting work. The program's spec, #33, doesn't apply here.

[`GLOSSARY.md`](GLOSSARY.md) in this folder holds the site's words. Use them as written, and avoid the words it lists under _Avoid_. Product words the program already has, such as Question and Answer, are defined in the root [`GLOSSARY.md`](../GLOSSARY.md). When a change alters a decision, update #60 or this folder's glossary in the same PR.

## Rules

- **Ink and Light.** All text and interface is Ink. Light is the opal spectrum, whose five colours are in `src/styles/tokens.css`. It appears only as light: in the Stone, the Beam, hover and focus. It is never a flat fill or a text colour.
- **The Dark theme.** Only the docs have one: paper text on an Ink ground, picked with a light and dark switch that follows the system theme until the visitor chooses a theme. Light stays light there too, never a fill or a text colour.
- **Type.** Use Basic Sans for headings and display type, Alegreya Sans for body copy and interface text, and Geist Mono for Callouts and code. The main site and Starlight share `--font-display`, `--font-body` and `--font-mono` in `src/styles/tokens.css`. Basic Sans loads through the [Adobe Fonts kit](https://use.typekit.net/dxs8xrg.css). Alegreya Sans and Geist Mono are self-hosted.
- **Defined terms.** Write them in lowercase on the landing page and the blog. Capitalise them in the docs and on the Question card.
- **Claims.** Never call Opal an oracle. Never say "audited" until an audit report exists. Never mention a bonded, dispute-and-token-vote route, and never suggest Integrators can compose their own Routes.
- **Docs follow the program.** The docs describe only what the program does. A program PR that changes how Integrators use Opal updates the docs and landing page in the same PR.
- **Motion.** The page scrolls normally. The only pinned section is Routes. Under reduced motion nothing moves: the Stone becomes the Still, with no smooth scrolling or scrubbing.
- **One scene.** The Stone is the only WebGL scene on the site.
- **Privacy.** No cookies and no consent banner.
- **Every page** has a title, a description and a share image. Build pages on `src/layouts/Base.astro`, which also gives them the nav, the skip link and the Footer. The docs are the exception: Starlight lays them out, with the shared nav links from `src/components/nav-links.ts` in its header and no Footer, and each docs page sets its title and description in its frontmatter, with the share image from `astro.config.mjs`.

## The Stone gate

The Stone is built first, as a prototype on a preview link, and nothing else on the landing page is built until the founder has judged it at phone and desktop sizes. If it fails, the Disc chain replaces it in both places it appears, the Hero and Routes. Don't build Routes or the Hero's final form around the Stone before that verdict.

## Hosting

Cloudflare Workers serves the built site, as `wrangler.jsonc` sets out. `.github/workflows/site-ci.yml` builds the site and checks its links on every PR commit. `.github/workflows/site-cd.yml` ships it: a push to `main` deploys to opalhq.xyz, and a PR gets a preview link in a comment. It needs two repository secrets, `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`.

Push site branches to `jewl-labs/opal`, not to a fork: GitHub gives a fork's PR no secrets, so it gets no preview.

## Checks

Every PR runs the same workflow, which builds the whole site and checks every link in it. Run the same thing locally before pushing:

```bash
npm install
npm run build
npm run links
```

There are no unit tests and, for now, no end-to-end tests. The built site is the one test target, and every PR is reviewed by eye on its preview link.

Before opening a PR that changes what a page looks like or says, run the design skill's checks (`taste-skill:design-taste-frontend`) on the built page, passing `--root dist`:

- **Copy:** `copy-lint.mjs`.
- **Layout at every width:** `assets/layout/check.mjs` and `consistency.mjs`, at 1440, 1024, 820, 768 and 390.
- **Accessibility:** focus, the skip link, names and contrast, as `consistency.mjs` reports them.
- **Speed:** `perf.mjs`.

Read the screenshots too, and fix what they show. Where the skill and #60 disagree, #60 wins. The skill's dealt palettes, heroes, photographs and its ban on violet don't apply: the look is Ink and Light, and Light includes lilac.
