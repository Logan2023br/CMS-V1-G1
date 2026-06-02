# Enforce Customer-Provided Homepage — Design

**Date:** 2026-06-02
**Status:** Approved (design)
**Component:** `src/lib/store-access.ts`, the 6 `escalate_*` tools (`shapes.ts`, `handler.ts`, `main.ts`)

## Problem

When `store_access` is not yet granted, the intended workflow is:
**(1) ask the customer for their store homepage URL → (2) post the `@Logan`
access-request note → (3) continue.**

In practice the Crisp AI Agent (Hugo) sometimes **infers** the homepage from the
editor link the customer already pasted (e.g. editor URL
`admin.shopify.com/store/loganpagefly/...` → `loganpagefly.myshopify.com`) and
passes it as `customer_homepage_url`. The tool then sees a "valid homepage",
**skips the ask-homepage step**, and posts the `@Logan` note with a homepage Hugo
guessed — which has already produced a wrong homepage once (`https://pagefly.io/`).

The deterministic MCP server is correct; the deviation comes from the LLM agent
filling `customer_homepage_url` on its own. A pure string guard ("reject a homepage
that matches the editor-link store handle") is unsafe: the customer's REAL homepage
is often exactly that `*.myshopify.com` domain, so rejecting it would loop forever.

## Approach (chosen — Ⓑ)

Add an explicit boolean input, **`homepage_provided_by_customer`**, that Hugo must
set `true` ONLY when the customer actually typed their homepage URL. The tool does
not trust `customer_homepage_url` unless this flag is `true`.

- Homepage valid **AND** flag `true` → proceed (post `@Logan`). ✅
- Homepage valid **AND** flag missing/false → treat as not provided → return
  `missing_info: ["customer_homepage_url"]` → ask the customer. 🛡️
- Homepage absent → ask the customer (unchanged).

No infinite loop: once the customer types the homepage, Hugo sets the flag `true`
on the next call and the gate passes.

This is more deterministic than description-only (the server enforces it), while a
strengthened tool description reduces the chance Hugo sets the flag dishonestly.

## Components

### 1. `src/lib/store-access.ts` — `requireStoreAccess`

Add a 4th parameter and tighten the homepage gate.

```
async function requireStoreAccess(
  sessionId: string,
  customerLastMessageText?: string,
  customerHomepageUrl?: string,
  homepageProvidedByCustomer?: boolean   // NEW
): Promise<AccessCheckResult>
```

Change the homepage validity gate (currently
`if (!isValidHomepageUrl(customerHomepageUrl))`) to:

```
if (!isValidHomepageUrl(customerHomepageUrl) || homepageProvidedByCustomer !== true) {
  // → missing_info: ["customer_homepage_url"], ask the customer
}
```

Everything else in `requireStoreAccess` / `requestAccessViaLogan` is unchanged.

### 2. The 6 escalate tools — `shapes.ts`

Each input shape gains an optional boolean:

```
homepage_provided_by_customer: z
  .boolean()
  .optional()
  .describe(
    "Set TRUE only when the CUSTOMER themselves typed their store homepage URL " +
    "in chat. NEVER set true for a homepage you inferred/guessed from the editor " +
    "link or any other source. When false/absent, the tool will ask the customer " +
    "for their homepage."
  ),
```

Tools: `escalate_animation_issue`, `escalate_page_broken_issue`,
`escalate_section_issue`, `escalate_horizontal_scroll_issue`,
`escalate_theme_override_issue`, `escalate_speed_page_issue`.

### 3. The 6 escalate tools — `handler.ts`

Pass the new field as the 4th arg to the access checker:

```
const access = await accessChecker(
  input.crisp_session_id ?? "",
  input.customer_last_message_text,
  input.customer_homepage_url,
  input.homepage_provided_by_customer   // NEW
);
```

### 4. The 6 escalate tools — `main.ts` (tool description)

In the access / inputs section, add an explicit rule:

> NEVER infer or guess `customer_homepage_url` from the editor link or any other
> source. Only use a homepage the customer actually typed. When you pass
> `customer_homepage_url`, you MUST also set `homepage_provided_by_customer=true`,
> and only do so when the customer themselves sent that URL. If you do not have a
> customer-provided homepage, omit it; the tool will ask the customer.

## Error handling

- Backward compatible: existing callers that omit the flag get the stricter
  behaviour (asked for homepage). This is the intended tightening.
- No new failure modes; the access-pending and note-posting paths are unchanged.

## Testing

`src/lib/store-access.test.ts` (and/or the tool handler tests) cover
`requireStoreAccess` decisions:

| customerHomepageUrl | homepageProvidedByCustomer | expected |
|---|---|---|
| valid URL | `true` | proceeds to post `@Logan` (ready=false, missing `store_access`) |
| valid URL | `false` | `missing_info: ["customer_homepage_url"]` (guard) |
| valid URL | `undefined` | `missing_info: ["customer_homepage_url"]` (guard) |
| absent | `true` | `missing_info: ["customer_homepage_url"]` |

- Update any existing `requireStoreAccess` test calls that expected the old
  "valid homepage → post @Logan" behaviour to also pass the flag.
- All existing tests must remain green.

## Out of scope

- The TS-note classifier, `automated: true`, and item ③ ("I dont see notify"
  improvised reply) are NOT touched.
