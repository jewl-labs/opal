# Opal website

The words used to talk about opalhq.xyz: its landing page, docs, blog and contact page. Product words the program already has, such as **Question**, **Outcome**, **Answer**, **Reviewer** and **Integrator**, are defined in the root [GLOSSARY.md](../GLOSSARY.md). This file adds the product words the site uses ahead of the program, then the site's own words.

## Language

### Product words the site uses

**Route**:
How a **Question** gets its final **Answer**, made of one or more **Steps**. Opal offers every Route; the **Integrator** picks one per Question and never builds its own.
_Avoid_: Path, strategy, pipeline, flow, mode

**Step**:
One part of a **Route**. The first Step posts an **Answer**, and each later Step can still change it during its own window.
_Avoid_: Stage, block, module, node, hop

**Key**:
A **Step** in which one key the **Integrator** names, which may be a multisig, posts the **Answer**. On its own it is also a **Route**: the one a new market usually starts on.
_Avoid_: Admin, owner, manual

**Panel**:
A **Step** in which LLMs post the **Answer**. On its own it is also a **Route**.
_Avoid_: Oracle, engine, AI

**Review**:
A **Step** in which a **Reviewer** can Veto or Overrule the posted **Answer** during its Review window.
_Avoid_: Check, approval

**Vote**:
A **Step** in which a fixed list of **Voters** picks the **Outcome**. On its own it is also a **Route**.
_Avoid_: Poll, ballot, governance

**Voter**:
One address on a **Vote**'s list, which the **Integrator** sets.
_Avoid_: Member, delegate, juror

### Landing page

**Hero**, **Problem**, **Routes**, **Integrators**, **Beyond markets**, **Trust**, **Roadmap**, **FAQ**, **Close**, **Footer**:
The landing page's sections, in that order. A section's heading on the page may differ from its name here.
_Avoid_: How it works, pinned section, timeline

**Status line**:
The line in the **Hero** that says where Opal stands: live on Solana devnet.
_Avoid_: Badge, banner, announcement

**Example Question**:
The 2028 US presidential election Question, with Outcomes Alice, Bob, Carol and Other, used wherever the site shows a Question and always labelled as an example.
_Avoid_: Demo, sample market, mock

**Question card**:
The panel in **Routes** that shows the **Example Question**'s Route, state, Answer and who decided it, changing as the visitor scrolls.
_Avoid_: State card, inspector, account view

**Dark band**:
The **Integrators** section, the only landing-page section set on **Ink**.
_Avoid_: Dark mode, dark section, Dark theme

### Look

**Ink**:
The near-black that carries all text and interface. In the **Dark theme** it is the ground instead.
_Avoid_: Black, primary, foreground

**Dark theme**:
The docs' theme of paper text on an **Ink** ground, picked with a light and dark switch that follows the system theme until a visitor chooses a theme. Only the docs have it, and **Light** stays light in it.
_Avoid_: Dark mode, Dark band, night mode

**Light**:
The opal spectrum (cyan, sky, lilac, pink, peach) as one fixed gradient. It appears only as light, in the **Stone**, the **Beam**, hover and focus, and is never a flat fill or a text colour.
_Avoid_: Brand colour, accent, rainbow

**Stone**:
The one live 3D object: a clear, cut stone that bends the **Beam** through its **Facets**, shown in the **Hero** and in **Routes**. Its fire is drawn only from **Light**.
_Avoid_: Gem, crystal, orb, scene

**Beam**:
The light that enters the **Stone** as a **Question**, white with every **Outcome** still possible, and leaves as one colour: the **Answer**.
_Avoid_: Ray, laser, signal

**Facet**:
Where one **Step** shows inside the **Stone**. A **Route** is the **Beam**'s path through its Facets.
_Avoid_: Node, face, panel

**Disc chain**:
The fallback if the **Stone** isn't good enough: a **Route** drawn as glass discs, one per **Step**, with light passing along them.
_Avoid_: Beads, coins, timeline

**Callout**:
A thin line from a **Facet** or disc to a small Geist Mono label naming it.
_Avoid_: Annotation, tooltip, pointer

**Still**:
One frame of the **Stone**, drawn once and shown to visitors who prefer reduced motion.
_Avoid_: Poster, snapshot

**Stand-in**:
The CSS gradient of **Light** shown where the **Stone** can't run.
_Avoid_: Fallback, placeholder

### Contact page

**Channel**:
One way to reach the team, shown as a card on the Contact page.
_Avoid_: Social, link, contact method
