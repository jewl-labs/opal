### Questions and roles

**Question**:
What Opal answers, such as "Who wins the 2028 US presidential election?" or "Will it rain in London on 1 January 2027?". It has a **Title**, a **Specification** and 2 to 32 **Outcomes**, and its **Answer** is exactly one of them, or **Void**.
_Avoid_: Group, event, market, assertion, condition

**Question configuration**:
What the **Integrator** supplies on every **Route** when creating a **Question**. It includes the **Specification**, the number of **Outcomes**, the **Ask time** and an optional **Deadline**.
_Avoid_: Question settings

**Outcome**:
One listed result of a **Question**, such as "Bob" or "Yes". An **Integrator**'s market binds to a Question and one of its Outcomes, and reads Yes if that Outcome is the **Answer**, No if another one is, and **Void** if the Question is.
_Avoid_: Option, choice, candidate, leg, selection, side

**Integrator**:
Any program that creates **Questions** and acts on their **Answers**. Usually it's a prediction-market venue that binds its markets or bets to **Outcomes** and settles them, but it can also be a DAO or an awards site. It lists the Outcomes, adding an "Other" Outcome if the list might miss the real result, and decides what **Void** means for its own funds.
_Avoid_: Operator, customer

**Admin**:
Opal's own address. It sets each **Route**'s **Fee**, in that Route's account, and which CRE workflow Opal accepts reports from, so it decides who can post **Answers**.
_Avoid_: Owner, authority, operator

**Threshold**:
How many **Panel** members must pick the same **Outcome** for it to become the **Answer**. The **Integrator** sets it per **Question** once Panels support several models.
_Avoid_: Quorum, consensus

**Minimum confidence**:
How sure the **Panel** must be of its pick, as a whole percent from 51 to 100, for that **Outcome** to become the **Answer**. Below it, the **Attempt** ends with no Answer. The **Integrator** sets it per **Question** on a **Route** with a **Panel**, or leaves it to Opal's default, now 67.
_Avoid_: Threshold, certainty, probability cutoff

**Answer**:
What was decided for a **Question**: exactly one of its **Outcomes**, or **Void**. It never changes once the Question is **Resolved**.
_Avoid_: Proposal, resolution, result

**Void**:
The **Answer** for a **Question** when no **Outcome** is picked: after a **Veto**, after three **Attempts** without an Answer, when the next request after the Question's 10 **Attempt requests** finds them used up, when the **Attester** posts it, or when anyone asks for it once the **Deadline** has passed while the Question is **Pending**. It belongs to the whole Question, so every Outcome reads Void.
_Avoid_: Unresolved, invalid, cancelled

**Reviewer**:
The address the **Integrator** names when creating a **Question** on a **Route** with a **Review** **Step**, which needs one. It can **Veto** the Question while it's **Pending** or **Answered** and, if the Integrator allows, **Overrule** it while it's Answered.
_Avoid_: Veto key, override key, operator, admin

**Veto**:
The **Reviewer** setting a **Question**'s **Answer** to **Void**. It is final at once.
_Avoid_: Override, cancel

**Overrule**:
The **Reviewer** setting a **Question**'s **Answer** to an **Outcome** it chooses, in place of the posted one, whether the **Panel** picked it or it is **Void**. It is final at once, and the Question records that the Reviewer decided it.
_Avoid_: Override, flip

**Review window**:
The period after an **Answer** is posted during which the **Reviewer** can still act. The **Integrator** sets it per **Question** on the **Reviewed panel**, from 0 to 10 days, and the Answer becomes final as soon as the window ends. With a Review window of 0, the Answer is final when it is posted.
_Avoid_: Veto window, liveness, challenge period, timelock

**Fee**:
What the **Integrator** pays Opal in USDC when it creates a **Question**. The **Admin** sets a Fee for each **Route**, in that Route's own account, and a Route is offered only once it has one. It covers getting an **Answer** however many **Attempts** that takes, and Opal keeps it if the Answer is **Void**.
_Avoid_: Bond, reward

### Routes

**Route**:
How a **Question** gets its **Answer**, made of one or more **Steps**. The **Integrator** picks the **Independent panel**, the **Reviewed panel** or the **Trusted attester** when creating a Question. The Route and its **Step configuration** are fixed for that Question, except that a Panel configuration left out follows Opal's current defaults. In the program, a `RouteConfig` is a Route with its Step configuration, which the Integrator passes to `create_question` and the Question stores.
_Avoid_: Path, strategy, pipeline, flow, mode

**Route account**:
The account that holds what applies to every **Question** on one **Route**: its **Fee**. The **Admin** creates and updates it, and a Question is created on a Route only once the Route has one. In the program it is `RouteSettings`, at a PDA with seeds `"route"` and the Route's one-byte index.
_Avoid_: Route config, which reads as the **Step configuration** an Integrator picks

**Step**:
One part of a **Route**. The first Step posts an **Answer**, and a later Step can still change it during its own window.
_Avoid_: Stage, block, module, node, hop

**Step configuration**:
The choices an **Integrator** makes for a **Step** when creating a **Question**. For the **Panel**, these are the Attempt interval and **Minimum confidence**, or none, for Opal's defaults whenever they're read; for **Review**, they are the **Reviewer**, whether they can **Overrule**, and the **Review window**; and for **Attest**, it is the **Attester**.
_Avoid_: Step settings

**Panel**:
A **Step** in which LLMs answer a **Question**, each on its own; the models are its members. Until several models are supported, it is a single Parallel Decisions call.
_Avoid_: Engine, model, oracle, AI

**Independent panel**:
The **Route** of the **Panel** alone. Its **Answer** is final as soon as it is posted, and nobody the **Integrator** names can change it.
_Avoid_: Panel route, panel only

**Reviewed panel**:
The **Route** of the **Panel**, then **Review**.
_Avoid_: Panel → Review, Panel with Reviewer

**Review**:
A **Step** after the **Panel** in which the **Reviewer** can **Veto** or **Overrule** the posted **Answer** until its **Review window** ends. The Reviewer can Veto from the start, even before the Panel posts an Answer.
_Avoid_: Check, approval

**Trusted attester**:
The **Route** of **Attest** alone. No **Attempts** run, and the **Answer** is final as soon as the **Attester** posts it. If the Attester never posts, anyone can give the **Question** a **Void** Answer at its **Deadline**, also final at once.
_Avoid_: Key, key route, manual, admin route

**Attest**:
A **Step** in which the **Attester** posts the **Answer**: an **Outcome**, or **Void**. It can post from the **Ask time** until just before the **Deadline**, while the **Question** is **Pending**.
_Avoid_: Vote, report, resolve

**Attester**:
The address the **Integrator** names when creating a **Question** on the **Trusted attester**, such as a person, a multisig or a PDA of the Integrator's own program, signing directly or through a CPI. It's up to the Attester to check the **Specification**'s rules and decide: Opal checks only that its Answer is one of the Question's **Outcomes** or **Void**.
_Avoid_: Key, oracle, signer, admin

### Asking

**Title**:
A **Question**'s short text, kept in its **Specification**, not onchain.
_Avoid_: Name, label

**Specification**:
A **Question**'s fixed JSON file on Arweave, up to 5,000 bytes: its **Title**, its **Outcomes** in order, and the rules for deciding which one happened, which sources to trust and how to handle edge cases. The Question records the file's address, byte length and SHA-256 hash, and how many Outcomes it lists.
_Avoid_: Description, metadata

**Ask time**:
When the first **Attempt** for a **Question** may run. The **Integrator** sets it, usually to when its market closes, and Opal refuses one in the past. On the **Trusted attester**, it is also when the **Attester** may first post the **Answer**.
_Avoid_: End time, expiry

**Attempt**:
A run to answer a **Question**, counted only when the run goes in full and as intended and Opal accepts its report. A run that ends with no **Answer** still counts: when the **Specification** fails its checks, when every gateway that answered served other bytes or had no file, or when the **Panel** says it is too early to answer, refuses, or picks below the **Minimum confidence**. A run that fails through Opal's or a provider's fault is an **Uncounted run** instead. Anyone can request one from the **Ask time** onward, and a Question gets at most three counted Attempts.
_Avoid_: Retry, round

**Attempt request**:
A call asking for an **Attempt**. It has a number. An **Uncounted run** closes it, so the next request can be made at once. A run that dies inside CRE before reporting leaves it without a report, and after 60 seconds without one the next request renews it. It becomes a counted Attempt only when Opal accepts an **Attempt result** for it. A **Question** gets at most 10 Attempt requests, renewals included. The request after the tenth gives it a **Void** **Answer** decided by `RequestsExceeded`, which is Opal's fault, not the **Integrator**'s or the **Panel**'s.
_Avoid_: Job, trigger

**Attempt run**:
What the workflow decides for one **Attempt request**: to stop without a report when Opal would ignore one, or to report an **Uncounted run**, no **Answer** or an **Outcome**. It is the workflow's code free of CRE, which its host hands the means of reading the **Question**, the time, fetching the **Specification** and asking the **Panel**. CRE hosts it on devnet and in production; Bun hosts it only in local tests.
_Avoid_: Job, execution

**Attempt result**:
The report for a run that went in full and as intended: its **Attempt request**'s number and an Answer byte, an **Outcome** index or `NO_ANSWER` for no **Answer**. Opal counts the **Attempt** and posts any Answer it names.
_Avoid_: Verdict, result report

**Uncounted run**:
A run for an **Attempt request** that fails through Opal's or a provider's fault, not the **Integrator**'s: no Arweave gateway answers, because each can't be reached, answers with a 5xx status or is rate limiting, or Parallel times out, replies with an error status, replies with something that isn't an answer, or can't be reached. The workflow reports it, and Opal closes the request without counting an **Attempt** or moving the Attempt interval, so a new request can be made at once. Only these failures make one: a run that fails inside CRE in any other way sends no report, and its request stays open until it can be renewed.
_Avoid_: Failed Attempt, retry

**Deadline**:
The cutoff for accepting **Attempt** reports, or the **Attester**'s Answer, while a **Question** is **Pending**, and the earliest time anyone can give it a **Void** **Answer**. The **Integrator** may set it up to 100 years after the **Ask time**, with a default of 7 days after it.
_Avoid_: Expiry, timeout

### States

**Pending**:
The state of a **Question** whose **Answer** isn't posted yet.
_Avoid_: Open, unresolved, failed

**Answered**:
The stored state of a **Question** whose **Answer** is posted on a **Route** with a **Review** **Step**, until the **Reviewer** acts or anyone records it **Resolved** after its **Review window** ends. Only Questions on such a Route pass through it.
_Avoid_: Proposed

**Resolved**:
The last stored state of a **Question**. On the **Independent panel** and the **Trusted attester**, posting the **Answer** records it at once. On the **Reviewed panel**, a **Veto** or an **Overrule** records it at once, and otherwise anyone records it once the **Review window** ends, which can be later than the moment the Answer becomes **Final**. The state says the Question is finished; the Answer is recorded alongside it, never in the state's name.
_Avoid_: Resolved_Yes, settled

**Final**:
An **Answer** is final from the time the **Question** records as `final_at`, and never changes again, whatever its stored state says. The **Integrator** settles on it then. It is the posting time on the **Independent panel** and the **Trusted attester**, the end of the **Review window** on the **Reviewed panel**, or the time of a **Veto** or **Overrule**.
_Avoid_: Settled, confirmed
