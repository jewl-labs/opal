---
title: The Specification
description: The format of an Opal Specification, the rules the file must follow, and how to write it so the Panel can answer it.
---

A Question's Specification is a JSON file of up to 5,000 bytes on Arweave. Upload it tagged `Content-Type: application/json`. Gateways serve some other content types wrapped in an envelope, and those bytes won't match the hash the Question records.

```json
{
  "version": 1,
  "title": "Who wins the 2028 US presidential election?",
  "outcomes": [
    { "name": "Alice" },
    { "name": "Bob" },
    { "name": "Carol" },
    { "name": "Other", "description": "Any candidate not listed above" }
  ],
  "rules": "The winner is the candidate certified by ..."
}
```

A Yes/No Question lists two Outcomes, `{ "name": "Yes" }` and `{ "name": "No" }`.

## The rules

- The file is UTF-8, with no byte order mark.
- `version` is 1.
- `title` isn't empty and is at most 200 characters, counted as Unicode code points. Write it as a short question.
- `outcomes` lists 2 to 32 Outcomes in a fixed order, as many as the Question records.
- Each `name` isn't empty, is at most 100 characters, counted as Unicode code points, is written in one script, and is unique, ignoring case.
- `description` is an optional string, and `rules` is a string.
- No other field appears, in the file or in an Outcome.

### How titles and names are checked

Titles and names are checked as traders see them: without characters that render as nothing (Unicode's default-ignorable code points, such as zero-width spaces and joiners, soft hyphens and bidi controls), in NFKC form, and without surrounding whitespace. So a Title or name of only whitespace or default-ignorable code points counts as empty, and `é` written as one character or as `e` with a combining accent, or `ＡＬＩＣＥ` and `Alice`, are the same name. Case is compared by upper- then lower-casing, so `Straße` and `STRASSE` match. Only the check normalises: the Panel reads the file as written.

"One script" follows the mixed-script test of Unicode's UTS #39: a Cyrillic `А` can't sit in a Latin name. Han written with kana (Japanese), Hangul (Korean) or Bopomofo (Chinese) counts as one script, and each character goes with the scripts it's used with, its Script_Extensions: digits, spaces, emoji and combining marks with any script, but the CJK comma `、` only with Chinese, Japanese and Korean. Letters outside Unicode's recommended scripts (UAX #31) count as one other script. A name mixing scripts on purpose, like `iPhone 東京`, fails. The check doesn't catch a whole name in a lookalike script, like Cyrillic `АВС` beside Latin `ABC`, so a frontend that shows Outcome names should treat them as the Integrator's text.

## Check the file before you create the Question

Opal can't check the file at creation. On the Independent panel and the Reviewed panel, an invalid one fails every Attempt, and the Question's Answer is Void after three counted Attempts, or through `void_after_deadline` once the Deadline passes, if that comes first. On the Reviewed panel, a Reviewer allowed to Overrule can still replace that Void with an Outcome during the Review window. On the Trusted attester no Attempts run and Opal checks nothing about the file, so the Attester's Answer, any listed Outcome or Void, stands whatever the file says. A gateway that answers 404 or 410 has no file, and if every gateway that answers has none, because the transaction ID is wrong or the file was never uploaded, the Attempt counts with no Answer, as it does for a file that fails its checks. Only a run in which no gateway answers at all, because each can't be reached, answers with a 5xx status or is rate limiting with 429, is an Uncounted run. It counts no Attempt, but each request uses one of the Question's 10 Attempt requests. Running out doesn't post Void by itself: once the tenth request has a report or has gone 60 seconds without one, the next `request_attempt` before the Deadline posts it, without waiting for the Attempt interval, as [Attempt requests](/docs/question-lifecycle/#2-attempt-requests) describes. At or after the Deadline, `void_after_deadline` posts it instead.

Before you create the Question, check that an Arweave gateway serves the exact bytes at `/raw/<transaction ID>`. Use the unpadded base64url transaction ID. The workflow reads the raw endpoint because some gateways redirect the regular transaction URL. Run the Specification check on the file too. `parseSpecification` and `checkSpecification` in [`workflow/answer-question/specification.ts`](https://github.com/jewl-labs/opal/blob/main/workflow/answer-question/specification.ts) are the check Opal's workflow runs, and they import nothing from Chainlink CRE. A frontend can run the same check on a Question's file to tell traders whether it can ever be answered.

### Allow time for gateways to serve fresh uploads

Upload the Specification well before its Ask time. A gateway can take minutes to serve a new upload, and until then it answers 404 or serves other bytes: in devnet testing, one gateway served the wrong bytes for several minutes while another served the correct file. If every gateway that answers has no file or serves bytes that fail the recorded length or SHA-256 check, the workflow reports "no Answer" and the Attempt counts. Before requesting the first Attempt, check that multiple gateways configured for the workflow serve the exact bytes.

## Write it for the Panel

The Panel reads the Title first, then the rules, then each Outcome's name and description, and searches the web from that text, starting at its beginning. So:

- name the subject in the Title;
- use the rules to settle anything ambiguous: which sources count, what happens if the event is postponed, how a tie resolves;
- use an Outcome's description to say what it covers, as "Other" does above.

The Panel's provider, Parallel, documents a 5,000-character cap on that text, which is why a Specification is at most 5,000 bytes. A character outside ASCII takes 2 to 4 bytes.
