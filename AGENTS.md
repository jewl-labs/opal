# Opal: agent guide

## Tickets and specs

Work is tracked in GitHub issues on `jewl-labs/opal`, and this repo names none of them as the current spec. A larger change has a spec issue: its user stories, then the implementation and testing decisions. Its sub-issues are the tickets, each blocked by the tickets it builds on. Several specs can be open at once, and a task may have no spec at all. Start from the ticket you were given: read it, and if it is a sub-issue, read its parent spec too.

When a change alters a decision, update the ticket's spec if it has one, and `README.md` or `GLOSSARY.md`, in the same PR, so they stay true. If it changes how Integrators use Opal, also update the website's docs and landing page in `site/` in the same PR, so opalhq.xyz never describes a program that no longer exists.

## Website

The website for opalhq.xyz lives in `site/`. Its words are in `site/GLOSSARY.md`, and its rules are in `site/AGENTS.md`. For website work, read those rather than the rest of this file. Program work doesn't touch `site/`, except under the rule above.

## Demo

The **Demo** app (`demo.opalhq.xyz`) lives in `demo/`; see `demo/README.md` for local development and deployment. It uses the program's words from the root `GLOSSARY.md` and the **Demo** term from `site/GLOSSARY.md`. Effect v4 is scoped to `demo/worker/` and `demo/tests/`. The Demo uses npm with `package-lock.json`. Pin every dependency exactly (`npm install --save-exact`), at the newest patch of the minor before the latest. `happy-dom` and `zod` take the latest minor, still pinned exactly, because older minors carry advisories that `npm audit` flags: an SSRF in `happy-dom` (GHSA-c8p4-j97h-3vg8), and memory exhaustion in `zod` validating oversized collections (GHSA-mrhx-c7xc-m3w5), fixed from 4.6.6.

## Project knowledge

Keep what you learn about this project in the repo, not in an agent's private memory, so every agent works from the same facts and their changes are reviewed: a rule or decision in this file, `site/AGENTS.md`, `README.md` or a glossary, and open work or a bug in a GitHub issue. Agent memory is only for how a person likes to work across projects.

## Agent skills

- **Issue tracker:** GitHub Issues on the upstream repo `jewl-labs/opal`, not the fork. See `docs/agents/issue-tracker.md`.
- **Branches and PRs:** push branches to your fork, the `origin` remote, never to `jewl-labs/opal`, and open each PR from the fork against `jewl-labs/opal`. CI, CodeRabbit and the site preview all run on a PR from a fork. The Demo preview runs only when the PR's author can push to `jewl-labs/opal`.
- **Triage labels:** the five defaults, `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human` and `wontfix`. See `docs/agents/triage-labels.md`.
- **Domain docs:** the program's words are in the root `GLOSSARY.md`, and the website's in `site/GLOSSARY.md`. The website uses the program's words as written. Program work doesn't take words from `site/GLOSSARY.md`: the site may announce Routes or Steps the program doesn't have yet. See `docs/agents/domain.md`.
- **Solana:** load the `solana-finance:solana` skill for every Solana or Anchor task, including program code, the tests, `Anchor.toml` and Solana clients, and follow it unless this file says otherwise.

## Code

Write idiomatic code, following the Solana skill: for example, one file and one handler function per instruction. Remove dead code, but don't compress code at the cost of idiom or clarity. Comment only where the code can't say what it does or why on its own.

Keep creating a Question within 700 bytes of a legacy transaction on every Route, with a separate creator and payer and every optional field set, so an Integrator can create its market in the same transaction. The test "creation on every Route fits in 700 bytes of a legacy transaction" in `workflow/answer-question/tests/creation.test.ts` checks it. Keep that test whatever spec is open. It iterates `ROUTES` in `workflow/answer-question/tests/chain.ts`, the tests' one list of Routes with their Steps and Fees, which a new Route doesn't typecheck without. Changing the budget is a decision: update this rule and `README.md` in the same PR, rather than only the test.

Generate the workflow's bindings and run CRE's simulator only through the package scripts in `workflow/answer-question/`, such as `bun run generate-bindings` and `bun run runner`, which build Opal's fork of the CRE CLI, or in the container built from `workflow/Dockerfile`, which compiles the forked CRE CLI directly in its Go builder stage. Released CLIs refuse Opal's IDL, because its enums carry data (smartcontractkit/cre-cli#649). Keep this rule until Opal goes back to a released CLI.

## Testing

Write only integration and end-to-end tests, never unit tests. Two suites test the repository through public surfaces, never internal functions on their own:

- `workflow/answer-question/tests/` (Bun): tests the Opal program and the CRE workflow on LiteSVM, with `main.ts` running in CRE's test runtime and reporting through Chainlink's mock forwarder. Write the program's tests here in TypeScript, rather than in Rust as the Solana skill says, testing the program's instructions, accounts, and events or a workflow run from an Attempt request event to the report landing.
- `demo/tests/` (Vitest): tests the Demo Worker and React UI on LiteSVM across every **Route** and **Step**, sending HTTP requests through the Worker's request handler `handleRequestWithLayer` with in-memory Turnstile, Arweave and rate-limit services, and driving the rendered UI.

Test only what matters: refusals, security checks, and state that Integrators or the workflow rely on. Skip trivial cases, like a setting being changeable. Keep tests and their helpers short: a new case is a row in an existing table, or a Route in `ROUTES`, before it is a new test.
