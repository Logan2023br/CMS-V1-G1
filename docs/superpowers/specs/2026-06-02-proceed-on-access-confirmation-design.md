# Proceed When Customer Confirms Access Granted — Design

**Date:** 2026-06-02
**Status:** Approved (design)
**Component:** `src/lib/store-access.ts`, `src/lib/anthropic.ts`, `src/lib/crisp.ts`

## Problem

`store_access` is only READ in this codebase; it is set externally in production. In
test (and any conversation where the external write never happens), it stays empty,
so `requireStoreAccess` keeps re-posting the `@Logan` note and re-asking the
customer to accept on every message — an infinite loop. Even when the customer
clearly says they accepted ("Ok approved", "done, I accept"), the flow never moves
on to escalate the issue.

Desired: after the `@Logan` access request has been posted and the bot has asked the
customer to accept, when the customer confirms they accepted/granted access, the bot
must mark access as granted and proceed to the next step (note the issue) — and it
must NOT re-post the `@Logan` note on every message.

## Approach

Add a deterministic state machine to `requireStoreAccess`:

1. `store_access` set → proceed (unchanged).
2. `store_access` empty → look at conversation history:
   - **`@Logan` not yet posted** → first time: post `@Logan` (with a marker) + wait
     message (homepage gate as today).
   - **`@Logan` already posted** (marker found) → inspect the customer's latest real
     message:
     - A **server-side LLM classifier** says they confirmed access granted → write
       `store_access` to Crisp meta (persist) → proceed (`ready: true`).
     - Not confirmed → re-send the wait/accept message but do **NOT** re-post
       `@Logan` (fixes the loop + the `@Logan` spam).

"Already posted" and "granted" are both persisted deterministically (a note marker
and the `store_access` meta), so the decision does not depend on the Crisp AI agent.

## Components

### 1. `src/lib/anthropic.ts` — access-granted classifier

```ts
function buildAccessGrantedPrompt(customerMessage: string): BuildPromptOutput
function parseAccessGrantedResponse(rawText: string): boolean  // "ACCESS_GRANTED" → true, else false
async function classifyAccessGranted(customerMessage: string): Promise<{ ok: boolean; granted?: boolean; error?: string }>
```

System prompt: "The customer was asked to ACCEPT a Shopify collaborator-access
request. Does their message confirm they have accepted / granted it? Output ONLY
`ACCESS_GRANTED` or `NOT_YET`." Pure builder + parser are unit-tested; the network
wrapper reuses `callClaude`.

### 2. `src/lib/crisp.ts` — persist store_access

```ts
async function setStoreAccessMeta(
  sessionId: string,
  creds: CrispCreds,
  value: string
): Promise<{ ok: boolean; error?: string }>
```

`PATCH /v1/website/{websiteId}/conversation/{sessionId}/meta` with body
`{ "data": { "store_access": value } }` (custom data lives under `meta.data.data`,
matching `hasStoreAccess`). `value` = the customer homepage URL if available, else
`"customer-confirmed"`.

### 3. `src/lib/store-access.ts`

- **Marker on the `@Logan` note.** `ACCESS_REQUEST_MARKER = "[access-requested]"`.
  `requestAccessViaLogan` appends it to the note content. A note in history carrying
  this marker means access was already requested.
- **`requireStoreAccess` restructure** (no signature change):
  ```
  if !sessionId → wait message (as today)
  creds; if none → error (as today)
  meta = fetchConversationMeta(...)
  if hasStoreAccess(meta) → { ready: true }
  msgs = fetchConversationMessages(...)
  alreadyRequested = msgs.messages.some(m => typeof m.content==="string" && m.content.includes(ACCESS_REQUEST_MARKER))
  if alreadyRequested:
    lastCustomerMsg = last from:user text in msgs (fallback: customerLastMessageText)
    cls = await classifyAccessGranted(lastCustomerMsg)
    if cls.ok && cls.granted:
      await setStoreAccessMeta(sessionId, creds, customerHomepageUrl?.trim() || "customer-confirmed")
      return { ready: true }
    else:
      return access-pending wait output (note_posted: false; do NOT post @Logan)
  else:
    if mustAskHomepage(customerHomepageUrl, homepageProvidedByCustomer) → ask homepage
    else → requestAccessViaLogan(...)   // posts @Logan WITH marker
  ```

## Data flow

```
customer "done, I accept"
  → escalate tool → requireStoreAccess
  → store_access empty, @Logan marker present
  → classifyAccessGranted("done, I accept") = true
  → setStoreAccessMeta(...) writes store_access
  → ready:true → handler proceeds to editor-exit / note the issue
next call: hasStoreAccess = true → proceeds directly (no re-loop)
```

## Error handling

- `fetchConversationMessages` fails → treat as `alreadyRequested = false` → first-time
  path (may re-post once; acceptable, never blocks).
- `classifyAccessGranted` fails (`!cls.ok`) → treat as not-granted → wait message
  (fail-safe: never proceed on a failed classification).
- `setStoreAccessMeta` fails → still return `ready: true` for this turn (the customer
  confirmed); log the error. Worst case the next turn re-classifies.

## Testing

- `parseAccessGrantedResponse`: `"ACCESS_GRANTED"` → true; `"NOT_YET"`/`""`/other → false.
- `buildAccessGrantedPrompt`: embeds the customer message; system mentions
  `ACCESS_GRANTED` and `NOT_YET`.
- `requireStoreAccess` / network pieces are not unit-tested directly (Crisp/LLM I/O),
  matching the codebase. All existing tests stay green.

## Out of scope

- No change to the classifier-for-TS-notes, dedup of issue notes, `automated:true`,
  session_id-from-header, or the customer-sent-URL verification.
- Cross-conversation state; only the current session is considered.
