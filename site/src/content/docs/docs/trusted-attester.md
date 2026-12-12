---
title: The Trusted attester
description: Name an address you trust, such as your multisig, a DAO or your own program, to post an Opal Question's Answer itself, final at once.
---

On the Trusted attester, an address you name, the Attester, posts the Question's Answer. No Panel runs and no Attempts are requested, so the Answer comes only from the Attester, or from `void_after_deadline` once the Deadline has passed. Your markets read the Question as on any other Route.

Use it when you already have someone you trust to decide, such as your own multisig, a DAO or a program of yours, and want your markets to read their Answers from Opal.

## Create the Question

Call `create_question` with your [Question configuration](/docs/create-a-question/#question-configuration) and `RouteConfig::TrustedAttester`, whose `attest` field is an `AttestConfig` naming the Attester. Pass the Trusted attester's account as the Route's account. Creation works through a CPI as on any Route, and charges the Trusted attester's own [Fee](/docs/admin-and-fee/). The Question has no Panel or Review configuration, and its `attempts` stay empty.

The Attester can be any address that can sign: a wallet, a multisig, or a PDA your program signs for with `invoke_signed`. It never changes once the Question is created.

## Post the Answer

```rust
attest(answer: Answer)
```

The Attester signs as `attester` and passes the Question. `answer` is `Answer::Outcome` with an Outcome index, or `Answer::Void`, and the Question stores it as it is. The Question becomes Resolved at once, with `decided_by` set to `Attester` and both `posted_at` and `final_at` set to the current time, and `attest` emits `AnswerPosted`. You can settle straight away.

The Attester can post from the Ask time until just before the Deadline, while the Question is Pending. `attest` fails with:

- `NoAttestStep` if the Question is on another Route, which has no Attest Step;
- `NotAttester` for any signer but the Question's Attester;
- `BeforeAskTime` before the Ask time;
- `AtOrAfterDeadline` at or after the Deadline;
- `QuestionNotPending` once the Question has an Answer, the Attester's or the Deadline's Void;
- `InvalidOutcome` for an index the Question has no Outcome at.

## The Attester decides

Opal checks nothing about the Attester's Answer against the Specification. It checks only that the Answer is one of the Question's Outcomes or Void. It's up to the Attester to check the Specification's rules and decide.

Nobody else can change the Answer: the Trusted attester has no Review Step, so `veto` and `overrule` fail with `NoReviewStep`, and `request_attempt` fails with `NoPanelStep`.

## If the Attester never posts

At or after the Deadline, anyone can call `void_after_deadline` on a Pending Question. It posts Void, decided by `DeadlineExceeded`, and the Question becomes Resolved at once. Opal keeps the Fee, as on every Route.
