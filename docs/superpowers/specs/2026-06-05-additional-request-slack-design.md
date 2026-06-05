# Additional-Request → Slack (per-conversation routing) — Design

**Date:** 2026-06-05
**Status:** Approved (design)
**Component (new):** `src/lib/slack.ts` (shared, reused by all MCP tools) +
`src/lib/slack-route.ts` (read route from existing Crisp notes), a classifier
branch in `src/lib/anthropic.ts`, and wiring in the customer-message path.

## Problem

After an issue has been escalated (`note_posted === true`) the TS team is fixing
it and the customer is told to wait. If the customer then sends **more messages**
— a follow-up question, or a **new fix/feature request within the same issue** —
the current architecture has no clean handler. The escalate_* tools each drive a
single case; Hugo (an LLM) then improvises off-script, which is the
non-determinism the recent fixes were removing.

### Desired behaviour

While an issue is in progress (escalated, waiting on TS, **not yet resolved**),
when the customer sends another message:

1. **Hugo self-handles** safe, in-scope chatter (greeting, "any update?").
2. **Hugo cannot answer, OR the customer raises a new fix/feature request that
   belongs to the current issue** → Hugo:
   a. asks for details until it understands the request,
   b. asks the customer **"is there any other issue/request?"**,
   c. once the customer is done, **collects all the new requests**,
   d. relays the summary into the conversation's **Slack thread** and **tags the
      TS who is handling the case**, telling TS the customer needs more.

The Slack destination (thread) and the person to tag are **derived per
conversation from notes already present in the conversation** — not hard-coded,
not a special config note.

## Guiding principle

Keep the project's deterministic philosophy: **the conversation is Hugo's job,
but the act of posting to Slack lives in shared code.** When unsure whether a
message is safe to answer, do NOT self-answer — treat it as a new request.

## Route detection — read from existing Crisp notes

Two signals, both from notes already in the conversation:

### A. Which thread to post into — the `Slack: <link>` note

Crisp's Slack integration **auto-posts** a note ~1s after Hugo posts an issue
note, e.g.:

```
Slack: https://bravebits.slack.com/archives/C010M60AV8C/p1780629232311489
```

Parse by regex:
- **channel** = `C010M60AV8C`
- **thread_ts** = `1780629232.311489` (digits after `p`; insert a dot before the
  last 6 digits)

This note is reliably present shortly after escalation.

### B. Whom to tag — the `<Name> start` note

A TS signals they have taken the case by leaving a note whose text is
`<Name> start` (e.g. `Logan start`). This note **arrives later** than the
`Slack:` note. The name in the note text maps to a Slack member ID:

| Name  | Slack member ID |
|-------|-----------------|
| Logan | `U069AGKJH0C`   |
| Hew   | `U07M3A6Q57Y`   |
| Bevis | `U08FH57615F`   |
| Alfie | `U07P8DN757X`   |
| Max   | `U014K1NJFB3`   |
| Aasim | `U03PF8LDR1Q`   |

Detection: a note whose text contains a known TS name followed by `start`
(case-insensitive). If multiple `start` notes exist, the **most recent** wins.

**Gate:** if no `<Name> start` note exists yet, do **NOT** post to Slack. Hold the
summary as pending and post only once a `start` note appears.

## Flow (new request while waiting on TS)

```
Customer sends a message during an in-progress, not-resolved issue
        │
        ▼
[Classifier] in_flow_signal / hugo_can_answer / new_request
        │
   new_request
        ▼
Hugo asks for details → asks "any other issue?" → collects all new requests
        ▼
Check conversation notes for "<Name> start"
        ├─ not present yet → store summary as PENDING in meta (do not post)
        │        └─ when a "<Name> start" note later appears → flush pending → post
        └─ present → summarise (English) + post into Slack thread + tag <@member_id>
```

## Shared function (written once, reused by every MCP tool)

The Slack-posting logic is a **single shared function** in `src/lib/slack.ts`,
not duplicated per tool. When any MCP tool needs it, it calls the function and
passes the required info; the function does the rest.

- `src/lib/slack.ts` — `postToThread({ channel, thread_ts, text })`: thin Slack
  Web API `chat.postMessage` client (bot token, scope `chat:write`). Plus a
  helper to build the tag text `<@member_id> ...`.
- `src/lib/slack-route.ts` — parse the `Slack:` note → `{channel, thread_ts}`;
  parse the `<Name> start` note → `member_id` via the name→ID map; expose
  `resolveSlackRoute(conversation)` → `{channel, thread_ts, member_id} | null`
  (null when the `start` note is not present yet).

Slack **Web API + bot token** is required (not Incoming Webhook / Crisp bridge):
only it supports replying into a specific `thread_ts` and a real `<@USERID>`
mention.

### Message format

The posted message looks like:

```
<@BBBot> <@U069AGKJH0C>
The customer wants to ask more questions: <English summary of the new request(s)>
```

- A leading mention line: `@BBBot` (TBD: fixed mention — confirm its member/group
  ID, or whether it is just the bot author rendering) followed by the PIC mention
  `<@member_id>` resolved from the `<Name> start` note.
- Body opens with the fixed lead `The customer wants to ask more questions:` then
  the English summary.

## Scope & timing — when this is (not) used

USE only when **both**:
- the issue is escalated and **waiting for TS to fix** (not yet resolved), AND
- the customer's new ask **belongs to that same issue**.

Do NOT use when:
- the ask is **outside** the current issue / unrelated, OR
- the issue is **already resolved** (solution delivered / fixed / closed). After
  resolution, a new issue follows the normal escalate-and-note flow — this
  function is not used.

Determining "resolved": there is no hard flag from the user's description —
derived by **reading the conversation context** (is the current issue still
pending a fix, or has a solution been delivered / the conversation moved on).
This is a soft, context-based judgement; refine during implementation.

## Edge cases / guards

1. **Anti-spam.** A new request may span several fragmented messages. Post to
   Slack **once per collected request set**, only after Hugo has asked "any other
   issue?" and the customer is done. Track posted/pending state in conversation
   meta.
2. **`start` not present yet.** Hold the summary as pending in meta; flush and
   post when a `<Name> start` note appears (re-checked on later customer messages
   and/or on note events).
3. **`Slack:` note missing/unparseable.** Should be rare (auto-posted). If absent,
   do not post; flag via a Crisp private note so a human notices.
4. **Overlap with existing `escalate_*` tools.** If the new request matches a known
   issue type with its own tool (page broken, animation, section, speed,
   horizontal scroll, theme override), use that tool — not this function.
5. **Language.** Slack summary is English (for TS). Customer-facing replies stay
   in the customer's language.

## Setup (one-time, ops)

- Create a Slack app, add bot scope `chat:write`, install, obtain
  `SLACK_BOT_TOKEN`; add it to `.env`.
- Invite the bot into the target channel(s), else `chat.postMessage` returns
  `not_in_channel`.

## Components (isolation)

- `src/lib/slack.ts` — Slack Web API client + tag-text helper. Mockable in tests.
- `src/lib/slack-route.ts` — parse notes → route; name→ID map; pending/posted meta
  helpers. Pure parsing + meta I/O. Unit-testable.
- classifier addition in `src/lib/anthropic.ts` — `classifyWaitingMessage` →
  `in_flow_signal | hugo_can_answer | new_request`.
- shared invocation point used by the escalate_* tools (or one thin tool Hugo
  calls) — delegates to the two libs above.

## Open items to confirm during implementation

- Whether Hugo invokes this via one thin MCP tool, or the existing escalate_*
  tools call the shared function internally when re-invoked.
- Exact meta keys for the pending-summary and posted markers.
- The precise trigger to flush a pending summary once `start` appears (next
  customer message vs note webhook).
- Whether the name→ID map lives as a constant in `slack-route.ts` (recommended,
  easy to extend) or in env.

## Testing

- `slack-route.ts`: parse `Slack:` permalink → `{channel, thread_ts}`; parse
  `<Name> start` → member_id for every name in the map + case-insensitivity;
  most-recent-start wins; returns null when no `start` note; meta round-trip for
  pending/posted.
- `slack.ts`: `chat.postMessage` payload shape; `not_in_channel` / auth error
  handling (mocked HTTP).
- classifier: fixtures for each branch incl. ambiguous "I also want X" →
  `new_request`.
- end-to-end: start-absent → pending, no Slack call; start-appears → flush +
  post + tag correct ID; duplicate → no second post.
