# Opal website: agent guide

The website for opalhq.xyz: an Astro site with a landing page, docs at `/docs`, a blog at `/blog` and a Contact page at `/contact`.

## Tickets and words

Start from the ticket you were given: read it, and if it is a sub-issue, read its parent spec too. A task may have no spec. The program's specs don't apply here.

[`GLOSSARY.md`](GLOSSARY.md) in this folder holds the site's words. Use them as written, and avoid the words it lists under _Avoid_. Product words the program already has, such as Question and Answer, are defined in the root [`GLOSSARY.md`](../GLOSSARY.md). When a change alters a decision, update the ticket's spec if it has one, or this folder's glossary, in the same PR.

## Rules

- **Ink and Light.** Use Ink for text and controls, with light blue for Contact buttons and pale lilac for docs buttons. Light is the opal spectrum, whose five colours are in `src/styles/tokens.css`. It appears only as light: in the Hero artwork, glass reflections, the reflections on clear buttons, the code block's top edge in the Dark band, the glow on the leader dots in Questions, hover and focus. It is never a flat fill or a text colour.
- **The Dark theme.** Only the docs have one: paper text on an Ink ground, picked with a light and dark switch that follows the system theme until the visitor chooses a theme. Light stays light there too, never a fill or a text colour.
- **Type.** Use Basic Sans (`--font-display`) for headings, navigation and controls. The [Adobe kit](https://use.typekit.net/dxs8xrg.css) is the only exception to self-hosting. Load it in both `Base.astro` and Starlight's head. Use 600 for buttons and navigation and 700 for headings. The kit has no 500. Self-host Alegreya Sans (`--font-body`) for prose and Geist Mono (`--font-mono`) for code, handles and small technical labels through Fontsource in `src/styles/tokens.css`. Keep Alegreya's preload in `Base.astro` and the fallback faces in `tokens.css`, sized to Alegreya and to Basic Sans's bold, so text nearly always keeps its line breaks while the fonts load. A rare shift at a line's edge is accepted: making Alegreya `optional` would rule it out, but a slow first visit would then keep the fallback throughout.
- **Icons.** Use [Hugeicons Free Stroke](https://github.com/hugeicons/hugeicons/blob/main/README.md) from `@hugeicons/core-free-icons`. Keep its [MIT notice](public/hugeicons-license.txt) in the build. Register path-only icons in `src/lib/icons.ts` and use `<StrokeIcon name="book" />` beside a label. The 24-unit viewBox and 1.5 stroke scale with the text and inherit its colour. Icons are decorative. Give an icon-only link or button its own accessible name. Use this package exclusively across the website and docs, including X, Telegram and GitHub. The Vite plugin routes Starlight icons through the same renderer. CSS masks come from `src/pages/icons/[name].svg.ts`. Check keyboard focus, press and single-tap activation with reduced motion and in both docs themes.
- **Defined terms.** Write them in lowercase on the landing page and the blog. Capitalise them in the docs.
- **Positioning.** Opal is "a programmable resolution engine for markets on Solana". For now the site targets prediction and other markets: write for market founders, and leave DAOs, awards sites and other uses to the FAQ.
- **Brand assets.** Use the design team's [logo](public/opal.svg) from opal-mockup.vercel.app/assets/logo.svg and [Hero artwork](public/hero.webp) extracted from page 1 of the design study. Ask the team for new assets.
- **Claims.** Never call Opal an oracle. Never say "audited" until an audit report exists. Never mention a bonded, dispute-and-token-vote route, and never suggest Integrators can compose their own Routes.
- **Docs follow the program.** The docs describe only what the program does. A program PR that changes how Integrators use Opal updates the docs and landing page in the same PR.
- **Motion.** Use explicit cubic Bézier curves for animations and transitions by default. Choose another easing only when the interaction calls for it. The page scrolls normally and nothing is pinned or scrubbed. Under reduced motion nothing moves: moving artwork shows its Still, the Glass cards show in place, the Question stream stands still, feedback stays static and scrolling stays native.
- **Problem and Routes.** Problem sets out, on white in three Glass cards under one heading, that every market rebuilds resolution: from scratch, with no room for a bug, and again once it outgrows its first setup. It never promises that Opal makes rules clear or always finds a conclusive Answer. The cards sit in an even row on wide screens and stack below, with their text starting level and nothing overlapping. Each rises into place once as it enters view, in reading order, and its Light comes up after it. Routes sells the choice: the Integrator decides who calls each market, so one integration runs every kind of market. It says what that achieves rather than how a Route works, and it names and compares no Route. Say every or each Question, never any: a Question can end Void. Beside the copy on screens 900px and wider sits the Routes mark's Still; narrower, the copy and the stream carry the section alone. Under the copy, the Question stream shows the range: markets of every kind that live prediction markets list, from five-minute crypto prices to elections, with no real people, teams or companies. Its rows drift at a constant, linear speed, the one exception to Bézier easing, only while in view, and a button pauses them. It shows no Question's states: Pending, Answered and Resolved belong in the docs.
- **Privacy.** No cookies and no consent banner.
- **Every page** has a title, a description and a share image. Build pages on `src/layouts/Base.astro`, which also gives them the nav, the skip link and the Footer: the full Footer with the Founder's note on the landing page, and the Quiet Footer everywhere else. The docs are the exception: Starlight lays them out, with the shared nav links from `src/components/nav-links.ts` in its header and no Footer, and each docs page sets its title and description in its frontmatter, with the share image from `astro.config.mjs`. A review page kept off the public site, like the Artwork review, passes `noindex` to `Base.astro` and is filtered out of the sitemap in `astro.config.mjs`.

## Design system

[`src/styles/tokens.css`](src/styles/tokens.css) names the site's shared values, and the docs load it too. Reach for a token before writing a value:

- **Colour.** Ink, paper, the blue and lilac tints, Light and its focus glow, hairlines (`--hairline`, `--hairline-strong`, `--hairline-ink`, drawn with `--rule` and `--rule-ink`), text, fills and edges on the Dark band (`--on-ink-*`, `--fill-ink-*`), the shared frosted glass (`--glass-*`) and the docs' gray ramp, which `src/styles/docs.css` maps onto Starlight's colours in both themes.
- **Type.** `--text-2xs` to `--text-4xl`, with `--text-lg` as the reading size, and three fluid roles: `--text-lead`, `--text-section` for section headings and `--text-page` for a page's heading.
- **Space.** `--space-1` to `--space-12` in quarter rems, and the fluid gaps `--space-stack`, `--space-section-half`, `--space-section` and `--space-page-top`.
- **Dimensions and radii.** `--wrap`, `--measure` for prose, `--logo-compact` for the docs logo, `--tap` for the smallest tap target, `--control` for buttons and disclosures, `--hairline-width`, and `--radius-xs` to `--radius-card`, `--radius-pill` and `--radius-round`.
- **Motion and feedback.** `--ease`, the browser's ease written out, `--ease-out` for feedback and reveals, `--press-dim`, and `--focus-width`, `--focus-ring` and `--glow-light` for anything that draws its own focus ring. Write the ring's colour as `var(--focus-ring, var(--ink))` where the outline is drawn: a custom property that holds another resolves it where it is declared, so a section's `--focus-ring` wouldn't reach it.

Add a token when a value is shared or names a decision. A fluid value tuned to one component's layout, the geometry of a piece of artwork, the colours inside an illustration such as the Glass panes, and a component's own glass recipe stay in that component, named at the top of its style when it has several parts, as in `Button.astro`. Prose spacing in `em` stays relative to its text.

Share these components rather than restyling their parts:

- `Base.astro` for every page outside the docs: head, nav, skip link and the right Footer.
- `Nav.astro` and `nav-links.ts` for the header, and `DocsSiteTitle.astro` and `DocsNav.astro` for the docs header: the Opal logo linked home, then the same links.
- `Button.astro` for every pill link, in its clear, `contact`, `docs` and `handle` variants.
- `StrokeIcon.astro` and `src/lib/icons.ts` for icons, and `channels.ts` for the Channels.
- `Footer.astro` for both Footers, which picks the full one on the landing page.
- `GlassCard.astro` for Glass cards and `PostDate.astro` for a post's date.

Focus is one treatment everywhere: a ring in the text colour with Light's glow, set in `tokens.css`. A press always answers: links and post rows dim to `--press-dim`, Buttons press in, and Contact cards edge in Ink. Only Contact cards respond to hover, and navigation, Buttons and the rest never do. Selected text inverts, Ink on white and paper on Ink, in the site and both docs themes.

Links within the site never carry a file extension: a post is at `/blog/hello-world`, never `hello-world.md`. Serve artwork as WebP, compressed with `cwebp`, and size it to how large it shows. The share image is a JPEG, because not every link preview reads WebP.

## Blog

A post is a Markdown file in `src/content/blog` with a title, a description and a date. The index lists posts newest first, each row a single link that rings as a whole on focus and dims when pressed, and with no posts it says the first is coming and keeps the RSS feed. A post opens with a link back to the Blog and sets its body at `--measure`, with nothing after it but the Quiet Footer. Write defined terms in lowercase.

## Header and Hero

Keep Blog and Docs visible beside a single primary action, Contact us, linking to Contact. Keep one translucent surface with Ink lettering and faint edge reflections. Let the page show through the blur without switching colours on scroll. Keep navigation and buttons free of hover underlines. Keep inline links underlined and keyboard focus visible. On phones keep a 44px tap target around the smaller Contact us pill. Check it with blur disabled too. Keep the logo static. Check that its focus ring stays visible and a single tap goes home. Use `src/components/Button.astro` for every pill link. Clear glass catches a little Light at the sides. Give blue and lilac glass a darker edge of the same colour so the outline stays visible. Keep the top highlight and inset shadow consistent across all three. The docs are the exception: to keep them minimal and readable, their header shows the logo, filled in the theme's text colour, and the same links as plain text, with no Contact us pill.

Keep the devnet Explorer link above the two-line heading, and say just below it what Opal takes on, breaking that line after "its payout,". On narrow phones the heading scales down with the screen, so it stays on two lines down to 320px, with or without the Adobe kit. Leave actions in the header. Place the static joined drops above the copy on phones and to its upper right on wider screens. Reserve their space before the image loads. Check both layouts with the Adobe kit blocked.

## Designing a section

Work in this order on a new or reworked section. It is how the Hero, Problem and Routes reached their current design.

- **Words before layout.** Settle the copy with the reviewer before building. Give each section one job and never repeat what another section says: the Hero says what Opal is, Problem why resolution is hard, Routes that the founder decides how each market is answered.
- **Write like Linear, Stripe and Privy.** Sell what the founder achieves, and leave how it works to the docs. Use short, declarative headings, plain words and the idea before the mechanics. A card's title makes a claim, and its line adds the consequence instead of restating it. Keep titles to one line at desktop widths. Use examples a founder would believe, not ones any careful market already handles, such as an unstated time zone.
- **Take only what a reference is cited for.** From the design study, take the element named, such as the Glass card, and not its copy or layout. Before choosing a layout, look at how sites like Privy and Stripe lay out the same kind of content on desktop and phone.
- **Lay out from the content.** Give parallel points equal weight: an even row on wide screens, a stack with clear gaps on phones, and a layout of their own in between, such as a wide card with its title beside its line. Never overlap or stagger cards that carry text. Line text up across cards with a shared grid (subgrid), not fixed heights.
- **Look before pushing.** Check the page in a browser at 375, 820, 1024 and 1440px wide, both mid-animation and at rest, with no horizontal overflow.

## Integrators and Questions

Integrators opens the Dark band. It says the Integrator creates a Question in its market's own transaction, links the docs with the lilac docs Button, and shows the call in TypeScript and Rust behind a two-option language switch, TypeScript first. Both snippets follow the generated client and the program exactly and name the same Route, the Reviewed panel, highlighted. Check them against `workflow/answer-question/opal-client/` and `anchor/programs/opal/src/` whenever the program changes. The code wraps inside its frame rather than scrolling the page sideways, and its top edge catches Light.

Questions explains what a builder writes in a Specification: a title, its Outcomes and the rules, each beside its own glass pane, and says the Question records the Specification's hash so the rules can't change. Leader lines run from each pane to its explanation. On screens 700px and wider, the panes start stacked and open apart once as the section enters view, with the explanations in place throughout. Under reduced motion and on phones they show open, and on phones each pane sits small beside its heading. The section ends with a clear button that opens the Example Question's JSON Specification in a modal dialog, which scrolls inside itself and closes with Escape, its close button or a click outside. Keep that JSON a valid Specification, within the program's limits, with as many Outcomes as the snippets' `outcomeCount`.

## FAQs, Footer and Contact

Keep the FAQs as native disclosures on the Dark band, separated by hairlines only, with no cards or joined shapes. Open one at a time. Ease the answer open and shut along with the icon. Reserve space for the tallest answer at the current width. Opening, switching and closing answers must leave the page scroll position and the edge of the Dark band unchanged. Check rapid reversals, switching between long and short answers and keyboard focus under the sticky header. Check every answer against the docs whenever the program changes, especially the Fee, Void, and when a posted Answer is final. One answer stands in for a Trust section: it says Questions and Answers are recorded on Solana, the panel works offchain after checking the Specification's hash, and it links the public program and workflow. Keep it. Name Routes not yet in the program as planned.

Keep the Founder's note unsigned. Don't change it without Nitish's approval. Use the supplied Wordmark as a static, decorative background, set a little larger than the Footer, which crops it. On smaller screens, center it in the full Footer and crop the sides evenly once it reaches its minimum width. The Quiet Footer centers it both ways, fades it into the page at the top and bottom, and draws no line above it. Keep text over it at full Ink contrast. Only the handles and icons are links. Group the icons under Opal and Nitish in both Footers, at every width on the right in the full Footer and on the left in the Quiet Footer.

Share the Channels in `src/components/channels.ts`. Lead with Telegram and email on Contact. In the Footer, put email before Telegram. On phones, stack those buttons close together at their natural widths. As the screen narrows, give the heading, note and button pair more space between them if height allows. A button that shows a Channel's handle, like the Footer's direct Channels, sets it in Geist Mono at 400: the one exception to Basic Sans 600 on buttons. Keep focus visible on all links. Give Contact cards and FAQs press feedback. Contact cards also lift on a soft glow of Light under a hovering pointer, which a press overrides. The email card copies its address wherever it is clicked and says so beside its icon.

## Hosting

Cloudflare Workers serves the built site, as `wrangler.jsonc` sets out. `.github/workflows/site-ci.yml` builds the site and checks its links on every PR commit, and keeps the built files for a day. `.github/workflows/site-cd.yml` deploys `main` to opalhq.xyz on every push. `.github/workflows/site-preview.yml` runs after Site CI passes on a PR and uploads those built files as the PR's preview, linked in a preview comment shared with Demo Preview via `.github/scripts/update-preview-comment.sh`. GitHub gives a PR from a fork no secrets, so Site CI builds without them, and Site Preview, which runs `main`'s copy of itself with the secrets, runs none of the PR's code. A PR gets a preview only if its author can push to `jewl-labs/opal`, which Site Preview asks GitHub for directly, because a PR's `author_association` can't see private org membership. Deploys and previews need two repository secrets, `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`.

A page wanted "at opalhq.xyz/x" means an Astro page at `/x` that shows up in the build and passes the link check: this workflow deploys it. Don't deploy by hand or ask for Cloudflare access unless someone asks for a live link.

## Dependencies

The site uses npm with `package-lock.json`, not pnpm or Bun. Pin every dependency exactly (`npm install --save-exact`), at the newest patch of the minor before the latest. Three take the latest minor, still pinned exactly: `wrangler`, because older minors bring in a `ws` that `npm audit` flags, `@astrojs/sitemap`, because older minors bring in a `zod` that `npm audit` flags, and `@astrojs/rss`, because older minors don't escape feed fields ([GHSA-8j5q-mfj2-5q9q](https://github.com/advisories/GHSA-8j5q-mfj2-5q9q)).

## Checks

Every PR runs the same workflow, which builds the whole site and checks every link in it. Run the same thing locally before pushing:

```bash
npm install
npm run build
npm run links
```

There are no unit tests and, for now, no end-to-end tests. The built site is the one test target, and every PR is reviewed by eye on its preview link. Before opening a PR, check:

- Headings, prose, controls and code at 375, 820, 1024 and 1440px on the landing page, Blog, a post, Contact and the docs in both themes, with no horizontal overflow, including long lines of code and tables in the docs.
- The keyboard journey on each: the skip link first, a visible focus ring on every link and control, and the logo going home.
- Press feedback on touch with a single tap to activate, and hover only where this guide allows it.
- Reduced motion, and the page with the Adobe kit blocked.
- Each page's title, description and share image, and the RSS feed.
- No new literal colour, type size, space, radius or hairline where a token fits.
