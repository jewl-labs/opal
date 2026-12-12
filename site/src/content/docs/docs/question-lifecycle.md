---
title: The Question lifecycle
description: How an Opal Question moves from creation to its final Answer, with every instruction, state, event and error.
---

A Question starts Pending. Once its Answer is posted, it becomes Resolved on the Independent panel and the Trusted attester, or Answered on the Reviewed panel. The Question records when its Answer becomes final as `final_at`, and from then on the Answer never changes again, whatever the stored state says: an Answered Question stays Answered after its Review window ends, until anyone calls `finalize` to record Resolved.

## 1. Creation

The Integrator calls `create_question` with the `RouteConfig` of the Route it picks, as [Create a Question](/docs/create-a-question/) describes. The Question stores that `RouteConfig`, which holds its Steps' configurations: the Panel configuration on the Independent panel and the Reviewed panel, or `None` for Opal's defaults, the Review configuration on the Reviewed panel, and the Attest configuration on the Trusted attester. It also stores the Specification's Arweave transaction ID, byte length and SHA-256 hash, the number of Outcomes, the Ask time and the Deadline, and, on a Route with the Panel, its `attempts`. It starts Pending, with no `final_at`.

## 2. Attempt requests

Anyone calls `request_attempt` once the Ask time has passed. It numbers the request, records when it was made in the Question's `attempts` and emits `AttemptRequested` with the Question's address and the request number. It fails with:

- `NoPanelStep` on the Trusted attester, whose Route has no Panel Step;
- `BeforeAskTime` before the Ask time;
- `AtOrAfterDeadline` at or after the Deadline;
- `QuestionNotPending` once the Question isn't Pending, which includes after three counted Attempts;
- `AttemptIntervalNotPassed` until the Attempt interval has passed since the last counted Attempt;
- `RequestStillOpen` while another request is open and less than 60 seconds old.

Only the failures [The Panel answers](#3-the-panel-answers) lists, where no Arweave gateway answers or Parallel fails, send an Uncounted run, which closes the request at once, as [A report arrives](#4-a-report-arrives) describes. Any other failure inside CRE sends no report, so the request stays open until it has gone 60 seconds without one. The next call then renews it, with a new number and no Attempt counted. The IDL holds the delay as `RENEWAL_DELAY`.

A Question gets at most 10 Attempt requests, renewals included, which the IDL holds as `MAX_ATTEMPT_REQUESTS`. The call after the tenth request succeeds without opening one, once the tenth has been answered or has gone 60 seconds without a report, even before the Attempt interval has passed: it posts Void, decided by `RequestsExceeded`, with the state and `final_at` the Route gives any posted Answer, and emits `AnswerPosted`. This Void is Opal's fault, not the Integrator's or the Panel's. On the Reviewed panel a Reviewer allowed to Overrule can still do so during the Review window.

## 3. The Panel answers

Each Attempt request starts one run of Opal's Chainlink CRE workflow. For now the Panel is a single Parallel Decisions call: the run fetches the Specification from Arweave, checks its bytes against the hash the Question records and checks it against the [Specification rules](/docs/specification/). It then asks Parallel to pick an Outcome, or to say the event hasn't concluded or the evidence doesn't settle it. Opal's `Report` enum, in the IDL, has two kinds:

- **An Attempt result,** for a run that went in full and as intended: the request number and an Answer byte, an Outcome index or `NO_ANSWER`, 255, for "no Answer". If Parallel picks an Outcome with a probability of at least the Minimum confidence in the Question's Panel configuration, or Opal's default if it stores none, the report names that Outcome. If Parallel says "unknown", refuses or picks below the Minimum confidence, if the file fails its checks, or if every Arweave gateway that answered served other bytes or had no file, answering 404 or 410, it says "no Answer". These are the Integrator's Specification or the Panel's judgement, so the Attempt counts.
- **An Uncounted run,** for a run that failed through Opal's or a provider's fault: the request number alone. The run reports one if no Arweave gateway answers, because each can't be reached, answers with a 5xx status or answers 429 for rate limiting, or if Parallel times out, replies with an error status, replies with something that isn't a Decisions answer, or can't be reached.

A gateway can take minutes to serve a new upload, so [upload the Specification well before the Ask time](/docs/specification/#allow-time-for-gateways-to-serve-fresh-uploads).

The workflow delivers its report through Chainlink's forwarder, which calls Opal's `on_report` with four accounts in this order: the forwarder state, the forwarder's authority for Opal, the Question and the Config. `on_report` fails with:

- `WrongForwarderState` unless the forwarder state is the one the [Config](/docs/admin-and-fee/) names;
- `WrongForwarderAuthority` unless the authority is the PDA with seeds `forwarder`, the forwarder state and Opal's program ID under the Config's forwarder program. That authority must also sign;
- `InvalidReportMetadata` unless the report's metadata is the 64 bytes CRE sends;
- `WrongWorkflowOwner` or `WrongWorkflowName` unless the metadata names the Config's workflow owner and workflow name;
- `InvalidReport` unless its payload is exactly one Borsh-encoded `Report`.

## 4. A report arrives

A report for the open request closes the request, and `on_report` emits `ReportAccepted` with the Question's address and the report. Any Answer posted by any means also closes the open request, so no later report changes a decided Question.

- **It is an Uncounted run.** No Attempt is counted and the Attempt interval doesn't move, so anyone can request a new Attempt at once. The Question stays Pending.
- **It is an Attempt result naming one of the Question's Outcomes.** That Outcome is posted as the Answer, decided by `Panel`, at the current time. On the Independent panel the Question becomes Resolved at once, with `final_at` set to that time. On the Reviewed panel it becomes Answered, with `final_at` set to that time plus the Review window. `on_report` emits `AnswerPosted`.
- **It is an Attempt result that says "no Answer"**, or names an index the Question has no Outcome at. The Attempt is counted and the Question stays Pending. The third counted Attempt without an Answer, `MAX_COUNTED_ATTEMPTS` in the IDL, posts Void, decided by `AttemptsExceeded`, with the state and `final_at` the Route gives any posted Answer, and emits `AnswerPosted`.

An Attempt counts only when its run goes in full and as intended and Opal accepts its Attempt result, including one that says it is too early to answer. Counted Attempts are spaced by the Question's Attempt interval, which runs from the last counted Attempt only: neither a renewal nor an Uncounted run moves it.

A report of either kind for a Question that isn't Pending, for any request but the open one, or for a Pending Question at or after its Deadline succeeds, logs why and changes nothing, so the forwarder doesn't retry it. A Question on the Trusted attester never has an open request, so every report for one changes nothing.

## 5. The Deadline

At or after the Deadline, anyone can call `void_after_deadline` on a Pending Question. It posts Void, decided by `DeadlineExceeded`, with the state and `final_at` the Route gives any posted Answer, and emits `AnswerPosted`. It fails with `BeforeDeadline` before the Deadline and `QuestionNotPending` once the Question isn't Pending.

## 6. The Attester answers

On the Trusted attester, no Attempt runs. The Attester calls `attest`, signing as `attester`, with `Answer::Outcome` and an Outcome index, or `Answer::Void`. The Question becomes Resolved at once, decided by `Attester`, with the current time as the posted time and `final_at`, and `attest` emits `AnswerPosted`. It fails with:

- `NoAttestStep` on the Independent panel and the Reviewed panel, whose Routes have no Attest Step;
- `NotAttester` for any signer but the Attester;
- `BeforeAskTime` before the Ask time;
- `AtOrAfterDeadline` at or after the Deadline, when only `void_after_deadline` can post;
- `QuestionNotPending` once the Question isn't Pending;
- `InvalidOutcome` for an index the Question has no Outcome at.

[The Trusted attester](/docs/trusted-attester/) covers it in full.

## 7. Review

Whether the Panel, running out of Attempts or the Deadline posts its Answer, a Question on the Reviewed panel becomes Answered, and its Review window runs from the posted time to `final_at`. Until then, the Reviewer can act, signing as `reviewer`. On the Independent panel and the Trusted attester, whose Routes have no Review Step, both actions fail with `NoReviewStep`, and on the Reviewed panel any signer but the Reviewer fails with `NotReviewer`. Both actions resolve the Question at once, record the Reviewer as the decider and the current time as the posted time and `final_at`, and close any open Attempt request, so a later report changes nothing.

- **`veto`** works while the Question is Pending or Answered. It sets the Answer to Void and emits `Vetoed`.
- **`overrule`** takes an Outcome index and works only while the Question is Answered. It sets the Answer to that Outcome and emits `Overruled`. It fails with `QuestionNotAnswered` while the Question is Pending, `OverruleNotAllowed` if the Integrator didn't allow the Reviewer to Overrule, and `InvalidOutcome` for an index the Question has no Outcome at. A Void Answer, from Attempts or the Deadline, can be Overruled like any other.

Both fail with `AnswerFinal` once `final_at` has passed: when the Question is Resolved, or when the Review window has ended even though the stored state still says Answered.

## 8. Finalize

Once `final_at` has passed, anyone can call `finalize` on an Answered Question. It records Resolved, leaving the Answer and `final_at` as they are, and emits `Finalized`. It fails with `ReviewWindowOpen` before `final_at` and `QuestionNotAnswered` unless the Question is Answered. The Answer is final from `final_at` whether or not anyone calls it.

## Overflow

`create_question`, `request_attempt`, `on_report` and `void_after_deadline` fail with `Overflow` if a time or count they compute doesn't fit its type: a 64-bit time, as with an Ask time or Deadline near the largest timestamp, the 32-bit request number or the 8-bit count of counted Attempts.
