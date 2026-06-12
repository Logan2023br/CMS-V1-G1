# Issue Follow-up Routing (dev ticket / shifts / urgency) — Design

**Date:** 2026-06-11
**Status:** Approved (design)
**Components (new/changed):** `src/lib/shifts.ts` (new), classifiers in
`src/lib/anthropic.ts`, a follow-up decision function + handler (new MCP tool or
extension of `submit_additional_request`), server instructions in
`src/mcp/index.ts`.

## Problem

When a customer messages again about an issue that is being / has been worked on,
and Hugo cannot self-answer (needs the MCP + a human), Hugo must read the
conversation, understand the request, and route it correctly. The correct action
depends on four signals:

1. **Ticket type** — is it a DEV ticket (escalated to the developer team) or a
   regular TS ticket?
2. **Follow-up kind** — is the customer just asking for a PROGRESS update, or
   REPORTING that it is still not fixed / needs more help?
3. **Urgency** — is the customer urgent/angry, or asking politely?
4. **Shift change** — is the current message in the same TS shift as the last
   time the issue was handled, or a different shift (a different TS is on duty)?

## Signals — how each is determined

### Ticket type — the `dev` segment
A DEV ticket is a conversation that carries the **`dev` segment** (added by the
existing dev-team escalation flow). Read from conversation meta
(`meta.data.segments` includes `"dev"`). Otherwise it is a regular TS ticket.

### Follow-up kind — semantic classifier
`classifyFollowupKind(customerMessages)` → `progress | not_fixed | other`:
- `progress` — asking for a status/update ("any update?", "how long more?").
- `not_fixed` — reporting it is still broken / needs more help / re-fix
  ("still not working", "you said fixed but it's not", "I need one more thing").
- `other` — neither (handled by existing flows).
Judge by MEANING in any language; examples illustrative only.

### Urgency — semantic classifier
`classifyUrgency(customerMessages)` → `urgent | normal`:
- `urgent` — anger/frustration, explicit urgency ("urgent", "asap", "right now"),
  repeated pushing in a short span, threats (uninstall / refund / bad review).
- `normal` — a polite progress/status question.

### Shifts (Vietnam time, GMT+7) — 8 shifts × 3h, covers 24h
```
02-05 · 05-08 · 08-11 · 11-14 · 14-17 · 17-20 · 20-23 · 23-02
```
Boundaries at 02,05,08,11,14,17,20,23. `shiftOf(tsMs)` converts the Crisp message
epoch-ms (UTC) to a GMT+7 hour-of-day and returns the shift label.
(The DEV team works 08:00–17:00 only; TS shifts run 24/7.)

**Shift comparison:** compare the shift of the **current customer message** with
the shift of the **last time the issue was handled** (timestamp of the most recent
operator/TS note). Different shift ⇒ a different TS is on duty now.

## Decision table

| Follow-up kind | Ticket | Condition | Action |
|---|---|---|---|
| progress | DEV | normal | **Buy time** message; do NOT forward (dev auto-picks up in working hours) |
| progress | DEV | urgent | Send the **transfer line** → Crisp hands off to a human |
| not_fixed | DEV | — | **Re-note** the issue, adding context "previously fixed but the customer re-checked and it is still not fixed on their side" → for the current shift's TS |
| not_fixed | TS (was marked fixed) | **same shift** | Ask for needed info → **relay to the same TS** (`submit_additional_request`) |
| not_fixed | TS (was marked fixed) | **different shift** | Ask for needed info → **fresh note** for the current shift's TS |

## Actions — mechanics

- **Buy time** — send a warm "team is still on it, will update you here" message in
  the customer's language. No Slack ping, no transfer.
- **Forward to a human** — send the exact line
  `You have been transferred to our support team. Thank you for your patience.`
  The existing Crisp automation performs the actual handoff on this message.
- **Relay to the same TS (same shift)** — `submit_additional_request` /
  `relayAdditionalRequest`: posts into the conversation's Slack thread and tags
  the TS who `... start`-ed (existing pend-until-start logic).
- **Fresh note (different shift, or dev not_fixed)** — post a new escalation note;
  because there is **no shift→TS roster**, the on-duty TS claims it by leaving a
  `... start` note, and the relay flushes to them then (pend-until-start). The note
  for a dev not_fixed case includes the "previously fixed, still broken on the
  customer side" context.

## Components

- `src/lib/shifts.ts` — `shiftOf(tsMs)`, `sameShift(a, b)`, the shift table.
  Pure + unit-tested.
- `src/lib/anthropic.ts` — `classifyFollowupKind`, `classifyUrgency` (mirror the
  existing `classifyAccessGranted` pattern).
- A pure **decision function** `decideFollowupAction({ isDev, kind, urgent,
  shiftChanged })` → one of `buy_time | transfer | relay_same | note_new_shift |
  renote_dev` — fully unit-tested against the decision table.
- Handler/tool that gathers the signals (segment, classifiers, shift) and executes
  the action, returning `next_step_for_user`.
- `src/mcp/index.ts` — server instructions so Hugo invokes this flow when a
  customer follows up on an existing issue and Hugo cannot self-answer.

## Edge cases

- **No prior handle timestamp** (no operator note yet) → treat as same-shift /
  fall back to the existing relay behaviour; do not crash.
- **Classifier failure** → safe default: `progress`+`normal` → buy time (never
  fabricate urgency/transfer); for `not_fixed` ambiguous → re-note (better to
  notify a TS than to silently drop).
- **`other` follow-up kind** (small talk, a brand-new unrelated issue) → defer to
  existing rules (rule 7/9, escalate_* tools); this flow only covers
  progress/not_fixed on an existing issue.
- **Dedup** — reuse the existing `additional_request_posted` dedup so a repeated
  identical follow-up is not posted twice.

## Testing

- `shifts.ts`: every boundary hour → correct shift (incl. the 23-02 wrap and
  GMT+7 offset); `sameShift` true/false.
- `decideFollowupAction`: one assertion per decision-table row + the
  classifier-failure defaults.
- classifiers: parser tokens (progress/not_fixed/other; urgent/normal).
- handler: dev-segment detection, shift-change path, message selection (mocked
  deps, no network).
