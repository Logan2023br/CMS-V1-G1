# Require Customer-Sent URLs (deterministic) — Design

**Date:** 2026-06-02
**Status:** Approved (design)
**Component:** `src/lib/escalation-shared.ts`, `src/lib/store-access.ts` (no signature change), the 6 `escalate_*` tools (`shapes.ts`, `handler.ts`, `main.ts`)

## Problem

The `homepage_provided_by_customer` flag (Hugo-set) fails in practice: the Crisp AI
Agent often does NOT set it even when the customer typed the homepage, so the
homepage guard blocks the `@Logan` access-request note and the flow stalls. Prompt
rules cannot force an LLM to set the flag.

We need to enforce, **deterministically in code** (not via prompt), that both the
`customer_homepage_url` and the `editor_link` are URLs the customer ACTUALLY sent
in chat — not values Hugo inferred — and to make the `@Logan` step fire when the
customer has provided the homepage.

## Approach

Replace the Hugo-set flag with a deterministic check: a URL is trusted only if it
appears in the customer's actual chat messages.

- The handler fetches the customer's `from:user` text messages once.
- `homepageProvidedByCustomer = urlAppearsInMessages(customer_homepage_url, customerTexts)`
  is computed in code and passed to `requireStoreAccess` (its existing 4th param) —
  so `@Logan` fires when the homepage is genuinely in the customer's messages.
- The editor link must likewise appear in the customer's messages, else it is added
  to `missing_info` and the customer is asked to paste the real editor link.

The `homepage_provided_by_customer` tool input is removed (Hugo no longer supplies it).

## Why it works

- Customer types the homepage → it is in their message → trusted → `@Logan` posts. ✅
- Hugo infers a homepage (e.g. `pagefly.io`, or one derived from the editor link) →
  not in the customer's messages → rejected → ask the customer. ✅
- No dependency on Hugo setting a flag or obeying a description rule.

## Components

### 1. `src/lib/escalation-shared.ts` — helpers

```ts
function urlAppearsInMessages(url: string | undefined, customerTexts: string[]): boolean {
  if (!url) return false;
  const needle = url.trim().toLowerCase().replace(/\/+$/, "");
  if (!needle) return false;
  return customerTexts.some((t) => typeof t === "string" && t.toLowerCase().includes(needle));
}

async function fetchCustomerTexts(sessionId: string): Promise<string[]> {
  const creds = readCrispCreds();
  if (!creds || !sessionId) return [];
  const res = await fetchConversationMessages(sessionId, creds);
  if (res.error) return [];
  return res.messages
    .filter((m) => m.from === "user" && m.type === "text" && typeof m.content === "string")
    .map((m) => m.content as string);
}
```

`urlAppearsInMessages` is pure (unit-tested). `fetchCustomerTexts` wraps a Crisp read
(returns `[]` on any failure — fail-open so a transient read error does not block
escalation; the gates then ask for the URL, never silently mis-escalate).

### 2. The 6 `handler.ts`

At the top of each handler, before the access gate:

```ts
const customerTexts = await fetchCustomerTexts(input.crisp_session_id ?? "");
const homepageProvidedByCustomer = urlAppearsInMessages(input.customer_homepage_url, customerTexts);
```

- Pass `homepageProvidedByCustomer` (computed) as the 4th arg to `accessChecker`
  (replacing `input.homepage_provided_by_customer`).
- Editor gate in the missing-info block:
  - 5 single-editor tools: editor is missing when
    `!input.editor_link || looksLikePlaceholder(input.editor_link) || !urlAppearsInMessages(input.editor_link, customerTexts)`.
  - `escalate_page_broken_issue`: keep only customer-sent editors —
    `filterValidUrls(input.editor_links).filter((e) => urlAppearsInMessages(e, customerTexts))`;
    if none remain → `missing.push("editor_links")`.

### 3. `src/lib/store-access.ts`

No change. `requireStoreAccess(..., homepageProvidedByCustomer)` keeps its 4th param;
it is now fed a code-computed boolean instead of a Hugo input.

### 4. The 6 `shapes.ts`

Remove the `homepage_provided_by_customer` input field (Hugo no longer sets it).

### 5. The 6 `main.ts` descriptions

Replace the `homepage_provided_by_customer` instruction with a rule:

> The editor link AND the store homepage URL MUST be values the CUSTOMER actually
> sent in chat. Never infer or guess them (not from the editor link, not from the
> store handle, not from anywhere). The tool verifies each URL against the
> customer's messages; if a URL was not sent by the customer it is rejected and the
> tool asks the customer for it.

## Error handling

- Read failure in `fetchCustomerTexts` → `[]` → the gates treat URLs as not-provided
  → ask the customer (fail-safe, never mis-escalate).
- Missing `crisp_session_id` → `fetchCustomerTexts("")` → `[]` → same fail-safe.

## Testing

`src/lib/escalation-shared.test.ts` — `urlAppearsInMessages`:

| url | customerTexts | expected |
|---|---|---|
| `https://shop.com/` | `["here: https://shop.com"]` | true |
| `https://shop.com` | `["my store https://shop.com/"]` | true (trailing slash) |
| `https://pagefly.io/` | `["https://realstore.com"]` | false |
| `undefined` | `["x"]` | false |
| any | `[]` | false |

`fetchCustomerTexts` is a thin Crisp wrapper (network) — not unit-tested directly,
matching the codebase convention. All existing tests stay green.

## Out of scope

- Classifier, `automated:true`, session_id-from-header, dedup, and STRICT WORKFLOW
  description block are unchanged.
