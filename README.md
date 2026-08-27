# AI Customer Support Draft Agent - what I think is going on

I read the debrief a few times. The 8 issues you listed are really 4 problems,
and here is where each one sits in the pipeline.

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

> I have not seen your actual workflow, so I rebuilt what the debrief describes
> and fixed it there. This is the code I would put in your Code nodes. Run
> `npm test` if you want to check it, there is nothing to install and no API key
> needed.

---

## The one I would start with is number 3 on your list

> *"The knowledge-base parser silently fails on certain sheet layouts and falls
> back to a stale cached copy instead of erroring loudly."*

Everything else on your list breaks loudly. The run dies, or there is a debug
marker sitting in the text. Somebody notices.

This one does not. The parser just quietly hands back last week's answer, and it
looks completely normal in Slack. Your reviewer approves it because there is
nothing to catch. That is the one that actually reaches the customer, which is
why I would look at it first.

The cache itself is not the problem. The problem is that falling back to it is a
silent default instead of a decision:

| Policy | When the sheet fails validation |
|---|---|
| `FAIL_LOUD` (default) | Throw. KB cases get skipped rather than answered from old data. |
| `STALE_ALLOWED` | Use the cache, but mark it, and flag every draft that came from it in Slack. |

---

## Two of your issues are the same bug

The malformed record killing the run and the 429 killing the run are not two
bugs. It is one bug showing up twice. The whole batch runs as a single unit, so
anything that throws takes everything with it.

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

Test for this is in [`test/faultIsolation.test.js`](test/faultIsolation.test.js). A
malformed record and a 429 in the same batch, run still finishes:

```
summary: {"total":6,"succeeded":4,"failed":2,"retry_pending":1,"run_completed":true}
```

---

## The 8 issues grouped

| # | Problem | Your issues it covers | Code |
|---|---|---|---|
| 1 | No fault isolation, the whole batch runs as one unit | malformed record kills the run · 429 kills the run | [`processBatch.js`](src/processBatch.js) |
| 2 | Fails silently, nothing validates the sheet before trusting it | silent fallback to a stale cached copy | [`parseKnowledgeBase.js`](src/parseKnowledgeBase.js) |
| 3 | Context gets dropped between nodes so the model has to guess | vague fallbacks · *"based on your description"* over a photo | [`detectEvidence.js`](src/detectEvidence.js) |
| 4 | One substring filter doing two different jobs badly | keyword match wipes good drafts · debug markers leak | [`validateDraft.js`](src/validateDraft.js) |

The queue one I would not call a bug. Taking the oldest N is fine until you have
a backlog, and then newer urgent stuff just sits there. It is a missing policy
more than anything broken. → [`calculatePriority.js`](src/calculatePriority.js)

---

## What each email should be doing

Right now when something fails, what you get is "the n8n execution failed". What
you want is "email 123 is waiting on a retry". Most of the fix is just having
somewhere to put that.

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

No dependencies, it uses the test runner built into node. I named each test after
the issue in your brief it covers so you can match them up.

<details>
<summary><strong>A few results worth looking at</strong></summary>

The filter case you mentioned. This draft has "based on your description" in it
but it also correctly mentions the photo, so it is a good reply. Right now it
gets thrown away. Here it passes:

```
legitimate_sharing_banned_words   PASS   []
debug_marker                      BLOCK  ["debug_marker"]
unrendered_template               BLOCK  ["unrendered_template"]
```

Evidence wording. The code picks this, not the model, so it cannot get it wrong:

```
[]                  -> From what you have described
["image"]           -> Thanks for sending the photo
["image","video"]   -> Thanks for sending the 2 photos and the video
```

The backlog case. 500 old ones and a new urgent one, urgent goes first. Age still
counts for something so the old ones do not sit there forever:

```
1  URGENT-new   65.38  urgent_language,vip_customer,age_0.3h
2  old-0        45.00  age_168.0h
```

</details>

---

## Things I would want to check first

A few things I am not going to guess at:

- Does the LLM actually get the attachment contents, or just the fact that there
  is one? Those are two different fixes. What I did here handles the second.
- Why is there a cache on the KB in the first place? If it was put there to work
  around rate limits then the real fix is probably further upstream.
- The vague fallback replies, is that the classifier or the prompt? In n8n this
  is usually a field getting dropped between nodes rather than a bad prompt, so I
  would trace the data before touching any prompt.
- Is anything idempotent right now? If a run gets retried can the same email end
  up in Slack twice?

To do this properly on your side I would need the workflow JSON, a sample of the
KB sheet including one of the layouts that broke, and a look at some failed
executions. Also the priority weights in `calculatePriority.js` are just a
starting point I made up, you would need to tell me what counts as urgent.
