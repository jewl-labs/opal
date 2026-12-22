# Opal

Opal answers Questions on Solana. An Integrator is any program that creates Questions: usually a prediction-market venue that settles its markets on the Answers, but it can also be a DAO or an awards site. Opal holds no market funds.

The program's words, such as Question, Route and Step, are defined in [`GLOSSARY.md`](GLOSSARY.md).

## Repository Layout

- [`anchor/`](anchor/): the Opal program, and `opal-test-caller`, a test-only program that stands in for an Integrator's. The program's IDL is committed at `anchor/idls/opal.json`.
- [`workflow/answer-question/`](workflow/answer-question/): the CRE workflow that answers Attempt requests, the Solana Kit client generated from the IDL in `opal-client/`, which the tests, devnet tooling and Demo import, the workflow's bindings in `generated/`, the devnet tooling in `devnet/`, and the tests of the program and the workflow in `tests/`.
- [`cre-cli/`](cre-cli/): a git submodule holding Opal's fork of the CRE CLI, as [Opal's Fork of the CRE CLI](#opals-fork-of-the-cre-cli) describes.
- [`demo/`](demo/): the Demo at [demo.opalhq.xyz](https://demo.opalhq.xyz), a React UI and a Cloudflare Worker. See [`demo/README.md`](demo/README.md).
- [`site/`](site/): the website at [opalhq.xyz](https://opalhq.xyz), with the docs. See [`site/README.md`](site/README.md).

## Docs

How to integrate Opal is at [opalhq.xyz/docs](https://opalhq.xyz/docs): [creating a Question](https://opalhq.xyz/docs/create-a-question/), [the Specification](https://opalhq.xyz/docs/specification/), [reading a Question and knowing when to settle](https://opalhq.xyz/docs/read-a-question/), [the Trusted attester](https://opalhq.xyz/docs/trusted-attester/), [the Question lifecycle](https://opalhq.xyz/docs/question-lifecycle/), and [the Admin and the Fee](https://opalhq.xyz/docs/admin-and-fee/). The docs live in [`site/src/content/docs/`](site/src/content/docs/). A change to how Integrators use Opal updates them in the same PR.

This README is for contributors: how the workflow answers, and how to build, test and run Opal.

## The CRE Workflow Answers Each Attempt Request

The TypeScript CRE workflow in `workflow/answer-question/` turns each `AttemptRequested` event into a report. A report is Opal's `Report` enum, of one of three kinds:

- **An Attempt result,** carrying the request number and `picks` (`Vec<MemberPick>`), one per selected **Panel member** in slot order (`Outcome { index, confidence }` in basis points, `Unknown`, or `Failed`). Opal checks every pick against the Question's `minimum_confidence` and `threshold`: if an Outcome reaches `threshold`, Opal counts the Attempt and posts that Outcome decided by `Panel`; otherwise, if `max_votes + failed_count >= threshold`, Opal closes the request as an uncounted run; otherwise, Opal counts the Attempt and posts `Void` decided by `AttemptsExceeded` on the third counted Attempt.
- **A Specification rejected,** carrying the request number alone, when every Arweave gateway that answered had no file or served mismatched bytes, or when the Specification fails its checks. Opal counts the Attempt without calling the Panel.
- **An Uncounted run,** carrying the request number alone, when no Arweave gateway answers. Opal closes the request without counting an Attempt or moving the Attempt interval, so a new request can be made at once.

Opal ignores any report if the Question isn't Pending, the report isn't for the open request, or the Deadline has passed, and an ignored report succeeds, so the forwarder doesn't retry it. When Opal accepts a report, it emits `ReportAccepted` with the report.

What a run decides lives in one module, the Attempt run in `attempt-run.ts`, which calls no CRE function and avoids `node:crypto`, `crypto.subtle` and `Buffer`, as CRE's QuickJS runtime requires. Its host hands it the means of reaching the outside world: reading a Question and Opal's Config, the time, fetching a URL (which gives bytes, an error status or no reply), asking the selected Panel members concurrently (giving a reply, an error status, a timeout or no reply per member), and logging. Shared Panel prompt rules and dispatch live in `panel.ts`, with one adapter per Panel member: `decisions.ts` for `parallel-decisions` and `exa.ts` for `exa-decisions`. Opal's side of the report, in `opal.ts`, holds the narrow view of a Question that either generated client can fill, Panel member name encoding/decoding, the rule for when Opal would ignore a report, and each kind of report with the accounts the forwarder passes Opal. The CRE host, `main.ts`, is the workflow's entry point: it registers the log trigger, supplies the means from CRE, translates CRE's errors into plain failures and writes the report the run decides.

`workflow/` is the CRE project: `project.yaml` gives each target its Solana RPC, and `secrets.yaml` names the Vault DON secrets `parallelApiKey` (`PARALLEL_API_KEY`) and `exaApiKey` (`EXA_API_KEY`).

1. A Solana log trigger on Opal's program starts one run for each `AttemptRequested` event. The trigger, and the decoders for Opal's events and accounts, come from TypeScript bindings that `cre generate-bindings solana` generates from Opal's IDL into `workflow/answer-question/generated/`. The CLI reads IDLs from `workflow/contracts/solana/src/idl/`, where `opal.json` links to `anchor/idls/opal.json`.
2. The run reads the Question named in the event and Opal's `Config` with CRE's Solana read, `getAccountInfoWithOpts`. It stops there, with no Panel calls and no report, if Opal would ignore the report: if the Question isn't Pending, if the event's request isn't the Question's open Attempt request because it was renewed or a report for it was already accepted, or if the Question is at or past its Deadline. The run checks the Deadline against DON time from `runtime.now()`, which every node agrees on. Opal checks it against the chain's Clock when the report lands, and the two clocks can differ. If DON time is behind the chain's Clock, a run near the Deadline still calls the Panel, and Opal ignores its late report. If DON time is ahead by some number of seconds, a request made in that many seconds before the Deadline is stopped, though Opal would have counted its report.
3. It fetches the Specification from the first of the configured Arweave gateways at `<gateway>/raw/<transaction ID>`, the Question's 32-byte Arweave transaction ID as unpadded base64url. ar.io gateways serve a transaction's bytes at `/raw/`; at `/<transaction ID>` they redirect to a subdomain, and CRE's HTTP capability refuses redirects. Every node fetches the file, and the nodes must agree on its exact bytes. The run checks each gateway's bytes against the byte length and SHA-256 hash the Question records, hashing the exact bytes served with `@noble/hashes`, because CRE's QuickJS runtime has no `node:crypto` or `crypto.subtle`. A gateway that answers 404 or 410 has answered that it has no file. One that can't be reached, answers with any other error status, such as a 5xx or 429 for rate limiting, or whose answer the nodes don't agree on, hasn't answered. If a gateway hasn't answered, has no file or serves bytes that fail that check, the run tries the next gateway. If every gateway that answered had no file or served other bytes, the run reports `SpecificationRejected`, without calling the Panel, so the Attempt counts. If no gateway answered, the run reports an `UncountedRun`.
4. It decodes the matching file as UTF-8, parses it as JSON and checks it against the [Specification rules](https://opalhq.xyz/docs/specification/) and the Question's Outcome count. These checks and the byte check are in `specification.ts`, which the devnet tooling also runs before uploading a Specification. If any check fails, the run reports `SpecificationRejected`, without calling the Panel, so the Attempt counts.
5. For each selected Panel member in slot order, `askPanelMembers` in `panel.ts` builds that member's request through its adapter (`parallel-decisions` in `decisions.ts`, `exa-decisions` in `exa.ts`), or logs and marks the pick `Failed` if no adapter is registered for that member's name. `parallel-decisions` sends one `choice` question named `outcome` with instructions starting with the Title, then the rules, then `GUARD_INSTRUCTIONS`, `criteria` keyed `"0"`, `"1"`, … plus `"unknown"`, `state` holding `today` and `ask_time`, and `advanced_settings.include_excerpts` set to false. `exa-decisions` sends an Exa `/search` request (`type: "auto"`, `numResults: 10`, omitting `contents`) with `query` set to the Title and `decisions` carrying `decisionPrompt` (dates and `GUARD_INSTRUCTIONS`) and `questions.outcome` (`type: "choice"`, `instructions` set to Title and rules, and `criteria` matching `parallel-decisions`). A Specification is at most 3,200 bytes of valid UTF-8, keeping both providers' rendered questions well under their 5,000-character limit and keeping every Confidential HTTP request under 10 KB.
6. `main.ts` dispatches all Confidential HTTP requests concurrently through `ConfidentialHTTPClient.sendRequest`, each with a 25-second timeout (`PANEL_TIMEOUT_SECONDS`) and its Vault DON API key injected only via the `x-api-key` header template (`{{.parallelApiKey}}` or `{{.exaApiKey}}`), then awaits every `.result()`. A production DON lets a Confidential HTTP call run up to 90 seconds and refuses a longer timeout, while the relay in front of CRE's enclave may cut a call off at 30 seconds, so 25 seconds stays under that. The run logs every cited URL. If a member times out, can't be reached, replies with an error status, reports Exa's `DECISIONS_UNAVAILABLE` warning, or sends a malformed reply, that member's pick becomes `Failed`. The run tells a timeout and an unreachable Panel member from other failures of the Confidential HTTP call by CRE's error code, `DeadlineExceeded` or `Unavailable`, or by Go's "context deadline exceeded" or "connection refused" in the error's detail (#77). A run that fails inside CRE in any other way, such as a missing Vault secret, stops with no report, so the request can be renewed after 60 seconds without counting an Attempt. A renewal is a new Attempt request, and a Question gets at most 10, `MAX_ATTEMPT_REQUESTS` in the IDL: the request after the tenth gives it a Void Answer decided by `RequestsExceeded`.
7. Each adapter turns its parsed reply into a `MemberPick`: a refusal or `unknown` becomes `Unknown`, a valid Outcome index with its probability becomes `Outcome { index, confidence }` by flooring `probability * 10_000` to basis points (`Math.floor(Number((probability * 10_000).toFixed(9)))`), and a choice outside the Outcome indexes or missing its probability becomes `Failed`.
8. It writes `AttemptResult` with the request number and the `picks` array in slot order. Every report goes through the forwarder, listing the forwarder state, the forwarder's authority for Opal, the Question and the Config in that order, encoded with `reportCodec` from the bindings via `writeReport`.

The workflow's config, `config.devnet.json` for devnet, names the Config account, the forwarder state, the forwarder's authority for Opal, the Arweave gateways in the order the run tries them, `parallelDecisionsUrl`, and `exaSearchUrl`. The Config's address and the forwarder's authority are configured rather than derived: `@solana/addresses` derives PDAs with `crypto.subtle`, which CRE's QuickJS runtime lacks. The devnet tools check both against Opal's program ID, as [Running Opal on Devnet](#running-opal-on-devnet) describes. The workflow's name, `answer-question` in `workflow.yaml`, reaches Opal in each report's metadata as the first 10 hex characters of its SHA-256, so Opal's Config must hold that encoding.

## Building and Testing

You need:

- the Solana CLI 3.1.13 or newer (Anchor recommends 4.1.2, which CI uses);
- Anchor CLI 1.2.2, which `anchor/Anchor.toml` pins (`avm install 1.2.2 && avm use 1.2.2`);
- Bun, for the workflow and its tests (CI uses 1.3.14);
- Node 24 and npm, for the Demo and the site;
- Go, to build Opal's fork of the CRE CLI.

Clone with `--recurse-submodules`, or run `git submodule update --init` in a clone made without it, so `cre-cli/` isn't empty.

`anchor build` compiles the program for SBPF v3 with platform-tools v1.57, which brings its own Rust 1.95, so `rust-version` in `anchor/Cargo.toml` must stay at or below 1.95. Above that, `anchor build` refuses to compile the program.

From `anchor/`:

```
anchor build
anchor test
```

`anchor test` runs the tests in `workflow/answer-question/tests/`, which test the program and the workflow on the programs `anchor build` compiled, so build again after every program change. [How the Tests Run](#how-the-tests-run) describes them. The Demo's tests run on the same build; [`demo/README.md`](demo/README.md) describes them.

`anchor build` also rewrites `anchor/idls/opal.json`. Commit it with the program change: CI fails a PR whose IDL is stale.

The program's private key is `anchor/target/deploy/opal-keypair.json`. It is gitignored, and deploying to the program ID `BcyeAHKQRGdCriUcrAqT8uyZJRy9wLeA8LseBKgHu11j` needs it, so keep a copy somewhere safe.

### Question Creation Fits in 700 Bytes

An Integrator creates its market and its Question in one transaction, so neither exists without the other. A legacy transaction holds at most 1,232 bytes, so in building Opal we keep the creation transaction on every Route within 700 bytes, with a separate creator and payer and every optional field set. That leaves about 530 bytes for the Integrator's own market-creation instructions, without needing v0 transactions and address lookup tables. `create_question` takes the Route as a `RouteConfig` argument, one byte for the Route and then its Steps' configurations, and the Route's account, which costs 33 bytes of that budget, accepted for now. The test "creation on every Route fits in 700 bytes of a legacy transaction" in `workflow/answer-question/tests/creation.test.ts` checks every Route. It stays after any spec closes, and covers each new Route: like every test that runs over the Routes, it iterates `ROUTES` in `tests/chain.ts`, which a new Route doesn't typecheck without. Changing the 700-byte budget is a product decision, made in the PR that changes this section.

### Opal's Fork of the CRE CLI

Opal uses its own fork of the CRE CLI for everything it does with the CLI: generating the workflow's bindings, the simulator in the runner, and `cre login`. Released CLIs refuse an IDL with an enum whose variants carry data ([smartcontractkit/cre-cli#649](https://github.com/smartcontractkit/cre-cli/issues/649)), and Opal's has two: the `Answer` and the `RouteConfig`. The fork, the `opal` branch of [`Nitish-bot/cre-cli`](https://github.com/Nitish-bot/cre-cli), teaches the Solana TypeScript bindings generator to handle them, and is otherwise upstream `main`: v1.42.0 and three later commits. One of those moves the simulator's dependencies to versions that can still be fetched, since v1.42.0 as tagged can no longer be built from source; the others add an opt-in `--no-minify` flag and bump two dependencies. The fix is offered upstream as [smartcontractkit/cre-cli#658](https://github.com/smartcontractkit/cre-cli/pull/658), from the fork's `codex/solana-data-enums` branch, and Opal goes back to a released CLI once one includes it (#112).

The fork is a git submodule at `cre-cli/`, and the commit recorded there is the one Opal uses. Clone Opal with it:

```
git clone --recurse-submodules https://github.com/jewl-labs/opal.git
```

In a clone made without it, run `git submodule update --init`. After a pull that moves the submodule, `git submodule update` brings `cre-cli/` to the new commit; `git config submodule.recurse true`, run once, makes `git pull` do it every time.

Building the fork needs Go 1.27.3, the version its `go.mod` names; any Go from 1.21 on downloads that version itself. From `workflow/answer-question/`, `bun run build-cli` builds it into `cre-cli/cre`, and the `generate-bindings`, `cre` and `runner` scripts build it first. They and `devnet/simulator.ts` run that build, never a `cre` on PATH. Run any other CLI command through `bun run cre`, such as `bun run cre login`.

A change to the fork goes on `codex/solana-data-enums` first, so the upstream PR stays what Opal runs, and `opal` then moves to it. In Opal, `git submodule update --remote cre-cli` moves `cre-cli/` to the tip of `opal`; commit the new `cre-cli` commit.

### How the Tests Run

One suite in `workflow/answer-question/tests/` tests the program and the workflow end to end, in Bun. It runs the `opal.so` and `opal_test_caller.so` that `anchor build` compiled on LiteSVM, and reads the test caller's address, instructions and error from the IDL the build wrote to `anchor/target/idl/`, with Chainlink's mock forwarder program and its devnet state, so every report reaches Opal through the forwarder as it does on devnet. The workflow's handler in `main.ts` runs in CRE's TypeScript test runtime against the same chain. Stand-ins reply for the Arweave gateways and for Parallel, so no Parallel job is paid for, and nothing runs against devnet.

`tests/chain.ts` is the suite's one setup. `createChain` starts LiteSVM with the programs, makes the Admin Opal's upgrade authority, creates the Config and every Route's account through Opal's own instructions and sets the clock to the Ask time. It gives each test signers, an Integrator with USDC, and the means to ask a Question, request an Attempt, send a report through the mock forwarder, settle through the test caller, read a Question and the events Opal emitted, and get the error a refused transaction failed with. `ROUTES` lists every Route with its Steps and a Fee, keyed by the IDL's `RouteConfig` variants, so the suite doesn't typecheck until a new Route is in it, and every test that runs over the Routes then covers that Route. `tests/workflow.ts` runs `main.ts` on that chain: CRE's Solana read reads LiteSVM, its report write sends the report through the mock forwarder, and its HTTP calls get the replies a test chooses.

LiteSVM checks no signatures in the suite. Each signer is an address, and each transaction carries random bytes for its signatures, because CRE's test runtime needs the report write to return at once and Solana Kit signs asynchronously. Opal's signer checks still apply, as a transaction's message marks its signers.

Each file holds the tests of one kind, mostly tables run on every Route they apply to:

- `tests/refusals.test.ts`: who may sign or report, which Step each instruction needs, both sides of every time boundary, the limits on a Question's configuration, the accounts each instruction takes and the state a Question must be in. Every Opal error has a test except `InvalidReportMetadata` and `Overflow`, which no transaction can reach.
- `tests/answers.test.ts`: every way an Answer is posted, with the Answer and who decided it, when it becomes final, settling on it through the test caller and finalizing it.
- `tests/attempts.test.ts`: what Attempt requests and reports record, the reports Opal ignores, and the limit on requests.
- `tests/creation.test.ts`: the Question creation stores, the Fee it charges, creation through an Integrator's program, and the 700-byte budget.
- `tests/workflow.test.ts`: what a run reports for each kind of reply from Parallel, the runs that stop, each way a Specification can fail its check, the gateways, the Confidential HTTP request, and a CRE error or a failed report write, which fail the run.

`anchor build` also compiles `anchor/programs/opal-test-caller`, a test-only program that stands in for an Integrator's program: it forwards Opal's `create_question` unchanged through a CPI its PDA signs as the creator, so it creates Questions on every Route, posts as a Trusted attester Question's Attester through a CPI another of its PDAs signs, and settles from `Question::get_final_answer`, the read Opal's crate gives Rust Integrators, refusing until the Answer is final. Rust Integrators get that read by depending on Opal's crate from git, pinned to a commit, with its `cpi` feature; the crate pins `anchor-lang` to 1.2.2, so their programs use the same version. It must never be deployed, so deploy with `anchor deploy --program-name opal`.

The tests load Circle's devnet USDC mint, the Fee mint in every test, from a saved copy of the devnet account. Circle holds its mint authority, so tests give a payer USDC by writing its token account's balance directly. They also load devnet's wrapped SOL mint, to give a treasury the wrong token, and Chainlink's mock forwarder program and its devnet state account. To refresh the forwarder from devnet, run from `workflow/answer-question/tests/fixtures/`:

```
solana -ud program dump 7kuEAA3mSC1Tz8gQjnvH7bKFda9xSPRRin9SZbH49cNK mock-forwarder.so
solana -ud account 5Tipz3yhTBdVsDbaBxZkrp7Gjf3brGq5SKkxReefPMP7 --output json > devnet-mock-forwarder-state.json
```

The suite leaves to CRE what CRE itself does, such as the nodes agreeing on the bytes they fetch, and doesn't run the simulator or the devnet tooling. The checklist in `devnet/checklist/` runs those on devnet.

You need Bun and `anchor build` run beforehand, and no CRE CLI or secrets. `anchor test` runs `bun test` from `workflow/answer-question/`, or from there:

```
bun install
bun run typecheck
bun test
```

The workflow pins `@chainlink/cre-sdk` to 1.23.0: with CRE CLI v1.42.0, which the fork builds on, a workflow built on SDK 1.24.0 registers no triggers in the simulator, which fails with "no workflow triggers found" ([smartcontractkit/cre-sdk-typescript#345](https://github.com/smartcontractkit/cre-sdk-typescript/issues/345)).

The Solana Kit client for Opal that the tests and the devnet tooling use, in `opal-client/`, is generated from the IDL by Codama. After the IDL changes, run `bun run generate-client` for it and `bun run generate-bindings` for the workflow's bindings.

The workflow's dependencies are pinned: `@chainlink/cre-sdk` and the `@solana/codecs` and `@noble/hashes` versions it depends on, and TypeScript 5.9.3, which CRE's own workflow template uses.

### What CI Runs

`.github/workflows/opal-ci.yml` runs on every pull request that changes anything outside `site/`, from a fork too, with no secrets. Its `program` job installs the Solana CLI 4.1.2 and Anchor CLI 1.2.2, then from `anchor/`:

```
anchor build --ignore-keys
git diff --exit-code idls/
cargo fmt --check
```

`--ignore-keys` skips checking the program keypair against `declare_id!`, since CI has no keypair. `anchor build` rewrites `anchor/idls/opal.json`, so the `git diff` fails a PR whose program change leaves the committed IDL stale.

Its `workflow` job takes the `opal.so`, `opal_test_caller.so` and test caller IDL that job built, installs Bun 1.3.14, and from `workflow/answer-question/` runs:

```
bun install --frozen-lockfile
bun run typecheck
bun test
```

`bun test` is what `anchor test` runs after building.

Opal CI's `demo` job takes the `opal.so` artifact that `program` built, installs dependencies with `npm ci` in `demo/`, runs:

```
npm run typecheck
npm test
npm run build
npm run deploy:dry-run
```

and uploads `demo/dist` as the `demo` artifact.

After Opal CI passes on a pull request, `.github/workflows/demo-preview.yml` deploys that `demo` artifact as a PR preview for collaborators who can push to `jewl-labs/opal`, sharing one PR preview comment with Site Preview via `.github/scripts/update-preview-comment.sh`. `.github/workflows/demo-preview-cleanup.yml` deletes a PR's preview when the PR closes. Pushes to `main` that change `demo/`, `workflow/answer-question/` or `.github/workflows/demo-cd.yml` deploy the Demo to `demo.opalhq.xyz` via `.github/workflows/demo-cd.yml`. The site has its own CI, which [`site/README.md`](site/README.md) describes.

## Running Opal on Devnet

Running the workflow on a CRE DON needs Chainlink's Early Access approval. Until then, a runner on a developer's machine answers devnet Attempt requests by running the workflow in CRE's simulator, which sends each report to Opal through Chainlink's mock forwarder. The mock forwarder checks no signatures, so anyone can forge a report on devnet.

The tools in `workflow/answer-question/devnet/` run from `workflow/answer-question/`. Those that sign use a keypair file in the Solana CLI's format, `~/.config/solana/id.json` unless `--keypair` names another, and all of them use the RPC that `DEVNET_RPC_URL` names in `workflow/.env`, with `ws` in place of `http` for subscriptions. Without it they use devnet's public RPC, but the simulator the runner starts fails. `--rpc` names another RPC for the tools themselves, and their subscriptions follow it, with `ws` in place of `http`, unless `--rpc-subscriptions` names another.

`initialize-config`, `ask` and the runner read the workflow config that `workflow.yaml` names, and `initialize-config` and the runner read the one `--config` names instead. `devnet/addresses.ts` derives the Config's address and each Route's account from Opal's program ID, and the forwarder's authority for Opal from the program ID and the config's forwarder state. If the config holds another value for either, these tools refuse to start, naming the field and the value it should hold, so a redeploy under a new program ID can't leave the workflow reading another account, or naming a forwarder authority for which Opal refuses every report with `WrongForwarderAuthority`. They take the program ID from the generated client, so they also refuse to start until the client and bindings are regenerated for the program ID in `anchor/idls/opal.json`.

### Deploying Opal and Its Config

Both `Config` and `RouteSettings` end with 64-byte `reserved` arrays so future fields can shrink `reserved` without reallocating accounts. A fresh deployment initializes `Config` and each Route account once; once accounts are live on a cluster, layout changes that exceed `reserved` require a migration instruction (or a fresh program ID).

From `anchor/`, with the program's private key in `anchor/target/deploy/opal-keypair.json`:

```
anchor build
anchor deploy --program-name opal --provider.cluster devnet
```

Then, from `workflow/answer-question/`, signed by the program's upgrade authority:

```
bun run initialize-config
```

In one transaction, it initializes the Config (naming the upgrade authority as the Admin and its devnet USDC account as the treasury), registers `parallel-decisions` (slot 0, set as the default Panel member) and `exa-decisions` (slot 1), and creates the account of the Independent panel, the Reviewed panel and the Trusted attester, each with a Fee of zero, so no Fee moves until the Admin sets one. `ask` passes the chosen Route's account when it creates a Question. The Config trusts Chainlink's mock forwarder program `7kuEAA3mSC1Tz8gQjnvH7bKFda9xSPRRin9SZbH49cNK` with its state account `5Tipz3yhTBdVsDbaBxZkrp7Gjf3brGq5SKkxReefPMP7`, and reports from the simulator's workflow owner (twenty `0xaa` bytes) for the workflow name in `workflow.yaml`'s `devnet-settings` target.

Then set each Route's Fee, in devnet USDC, signed by the Admin:

```
bun run route-fees set independent-panel 0.10
bun run route-fees set reviewed-panel 0.20
bun run route-fees set trusted-attester 0.30
bun run route-fees
```

`route-fees set` changes one Route's Fee through `update_route_settings`, taking the Route as `ask --route` names it and the Fee in USDC with up to 6 decimals. `route-fees` alone lists every Route's Fee. Giving each Route a different Fee lets the treasury's balance show which Route's Fee moved.

Manage Panel members and defaults with:

```
bun run panel-members list
bun run panel-members add <name>
bun run panel-members open <name|slot>
bun run panel-members close <name|slot>
bun run panel-members defaults <name>[,<name>...]
```

### Asking a Question on Devnet

```
bun run ask <specification.json> \
  --route independent-panel|reviewed-panel|trusted-attester \
  [--ask-time <ISO 8601>] [--deadline <ISO 8601>] \
  [--attempt-interval <seconds>] [--minimum-confidence <basis points>] \
  [--members <name,name,...>] [--threshold <count>] \
  [--reviewer <address>] [--reviewer-can-overrule] [--review-window <seconds>] \
  [--attester <address>]
```

`ask` acts as an Integrator, following the [integration docs](https://opalhq.xyz/docs/create-a-question/). `--route` picks the Route, and each of its Steps takes its own flags: the Panel flags `--attempt-interval`, `--minimum-confidence`, `--members` and `--threshold`, the Review flags `--reviewer`, which a Route with a Review Step needs, `--reviewer-can-overrule` and `--review-window`, and the Attest flag `--attester`, which a Route with an Attest Step needs. So the Panel flags are for `independent-panel` and `reviewed-panel`, the Review flags only for `reviewed-panel`, and `--attester` only for `trusted-attester`. It refuses a file that breaks the Specification rules, using the workflow's own check, a file over Opal's `MAX_SPECIFICATION_LENGTH` bytes (3,200), a missing or unknown `--route`, a flag of a Step the Route doesn't have, a Route without a flag one of its Steps needs, a Reviewer or Attester that isn't an address, an Ask time in the past, and a Deadline, Attempt interval, Minimum confidence, Panel members, Threshold or Review window outside Opal's range. It then uploads the file to Arweave through Turbo, tagged `Content-Type: application/json` and signed with the same private key. Turbo stores it for free: a Specification, at most `MAX_SPECIFICATION_LENGTH` bytes, is within the per-file free limit Turbo publishes as `freeUploadLimitBytes` at `https://upload.ardrive.io/info`. It waits up to 10 minutes for one of the workflow's gateways to serve the file's exact bytes, then creates the Question, paying the Fee from the signer's USDC account, and prints the Question's address. `ask` takes every range from the minimum and maximum constants Opal publishes in its IDL, which the Kit client exports, so its checks never drift from the program's. Opal accepts 2 to 32 Outcomes, a Specification of 1 to 3,200 bytes, an Ask time no earlier than the current time, a Deadline 1 second to 100 years after the Ask time, an Attempt interval and a Review window of 0 to 10 days, a Minimum confidence of 5,100 to 10,000 basis points, 1 to 5 open Panel members, and a Threshold from a majority of selected members up to all of them. The Deadline takes Opal's default when left out, and the Review window the tooling's default of a day, as Opal has none. With no Panel flag, `ask` omits `PanelConfig` so Opal fills in its defaults (`parallel-decisions`, majority Threshold, 12-hour interval, 6,700 bps confidence) at creation; with any Panel flag, `ask` fills omitted Panel fields from Opal's defaults and defaults `--threshold` to a majority of the selected members. Without `--ask-time`, the Question is asked now: Opal refuses an Ask time in the past, and the cluster's clock moves on while the creation is sent, so `createQuestion` in `devnet/opal.ts` sets the Ask time 2 seconds after the clock reads just before sending, then waits for that time, so Attempts can be requested at once. `ask` checks the Deadline against the computer's clock before uploading, and `createQuestion` checks it again against the Ask time it sends, which comes after the upload and the gateway wait. A Deadline at the edge of Opal's range can pass the first check and fail the second, after the Specification is uploaded. If the creation executes after its Ask time and Opal refuses it, `createQuestion` reads the clock and sends the creation once more, making up to 3 tries in all. Once the Question exists, it retries a failed read of the clock while it waits, and if 3 reads in a row fail, it stops with an error that names the Question. On the Trusted attester no Attempt runs: the Attester posts the Answer with `attest`.

The devnet tooling reads the Routes and their Steps from one table, in `devnet/routes.ts`. `STEPS` describes each Step once: its flags, how they parse into its Step configuration with defaults for those left out, how `show-question` prints that configuration, and the instructions the Step offers, `veto` for Review and `attest` for Attest. `ROUTES` lists each Route's glossary name, which `show-question` prints, its `--route` value and its Steps under its `RouteConfig` variant, whose name is also the Route's in `Route`, the byte that seeds the Route's account. `ask`, `show-question`, `veto`, `attest` and `initialize-config` read the table, so a Route made of existing Steps is one entry in `ROUTES`, and the compiler refuses a table that leaves out a `RouteConfig` variant or one of its Steps. `ask` refuses to start if two Steps share a flag name, or a Step's flag shares one of `ask`'s own options.

Sign with a wallet other than the Admin's, through `--keypair`: the Admin's USDC account is the treasury, and when the payer's USDC account is the treasury, `create_question` fails with `ConstraintDuplicateMutableAccount`. Don't run several `ask`s at once from one wallet: a Question's ID is the time `ask` creates it, in milliseconds, so two can get the same ID.

The wallet pays the Route's Fee in Circle's devnet USDC, `4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU`, and needs devnet SOL for its transactions. A person has to request the USDC: at faucet.circle.com, pick USDC and Solana Devnet, and paste the wallet's address. After creating a Question, `ask` prints the Route's Fee, how much USDC left the payer's account and how much the treasury gained. A payer holding less than the Fee can't create the Question: Opal's transfer fails with the Token Program's `InsufficientFunds`, and `ask` then exits naming the payer's balance and the Fee. Any other failure keeps its own error. The Specification is uploaded by then, as it is free. No Answer refunds the Fee, so a Question that ends Void leaves it in the treasury.

```
bun run request-attempts <question>...
```

`request-attempts` requests an Attempt for each Question given, in one transaction.

```
bun run show-question <question>...
bun run veto <question>
bun run attest <question> <outcome index|void>
bun run void-after-deadline <question>...
```

`show-question` prints each Question's Route and the configuration of each of its Steps (including the Panel members by name and the Threshold), then its state, its Answer, who decided it, its `final_at` and its Attempts, which a Question on the Trusted attester doesn't have. `veto` Vetoes a Question, signed by its Reviewer. `attest` posts the Answer of a Question on the Trusted attester, signed by its Attester: an Outcome by its index, counted from 0 in the Specification's order, or `void`. The Answer is final at once. Opal accepts it from the Ask time until just before the Deadline, while the Question is Pending. `void-after-deadline` gives each Pending Question a Void Answer once its Deadline has passed. It sends one transaction, so if any Question given isn't past its Deadline, none is voided; pass the eligible ones on their own.

`devnet/checklist/` holds the Specifications of the end-to-end checklist (#44): settled Yes/No and multi-Outcome Questions, which should get the right Answer, and an unsettled one, which should get "no Answer".

### Running the Runner

Put `CRE_SOLANA_PRIVATE_KEY`, whose wallet pays for each report on devnet, `CRE_ETH_PRIVATE_KEY`, `PARALLEL_API_KEY`, `EXA_API_KEY` and `DEVNET_RPC_URL` in `workflow/.env`, run `bun run cre login` or set `CRE_API_KEY`, then:

```
bun run runner
```

The runner subscribes to Opal's program logs. For each `AttemptRequested` event, it runs, from `workflow/`:

```
../cre-cli/cre workflow simulate answer-question --target devnet-settings --broadcast \
  --non-interactive --trigger-index 0 --solana-tx-sig <signature> --solana-event-index <index> \
  --limits <limits file> --env /dev/null
```

`bun run runner` loads `workflow/.env` into the runner's environment, and the simulator inherits it. `--env /dev/null` stops the CLI from reading `workflow/.env` again itself, as values from that file override the environment.

The simulator ignores a Confidential HTTP request's own timeout and ends every Confidential HTTP call at 30 seconds, so `devnet/simulator.ts` runs it with `--limits` and a limits file that lowers the Confidential HTTP timeout to 25 seconds, the workflow's own timeout, as a DON would honour it.

The simulator reaches devnet at `DEVNET_RPC_URL`, through `project.yaml`, whatever `--rpc` names. Use a provider's URL there, such as Helius's `https://devnet.helius-rpc.com/?api-key=<key>`: devnet's public RPC rate-limits the runner's catch-up.

The simulator numbers events from 0 across the `Program data:` log lines of every program in the transaction, so a request that follows other events in its transaction has a higher index.

The runner watches Opal through `devnet/watcher.ts`, which takes one handler per kind of run. Answering Attempt requests is the only handler today. A handler names its event, says whether a run is still worth doing, and runs it. The Attempt request handler skips a request whenever Opal would ignore its report: the Question isn't Pending, the request isn't its open one, or the Deadline has passed. It uses the same rule as the workflow, `getReasonToIgnore` in `opal.ts`. The watcher works like this:

- It runs one workflow at a time.
- It retries each RPC call up to five times, with backoff.
- It takes each event once, though catch-up and the subscription can both see it. An event it gives up on can be run again by a later catch-up.
- It retries a failed run, such as one whose report write fails, up to three times, after 5, 15 and 45 seconds. A retry goes to the back of the queue after its delay, so other events don't wait for it. Before each retry it checks again that the run is still worth doing.
- When it starts, it catches up on Opal's successful transactions from the last 24 hours, reading new ones from the subscription meanwhile. A request older than that is answered once anyone requests again.
- When it reconnects after its subscription drops, it catches up only from the last point it knows it had queued everything, kept in memory, with a minute's margin. That point is the end of the last catch-up's listing, or the last notification after it.

`--target` and `--config` run the workflow with another target in `workflow.yaml` and `project.yaml`, and another config.

`--health-port` or `HEALTH_PORT` (a port from 1 to 65535) starts an HTTP server on `0.0.0.0` serving `GET /health` with JSON status. It returns HTTP `200` with `status: "ok"` once the watcher is connected and caught up (`connected: true`), and HTTP `503` with `status: "error"` while disconnected or reconnecting, returning `status`, `connected`, `target`, `startedAt`, `uptimeSeconds`, `lastEventAt` and `lastRunFailed` (a failed Attempt keeps `connected: true` and HTTP `200`, setting `lastRunFailed: true`). The endpoint needs no authentication, so it carries no error text: the runner's logs have each error.

To run the runner in Docker, build from the repository root using `workflow/Dockerfile` and its ignore file `workflow/Dockerfile.dockerignore`, which compiles `cre-cli/` in its Go builder stage:

```
docker build -f workflow/Dockerfile -t opal-cre-runner .
```

For a multi-arch image (`linux/arm64` and `linux/amd64`):

```
docker buildx build --platform linux/arm64,linux/amd64 -f workflow/Dockerfile -t opal-cre-runner .
```

The container defaults `HEALTH_PORT` to `8080`, exposes port `8080`, checks `http://127.0.0.1:${HEALTH_PORT:-8080}/health` in its `HEALTHCHECK`, and runs `bun devnet/runner.ts`. Pass the variables from `workflow/.env` at runtime, for example with `docker run --env-file workflow/.env -p 127.0.0.1:8080:8080 opal-cre-runner`. Host authentication from `bun run cre login` doesn't carry into the container on its own. For a runner left unattended, pass `CRE_API_KEY` in the container environment (such as in `--env-file`): an API key never needs refreshing. A login's access token expires, and the CLI writes the refreshed token back to `cre.yaml` in its credentials directory, so a container using the host's login needs that directory mounted writable by the `bun` user (for example `-v "$HOME/.cre:/home/bun/.cre"`); mounted read-only, every call fails once the first token expires.
