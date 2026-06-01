# Context-Aware TS Note Classification — Design

**Date:** 2026-06-01
**Status:** Approved (design)
**Component:** `src/webhooks/note-forwarder.ts`, `src/lib/anthropic.ts`

## Problem

When a technical-support (TS) operator posts a private note `Hugo: <text>`, the
webhook (`forwardNoteToCustomer`) decides how to reply to the customer. Today the
"access acknowledged" branch is gated by a single hard-coded Vietnamese prefix:

```
ACCESS_ACK_PREFIX = "hugo: đã xin access xong"   // src/lib/store-access.ts:71
```

If TS instead writes `Hugo: done`, `Hugo: done access`, or any other phrasing, the
note does **not** match and falls through to the generic relay path. The relay LLM
then has no context and fabricates a "fix is finished" message
(e.g. *"Great! Your section is now sticky and ready to go. You can publish it…"*)
even though the team has only just **requested store access** and the customer has
not granted it yet.

### Desired behaviour

At the access step, an acknowledgement note (`done`, `done access`,
`đã xin access xong`, …) must make Hugo send the customer the **access-accept
instructions**: *"we've requested access, please check your Shopify notification
and accept the collaborator request, then we'll continue helping you fix it."*

## Root cause

The branch decision in `forwardNoteToCustomer` uses exact-prefix keyword matching,
which cannot handle the many natural phrasings TS uses, and the word **"done"** is
inherently ambiguous between *"done requesting access"* and *"done fixing"*.

## Approach (chosen)

**LLM classifier + `store_access` signal + recent history.**

Replace the keyword gate with an LLM classification that reads:
1. The TS note (prefix stripped).
2. Whether store access has been granted (`store_access` in conversation meta —
   the strongest disambiguation signal).
3. A few recent conversation messages, **including operator notes** (so the model
   can see the just-posted `@Logan` access-request note).

The classifier returns one of two intents:
- `access_instructions` — the note acknowledges the access request was sent and
  the customer should be told to check their notification and accept. Typically
  when `store_access` is **not** yet granted.
- `relay` — everything else (fix done, "please tell the client X", etc.).

Rationale: `store_access` gives a reliable deterministic anchor, while the LLM
handles free-form phrasing and the ambiguous "done". Pure keyword matching is
brittle; pure LLM without the `store_access`/history context mis-handles "done".

## Flow

```
TS note "Hugo: ..." → handleCrispWebhook → forwardNoteToCustomer
  │
  ├─ 1. Fetch conversation messages (existing) AND conversation meta (new)
  │       - storeAccessGranted = hasStoreAccess(meta)
  │       - history = recent messages incl. operator notes
  │
  ├─ 2. classifyTsNote({ note, storeAccessGranted, history }) → intent
  │
  ├─ 3a. intent === "access_instructions"
  │        → translateAccessInstructions(ENGLISH_ACCESS_INSTRUCTIONS, customerMsgs)
  │        → postCrispText + audit note            [existing logic, unchanged]
  │
  └─ 3b. intent === "relay"
           → buildPrompt + callClaude → postCrispText + audit note   [existing]
```

## Components

### 1. `classifyTsNote` — new function in `src/lib/anthropic.ts`

```
classifyTsNote(args: {
  note: string;                 // prefix-stripped TS note
  storeAccessGranted: boolean;  // from conversation meta
  history: ConversationLine[];  // recent messages incl. operator notes (most recent last)
}): Promise<{ ok: boolean; intent?: "access_instructions" | "relay"; error?: string }>
```

- Dedicated system prompt describing the two intents and the decision rule
  (anchor on `storeAccessGranted`; treat ambiguous "done" as `access_instructions`
  only when access is **not** granted **and** the recent history shows an access
  request was made).
- Calls the existing `callClaude` with low temperature; output constrained to one
  token (`ACCESS_INSTRUCTIONS` or `RELAY`) and parsed.

### 2. Context fetch — `src/webhooks/note-forwarder.ts`

- Add a `fetchConversationMeta(sessionId, creds)` call (already exists in
  `crisp.ts`) to derive `storeAccessGranted` via `hasStoreAccess`.
- Build a compact `history` list from the already-fetched messages, including
  operator notes (not only `from: "user"` texts).

### 3. Branch decision — `src/webhooks/note-forwarder.ts`

- Replace the `matchAccessAcknowledged(noteContent)` gate with the classifier
  result.
- Keep `matchAccessAcknowledged` as a **fast-path / fallback** (backward compat):
  if it matches the canonical phrase, short-circuit to `access_instructions`
  without calling the classifier.

## Error handling (must not break the existing flow)

- **Meta fetch fails** → treat `storeAccessGranted` as unknown; fall back to the
  keyword fast-path (`matchAccessAcknowledged`); if no match → `relay`.
- **Classifier LLM fails** → fall back to keyword fast-path → `relay`.
- All failures are logged via the existing `console.error` audit-note pattern; the
  customer still receives a reply (relay) rather than nothing.

## Testing

New unit tests for the classifier decision (mock `callClaude`) and the
note-forwarder branch selection:

| note | storeAccessGranted | expected intent |
|---|---|---|
| `done` | false | access_instructions |
| `done access` | false | access_instructions |
| `đã xin access xong` | false | access_instructions (also via fast-path) |
| `done` | true | relay |
| `please tell the client to check theme name` | false | relay |
| `please buy now and publish` | true | relay |

- Fast-path test: `đã xin access xong` short-circuits without the classifier.
- Fallback tests: meta-fetch error and classifier error both degrade to keyword →
  relay.
- All 170 existing tests must remain green.

## Out of scope

- No change to the access-request side (`store-access.ts` `requireStoreAccess` /
  `@Logan` note), to the `automated: true` behaviour, or to the MCP tools.
- No new TS keyword convention is required; TS can keep writing free-form notes.
