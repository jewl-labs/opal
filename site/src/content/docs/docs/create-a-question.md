---
title: Create a Question
description: Create an Opal Question on a Route alongside your market, configure its Steps and bind your market to one of its Outcomes.
---

Create the Question when you create the market. First upload its [Specification](/docs/specification/) to Arweave, tagged `Content-Type: application/json`, well before the Ask time, and check that a gateway serves the file at its transaction ID. A gateway can take minutes to serve a new upload, and an Attempt that runs before any gateway serves it counts with no Answer. Then call `create_question` with the Route you pick, in the same transaction as your market, or from your own program through a CPI.

## Pick a Route

The Route is how the Question gets its Answer, and it never changes. You pick it with the `RouteConfig` you pass, whose variant is the Route and whose fields configure its Steps:

- **Independent panel**, `IndependentPanel`: the Panel answers, and its Answer is final as soon as it is posted.
- **Reviewed panel**, `ReviewedPanel`: the Reviewer you name can Veto while the Question is Pending or during the Review window. A Veto makes the Answer Void and final at once. During the Review window, the Reviewer can also Overrule the posted Answer if you allow it.
- **Trusted attester**, `TrustedAttester`: no Panel runs. The Attester you name, such as your multisig or a PDA of your own program, posts the Answer itself, final at once. See [The Trusted attester](/docs/trusted-attester/).

## The instruction

```rust
create_question(
    id: u64,
    question_config: QuestionConfig,
    route: RouteConfig,
)

enum RouteConfig {
    IndependentPanel { panel: Option<PanelConfig> },
    ReviewedPanel { panel: Option<PanelConfig>, review: ReviewConfig },
    TrustedAttester { attest: AttestConfig },
}
```

In the Kit client that Codama generates from the IDL, `getCreateQuestionInstructionAsync` takes the fields of `question_config` on their own, and the `RouteConfig` as an object whose `__kind` names the variant, such as `{ __kind: "IndependentPanel", panel: null }`.

The Question lives at the PDA with seeds `question`, the creator's address and `id` as little-endian bytes. The creator chooses `id`, so one creator can make as many Questions as it needs.

The creator signs: a keypair, or a PDA your program signs for with `invoke_signed`, which is then recorded as the creator. A payer, which may be the same signer, pays the account's rent and the [Fee](/docs/admin-and-fee/). Besides the creator, the payer and the Question, `create_question` takes:

- the Config, at the PDA with seed `config`;
- the chosen Route's account, at the PDA with seeds `route` and the Route's byte, the index of its `RouteConfig` variant, as [the Admin and the Fee](/docs/admin-and-fee/) describes;
- the Fee mint, as the Config names it;
- the payer's token account of the Fee mint, which must belong to the Classic Token Program;
- the treasury, as the Config names it;
- the Classic Token Program (`TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA`), the only token program creation accepts, and the System Program. Any other token program fails with Anchor's `InvalidProgramId`, and a token account of the Token Extensions Program fails with `AccountOwnedByWrongProgram`.

Creation moves the Fee that the chosen Route's account holds then from the payer's token account to the treasury with `transfer_checked`, so it fails if the payer holds less than that Fee. With a Fee of zero it makes no transfer, but the payer still passes a token account of the Fee mint.

## Question configuration

`QuestionConfig` holds what you choose on every Route.

| Field | Type | What it sets | Allowed | Default |
| --- | --- | --- | --- | --- |
| `specification` | `Specification` | The Specification's Arweave transaction ID (`arweave_transaction_id`, its 32 bytes as `[u8; 32]`), byte length (`length`, `u32`) and SHA-256 hash (`sha256`, `[u8; 32]`) | 1 to 5,000 bytes | Required |
| `outcome_count` | `u8` | How many Outcomes the Specification lists | 2 to 32 | Required |
| `ask_time` | `i64` | The Ask time, in Unix seconds: when the first Attempt may run, usually when your market closes | Now or later | Required |
| `deadline` | `Option<i64>` | The Deadline, in Unix seconds, or `None` for the default | 1 second to 100 years after the Ask time | 7 days after the Ask time |

## Panel configuration

`PanelConfig` is the `panel` field of the Independent panel and the Reviewed panel, since each starts with the Panel. Pass `None` for Opal's defaults, or `Some` with both fields set.

| Field | Type | What it sets | Allowed | Default |
| --- | --- | --- | --- | --- |
| `attempt_interval` | `u64` | Seconds between counted Attempts | 0 to 10 days | 12 hours |
| `minimum_confidence` | `u8` | The Minimum confidence: how sure the Panel must be, as a whole percent | 51 to 100 | 67 |

The IDL holds the defaults as the constants `DEFAULT_ATTEMPT_INTERVAL` and `DEFAULT_MINIMUM_CONFIDENCE`. A Question created with `None` stores `None` and gets Opal's defaults whenever they're read, so if an upgrade of Opal changes a default, the Question follows it. Pass `Some` to keep the values you pass whatever the defaults become. With an Attempt interval of 0, the next Attempt can be requested as soon as one is counted, which suits testing and demos.

The Minimum confidence is how sure the Panel must be of its pick before it becomes the Answer. A higher value means fewer wrong Answers but more "no Answer" reports, and so more Questions ending Void.

## Review configuration

`ReviewConfig` is the `review` field of the Reviewed panel, which requires it. Opal has no defaults for it, so you set every field. The Independent panel and the Trusted attester take no Review configuration.

| Field | Type | What it sets | Allowed |
| --- | --- | --- | --- |
| `reviewer` | `Pubkey` | The Reviewer's address | |
| `reviewer_can_overrule` | `bool` | Whether the Reviewer may Overrule, not only Veto | |
| `review_window` | `u64` | The Review window, in seconds | 0 to 10 days |

With a Review window of 0, the Panel's Answer is final as soon as it is posted. The Reviewer can still Veto while the Question is Pending.

The devnet tooling in `workflow/answer-question/devnet/` fills in a Review window of one day when you leave out `--review-window`. That is the tooling's choice, not Opal's: the instruction itself always takes the value you pass.

## Attest configuration

`AttestConfig` is the `attest` field of the Trusted attester.

| Field | Type | What it sets |
| --- | --- | --- |
| `attester` | `Pubkey` | The Attester's address: any address that can sign, directly or through a CPI |

## Limits in the IDL

The IDL publishes each range above as a pair of constants, so your client can check against Opal's own numbers. The Kit client that Codama generates from the IDL exports them too.

- `MIN_OUTCOME_COUNT` and `MAX_OUTCOME_COUNT`;
- `MIN_SPECIFICATION_LENGTH` and `MAX_SPECIFICATION_LENGTH`, in bytes;
- `MIN_DEADLINE_AFTER_ASK_TIME` and `MAX_DEADLINE_AFTER_ASK_TIME`, in seconds;
- `MIN_ATTEMPT_INTERVAL` and `MAX_ATTEMPT_INTERVAL`, in seconds;
- `MIN_MINIMUM_CONFIDENCE` and `MAX_MINIMUM_CONFIDENCE`, in whole percent;
- `MIN_REVIEW_WINDOW` and `MAX_REVIEW_WINDOW`, in seconds.

## Errors

Creation fails with:

- Anchor's `AccountNotInitialized` if the Admin hasn't created the Route's account yet;
- `WrongRouteSettings` if the Route account passed is another Route's;
- `InvalidOutcomeCount` unless there are 2 to 32 Outcomes;
- `InvalidSpecificationLength` unless the Specification is 1 to 5,000 bytes;
- `AskTimeInPast` if the Ask time is before the current time;
- `InvalidDeadline` unless the Deadline is 1 second to 100 years after the Ask time;
- `InvalidAttemptInterval`, on a Route with the Panel, unless Attempts are 0 to 10 days apart;
- `InvalidMinimumConfidence`, on a Route with the Panel, unless the Minimum confidence is 51 to 100;
- `InvalidReviewWindow`, on the Reviewed panel, unless the Review window is 0 to 10 days.

## Transaction size

Onchain, the Question stores only the Specification's Arweave address, byte length and SHA-256 hash, plus how many Outcomes it lists. That keeps creation small: on every Route, with a separate creator and payer and every optional field filled, a test checks that the creation transaction stays within 700 bytes. It fits a 1,232-byte legacy transaction with room for your own market-creation instructions. If you need more room, use a v0 transaction with an address lookup table.

## Bind your market to an Outcome

Bind each market or bet to the Question's address and an Outcome's index. The Answer is exactly one Outcome, or Void:

- If the Answer is Outcome *i*, the market reads Yes.
- If the Answer is another Outcome, it reads No.
- If the Answer is Void, it reads Void.

If your list might miss the real result, add an "Other" Outcome. Without one, a result you didn't list usually ends Void, but not always: the Panel can still pick a listed Outcome if it is sure enough, and on the Reviewed panel a Reviewer allowed to Overrule can replace a Void Answer with an Outcome during the Review window, unless the Void is the Reviewer's own Veto, which is final at once. On the Trusted attester, the Attester picks the Answer. What Void means for your funds is up to you; disclose it before users trade.

You can settle as soon as the Answer is final. [Read a Question and settle](/docs/read-a-question/) shows how to tell.
