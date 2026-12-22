# Opal: agent guide

`README.md` describes the repository, how the workflow answers, and how to build, test and run Opal. For work in `site/`, `site/AGENTS.md` replaces the Working here, Code, Tests and Words sections of this file; the rest still applies.

## Working here

- Run `anchor build` from `anchor/` after any program change, before running tests: the workflow and Demo tests load the compiled programs from `anchor/target/`. Commit the IDL it rewrites in `anchor/idls/opal.json`, and run `cargo fmt`.
- After the IDL changes, run `bun run generate-client` and `bun run generate-bindings` from `workflow/answer-question/`.
- Run the CRE CLI only through the package scripts in `workflow/answer-question/` (`bun run generate-bindings`, `bun run runner`, `bun run cre <command>`), which build the fork in `cre-cli/`. A released `cre` refuses Opal's IDL.
- The workflow runs in CRE's QuickJS runtime, which has no `node:crypto`, `crypto.subtle` or `Buffer`.
- Never deploy `opal_test_caller`. Deploy with `anchor deploy --program-name opal`.
- Creating a Question on every Route must fit in 700 bytes of a legacy transaction, so an Integrator can create its market in the same transaction. If a change breaks the test in `workflow/answer-question/tests/creation.test.ts`, shrink the change. Ask before raising the budget.

## Code

- One file and one handler per instruction, under `anchor/programs/opal/src/instructions/`.
- Effect v4 is used only in `demo/worker/` and `demo/tests/`.
- If you have a Solana or Anchor skill, use it. Where it disagrees with this file, such as on writing tests in Rust, this file wins.

## Tests

- Test through public surfaces only: the program's instructions, accounts and events, a workflow run, the Worker's HTTP handler and the rendered UI. Don't write unit tests.
- Program and workflow tests are TypeScript, in `workflow/answer-question/tests/` (Bun, LiteSVM). Demo tests are in `demo/tests/` (Vitest).
- Test refusals, security checks and state that Integrators or the workflow rely on, not trivia. A new case is usually a row in an existing table. A new Route goes in `ROUTES` in `workflow/answer-question/tests/chain.ts`; the suite doesn't typecheck until it's there.

## Words

`GLOSSARY.md` holds the program's words. Use its terms in code, tests, issues and PRs, never a synonym it lists under _Avoid_. If a concept you need isn't there, say so rather than inventing a word. `site/GLOSSARY.md` is the website's, and may name Routes or Steps the program doesn't have yet: program work never takes a word from it.

## Keeping the docs true

A PR that changes how something works also updates what describes it: `README.md`, `GLOSSARY.md`, and the spec issue if there is one. If it changes how Integrators use Opal, it also updates the docs and landing page in `site/`.

Put what you learn about this project in the repo or an issue, not in an agent's private memory.

## Issues and PRs

- Issues live on `jewl-labs/opal`. A clone's `origin` is usually a fork with issues turned off, so pass `-R jewl-labs/opal` to `gh`.
- A larger change has a spec issue whose sub-issues are its tickets, linked with GitHub's native sub-issues and blocked-by dependencies. If you're given a sub-issue, read its parent too.
- Triage labels: `needs-triage`, `needs-info`, `ready-for-agent` (fully specified, an agent can do it alone), `ready-for-human` and `wontfix`.
- To close an issue, comment the reason first, then close it: on an issue that's already closed, `gh issue close --comment` drops the comment silently.
- Push branches to your fork and open PRs against `jewl-labs/opal`.
