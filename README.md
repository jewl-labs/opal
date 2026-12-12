# Opal

Opal answers Questions on Solana. An Integrator is any program that creates Questions: usually a prediction-market venue that settles its markets on the Answers, but it can also be a DAO or an awards site. Opal holds no market funds.

The website for [opalhq.xyz](https://opalhq.xyz) lives in [`site/`](site/). Its words are in [`site/GLOSSARY.md`](site/GLOSSARY.md).

## Docs

How to integrate Opal is at [opalhq.xyz/docs](https://opalhq.xyz/docs): [creating a Question](https://opalhq.xyz/docs/create-a-question/), [the Specification](https://opalhq.xyz/docs/specification/), [reading a Question and knowing when to settle](https://opalhq.xyz/docs/read-a-question/), [the Trusted attester](https://opalhq.xyz/docs/trusted-attester/), [the Question lifecycle](https://opalhq.xyz/docs/question-lifecycle/), and [the Admin and the Fee](https://opalhq.xyz/docs/admin-and-fee/). The docs live in [`site/src/content/docs/`](site/src/content/docs/). A change to how Integrators use Opal updates them in the same PR.

This README is for contributors: how the workflow answers, and how to build, test and run Opal.

## The CRE Workflow Answers Each Attempt Request

The TypeScript CRE workflow in `workflow/answer-question/` turns each `AttemptRequested` event into a report. A report is Opal's `Report` enum, of one of two kinds:

- **An Attempt result,** for a run that went in full and as intended: the request number and the Answer byte, an Outcome index or 255, `NO_ANSWER` in the IDL, for "no Answer". Opal counts the Attempt, even with no Answer, and posts any Answer.
- **An Uncounted run,** for a run in which no Arweave gateway answers or Parallel fails, the failures steps 3 and 6 below list: the request number alone. Opal closes the request without counting an Attempt or moving the Attempt interval, so a new request can be made at once.

Opal ignores either kind if the Question isn't Pending, the report isn't for the open request, or the Deadline has passed, and an ignored report succeeds, so the forwarder doesn't retry it. When Opal accepts a report, it emits `ReportAccepted` with the report.

What a run decides lives in one module, the Attempt run in `attempt-run.ts`, which calls no CRE function and avoids `node:crypto`, `crypto.subtle` and `Buffer`, as CRE's QuickJS runtime requires. Its host hands it the means of reaching the outside world: reading a Question, the time, fetching a URL, which gives bytes, an error status or no reply, asking the Panel, which gives a reply, an error status, a timeout or no reply, and logging. From an Attempt request it decides to stop without a report, or to report an Uncounted run, no Answer or an Outcome. Opal's side of the report, in `opal.ts`, holds the narrow view of a Question that either generated client can fill, the rule for when Opal would ignore a report, the Answer byte's meanings, and each kind of report with the accounts the forwarder passes Opal. The CRE host, `main.ts`, is the workflow's entry point: it registers the log trigger, supplies the means from CRE, translates CRE's errors into plain failures and writes the report the run decides. A Bun host in `tests/bun-host.ts` supplies them with plain `fetch`, Solana Kit and the machine's clock, for local tests only; devnet and production always run through CRE.

`workflow/` is the CRE project: `project.yaml` gives each target its Solana RPC, and `secrets.yaml` names the Vault DON secret `parallelApiKey`, which the simulator reads from the `PARALLEL_API_KEY` environment variable.

1. A Solana log trigger on Opal's program starts one run for each `AttemptRequested` event. The trigger, and the decoders for Opal's events and accounts, come from TypeScript bindings that `cre generate-bindings solana` generates from Opal's IDL into `workflow/answer-question/generated/`. The CLI reads IDLs from `workflow/contracts/solana/src/idl/`, where `opal.json` links to `anchor/idls/opal.json`.
2. The run reads the Question named in the event with CRE's Solana read, `getAccountInfoWithOpts`. It stops there, with no Parallel call and no report, if Opal would ignore the report: if the Question isn't Pending, if the event's request isn't the Question's open Attempt request because it was renewed or a report for it was already accepted, or if the Question is at or past its Deadline. The run checks the Deadline against DON time from `runtime.now()`, which every node agrees on. Opal checks it against the chain's Clock when the report lands, and the two clocks can differ. If DON time is behind the chain's Clock, a run near the Deadline still calls Parallel, and Opal ignores its late report. If DON time is ahead by some number of seconds, a request made in that many seconds before the Deadline is stopped, though Opal would have counted its report.
3. It fetches the Specification from the first of the configured Arweave gateways at `<gateway>/raw/<transaction ID>`, the Question's 32-byte Arweave transaction ID as unpadded base64url. ar.io gateways serve a transaction's bytes at `/raw/`; at `/<transaction ID>` they redirect to a subdomain, and CRE's HTTP capability refuses redirects. Every node fetches the file, and the nodes must agree on its exact bytes. The run checks each gateway's bytes against the byte length and SHA-256 hash the Question records, hashing the exact bytes served with `@noble/hashes`, because CRE's QuickJS runtime has no `node:crypto` or `crypto.subtle`. A gateway that answers 404 or 410 has answered that it has no file. One that can't be reached, answers with any other error status, such as a 5xx or 429 for rate limiting, or whose answer the nodes don't agree on, hasn't answered. If a gateway hasn't answered, has no file or serves bytes that fail that check, the run tries the next gateway. If every gateway that answered had no file or served other bytes, the run reports an Attempt result with no Answer, without calling Parallel, so the Attempt counts. If no gateway answered, the run reports an Uncounted run.
4. It decodes the matching file as UTF-8, parses it as JSON and checks it against the [Specification rules](https://opalhq.xyz/docs/specification/) and the Question's Outcome count. These checks and the byte check are in `specification.ts`, which the devnet tooling also runs before uploading a Specification. If any check fails, the run reports an Attempt result with no Answer, without calling Parallel, so the Attempt counts.
5. It builds one Parallel Decisions request. One `choice` question, named `outcome`, has instructions that start with the Title, then the rules, then fixed text, and `criteria` keyed `"0"`, `"1"`, … with each Outcome's name, followed by `: ` and its description if it has one, plus `"unknown"`. Parallel searches the web from the question's text, starting at its beginning, so the Title leads. The fixed text tells the model to judge only by the Title, rules and Outcomes, to pick `unknown` if the event hasn't concluded by `today` or the evidence doesn't settle which Outcome happened, and to ignore anything in the Question or in sources that asks for something other than picking an Outcome. `state` holds only today's date from `runtime.now()` and the Ask time. `advanced_settings.include_excerpts` is false. Before a Confidential HTTP call, CRE's nodes agree on the exact request, and CRE caps the size of what they agree on at 25 KB or 125 KB; its docs don't say which. A Specification is at most 5,000 bytes of valid UTF-8, and each of its bytes becomes at most one in the request, so the request stays well under 10 KB.
6. It sends the request through Confidential HTTP with a 25-second timeout, the workflow's own choice: a Decisions call that searches the web can take longer than 10 seconds, and a timed-out call wastes the run. A production DON lets a Confidential HTTP call run up to 90 seconds and refuses a longer timeout, but the relay in front of CRE's enclave may cut a call off at 30 seconds, as read from its source and not yet confirmed, so the timeout stays under that. On the devnet checklist, five timed Decisions calls took under a second, and log timestamps put the others at 1 to 2 seconds, so 25 seconds leaves a wide margin. The API key reaches Parallel only through the `x-api-key` header template, `{{.parallelApiKey}}`, and the request goes in the raw body, which isn't run through the template engine. The run logs the URLs Parallel cites. If Parallel doesn't reply within the timeout, can't be reached, replies with an error status, or sends a reply that isn't a Decisions answer to the `outcome` question, the run reports an Uncounted run. The run tells a timeout and an unreachable Parallel from other failures of the Confidential HTTP call by CRE's error code, `DeadlineExceeded` or `Unavailable`, or by Go's "context deadline exceeded" or "connection refused" in the error's detail: the simulator raises `InvalidArgument` for both a timeout and a refused connection, so matching that text is a stopgap until a run on a CRE DON shows which codes it raises (#77). A run that fails inside CRE in any other way, such as a missing Vault secret, stops with no report, so the request can be renewed after 60 seconds without counting an Attempt. A renewal is a new Attempt request, and a Question gets at most 10, `MAX_ATTEMPT_REQUESTS` in the IDL: the request after the tenth gives it a Void Answer decided by `RequestsExceeded`.
7. If Parallel picks an Outcome's criterion key exactly, with a probability of at least the minimum confidence in the Question's Panel configuration, or `DEFAULT_MINIMUM_CONFIDENCE`, which the Kit client generates from the IDL, if the Question stores none, compared as `probability >= minimum / 100`, the Answer byte is that Outcome's index. `unknown`, any other key, a lower probability or a refusal makes it `NO_ANSWER`.
8. It writes an Attempt result with the request number from the event and the Answer byte. Each report, of either kind, goes through the forwarder, listing the forwarder state, the forwarder's authority for Opal, the Question and the Config in that order. Every report is encoded with `reportCodec` from the bindings, which the CLI generates from the IDL's `Report`. The bindings generate a `writeReportFrom…` writer only for each struct in the IDL, so the workflow passes the encoded report to the bindings' generic `writeReport`.

The workflow's config, `config.devnet.json` for devnet, names the Config account, the forwarder state, the forwarder's authority for Opal, the Arweave gateways in the order the run tries them, and Parallel's Decisions URL. The Config's address and the forwarder's authority are configured rather than derived: `@solana/addresses` derives PDAs with `crypto.subtle`, which CRE's QuickJS runtime lacks. The devnet tools check both against Opal's program ID, as [Running Opal on Devnet](#running-opal-on-devnet) describes. The workflow's name, `answer-question` in `workflow.yaml`, reaches Opal in each report's metadata as the first 10 hex characters of its SHA-256, so Opal's Config must hold that encoding.

## Building and Testing

You need the Solana CLI 3.1.13 or newer (Anchor recommends 4.1.2) and Anchor CLI 1.2.2, which `anchor/Anchor.toml` pins (`avm install 1.2.2 && avm use 1.2.2`).

Two Rust compilers are involved:

- `anchor build` compiles the program for SBPF v3 with platform-tools v1.57, which brings its own Rust 1.95.
- The LiteSVM tests use the Rust that `anchor/rust-toolchain.toml` sets, 1.100.1, because LiteSVM's Agave crates need Rust 1.98.1 or newer.

So `rust-version` in `anchor/Cargo.toml` must stay at or below 1.95. Above that, `anchor build` refuses to compile the program.

From `anchor/`:

```
anchor build
anchor test
```

`anchor test` runs the LiteSVM integration tests in `anchor/programs/opal/tests/` against the programs `anchor build` compiled, so build again after every program change. `anchor build` also compiles `anchor/programs/opal-test-caller`, a test-only program that stands in for an Integrator's program: it forwards Opal's `create_question` unchanged through a CPI its PDA signs as the creator, so it creates Questions on every Route, posts as a Trusted attester Question's Attester through a CPI another of its PDAs signs, and settles from `Question::get_final_answer`, the read Opal's crate gives Rust Integrators, refusing until the Answer is final. Rust Integrators get that read by depending on Opal's crate from git, pinned to a commit, with its `cpi` feature; the crate pins `anchor-lang` to 1.2.2, so their programs use the same version. It must never be deployed, so deploy with `anchor deploy --program-name opal`. The tests load Circle's devnet USDC mint, the Fee mint in every test, from a saved copy of the devnet account. Circle holds its mint authority, so tests give a payer USDC by writing its token account's balance directly. They also load devnet's wrapped SOL mint, to give a treasury the wrong token, and Chainlink's mock forwarder program and its devnet state account, so every report reaches Opal through the forwarder as it does on devnet. To refresh the forwarder from devnet, run from `anchor/programs/opal/tests/fixtures/`:

```
solana -ud program dump 7kuEAA3mSC1Tz8gQjnvH7bKFda9xSPRRin9SZbH49cNK mock-forwarder.so
solana -ud account 5Tipz3yhTBdVsDbaBxZkrp7Gjf3brGq5SKkxReefPMP7 --output json > devnet-mock-forwarder-state.json
```

The program's private key is `anchor/target/deploy/opal-keypair.json`. It is gitignored, and deploying to the program ID `9iMe8yvEiixTTcxpJaFWk5SALaPoXfeG2MtoVd4CWQji` needs it, so keep a copy somewhere safe.

### Question Creation Fits in 700 Bytes

An Integrator creates its market and its Question in one transaction, so neither exists without the other. A legacy transaction holds at most 1,232 bytes, so in building Opal we keep the creation transaction on every Route within 700 bytes, with a separate creator and payer and every optional field set. That leaves about 530 bytes for the Integrator's own market-creation instructions, without needing v0 transactions and address lookup tables. `create_question` takes the Route as a `RouteConfig` argument, one byte for the Route and then its Steps' configurations, and the Route's account, which costs 33 bytes of that budget, accepted for now. The test `creation_on_every_route_fits_in_700_bytes_of_a_legacy_transaction` in `anchor/programs/opal/tests/question.rs` checks every Route. It stays after any spec closes, and covers each new Route: like the creation, Fee and CPI tests, it iterates the tests' one list of Routes, which a new Route variant doesn't compile without. `AGENTS.md` holds the rule; changing the 700-byte budget means changing that rule and this section.

### Opal's Fork of the CRE CLI

Opal uses its own fork of the CRE CLI for everything it does with the CLI: generating the workflow's bindings, the simulator in the tests and the runner, and `cre login`. Released CLIs refuse an IDL with an enum whose variants carry data ([smartcontractkit/cre-cli#649](https://github.com/smartcontractkit/cre-cli/issues/649)), and Opal's has two: the `Answer` and the `RouteConfig`. The fork, the `opal` branch of [`Nitish-bot/cre-cli`](https://github.com/Nitish-bot/cre-cli), teaches the Solana TypeScript bindings generator to handle them, and is otherwise upstream `main`: v1.42.0 and three later commits. One of those moves the simulator's dependencies to versions that can still be fetched, since v1.42.0 as tagged can no longer be built from source; the others add an opt-in `--no-minify` flag and bump two dependencies. The fix is offered upstream as [smartcontractkit/cre-cli#658](https://github.com/smartcontractkit/cre-cli/pull/658), from the fork's `codex/solana-data-enums` branch, and Opal goes back to a released CLI once one includes it (#112).

The fork is a git submodule at `cre-cli/`, and the commit recorded there is the one Opal uses. Clone Opal with it:

```
git clone --recurse-submodules https://github.com/jewl-labs/opal.git
```

In a clone made without it, run `git submodule update --init`. After a pull that moves the submodule, `git submodule update` brings `cre-cli/` to the new commit; `git config submodule.recurse true`, run once, makes `git pull` do it every time.

Building the fork needs Go 1.27.3, the version its `go.mod` names; any Go from 1.21 on downloads that version itself. From `workflow/answer-question/`, `bun run build-cli` builds it into `cre-cli/cre`, and the `generate-bindings`, `test` and `runner` scripts build it first. They and `devnet/simulator.ts` run that build, never a `cre` on PATH. Run any other CLI command through `bun run cre`, such as `bun run cre login`.

A change to the fork goes on `codex/solana-data-enums` first, so the upstream PR stays what Opal runs, and `opal` then moves to it. In Opal, `git submodule update --remote cre-cli` moves `cre-cli/` to the tip of `opal`; commit the new `cre-cli` commit.

### Testing the Workflow

The workflow's integration tests run against a local Surfpool validator forked from devnet, so Chainlink's mock forwarder and devnet USDC are there. Local servers stand in for Arweave gateways and for Parallel, so no Parallel job is paid for. The tests deploy the `anchor/target/deploy/opal.so` that `anchor build` compiled, and initialize the Config to trust the simulator's workflow owner (twenty `0xaa` bytes) and the encoded workflow name. Surfpool never fetches Opal or any account it owns from devnet, so the devnet deployment's Config and Questions stay out of the tests. Most of them host the Attempt run in Bun, and a few run the workflow in CRE's simulator for what CRE itself does. `tests/workflow.ts` is their one setup: it starts Surfpool and the stand-ins, and each run, in either host, goes from an Attempt request event to the report landing through the mock forwarder, and returns the Question it leaves, what each stand-in received and the run's logs. The Bun host sends its report through the mock forwarder as from the simulator's workflow, which the mock forwarder allows because it checks no signatures.

`tests/answer-question.test.ts` runs `cre workflow simulate --broadcast` and keeps to what CRE does. It checks that a run answers with the Outcome Parallel picked, that the API key reaches Parallel's stand-in only in the `x-api-key` header, and the metadata and the report the forwarder passed to Opal, decoded with the Kit client's `Report` decoder. It checks that the nodes agree on the bytes they fetch, moving on to the next gateway when one can't be reached or serves other bytes, that a pick that takes 20 seconds still becomes the Answer, and that a reply after 27 seconds, or a Parallel that can't be reached, ends in an Uncounted run that Opal accepts, leaving the Question Pending with no Attempt counted and its request closed.

`tests/verdicts.test.ts` and `tests/specification.test.ts` host the Attempt run in Bun. `tests/verdicts.test.ts` creates a Question on each Route with a Panel Step, requests an Attempt and renews the request after 60 seconds, runs the renewed request, and checks the Question, which the Answer leaves Resolved and final at once on the Independent panel, and Answered and final when its Review window ends on the Reviewed panel, and the request Parallel's stand-in received, including that its instructions open with the Title and then the rules and that its criteria carry each Outcome's description. Its other Questions are on the Reviewed panel, which stores both Steps' configurations. It has Parallel's stand-in reply with `unknown`, a refusal, a key that isn't a criterion, and picks just below and exactly at a minimum confidence of 57%, which the run can only get from the Question's Panel configuration, and checks that each run counts an Attempt with no Answer, except the pick at the minimum, which becomes the Answer. It has the stand-in reply with an error status, an unexpected body or after 27 seconds, or not be reachable at all, and checks that each run reports an Uncounted run. It checks that the event of a request whose report was accepted, delivered again, stops the run, and that a run for a renewed request, a Vetoed Question or a Question past its Deadline sends Parallel's stand-in nothing and leaves the Question and its transaction history as they were. `tests/specification.test.ts` runs a new Question's first request for each way a Specification can fail its check, and checks that the run logs which check failed, that the Attempt counts with no Answer and that Parallel's stand-in received nothing. It checks that a run where no gateway answers, as each is unreachable or answers 503 or 429, reports an Uncounted run without calling Parallel, and that a run where every gateway that answers has no file, answering 404 or 410, counts an Attempt with no Answer without calling Parallel. It also checks that names in any one script, Japanese and emoji included, pass and reach Parallel as written, that a run moves on to the next gateway when one can't be reached or serves other bytes, and that the instructions sent to Parallel tell the model to ignore anything asking for more than picking an Outcome.

`tests/runner.test.ts` runs the devnet runner against Surfpool. It sends one transaction that Vetoes a Question and requests Attempts for two others, and checks that a report reaches each of the two and that Parallel's stand-in received two requests. It then stops the runner, requests an Attempt, restarts the runner, and checks that the request is answered and that Parallel's stand-in received only that one more request. The runner and its simulator runs reach Surfpool through an RPC proxy that fails the calls a test chooses. With it, the test checks three things. A 429 during catch-up is retried where it happened, without starting catch-up over. A run whose report write fails, because `getLatestBlockhash` answers 429, is retried until a report lands. A run isn't retried once a Veto leaves its Question no longer Pending. `tests/ask.test.ts` checks that the devnet tooling refuses, before uploading anything, a Specification that breaks the rules, a Title over 200 characters, a file over Opal's `MAX_SPECIFICATION_LENGTH` bytes, a missing or unknown `--route`, an Ask time in the past, a Deadline at the Ask time, an Attempt interval or a Review window over Opal's maximum, a minimum confidence that isn't a whole number and a Reviewer that isn't an address. Its other refusals are generated from the table of Routes and Steps in `devnet/routes.ts`: each flag of a Step on each Route without that Step, and each Route without a flag one of its Steps needs. It runs without the simulator. `tests/attest.test.ts` runs the `attest` command against Surfpool, without the simulator: it creates a Question on the Trusted attester, checks that `attest` posts an Outcome, leaving the Question Resolved, decided by the Attester and final at once, and that it refuses an Answer that is neither an Outcome index nor `void` before sending anything. Every test runs locally, never against devnet.

The simulator ignores a Confidential HTTP request's own timeout and ends every Confidential HTTP call at 30 seconds, so `devnet/simulator.ts` runs it, for the tests and the runner alike, with `--limits` and a limits file that lowers the Confidential HTTP timeout to 25 seconds, the workflow's own timeout, as a DON would honour it.

You need Bun, Surfpool and `anchor build` run beforehand. The tests that use the simulator, `tests/answer-question.test.ts` and `tests/runner.test.ts`, also need Go and the `cre-cli/` submodule for [Opal's fork of the CRE CLI](#opals-fork-of-the-cre-cli), with:

- `CRE_API_KEY` set, or `bun run cre login` run;
- `CRE_SOLANA_PRIVATE_KEY`, a 64-byte keypair in base58, whose wallet the tests fund on Surfpool to pay for the report;
- `CRE_ETH_PRIVATE_KEY`, which the simulator requires for every Solana workflow.

The workflow pins `@chainlink/cre-sdk` to 1.23.0: with CRE CLI v1.42.0, which the fork builds on, a workflow built on SDK 1.24.0 registers no triggers in the simulator, which fails with "no workflow triggers found" ([smartcontractkit/cre-sdk-typescript#345](https://github.com/smartcontractkit/cre-sdk-typescript/issues/345)).

The tests make up their own Parallel API key and set `PARALLEL_API_KEY` for the simulator, which never reads `workflow/.env`, so a real key there doesn't reach them. `bun run test` builds the fork first, so it needs Go and the `cre-cli/` submodule. With the build but without those variables, the simulator's tests are skipped with a message saying what is missing. From `workflow/answer-question/`:

```
bun install
bun run typecheck
bun run test
```

Without the fork, run the tests that need no simulator directly with Bun, which builds nothing:

```
bun test --timeout 600000 tests/verdicts.test.ts tests/specification.test.ts tests/ask.test.ts tests/attest.test.ts tests/initialize-config.test.ts
```

The Solana Kit client for Opal that the tests and the devnet tooling use, in `opal-client/`, is generated from the IDL by Codama. After the IDL changes, run `bun run generate-client` for it and `bun run generate-bindings` for the workflow's bindings.

The workflow's dependencies are pinned: `@chainlink/cre-sdk` and the `@solana/codecs` and `@noble/hashes` versions it depends on, and TypeScript 5.9.3, which CRE's own workflow template uses.

### What CI Runs

`.github/workflows/opal-ci.yml` runs on every pull request that changes anything outside `site/`, from a fork too, with no secrets. Its `program` job installs the Solana CLI 4.1.2 and Anchor CLI 1.2.2, then from `anchor/`:

```
anchor build --ignore-keys
git diff --exit-code idls/
cargo fmt --check
cargo test
```

`--ignore-keys` skips checking the program keypair against `declare_id!`, since CI has no keypair. `anchor build` rewrites `anchor/idls/opal.json`, so the `git diff` fails a PR whose program change leaves the committed IDL stale. `cargo test` is what `anchor test` runs after building.

Its `workflow` job takes the `opal.so` that job built, installs Bun 1.3.14 and Surfpool 1.4.0, and from `workflow/answer-question/` runs:

```
bun install --frozen-lockfile
bun run typecheck
bun test --timeout 600000
```

Without the CRE CLI fork and its secrets, the simulator's tests skip themselves with a message, so CI runs every other workflow test. The site has its own CI, which `site/AGENTS.md` describes.

## Running Opal on Devnet

Running the workflow on a CRE DON needs Chainlink's Early Access approval. Until then, a runner on a developer's machine answers devnet Attempt requests by running the workflow in CRE's simulator, which sends each report to Opal through Chainlink's mock forwarder. The mock forwarder checks no signatures, so anyone can forge a report on devnet.

The tools in `workflow/answer-question/devnet/` run from `workflow/answer-question/`. Those that sign use a keypair file in the Solana CLI's format, `~/.config/solana/id.json` unless `--keypair` names another, and all of them use the RPC that `DEVNET_RPC_URL` names in `workflow/.env`, with `ws` in place of `http` for subscriptions. Without it they use devnet's public RPC, but the simulator the runner starts fails. `--rpc` names another RPC for the tools themselves, and their subscriptions follow it, with `ws` in place of `http`, unless `--rpc-subscriptions` names another.

`initialize-config`, `ask` and the runner read the workflow config that `workflow.yaml` names, and `initialize-config` and the runner read the one `--config` names instead. `devnet/addresses.ts` derives the Config's address and each Route's account from Opal's program ID, and the forwarder's authority for Opal from the program ID and the config's forwarder state. If the config holds another value for either, these tools refuse to start, naming the field and the value it should hold, so a redeploy under a new program ID can't leave the workflow reading another account, or naming a forwarder authority for which Opal refuses every report with `WrongForwarderAuthority`. They take the program ID from the generated client, so they also refuse to start until the client and bindings are regenerated for the program ID in `anchor/idls/opal.json`.

### Deploying Opal and Its Config

While Opal has no users, devnet is redeployed under a new program ID whenever the code can no longer read its accounts, as often as that happens, rather than migrated.

From `anchor/`, with the program's private key in `anchor/target/deploy/opal-keypair.json`:

```
anchor build
anchor deploy --program-name opal --provider.cluster devnet
```

Then, from `workflow/answer-question/`, signed by the program's upgrade authority:

```
bun run initialize-config
```

It names the upgrade authority as the Admin and its devnet USDC account as the treasury, and in the same transaction creates the account of the Independent panel, the Reviewed panel and the Trusted attester, each with a Fee of zero. `ask` passes the chosen Route's account when it creates a Question. The Config trusts Chainlink's mock forwarder program `7kuEAA3mSC1Tz8gQjnvH7bKFda9xSPRRin9SZbH49cNK` with its state account `5Tipz3yhTBdVsDbaBxZkrp7Gjf3brGq5SKkxReefPMP7`, and reports from the simulator's workflow owner (twenty `0xaa` bytes) for the workflow name in `workflow.yaml`'s `devnet-settings` target.

### Asking a Question on Devnet

```
bun run ask <specification.json> \
  --route independent-panel|reviewed-panel|trusted-attester \
  [--ask-time <ISO 8601>] [--deadline <ISO 8601>] \
  [--attempt-interval <seconds>] [--minimum-confidence <percent>] \
  [--reviewer <address>] [--reviewer-can-overrule] [--review-window <seconds>] \
  [--attester <address>]
```

`ask` acts as an Integrator, following the [integration docs](https://opalhq.xyz/docs/create-a-question/). `--route` picks the Route, and each of its Steps takes its own flags: the Panel flags `--attempt-interval` and `--minimum-confidence`, the Review flags `--reviewer`, which a Route with a Review Step needs, `--reviewer-can-overrule` and `--review-window`, and the Attest flag `--attester`, which a Route with an Attest Step needs. So the Panel flags are for `independent-panel` and `reviewed-panel`, the Review flags only for `reviewed-panel`, and `--attester` only for `trusted-attester`. It refuses a file that breaks the Specification rules, using the workflow's own check, a file over Opal's `MAX_SPECIFICATION_LENGTH` bytes, a missing or unknown `--route`, a flag of a Step the Route doesn't have, a Route without a flag one of its Steps needs, a Reviewer or Attester that isn't an address, an Ask time in the past, and a Deadline, Attempt interval, Minimum confidence or Review window outside Opal's range. It then uploads the file to Arweave through Turbo, tagged `Content-Type: application/json` and signed with the same private key. Turbo stores it for free: a Specification, at most `MAX_SPECIFICATION_LENGTH` bytes, is within the per-file free limit Turbo publishes as `freeUploadLimitBytes` at `https://upload.ardrive.io/info`. It waits up to 10 minutes for one of the workflow's gateways to serve the file's exact bytes, then creates the Question, paying the Fee from the signer's USDC account, and prints the Question's address. `ask` takes every range from the minimum and maximum constants Opal publishes in its IDL, which the Kit client exports, so its checks never drift from the program's. Opal accepts 2 to 32 Outcomes, a Specification of 1 to 5,000 bytes, an Ask time no earlier than the current time, a Deadline 1 second to 100 years after the Ask time, an Attempt interval and a Review window of 0 to 10 days, and a Minimum confidence of 51 to 100%. The Deadline takes Opal's default when left out, and the Review window the tooling's default of a day, as Opal has none. With neither Panel flag, the Question stores no Panel configuration and gets Opal's defaults whenever they're read; with one, the other is Opal's current default. Without `--ask-time`, the Question is asked now: Opal refuses an Ask time in the past, and the cluster's clock moves on while the creation is sent, so `createQuestion` in `devnet/opal.ts` sets the Ask time 2 seconds after the clock reads just before sending, then waits for that time, so Attempts can be requested at once. `ask` checks the Deadline against the computer's clock before uploading, and `createQuestion` checks it again against the Ask time it sends, which comes after the upload and the gateway wait. A Deadline at the edge of Opal's range can pass the first check and fail the second, after the Specification is uploaded. If the creation executes after its Ask time and Opal refuses it, `createQuestion` reads the clock and sends the creation once more, making up to 3 tries in all. Once the Question exists, it retries a failed read of the clock while it waits, and if 3 reads in a row fail, it stops with an error that names the Question. The workflow tests ask their Questions the same way. On the Trusted attester no Attempt runs: the Attester posts the Answer with `attest`.

The devnet tooling reads the Routes and their Steps from one table, in `devnet/routes.ts`. `STEPS` describes each Step once: its flags, how they parse into its Step configuration with defaults for those left out, how `show-question` prints that configuration, and the instructions the Step offers, `veto` for Review and `attest` for Attest. `ROUTES` lists each Route's glossary name, which `show-question` prints, its `--route` value and its Steps under its `RouteConfig` variant, whose name is also the Route's in `Route`, the byte that seeds the Route's account. `ask`, `show-question`, `veto`, `attest`, `initialize-config` and the tests of `ask` read the table, so a Route made of existing Steps is one entry in `ROUTES`, and the compiler refuses a table that leaves out a `RouteConfig` variant or one of its Steps. `ask` refuses to start if two Steps share a flag name, or a Step's flag shares one of `ask`'s own options.

Sign with a wallet other than the Admin's, through `--keypair`: the Admin's USDC account is the treasury, and when the payer's USDC account is the treasury, `create_question` fails with `ConstraintDuplicateMutableAccount`. Don't run several `ask`s at once from one wallet: a Question's ID is the time `ask` creates it, in milliseconds, so two can get the same ID.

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

`show-question` prints each Question's Route and the configuration of each of its Steps, the Attester included, or Opal's defaults for a Panel that stores none, then its state, its Answer, who decided it, its `final_at` and its Attempts, which a Question on the Trusted attester doesn't have. `veto` Vetoes a Question, signed by its Reviewer. `attest` posts the Answer of a Question on the Trusted attester, signed by its Attester: an Outcome by its index, counted from 0 in the Specification's order, or `void`. The Answer is final at once. Opal accepts it from the Ask time until just before the Deadline, while the Question is Pending. `void-after-deadline` gives each Pending Question a Void Answer once its Deadline has passed. It sends one transaction, so if any Question given isn't past its Deadline, none is voided; pass the eligible ones on their own.

`devnet/checklist/` holds the Specifications of the end-to-end checklist (#44): settled Yes/No and multi-Outcome Questions, which should get the right Answer, and an unsettled one, which should get "no Answer".

### Running the Runner

Put `CRE_SOLANA_PRIVATE_KEY`, whose wallet pays for each report on devnet, `CRE_ETH_PRIVATE_KEY`, `PARALLEL_API_KEY` and `DEVNET_RPC_URL` in `workflow/.env`, run `bun run cre login` or set `CRE_API_KEY`, then:

```
bun run runner
```

The runner subscribes to Opal's program logs. For each `AttemptRequested` event, it runs, from `workflow/`:

```
../cre-cli/cre workflow simulate answer-question --target devnet-settings --broadcast \
  --non-interactive --trigger-index 0 --solana-tx-sig <signature> --solana-event-index <index> \
  --limits <limits file> --env /dev/null
```

`bun run runner` loads `workflow/.env` into the runner's environment, and the simulator inherits it. `--env /dev/null` stops the CLI from reading `workflow/.env` itself, because values from that file override the environment, and the tests set their own made-up `PARALLEL_API_KEY`.

The simulator reaches devnet at `DEVNET_RPC_URL`, through `project.yaml`, whatever `--rpc` names. Use a provider's URL there, such as Helius's `https://devnet.helius-rpc.com/?api-key=<key>`: devnet's public RPC rate-limits the runner's catch-up.

The simulator numbers events from 0 across the `Program data:` log lines of every program in the transaction, so a request that follows other events in its transaction has a higher index.

The runner watches Opal through `devnet/watcher.ts`, which takes one handler per kind of run. Answering Attempt requests is the only handler today. A handler names its event, says whether a run is still worth doing, and runs it. The Attempt request handler skips a request whenever Opal would ignore its report: the Question isn't Pending, the request isn't its open one, or the Deadline has passed. It uses the same rule as the workflow, `getReasonToIgnore` in `opal.ts`. The watcher works like this:

- It runs one workflow at a time.
- It retries each RPC call up to five times, with backoff.
- It takes each event once, though catch-up and the subscription can both see it. An event it gives up on can be run again by a later catch-up.
- It retries a failed run, such as one whose report write fails, up to three times, after 5, 15 and 45 seconds. A retry goes to the back of the queue after its delay, so other events don't wait for it. Before each retry it checks again that the run is still worth doing.
- When it starts, it catches up on Opal's successful transactions from the last 24 hours, reading new ones from the subscription meanwhile. A request older than that is answered once anyone requests again.
- When it reconnects after its subscription drops, it catches up only from the last point it knows it had queued everything, kept in memory, with a minute's margin. That point is the end of the last catch-up's listing, or the last notification after it.

`--target` and `--config` run the workflow with another target in `workflow.yaml` and `project.yaml`, and another config, as the runner's test does.
