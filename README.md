# AI Customer Support Draft Agent - Diagnosis

**Your eight issues are four root defects.** Here is where each one lives.

```mermaid
flowchart LR
    A[Scheduled trigger] --> B[Read pending emails]
    B --> C{Select batch}
    C --> D[Classify issue]
    D --> E{Case type<br/>matched?}
    E -->|yes| F[Knowledge base lookup]
    E -->|no| G[LLM fallback draft]
    F --> H[Quality filter]
    G --> H
    H --> I[Slack card:<br/>Approve / Edit]
    I --> J[Human sends]

    B -.-> D1["**1. No fault isolation**<br/>one malformed record<br/>kills the entire run"]
    G -.-> D1b["**1. No fault isolation**<br/>a 429 kills the entire run"]
    C -.-> D5["**5. Missing policy**<br/>oldest N - newer urgent items<br/>stuck behind the backlog"]
    D -.-> D3["**3. Lossy context**<br/>evidence type dropped -<br/>'based on your description'"]
    F -.-> D2["**2. Silent failure**<br/>falls back to a stale cached<br/>copy instead of erroring"]
    H -.-> D4["**4. Wrong-level validation**<br/>keyword match wipes<br/>otherwise-good drafts"]

    classDef defect fill:#fdecea,stroke:#c62828,color:#8e0000,stroke-width:2px;
    classDef stage fill:#eef2ff,stroke:#4f46e5,color:#1e1b4b;
    classDef human fill:#e8f5e9,stroke:#2e7d32,color:#1b5e20;
    class D1,D1b,D2,D3,D4,D5 defect;
    class A,B,D,F,G,H stage;
    class I,J human;
```

> Reconstruction from your debrief - I have not seen your workflow yet. Every
> module here is the logic I would drop into your Code nodes, and every issue in
> your brief is covered by a test: `npm test`, no install, no API keys.

---

## The one I would fix first is third on your list

> *"The knowledge-base parser silently fails on certain sheet layouts and falls
> back to a stale cached copy instead of erroring loudly."*

Every other issue in your brief fails **loudly** - your reviewer catches those.
This one fails **quietly and reaches the customer**: the parser serves last
week's answer as a clean, canonical-looking draft, so the human review step you
built to catch bad answers cannot catch it. Nothing about the draft looks wrong.

The fix is to make the stale fallback an explicit policy, not a silent default:

| Policy | When the sheet fails validation |
|---|---|
| `FAIL_LOUD` *(default)* | Throw. KB cases are skipped, never answered from stale data. |
| `STALE_ALLOWED` | Serve the cache - marked stale, every draft built from it flagged on the Slack card. |

---

## Fault isolation - the defect behind two of your issues

*"One malformed record… kills the entire batch run"* and *"a rate-limit response…
can kill the whole batch run"* are the same defect: the run is one atomic unit
instead of N independent units.

```mermaid
flowchart TD
    subgraph TODAY["TODAY - one atomic run"]
        direction LR
        T1["email 1<br/>drafted"] --> T2["email 2<br/>drafted"]
        T2 --> T3["email 3<br/>malformed record"]
        T3 --> TX["RUN DIES<br/>emails 4–100<br/>never processed"]
    end

    subgraph FIXED["FIXED - N isolated items"]
        direction LR
        F1["email 1<br/>AWAITING_REVIEW"] --> F2["email 2<br/>AWAITING_REVIEW"]
        F2 --> F3["email 3<br/>FAILED<br/>logged to ledger"]
        F3 --> F4["email 4<br/>RETRY_PENDING<br/>429, backoff"]
        F4 --> F5["emails 5–100<br/>all processed"]
    end

    TODAY ~~~ FIXED

    classDef dead fill:#fdecea,stroke:#c62828,color:#8e0000,stroke-width:2px;
    classDef ok fill:#e8f5e9,stroke:#2e7d32,color:#1b5e20;
    classDef warn fill:#fff8e1,stroke:#f9a825,color:#7f5f00;
    class T3,TX dead;
    class T1,T2,F1,F2,F5 ok;
    class F3,F4 warn;
    style TODAY fill:#fff,stroke:#c62828,stroke-width:2px,color:#8e0000;
    style FIXED fill:#fff,stroke:#2e7d32,stroke-width:2px,color:#1b5e20;
```

Verified in [`test/faultIsolation.test.js`](test/faultIsolation.test.js) - a malformed
record **and** a 429 in the same batch:

```
summary: {"total":6,"succeeded":4,"failed":2,"retry_pending":1,"run_completed":true}
```

---

## Eight issues, four root defects

| # | Root defect | Your issues it explains | Fix |
|---|---|---|---|
| **1** | **No fault isolation** - one atomic run, not N independent items | malformed record kills the run · 429 kills the run | [`processBatch.js`](src/processBatch.js) |
| **2** | **Silent failure** - no validation at the trust boundary | silent fallback to a stale cached copy | [`parseKnowledgeBase.js`](src/parseKnowledgeBase.js) |
| **3** | **Lossy data contracts** - context dropped between stages, so the model guesses | vague fallbacks · *"based on your description"* over a photo | [`detectEvidence.js`](src/detectEvidence.js) |
| **4** | **Validation at the wrong level** - one substring filter doing two unrelated jobs | keyword match wipes good drafts · debug markers leak | [`validateDraft.js`](src/validateDraft.js) |

Plus one that is **not a bug - it is a missing policy**: *"only processes a limited
number of oldest items per run."* `oldest N` is correct until a backlog exists,
then it becomes head-of-line blocking. → [`calculatePriority.js`](src/calculatePriority.js)

---

## Per-item lifecycle - the state model missing today

Today a failure means *the n8n execution failed*. It should mean *item 123 is
retry-pending*. That distinction is the whole fix.

```mermaid
stateDiagram-v2
    [*] --> RECEIVED
    RECEIVED --> QUEUED: scored & ranked
    QUEUED --> PROCESSING: selected in batch
    PROCESSING --> DRAFTED: KB hit or LLM fallback
    PROCESSING --> RETRY_PENDING: 429 / timeout / 5xx
    PROCESSING --> FAILED: malformed record
    RETRY_PENDING --> QUEUED: backoff elapsed
    DRAFTED --> AWAITING_REVIEW: passes validation
    DRAFTED --> BLOCKED: debug marker / template artifact
    AWAITING_REVIEW --> APPROVED: human approves
    AWAITING_REVIEW --> EDITED: human edits
    BLOCKED --> AWAITING_REVIEW: regenerated
    APPROVED --> SENT
    EDITED --> SENT
    SENT --> [*]
    FAILED --> [*]: logged to ledger
```

---

## Run it

```bash
npm test
```

```
# tests 39
# pass 39
# fail 0
```

Zero dependencies. Every test is named after the issue from your brief it covers.

<details>
<summary><strong>Three results worth expanding</strong></summary>

**Your filter's false positive, fixed.** This draft contains the banned phrase
*"based on your description"* **and** correctly references the photo. Today it is
wiped out. Now it passes:

```
legitimate_sharing_banned_words   PASS   []
debug_marker                      BLOCK  ["debug_marker"]
unrendered_template               BLOCK  ["unrendered_template"]
```

**Evidence referenced accurately** - phrasing chosen by code, so the model can
never guess wrong:

```
[]                  -> From what you have described
["image"]           -> Thanks for sending the photo
["image","video"]   -> Thanks for sending the 2 photos and the video
```

**Your backlog scenario.** 500 old items, one new urgent - it goes first, and the
old items still rise by age rather than starving:

```
1  URGENT-new   65.38  urgent_language,vip_customer,age_0.3h
2  old-0        45.00  age_168.0h
```

</details>

---

## Before I commit to an approach

Four things I would confirm rather than guess:

- **Does the LLM receive attachment *contents*, or only that an attachment exists?**
  Different fixes - this repo solves the second.
- **Why does the KB cache exist at all?** If it is a rate-limit workaround, the
  real fix may be upstream of the parser.
- **Is the classifier or the prompt causing vague fallbacks?** In n8n this is
  usually a dropped field, not a bad prompt. I would trace the data first.
- **Is anything idempotent today?** On a retried run, can the same email reach
  Slack twice?

To turn this into your actual fix I would want the workflow JSON, a KB sheet
sample including a layout that has failed, and read access to recent failed
executions. The priority weights in `calculatePriority.js` are a starting
proposal, not a recommendation - *"urgent"* is your definition to make.
