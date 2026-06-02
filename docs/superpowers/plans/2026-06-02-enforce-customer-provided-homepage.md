# Enforce Customer-Provided Homepage Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Stop Hugo from skipping the ask-homepage step by inferring `customer_homepage_url` from the editor link — require an explicit `homepage_provided_by_customer=true` flag before the tool trusts a homepage.

**Architecture:** Add a pure gate helper `mustAskHomepage()` in `store-access.ts`, wire it into `requireStoreAccess` (new 4th param), expose a new optional boolean input `homepage_provided_by_customer` on all 6 escalate tools, pass it through each handler, and document the rule in each tool description.

**Tech Stack:** TypeScript (ESM), Zod, `node:test`.

---

## File Structure

- `src/lib/store-access.ts` — **modify**: add pure `mustAskHomepage`, use it in `requireStoreAccess` (new param), export it.
- `src/lib/store-access.test.ts` — **modify**: unit tests for `mustAskHomepage`.
- For each of the 6 tools (`escalate_animation_issue`, `escalate_page_broken_issue`, `escalate_section_issue`, `escalate_horizontal_scroll_issue`, `escalate_theme_override_issue`, `escalate_speed_page_issue`):
  - `shapes.ts` — **modify**: add `homepage_provided_by_customer` input.
  - `handler.ts` — **modify**: pass `input.homepage_provided_by_customer` as 4th arg.
  - `main.ts` — **modify**: add "never infer homepage" rule to the description.

**Test commands:** single file `node --import tsx --test src/lib/store-access.test.ts`; full `npm test`.

---

## Task 1: `mustAskHomepage` gate + wire into `requireStoreAccess`

**Files:**
- Modify: `src/lib/store-access.ts`
- Test: `src/lib/store-access.test.ts`

- [ ] **Step 1: Write the failing tests**

Update the import block in `src/lib/store-access.test.ts:3` to also import `mustAskHomepage`, then append:

```ts
test("mustAskHomepage: valid url + flag true => false (do not ask)", () => {
  assert.equal(mustAskHomepage("https://shop.com", true), false);
});

test("mustAskHomepage: valid url + flag false => true (ask)", () => {
  assert.equal(mustAskHomepage("https://shop.com", false), true);
});

test("mustAskHomepage: valid url + flag undefined => true (ask)", () => {
  assert.equal(mustAskHomepage("https://shop.com", undefined), true);
});

test("mustAskHomepage: no url + flag true => true (ask)", () => {
  assert.equal(mustAskHomepage(undefined, true), true);
  assert.equal(mustAskHomepage("not-a-url", true), true);
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --import tsx --test src/lib/store-access.test.ts`
Expected: FAIL — `mustAskHomepage` not exported.

- [ ] **Step 3: Implement `mustAskHomepage` and wire it in**

In `src/lib/store-access.ts`, add the helper right after `isValidHomepageUrl` (the function ending near `src/lib/store-access.ts:155`):

```ts
// Homepage is only trusted when it is a valid URL AND Hugo confirmed the
// customer actually provided it (not inferred from the editor link).
function mustAskHomepage(
  customerHomepageUrl?: string,
  homepageProvidedByCustomer?: boolean
): boolean {
  return !isValidHomepageUrl(customerHomepageUrl) || homepageProvidedByCustomer !== true;
}
```

Change the `requireStoreAccess` signature (`src/lib/store-access.ts:174`) to add the 4th param:

```ts
async function requireStoreAccess(
  sessionId: string,
  customerLastMessageText?: string,
  customerHomepageUrl?: string,
  homepageProvidedByCustomer?: boolean
): Promise<AccessCheckResult> {
```

Replace the homepage gate (`src/lib/store-access.ts:218`):

```ts
  if (!isValidHomepageUrl(customerHomepageUrl)) {
```

with:

```ts
  if (mustAskHomepage(customerHomepageUrl, homepageProvidedByCustomer)) {
```

Add `mustAskHomepage` to the `export { ... }` block (near `src/lib/store-access.ts:274`):

```ts
  mustAskHomepage,
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --import tsx --test src/lib/store-access.test.ts`
Expected: PASS (existing tests + 4 new).

- [ ] **Step 5: Commit**

```bash
git add src/lib/store-access.ts src/lib/store-access.test.ts
git commit -m "feat(store-access): gate homepage on customer-provided flag

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>"
```

---

## Task 2: Add `homepage_provided_by_customer` input to all 6 shapes

**Files (each):**
- Modify: `src/mcp/tools/<tool>/shapes.ts`

- [ ] **Step 1: Add the field to each input shape**

In each of the 6 `shapes.ts`, find the `customer_homepage_url` field in the INPUT shape and insert the following field immediately after it (after that field's `,`):

```ts
  homepage_provided_by_customer: z
    .boolean()
    .optional()
    .describe(
      "Set TRUE only when the CUSTOMER themselves typed their store homepage URL " +
      "in chat. NEVER set true for a homepage inferred/guessed from the editor link " +
      "or any other source. When false/absent, the tool will ask the customer for " +
      "their homepage."
    ),
```

Tools: `escalate_animation_issue`, `escalate_page_broken_issue`, `escalate_section_issue`, `escalate_horizontal_scroll_issue`, `escalate_theme_override_issue`, `escalate_speed_page_issue`.

- [ ] **Step 2: Build to type-check**

Run: `npm run build`
Expected: build succeeds (the field is now part of each `Escalate*Input` type).

- [ ] **Step 3: Commit**

```bash
git add src/mcp/tools/*/shapes.ts
git commit -m "feat(tools): add homepage_provided_by_customer input to 6 escalate shapes

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>"
```

---

## Task 3: Pass the flag through all 6 handlers

**Files (each):**
- Modify: `src/mcp/tools/<tool>/handler.ts`

- [ ] **Step 1: Add the 4th argument to each `accessChecker` call**

In each of the 6 `handler.ts`, find the call:

```ts
  const access = await accessChecker(
    input.crisp_session_id ?? "",
    input.customer_last_message_text,
    input.customer_homepage_url
  );
```

and change it to:

```ts
  const access = await accessChecker(
    input.crisp_session_id ?? "",
    input.customer_last_message_text,
    input.customer_homepage_url,
    input.homepage_provided_by_customer
  );
```

- [ ] **Step 2: Build + full test**

Run: `npm run build`
Expected: build succeeds.

Run: `npm test`
Expected: all tests pass, `fail 0`.

- [ ] **Step 3: Commit**

```bash
git add src/mcp/tools/*/handler.ts
git commit -m "feat(tools): pass homepage_provided_by_customer to access checker

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>"
```

---

## Task 4: Document the "never infer homepage" rule in all 6 descriptions

**Files (each):**
- Modify: `src/mcp/tools/<tool>/main.ts`

- [ ] **Step 1: Add the rule to each tool description**

In each of the 6 `main.ts`, locate the access section of the description (the block containing the text `STORE ACCESS`). Immediately after that paragraph, insert this rule into the description string:

```
        HOMEPAGE RULE — NEVER infer or guess customer_homepage_url from the editor
        link or any other source. Only pass a homepage the CUSTOMER actually typed,
        and when you do, you MUST also set homepage_provided_by_customer=true. If you
        do not have a customer-provided homepage, omit it — the tool will ask the
        customer for it.
```

(Match the surrounding template-literal indentation so the string stays valid.)

- [ ] **Step 2: Build to type-check**

Run: `npm run build`
Expected: build succeeds.

- [ ] **Step 3: Commit**

```bash
git add src/mcp/tools/*/main.ts
git commit -m "docs(tools): forbid inferring homepage in 6 escalate descriptions

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>"
```

---

## Task 5: Verify end-to-end and restart server

- [ ] **Step 1: Full build + test**

Run: `npm run build && npm test`
Expected: build clean, all tests pass `fail 0`.

- [ ] **Step 2: Restart the running server**

Run:
```bash
pkill -f "dist/src/server.js" 2>/dev/null; sleep 1
npm start &
sleep 2
curl -s -o /dev/null -w "health: %{http_code}\n" http://localhost:4001/health
```
Expected: `health: 200`.

---

## Manual Verification (live)

1. Customer reports an issue, pastes the editor link, but does NOT type a homepage URL.
2. **Expected:** Hugo asks the customer for their store homepage URL (does not jump to "requesting access"). It must NOT post the `@Logan` note yet.
3. Customer types their homepage URL.
4. **Expected:** Hugo sets `homepage_provided_by_customer=true`, the tool posts the `@Logan` note and replies with the access-pending wait message.

---

## Self-Review Notes

- **Spec coverage:** gate logic (Task 1), shapes input (Task 2), handler pass-through (Task 3), description rule (Task 4), tests + verify (Task 1, Task 5). All spec sections mapped.
- **Type consistency:** `homepage_provided_by_customer` (snake_case input) ↔ `homepageProvidedByCustomer` (camelCase param) used consistently; `mustAskHomepage(url?, flag?)` signature matches both call site and tests.
- **No placeholders:** every code step shows the exact code and paths.
