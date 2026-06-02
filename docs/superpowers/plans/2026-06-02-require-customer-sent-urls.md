# Require Customer-Sent URLs Implementation Plan

> Executed inline. Steps use checkbox (`- [ ]`).

**Goal:** Deterministically trust `customer_homepage_url` / `editor_link` only when they appear in the customer's chat messages; remove the Hugo-set `homepage_provided_by_customer` flag.

## Task 1 — helpers in `escalation-shared.ts` (TDD)
- [ ] Add `urlAppearsInMessages` (pure) + `fetchCustomerTexts` (Crisp wrapper); export both.
- [ ] Tests for `urlAppearsInMessages` (trailing slash, miss, undefined, empty).
- [ ] `node --import tsx --test src/lib/escalation-shared.test.ts` green; commit.

## Task 2 — 6 handlers
- [ ] Import `urlAppearsInMessages, fetchCustomerTexts`.
- [ ] At top: `const customerTexts = await fetchCustomerTexts(input.crisp_session_id ?? "");` and `const homepageProvidedByCustomer = urlAppearsInMessages(input.customer_homepage_url, customerTexts);`.
- [ ] accessChecker 4th arg: `input.homepage_provided_by_customer` → `homepageProvidedByCustomer`.
- [ ] Editor gate (5 single-editor tools): add `|| !urlAppearsInMessages(input.editor_link, customerTexts)`.
- [ ] `escalate_page_broken_issue`: `filterValidUrls(input.editor_links).filter((e) => urlAppearsInMessages(e, customerTexts))`.
- [ ] build + full test; commit.

## Task 3 — 6 shapes
- [ ] Remove `homepage_provided_by_customer` input field; build; commit.

## Task 4 — 6 descriptions
- [ ] Replace the `homepage_provided_by_customer` doc line with the customer-sent rule (editor + homepage must be customer-typed; tool verifies via messages); build; commit.

## Task 5 — verify + restart
- [ ] `npm run build && npm test` green; restart server; health 200.

## Manual
1. Customer sends homepage → `@Logan` note posts (no flag needed).
2. Hugo passes a homepage the customer never typed → tool asks for homepage (no `@Logan`).
3. Editor link not in customer messages → tool asks for the real editor link.
