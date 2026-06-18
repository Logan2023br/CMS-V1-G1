# Cross-Shift Follow-up — Same-Issue vs New-Issue Routing — Design

**Date:** 2026-06-18
**Status:** Approved (design)
**Revises:** `docs/superpowers/specs/2026-06-11-issue-followup-routing-design.md`
(adds the **issue-identity** signal and changes how same-issue follow-ups build
their note — reuse the OLD note's info instead of a freshly generated summary).
**Components (changed):** `src/lib/followup-routing.ts`,
`src/lib/followup-handler.ts`, a new classifier in `src/lib/anthropic.ts`,
server instructions in `src/mcp/index.ts`.

## Problem

When a customer messages again on a conversation that already has an escalated
issue, the bot must decide whether they are following up on the **same** issue or
raising a **new/different** issue — and act differently for each:

- **Same issue, not fixed yet** → the current-shift TS just needs to *check* it.
  Do NOT re-interrogate the customer; build the note from the information already
  captured in the OLD escalation note.
- **New issue** → it has not been triaged yet, so gather the case-specific
  required info first (editor link, publish consent, exit-editor, etc. per issue
  type), then note/escalate it like any fresh issue.

The 2026-06-11 routing already branches on ticket type / kind / urgency / shift,
but it (a) lacks the same-issue vs new-issue distinction and (b) builds same-issue
notes from a freshly generated `requestSummary` and, for new issues on a dev
ticket, skips intake. This spec corrects both.

## New signal — issue identity (same vs new)

`classifyFollowupTarget(customerMessages, openIssueDescriptions)` →
`same_issue | new_issue`:

- `same_issue` — the customer is still talking about an already-escalated issue
  (same symptom/page/feature), e.g. "you said it was fixed but it still isn't",
  "still broken", "any luck on the syncing?".
- `new_issue` — the customer raises a different problem than any open escalation
  (different symptom/page/feature).

The classifier **reads and understands the whole conversation** (the open issue
descriptions come from our own escalation notes), judging by MEANING in any
language; examples are illustrative only. On classifier failure, default to
`same_issue` (safer: notify a TS to check rather than re-interrogate the
customer).

The other signals are unchanged from the 2026-06-11 spec: `dev` segment (ticket
type), `classifyFollowupKind` (acknowledgement / progress / not_fixed / resolved
/ other), `classifyUrgency`, and `sameShift` (GMT+7, 8×3h shifts).

## Decision table

| Kind | Issue identity | Ticket | Shift | Action |
|---|---|---|---|---|
| acknowledgement | — | — | — | **ack_open** — thank + name open issue(s); no note, no ping |
| progress | — | DEV | normal | **buy_time** |
| progress | — | DEV | urgent | **transfer** line |
| progress | — | TS | — | **buy_time** |
| resolved (all fixed) | — | — | — | **close_resolved** — positive close, no ping |
| not_fixed | **same_issue** | DEV | — | **renote_dev** — note built from the OLD dev note's info + **buy_time** *(Rule B)* |
| not_fixed | **same_issue** | TS | same shift | **relay_same** — relay to the same on-duty TS, reusing OLD note info *(point 2)* |
| not_fixed | **same_issue** | TS | different shift | **note_new_shift** — fresh note for the current-shift TS, built from OLD note info *(Rule A)* |
| not_fixed / other | **new_issue** | DEV or TS | — | **intake_new** — ask case-specific required info → escalate/note as a new issue *(Rule A new-issue + dev new-issue)* |

**Key rule:** for every `same_issue` branch (renote_dev / relay_same /
note_new_shift) the note content is **pulled from the OLD escalation note** for
that issue — the bot does NOT generate a new summary and does NOT re-ask the
customer for details it already has. Only the `new_issue` branch asks.

## Actions — mechanics

- **intake_new** — route into the existing additional-request intake
  (`submit_additional_request` / `relayAdditionalRequest`): apply the per-issue
  required-info gating (editor link, publish consent, exit-editor, etc.), then
  post the note / relay. Applies even when the conversation carries the `dev`
  segment — a new issue is triaged from scratch.
- **renote_dev** (same issue) — post a note for the current-shift TS whose body is
  taken from the OLD dev escalation note, prefixed
  `[Dev ticket — customer says it is still NOT fixed / needs a re-check on their side] `,
  then send a buy_time message. No re-asking.
- **relay_same** (same issue, same shift) — relay to the TS still on shift via the
  Slack thread (existing pend-until-start tag), body taken from the OLD note.
- **note_new_shift** (same issue, different shift) — fresh note for the
  current-shift TS, prefixed
  `[New shift — the TS who handled this is off-duty; for the current shift's TS] `,
  body taken from the OLD note; then reassure/buy_time.
- **buy_time / transfer / ack_open / close_resolved** — unchanged from the
  2026-06-11 / existing handler behaviour.

### Reading the OLD note
Same-issue actions read the matching escalation note from the conversation (our
own notes, authored by `CRISP_NOTE_USER_NICKNAME`). The note body — issue
description, editor link, ticket/reference — is reused verbatim as the new note's
payload, so the current-shift TS has everything without the customer repeating it.

## Bug fixes folded into this work

These two defects sit directly on the same-issue path and are fixed here:

1. **Duplicate notes.** `followup-handler.ts` `noteForTeam` calls
   `postCrispPrivateNote` directly, bypassing the escalation dedup. Route
   same-issue re-notes through the shared dedup (`escalated_refs` in conversation
   meta) so the same follow-up is not noted twice.
2. **Acknowledgement can't name the open issue.** `extractOpenIssueNames` only
   matches notes starting with `Issue:`, so `[New shift…]` / `[Dev ticket…]` notes
   yield an empty list and `ack_open` falls back to a generic reply. Extend the
   extractor to also read the issue description out of those prefixed notes.

## Out of scope

- Variety / de-duplication of the customer-facing buy_time wording (the repeated
  "I'm looking into this…" lines). Routing only here; wording is a separate
  concern.

## Components

- `src/lib/anthropic.ts` — `classifyFollowupTarget` (mirror the existing
  `classifyFollowupKind` parser pattern).
- `src/lib/followup-routing.ts` — extend `DecideFollowupArgs` with
  `issueIdentity: "same_issue" | "new_issue"`; add the `intake_new` action and the
  same/new branching in `decideFollowupAction`.
- `src/lib/followup-handler.ts` — gather the new signal; implement OLD-note reuse
  for same-issue actions; route `intake_new` into the additional-request intake;
  apply the two bug fixes above.
- `src/mcp/index.ts` — server instructions so the bot reads/understands the
  conversation and follows this table.

## Edge cases

- **No matching OLD note found** for a `same_issue` follow-up → fall back to a note
  built from the conversation summary (do not crash); log that the old note was
  not located.
- **Classifier failure** (`classifyFollowupTarget`) → default `same_issue`.
- **`new_issue` but required info already present** in the conversation → the
  intake gating only asks for what is missing (existing additional-request
  behaviour); it does not re-ask for info already given.
- All 2026-06-11 edge cases (no prior handle timestamp, kind-classifier failure,
  `other`, dedup) continue to apply.

## Testing

- `classifyFollowupTarget`: parser tokens (`same_issue` / `new_issue`) + failure
  default.
- `decideFollowupAction`: one assertion per decision-table row, including the
  same/new split on both DEV and TS tickets and the `intake_new` rows.
- `followup-handler`: OLD-note reuse builds the note from the old note's body (not
  a fresh summary); same-issue re-note is deduped (no second post on a repeat);
  `extractOpenIssueNames` reads `[New shift…]` / `[Dev ticket…]` notes; `new_issue`
  routes into intake. Mocked deps, no network.
