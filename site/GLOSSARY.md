# Opal website

The words used to talk about opalhq.xyz: its landing page, docs, blog and contact page. Product words the program already has, such as **Question**, **Outcome**, **Answer**, **Reviewer**, **Integrator**, **Route**, **Step**, **Panel** and **Review**, are defined in the root [GLOSSARY.md](../GLOSSARY.md). So is the **Trusted attester**, the **Route** on which one address the Integrator names, the **Attester**, posts the Answer; the site calls it that, not "key". This file adds the product words the site uses ahead of the program, then the site's own words.

## Language

### Product words the site uses

**Vote**:
A **Step** in which a fixed list of **Voters** picks the **Outcome**. On its own it is also a **Route**.
_Avoid_: Poll, ballot, governance

**Voter**:
One address on a **Vote**'s list, which the **Integrator** sets.
_Avoid_: Member, delegate, juror

### Landing page

**Hero**, **Problem**, **Routes**, **Integrators**, **Questions**, **FAQs**, **Footer**:
The landing page's sections, in that order: three on white, three on the **Dark band**, then white again for the **Footer**. A section's heading on the page may differ from its name here.
_Avoid_: How it works, pinned section, timeline, roadmap, close

**Status line**:
The link above the **Hero** heading to Opal's deployment on Solana devnet in Explorer.
_Avoid_: Badge, banner, announcement

**Questions**:
The section that shows what a builder writes in the Specification: its title, Outcomes and rules, each on a **Glass pane** beside its explanation. Each Outcome has a name and an optional description. It also says the Question records the Specification's hash.
_Avoid_: Anatomy, schema, specification section

**Glass pane**:
A frosted, tilted sheet in **Questions** that sketches one part of the Specification. The three stack like layers, title above Outcomes above rules, joined to their explanations by leader lines.
_Avoid_: Glass layer, card, slide

**Example Question**:
“See an example question” at the end of **Questions** opens the JSON Specification for the first goal in the 2030 World Cup final. Its four Outcomes match the count in the TypeScript and Rust snippets. The docs use the 2028 US presidential election with Outcomes Alice, Bob, Carol and Other. Label each example as such. The **Question stream** shows short example questions with no visible label: they read as examples on their own, and assistive tech hears them as example markets.
_Avoid_: Demo, sample market, mock

**Dark band**:
The one continuous stretch of **Ink** on the landing page, from **Integrators** through **Questions** to the **FAQs**.
_Avoid_: Dark mode, dark section, Dark theme

**FAQs**:
The questions that close the **Dark band**, each a disclosure that closes the previous answer when it opens. Routes not yet in the program are named here as planned.
_Avoid_: FAQ, Questions, roadmap

**Founder's note**:
Nitish's short, unsigned invitation in the landing page's **Footer**, over the **Wordmark**, with the Telegram and email **Channels**. Nitish approves its wording.
_Avoid_: Close, call to action, testimonial

**Quiet Footer**:
The **Footer** on every page but the landing page and the docs: the Opal and Nitish **Channel** icons, on the left, over the **Wordmark**, centred and faded into the page at its top and bottom, without the **Founder's note**. The docs have no Footer.
_Avoid_: Mini footer, compact footer

### Look

**Ink**:
The near-black used for text and controls on white. Contact buttons use Ink labels on light blue and docs buttons use Ink on pale lilac. In the **Dark theme** it is the ground instead.
_Avoid_: Black, primary, foreground

**Dark theme**:
The docs' theme of paper text on an **Ink** ground, picked with a light and dark switch that follows the system theme until a visitor chooses a theme. Only the docs have it, and **Light** stays light in it.
_Avoid_: Dark mode, Dark band, night mode

**Light**:
The opal spectrum (cyan, sky, lilac, pink, peach) as one fixed gradient. It appears only as light, in the **Hero** artwork, glass reflections, the reflections on clear buttons, the code block's top edge in the **Dark band**, hover and focus, and is never a flat fill or a text colour.
_Avoid_: Brand colour, accent, rainbow

**Question stream**:
The rows of frosted pills under the **Routes** copy, each the question of an example market of a different kind. The rows drift past each other while in view, stop with a pause button and stand still under reduced motion. They carry no visible label: the questions read as examples on their own, and assistive tech hears them as example markets.
_Avoid_: Marquee, ticker, carousel

**Glass card**:
A frosted card with a soft edge that catches **Light** from its upper corner and glows warm along its foot, after the cards in the design study. The **Problem** sets out its three points in them.
_Avoid_: Bubble, pill, tile

**Still**:
One frame that stands in for moving artwork. For the **Routes mark** it is the resting pose, shown while it loads, if playback fails and under reduced motion.
_Avoid_: Poster, snapshot

**Routes mark**:
The prerendered glass drops that move apart and join into the mark, kept on the **Artwork review**. **Routes** shows only its **Still**, beside the copy on wide screens. It plays once while at least half of it is in view, pauses when it leaves and rests on its last frame, which matches its **Still**. Scrolling never drives it.
_Avoid_: Metaballs, logo animation, scroll animation

**Wordmark**:
The glass render of the word Opal, without the mark or any page text, set large and pale behind the **Footer** and the **Quiet Footer**, a little larger than either, which crops it. It stays still.
_Avoid_: Logo, footer image

**Artwork review**:
The page at `/artwork/` where designers judge the **Routes mark** and the **Wordmark** in a browser. It is left out of the navigation, the sitemap and search engines.
_Avoid_: Demo page, playground

### Contact page

**Channel**:
One way to reach the team, shown as a card on the Contact page: Telegram and email first, then Opal and Nitish on X, then GitHub. The email card copies its address rather than opening a mail app. The **Footer** groups the icons under Opal and Nitish. The landing page also shows email followed by Telegram under the **Founder's note**.
_Avoid_: Social, link, contact method

### Demo

**Demo**:
The interactive web app at `demo.opalhq.xyz` where visitors run live **Questions** across Opal's **Routes** on Solana devnet.
_Avoid_: Playground, sandbox, simulator
