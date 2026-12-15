# Opal Demo

The **Demo** at `demo.opalhq.xyz` lets visitors run live **Questions** across Opal's **Routes** on Solana devnet. A visitor picks a preset or custom **Specification**, selects the **Independent panel**, the **Reviewed panel** or the **Trusted attester**, and tracks the **Question** onchain through creation, **Attempt** requests, and **Review** or **Attest** **Steps**.

The Demo backend sponsors the devnet SOL transaction costs and each **Route**'s USDC **Fee** so visitors need no wallet or devnet funds. **Specifications** are stored on Arweave, each **Question** and its **Answer** live onchain on Solana devnet, and the CRE runner answers **Attempt** requests offchain.

## Local Development

From `demo/`:

```
npm install
```

Create `demo/.dev.vars` with the local Worker environment variables:

```
DEVNET_RPC_URL=https://devnet.helius-rpc.com/?api-key=<key>
DEMO_PAYER_PRIVATE_KEY=<solana-keypair-json-or-base58>
TURNSTILE_DISABLED=true
```

`TURNSTILE_DISABLED=true` skips Turnstile locally. To try Turnstile, leave it out and set Cloudflare's always-passing test site key and secret key, `TURNSTILE_SITE_KEY=1x00000000000000000000AA` and `TURNSTILE_SECRET_KEY=1x0000000000000000000000000000000AA`. Without `TURNSTILE_DISABLED=true`, the Worker refuses every Turnstile-checked request with `503` until `TURNSTILE_SECRET_KEY` is set.

Run the local Worker dev server, tests and production build from `demo/`:

```
npm run dev
npm test
npm run build
```

`npm test` runs the Effect v4 Worker tests and the fast in-process UI end-to-end suite across every **Route** and **Step** (**Question** creation, **Attempt** requests, **Attempt** results, **Review** and **Attest**). It runs against the compiled Opal program at `anchor/target/deploy/opal.so`, so on a clean checkout run `anchor build` from `anchor/` before running `npm test` in `demo/`.

To run the manual live devnet check against `demo/.dev.vars`:

```
npm run test:devnet
```

Pass `--live-runner` to verify a live devnet **Attempt** run through the running CRE runner:

```
npm run test:devnet -- --live-runner
```

## Pre-Uploading Default Specifications

Default preset **Specifications** are uploaded to Arweave ahead of time so preset **Questions** start without waiting on a fresh upload and gateway propagation. From `demo/`, run:

```
bun run scripts/upload-presets.ts
```

## Deploying the Demo to Cloudflare Workers

Merges to `main` touching `demo/`, `workflow/answer-question/` or `.github/workflows/demo-cd.yml` automatically build and deploy the Demo to `demo.opalhq.xyz` via `.github/workflows/demo-cd.yml`. Pull requests from authors with push access also receive isolated Cloudflare Worker Previews via `.github/workflows/demo-preview.yml`, linked in the PR's preview comment. Both workflows require the `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` repository secrets.

Worker Previews (`wrangler.jsonc`'s `previews` block) automatically get an isolated `RATE_LIMITER` Durable Object namespace, and set `TURNSTILE_DISABLED` to `true` with an empty `TURNSTILE_SITE_KEY`, so preview URLs on `workers.dev` skip Turnstile. Demo Preview Cleanup (`.github/workflows/demo-preview-cleanup.yml`) deletes a PR's preview when the PR closes. Configure preview secrets (`DEVNET_RPC_URL` and `DEMO_PAYER_PRIVATE_KEY`, omitting `TURNSTILE_SECRET_KEY`) once in Cloudflare's Preview base config (`npx wrangler preview base-config` or the Cloudflare dashboard) so PR previews can sponsor devnet **Questions**. Do not reuse production `DEVNET_RPC_URL` or `DEMO_PAYER_PRIVATE_KEY` in Cloudflare's Preview base config: because previews disable Turnstile and get fresh per-PR rate limits on public `workers.dev` URLs, use a separate low-balance devnet sponsor keypair and a separate RPC API key.

Production on `demo.opalhq.xyz` always checks Turnstile: the Worker refuses Turnstile-checked requests with `503` until `TURNSTILE_SECRET_KEY` is set, and the client shows the Turnstile widget only when `wrangler.jsonc` sets the public `TURNSTILE_SITE_KEY`. Set the production Worker secrets once from `demo/` (they persist across CI deploys):

```
npx wrangler secret put DEVNET_RPC_URL
npx wrangler secret put DEMO_PAYER_PRIVATE_KEY
npx wrangler secret put TURNSTILE_SECRET_KEY
```

`wrangler.jsonc` enables the `RATE_LIMITER` Durable Object binding (`RateLimiterDurableObject`) and its `migrations` block by default so rate limits are shared across Worker isolates in Cloudflare deployments, while local development and tests without the binding fall back to the in-memory store.

Fund the sponsored `DEMO_PAYER_PRIVATE_KEY` wallet on Solana devnet with both devnet SOL (for transaction and account rent costs) and Circle devnet USDC (`4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU`, via `faucet.circle.com`) to pay each **Route**'s **Fee**. Do not use Opal's Admin wallet as the Demo payer: the Admin's USDC account is the treasury, and `create_question` refuses a payer whose USDC account is the treasury.

To deploy the Worker manually from `demo/`:

```
npm run build
npx wrangler deploy
```

## Deploying the CRE Runner on Oracle Cloud Always Free

Until the workflow runs on a Chainlink CRE DON, a long-running CRE runner container watches Solana devnet for `AttemptRequested` events and runs each **Attempt** offchain.

Provision an Always Free Ampere A1 ARM64 (`VM.Standard.A1.Flex`) compute instance in Oracle Cloud Infrastructure (for example, 2 OCPUs and 12 GB RAM on Ubuntu). Free-tier accounts often hit out-of-capacity errors on Ampere A1 shapes; upgrading the account to Pay-As-You-Go unlocks instant capacity while remaining at $0/month as long as usage stays within the Always Free bounds (up to 4 Ampere A1 OCPUs and 24 GB RAM total).

Install Docker with Buildx on the VM, clone the repository with its `cre-cli` submodule, and build the container image from the repository root (`workflow/Dockerfile.dockerignore` keeps `demo`, `site`, `anchor/target`, and `.env` files out of the build context):

```
git clone --recurse-submodules https://github.com/jewl-labs/opal.git
cd opal
docker buildx build -f workflow/Dockerfile -t opal-cre-runner --load .
```

Create an env file outside the repository (for example `/etc/opal-runner.env` with `chmod 600`) containing the required runtime variables:

- `DEVNET_RPC_URL`: Solana devnet RPC URL (use a dedicated provider such as Helius, since the public devnet RPC rate-limits catch-up).
- `CRE_SOLANA_PRIVATE_KEY`: Funded Solana devnet wallet used to broadcast **Attempt** reports.
- `CRE_ETH_PRIVATE_KEY`: Ethereum private key required by the CRE CLI runtime.
- `PARALLEL_API_KEY`: API key for the `parallel-decisions` **Panel member**.
- `EXA_API_KEY`: API key for the `exa-decisions` **Panel member**.
- `CRE_API_KEY`: CRE API key for non-interactive CLI authentication.

Run the container with automatic restarts and port `8080` bound locally for health checks:

```
docker run -d \
  --name opal-cre-runner \
  --restart unless-stopped \
  --env-file /etc/opal-runner.env \
  -p 127.0.0.1:8080:8080 \
  opal-cre-runner
```

Check that the runner is healthy:

```
curl -fsS http://127.0.0.1:8080/health
```

The root `README.md` describes the image, a multi-arch build, and what `/health` reports, under "Running Opal on Devnet".
