# Opal website: design

How the website looks, reads and behaves, and why. A PR that changes the design updates this file.

## Voice

- **Positioning.** Opal is "a programmable resolution engine for markets on Solana". For now the site targets prediction and other markets: write for market founders, and leave DAOs, awards sites and other uses to the FAQ.
- **Write like Linear, Stripe and Privy.** Sell what the founder achieves, and leave how it works to the docs. Use short, declarative headings, plain words and the idea before the mechanics. A card's title makes a claim, and its line adds the consequence instead of restating it. Keep titles to one line at desktop widths. Use examples a founder would believe, not ones any careful market already handles, such as an unstated time zone.
- **Defined terms** are lowercase on the landing page and the blog, and capitalised in the docs.

## Colour

- **Ink and Light.** Ink is for text and controls, with light blue for Contact buttons and pale lilac for docs buttons. Light is the opal spectrum, whose five colours are in `src/styles/tokens.css`. It appears only as light: in the Hero artwork, glass reflections, the reflections on clear buttons, the code block's top edge in the Dark band, the glow on the leader dots in Questions, hover and focus. It is never a flat fill or a text colour.
- **The Dark theme.** Only the docs have one: paper text on an Ink ground, picked with a light and dark switch that follows the system theme until the visitor chooses. Light stays light there too.

## Type

Basic Sans (`--font-display`) sets headings, navigation and controls: 600 for buttons and navigation, 700 for headings. The kit has no 500. Its [Adobe kit](https://use.typekit.net/dxs8xrg.css) is the only font not self-hosted. Alegreya Sans (`--font-body`) sets prose, and Geist Mono (`--font-mono`) code, handles and small technical labels, self-hosted through Fontsource in `src/styles/tokens.css`. A button that shows a Channel's handle sets it in Geist Mono at 400, the one exception to Basic Sans 600 on buttons.

Alegreya is preloaded in `Base.astro`, and `tokens.css` has fallback faces sized to Alegreya and to Basic Sans's bold, so text nearly always keeps its line breaks while the fonts load. A rare shift at a line's edge is accepted: making Alegreya `optional` would rule it out, but a slow first visit would then keep the fallback throughout.

## Icons

Every icon on the website and in the docs, including X, Telegram and GitHub, comes from Hugeicons Free Stroke (`@hugeicons/core-free-icons`). Path-only icons are registered in `src/lib/icons.ts` and used as `<StrokeIcon name="book" />` beside a label. The 24-unit viewBox and 1.5 stroke scale with the text and inherit its colour. The Vite plugin in `astro.config.mjs` routes Starlight's icons through the same renderer, and `src/pages/icons/[name].svg.ts` serves them as CSS masks. Icons are decorative: an icon-only link or button has its own accessible name.

## Motion

Animations and transitions use explicit cubic Bézier curves, unless an interaction calls for another easing. The page scrolls normally, and nothing is pinned or scrubbed. Under reduced motion nothing moves: moving artwork shows its Still, the Glass cards show in place, the Question stream stands still, feedback stays static and scrolling stays native.

## Interaction

Focus is one treatment everywhere: a ring in the text colour with Light's glow, set in `tokens.css`. A press always answers: links and post rows dim to `--press-dim`, Buttons press in, and Contact cards edge in Ink. Only Contact cards respond to hover; navigation, Buttons and the rest never do. Selected text inverts, Ink on white and paper on Ink, in the site and both docs themes. Navigation and buttons have no hover underlines, and inline links stay underlined.

## Tokens

[`src/styles/tokens.css`](src/styles/tokens.css) names the shared values:

- **Colour.** Ink, paper, the blue and lilac tints, Light and its focus glow, hairlines (`--hairline`, `--hairline-strong`, `--hairline-ink`, drawn with `--rule` and `--rule-ink`), text, fills and edges on the Dark band (`--on-ink-*`, `--fill-ink-*`), the shared frosted glass (`--glass-*`) and the docs' gray ramp.
- **Type.** `--text-2xs` to `--text-4xl`, with `--text-lg` as the reading size, and three fluid roles: `--text-lead`, `--text-section` for section headings and `--text-page` for a page's heading.
- **Space.** `--space-1` to `--space-12` in quarter rems, and the fluid gaps `--space-stack`, `--space-section-half`, `--space-section` and `--space-page-top`.
- **Dimensions and radii.** `--wrap`, `--measure` for prose, `--logo-compact` for the docs logo, `--tap` for the smallest tap target, `--control` for buttons and disclosures, `--hairline-width`, and `--radius-xs` to `--radius-card`, `--radius-pill` and `--radius-round`.
- **Motion and feedback.** `--ease`, the browser's ease written out, `--ease-out` for feedback and reveals, `--press-dim`, and `--focus-width`, `--focus-ring` and `--glow-light` for anything that draws its own focus ring. The ring's colour is written as `var(--focus-ring, var(--ink))` where the outline is drawn: a custom property that holds another resolves it where it's declared, so a section's `--focus-ring` wouldn't reach it.

A value gets a token when it's shared or names a decision. A fluid value tuned to one component's layout, the geometry of a piece of artwork, the colours inside an illustration such as the Glass panes, and a component's own glass recipe stay in that component, named at the top of its style when it has several parts, as in `Button.astro`. Prose spacing in `em` stays relative to its text.

## Shared components

- `Base.astro` for every page outside the docs: head, nav, skip link and the right Footer.
- `Nav.astro` and `nav-links.ts` for the header, and `DocsSiteTitle.astro` and `DocsNav.astro` for the docs header: the Opal logo linked home, then the same links.
- `Button.astro` for every pill link, in its clear, `contact`, `docs` and `handle` variants.
- `StrokeIcon.astro` and `src/lib/icons.ts` for icons, and `channels.ts` for the Channels.
- `Footer.astro` for both Footers, which picks the full one on the landing page.
- `GlassCard.astro` for Glass cards and `PostDate.astro` for a post's date.

## Pages

Every page has a title, a description and a share image, and is built on `Base.astro`, which gives it the nav, the skip link and the Footer: the full Footer with the Founder's note on the landing page, the Quiet Footer everywhere else. The docs are the exception: Starlight lays them out, with the shared nav links in its header and no Footer, and each docs page sets its title and description in its frontmatter, with the share image from `astro.config.mjs`. A review page kept off the public site, like the Artwork review, passes `noindex` to `Base.astro` and is filtered out of the sitemap in `astro.config.mjs`.

Links within the site carry no file extension: a post is at `/blog/hello-world`, never `hello-world.md`. Artwork is WebP, compressed with `cwebp` and sized to how large it shows. The share image is a JPEG, because not every link preview reads WebP. The site sets no cookies and shows no consent banner.

The [logo](public/opal.svg) and [Hero artwork](public/hero.webp) come from the design team; new assets do too.

## Sections

### Header

Blog and Docs stay visible beside a single primary action, Contact us, linking to Contact. The header is one translucent surface with Ink lettering and faint edge reflections, and the page shows through its blur without switching colours on scroll. On phones a 44px tap target surrounds the smaller Contact us pill, with blur disabled too. The logo is static, its focus ring stays visible and a single tap goes home. Clear glass catches a little Light at the sides. Blue and lilac glass have a darker edge of the same colour so the outline stays visible. The top highlight and inset shadow are consistent across all three.

The docs header is the exception, kept minimal and readable: the logo, filled in the theme's text colour, and the same links as plain text, with no Contact us pill.

### Hero

The devnet Explorer link sits above the two-line heading, and just below it a line says what Opal takes on, breaking after "its payout,". On narrow phones the heading scales down with the screen, so it stays on two lines down to 320px, with or without the Adobe kit. Actions stay in the header. The static joined drops sit above the copy on phones and to its upper right on wider screens, with their space reserved before the image loads.

### Problem

Problem sets out, on white in three Glass cards under one heading, that every market rebuilds resolution: from scratch, with no room for a bug, and again once it outgrows its first setup. It never promises that Opal makes rules clear or always finds a conclusive Answer. The cards sit in an even row on wide screens and stack below, with their text starting level and nothing overlapping. Each rises into place once as it enters view, in reading order, and its Light comes up after it.

### Routes

Routes sells the choice: the Integrator decides who calls each market, so one integration runs every kind of market. It says what that achieves rather than how a Route works, and it names and compares no Route. It says every or each Question, never any, because a Question can end Void. Beside the copy, on screens 900px and wider, sits the Routes mark's Still; narrower, the copy and the stream carry the section alone.

Under the copy, the Question stream shows the range: markets of every kind that live prediction markets list, from five-minute crypto prices to elections, with no real people, teams or companies. Its rows drift at a constant, linear speed, the one exception to Bézier easing, only while in view, and a button pauses them. It shows no Question's states: Pending, Answered and Resolved belong in the docs.

### Integrators

Integrators opens the Dark band. It says the Integrator creates a Question in its market's own transaction, links the docs with the lilac docs Button, and shows the call in TypeScript and Rust behind a two-option language switch, TypeScript first. Both snippets follow the generated client and the program exactly and name the same Route, the Reviewed panel, highlighted. The code wraps inside its frame rather than scrolling the page sideways, and its top edge catches Light.

### Questions

Questions explains what a builder writes in a Specification: a title, its Outcomes and the rules, each beside its own glass pane, and says the Question records the Specification's hash so the rules can't change. Leader lines run from each pane to its explanation. On screens 700px and wider, the panes start stacked and open apart once as the section enters view, with the explanations in place throughout. Under reduced motion and on phones they show open, and on phones each pane sits small beside its heading. The section ends with a clear button that opens the Example Question's JSON Specification in a modal dialog, which scrolls inside itself and closes with Escape, its close button or a click outside.

### FAQs

The FAQs are native disclosures on the Dark band, separated by hairlines only, with no cards or joined shapes. One opens at a time. The answer eases open and shut along with the icon, with space reserved for the tallest answer at the current width, so opening, switching and closing answers leave the page's scroll position and the edge of the Dark band unchanged, including under rapid reversals. One answer stands in for a Trust section: it says Questions and Answers are recorded on Solana, the panel works offchain after checking the Specification's hash, and it links the public program and workflow. Routes not yet in the program are named as planned.

### Footer

The Founder's note is unsigned. The supplied Wordmark is a static, decorative background, set a little larger than the Footer, which crops it. On smaller screens it's centred in the full Footer, cropped evenly at the sides once it reaches its minimum width. The Quiet Footer centres it both ways, fades it into the page at the top and bottom, and draws no line above it. Text over it keeps full Ink contrast. Only the handles and icons are links. The icons are grouped under Opal and Nitish in both Footers, on the right in the full Footer and on the left in the Quiet Footer, at every width.

### Contact

The Channels are shared from `src/components/channels.ts`. Contact leads with Telegram and email; the Footer puts email before Telegram. On phones those buttons stack close together at their natural widths, and as the screen narrows, the heading, note and button pair get more space between them if height allows. Contact cards press in, and lift on a soft glow of Light under a hovering pointer, which a press overrides. The email card copies its address wherever it's clicked and says so beside its icon.

### Blog

The index lists posts newest first, each row a single link that rings as a whole on focus and dims when pressed. With no posts, it says the first is coming and keeps the RSS feed. A post opens with a link back to the Blog and sets its body at `--measure`, with nothing after it but the Quiet Footer.

## Designing a section

This is how the Hero, Problem and Routes reached their current design:

1. **Words before layout.** Settle the copy with the reviewer before building. Each section has one job and never repeats another: the Hero says what Opal is, Problem why resolution is hard, Routes that the founder decides how each market is answered.
2. **Take only what a reference is cited for.** From the design study, take the element named, such as the Glass card, and not its copy or layout. Before choosing a layout, look at how sites like Privy and Stripe lay out the same kind of content on desktop and phone.
3. **Lay out from the content.** Parallel points get equal weight: an even row on wide screens, a stack with clear gaps on phones, and a layout of their own in between, such as a wide card with its title beside its line. Cards that carry text never overlap or stagger. Text lines up across cards with a shared grid (subgrid), not fixed heights.
4. **Look before pushing.** Check the page in a browser at 375, 820, 1024 and 1440px wide, mid-animation and at rest, with no horizontal overflow.
