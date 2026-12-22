# Opal website: agent guide

`README.md` in this folder describes the site, its layout, and how to build and deploy it. `DESIGN.md` holds how it looks, reads and behaves: read the parts that cover what you're changing before you change it.

## Working here

- Start from the ticket you were given. If it's a sub-issue, read its parent spec too. The program's specs don't apply here.
- Use the words in `GLOSSARY.md` as written, and never the ones it lists under _Avoid_. The program's words, such as Question and Answer, are defined in the root `GLOSSARY.md`.
- Reach for a token in `src/styles/tokens.css` and a shared component before writing a literal value or restyling a component's parts. `DESIGN.md` lists both.
- A change to the design, the words or a decision updates `DESIGN.md`, `GLOSSARY.md` or the spec issue in the same PR.
- Don't deploy by hand or ask for Cloudflare access. Merging deploys; a PR gets a preview.
- Don't change the Founder's note in the Footer without Nitish's approval.

## Claims

- Never call Opal an oracle.
- Never say "audited" until an audit report exists.
- Never mention a bonded, dispute-and-token-vote Route, and never suggest Integrators can compose their own Routes.
- Name Routes the program doesn't have yet as planned.

## When the program changes

The docs and the landing page describe only what the program does. When a program change alters how Integrators use Opal, update in the same PR:

- the docs in `src/content/docs/docs/`;
- the TypeScript and Rust snippets in Integrators, against `workflow/answer-question/opal-client/` and `anchor/programs/opal/src/`;
- the Example Question's Specification in `src/components/example-question.json`, which must stay valid, within the program's limits, with as many Outcomes as the snippets' `outcomeCount`;
- the FAQ answers, especially on the Fee, Void and when a posted Answer is final.

## Before opening a PR

Run `npm run build` and `npm run links`. There are no tests, so also check in a browser:

- the landing page, Blog, a post, Contact and the docs in both themes at 375, 820, 1024 and 1440px, with no horizontal overflow, including long code lines and tables in the docs;
- the keyboard journey: the skip link first, a visible focus ring on every link and control, and the logo going home;
- press feedback with a single tap to activate, and hover only where `DESIGN.md` allows it;
- reduced motion, and the page with the Adobe kit blocked;
- each page's title, description and share image, and the RSS feed.
