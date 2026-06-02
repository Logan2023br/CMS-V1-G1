# Dedupe Escalation Notes — Design

**Date:** 2026-06-02
**Status:** Approved (design)
**Component:** `src/lib/escalation-shared.ts`, the 6 `escalate_*` tool `handler.ts`

## Problem

Each escalate tool posts a private note for the technical team. Today, if the
customer re-triggers the same issue (or Hugo calls the tool again), a **new
duplicate note is posted** for an issue that was already escalated. The team then
sees the same issue multiple times.

Desired: an issue should be noted **only once**. Before posting, check whether the
same issue was already noted in this conversation. If it is the SAME issue → do not
post again, just tell the customer it is already with the team. If it is a DIFFERENT
issue → post as normal.

## "Same issue" definition (chosen)

Two escalations are the **same issue** when they have the **same tool** (issue type)
AND the **same editor page**. Different tool OR different editor page = a new issue.

The editor page identity is the `id` query param of the editor link
(`...editor?type=page&id=<uuid>`), which is stable for the same page; if absent,
the full trimmed editor link is used.

Dedup key: `` `${toolName}|${editorPageId}` ``.

## Detection mechanism (chosen — Ⓐ: scan notes + marker)

Self-contained, no extra storage:
- Every escalation note posted by the tool ends with a compact marker line
  `[ref:<dedupKey>]`.
- Before posting, fetch the conversation's existing messages and check whether any
  note already contains the marker for this dedup key. If yes → skip posting.

## Flow (in `tryPostNoteWithScoring`, `src/lib/escalation-shared.ts`)

```
post note (hintedSessionId branch):
  1. marker = buildDedupMarker(dedupKey)                       // only when dedupKey provided
  2. fetch conversation messages (fetchConversationMessages)
  3. if notesContainMarker(messages, marker):
        return { posted: false, duplicate: true, noteContent }  // do NOT post
  4. else: noteContent += "\n" + marker ; postCrispPrivateNote(...)
```

If `dedupKey` is absent (defensive), behave exactly as today (post without a marker
or dedup check).

## Components

### 1. `src/lib/escalation-shared.ts` — pure helpers (testable) + wiring

```
function editorPageId(editorLink: string): string
  // returns the `id` query param of the editor link, else the trimmed link.

function makeDedupKey(toolName: string, editorLink: string): string
  // `${toolName}|${editorPageId(editorLink)}`

function buildDedupMarker(dedupKey: string): string
  // `[ref:${dedupKey}]`

function notesContainMarker(
  messages: { content?: unknown }[],
  marker: string
): boolean
  // true if any message content (string) includes the marker substring.
```

- `TryPostArgs` gains `dedupKey?: string`.
- `PostNoteResult` gains `duplicate?: boolean`.
- In the `hintedSessionId` branch of `tryPostNoteWithScoring`: when `dedupKey` is
  present, fetch messages, run the duplicate check, append the marker to the note on
  the non-duplicate path. (Requires importing `fetchConversationMessages` from
  `crisp.js`.)

### 2. The 6 `handler.ts`

Each handler builds and passes the dedup key. Tool name is the handler's own tool
id (string literal). Example for `escalate_section_issue`:

```
const noteResult: PostNoteResult = await tryPostNoteWithScoring({
  hintedSessionId: input.crisp_session_id,
  dedupKey: makeDedupKey("escalate_section_issue", editorLink),
  fields: { ... },
  providedTicketUrl: input.ticket_url,
  formatNote: formatSectionNoteContent,
});
```

Each handler already has `editorLink` in scope before the call.

## Customer-facing behaviour on duplicate

No handler-output change is required: when `posted === false` and there is no
`note_post_error`, the handler already returns `next_step_for_user =
await pickWaitMessage(...)` — the standard "we've forwarded your issue to the
technical team, please wait" message (in the customer's language). So a duplicate
quietly results in the **same wait message** and **no new note**.

`duplicate: true` is surfaced only for logging/clarity; it is NOT treated as an
error (`note_post_error` stays undefined on the duplicate path).

## Error handling

- If fetching messages fails, fall back to posting (do not block escalation on a
  transient read error) — a rare extra duplicate is better than a dropped
  escalation.
- `dedupKey` absent → no dedup, behave as today.

## Testing (pure helpers, `src/lib/escalation-shared.test.ts` or a new test file)

| helper | cases |
|---|---|
| `editorPageId` | link with `id=abc` → `abc`; link without `id` → trimmed link; non-URL → input string |
| `makeDedupKey` | `("escalate_section_issue", ".../editor?id=abc")` → `escalate_section_issue\|abc` |
| `buildDedupMarker` | `("k")` → `[ref:k]` |
| `notesContainMarker` | note list containing the marker → true; not containing → false; non-string content ignored |

All existing tests remain green.

## Out of scope

- No change to the classifier, `automated:true`, homepage guard, session_id, or the
  STRICT WORKFLOW description block.
- Dedup is per-conversation (the session we post to). Cross-conversation dedup is
  not in scope.
