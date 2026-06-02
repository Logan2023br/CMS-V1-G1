# Dedupe Escalation Notes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans. Steps use checkbox (`- [ ]`).

**Goal:** Post an escalation note only once per (tool + editor page) within a conversation; a repeat of the same issue is skipped and the customer gets the standard wait message.

**Architecture:** Pure dedup helpers + a marker line `[ref:<tool>|<pageId>]` appended to each escalation note. Before posting, `tryPostNoteWithScoring` fetches the conversation notes and skips if the marker already exists. Each handler passes a `dedupKey`.

**Tech Stack:** TypeScript (ESM), `node:test`.

---

## Task 1: Pure dedup helpers in `escalation-shared.ts`

**Files:** Modify `src/lib/escalation-shared.ts`; Test `src/lib/escalation-shared.test.ts`.

- [ ] **Step 1: Write failing tests** — append to `src/lib/escalation-shared.test.ts` and add the imports `editorPageId, makeDedupKey, buildDedupMarker, notesContainMarker` to its import block:

```ts
test("editorPageId: extracts id query param", () => {
  assert.equal(editorPageId("https://admin.shopify.com/store/s/apps/pagefly/editor?type=page&id=abc-123"), "abc-123");
});
test("editorPageId: no id => trimmed link", () => {
  assert.equal(editorPageId("  https://shop.com/editor  "), "https://shop.com/editor");
  assert.equal(editorPageId("not a url"), "not a url");
});
test("makeDedupKey: tool + page id", () => {
  assert.equal(makeDedupKey("escalate_section_issue", "https://x/editor?id=abc"), "escalate_section_issue|abc");
});
test("buildDedupMarker: wraps key", () => {
  assert.equal(buildDedupMarker("escalate_section_issue|abc"), "[ref:escalate_section_issue|abc]");
});
test("notesContainMarker: true when present, ignores non-string", () => {
  const marker = "[ref:escalate_section_issue|abc]";
  assert.equal(notesContainMarker([{ content: "Issue: x\n[ref:escalate_section_issue|abc]" }], marker), true);
  assert.equal(notesContainMarker([{ content: "other note" }, { content: 5 as unknown as string }], marker), false);
  assert.equal(notesContainMarker([], marker), false);
});
```

- [ ] **Step 2: Run → fail** — `node --import tsx --test src/lib/escalation-shared.test.ts` (FAIL: not exported).

- [ ] **Step 3: Implement** — add near the top helpers of `src/lib/escalation-shared.ts` (after the imports):

```ts
function editorPageId(editorLink: string): string {
  const trimmed = editorLink.trim();
  try {
    const id = new URL(trimmed).searchParams.get("id");
    if (id && id.length > 0) return id;
  } catch {
    // not a URL — fall through
  }
  return trimmed;
}

function makeDedupKey(toolName: string, editorLink: string): string {
  return `${toolName}|${editorPageId(editorLink)}`;
}

function buildDedupMarker(dedupKey: string): string {
  return `[ref:${dedupKey}]`;
}

function notesContainMarker(
  messages: { content?: unknown }[],
  marker: string
): boolean {
  return messages.some(
    (m) => typeof m.content === "string" && m.content.includes(marker)
  );
}
```

Add them to the `export { ... }` block of the file.

- [ ] **Step 4: Run → pass** — `node --import tsx --test src/lib/escalation-shared.test.ts` (PASS).

- [ ] **Step 5: Commit**

```bash
git add src/lib/escalation-shared.ts src/lib/escalation-shared.test.ts
git commit -m "feat(dedup): add escalation-note dedup helpers

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>"
```

---

## Task 2: Wire dedup into `tryPostNoteWithScoring`

**Files:** Modify `src/lib/escalation-shared.ts`.

- [ ] **Step 1: Import `fetchConversationMessages`** — update the crisp import block:

```ts
import {
  readCrispCreds,
  postCrispPrivateNote,
  fetchConversationMessages,
} from "@/lib/crisp.js";
```

- [ ] **Step 2: Extend the arg/result types**

In `TryPostArgs<TFields>` add `dedupKey?: string;`. In `PostNoteResult` add `duplicate?: boolean;`. Update the destructure to include `dedupKey`:

```ts
  const { hintedSessionId, dedupKey, fields, providedTicketUrl, formatNote } = args;
```

- [ ] **Step 3: Dedup check + marker in the hintedSessionId branch**

Replace the body of the `if (hintedSessionId) {` branch with:

```ts
  if (hintedSessionId) {
    const ticketUrl = providedTicketUrl ?? buildTicketUrl(creds.websiteId, hintedSessionId);
    let noteContent = formatNote(fields, ticketUrl);

    // Dedup: skip if an escalation note with the same marker already exists.
    if (dedupKey) {
      const marker = buildDedupMarker(dedupKey);
      const existing = await fetchConversationMessages(hintedSessionId, creds);
      if (!existing.error && notesContainMarker(existing.messages, marker)) {
        return { posted: false, duplicate: true, sessionUsed: hintedSessionId, sessionSource: "input", noteContent };
      }
      noteContent = `${noteContent}\n${marker}`;
    }

    const r = await postCrispPrivateNote(hintedSessionId, noteContent, creds);
    if (r.ok) {
      return { posted: true, sessionUsed: hintedSessionId, sessionSource: "input", noteContent };
    }
    return {
      posted: false,
      error: `Posting to provided session ${hintedSessionId} failed: ${r.error}`,
      sessionUsed: hintedSessionId,
      sessionSource: "input",
      noteContent,
    };
  }
```

- [ ] **Step 4: Build** — `npm run build` (build OK).

- [ ] **Step 5: Commit**

```bash
git add src/lib/escalation-shared.ts
git commit -m "feat(dedup): skip duplicate escalation note via marker in tryPostNoteWithScoring

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>"
```

---

## Task 3: Pass `dedupKey` from the 6 handlers

**Files:** Modify each `src/mcp/tools/<tool>/handler.ts`.

- [ ] **Step 1: Import `makeDedupKey`** in each handler — add `makeDedupKey` to the existing `@/lib/escalation-shared.js` import block.

- [ ] **Step 2: Add `dedupKey` to each `tryPostNoteWithScoring` call**

For the 5 tools that use a single `editorLink` (`escalate_animation_issue`, `escalate_section_issue`, `escalate_horizontal_scroll_issue`, `escalate_theme_override_issue`, `escalate_speed_page_issue`), add immediately after `hintedSessionId: input.crisp_session_id,`:

```ts
    dedupKey: makeDedupKey("<tool_name>", editorLink),
```

(replace `<tool_name>` with the exact tool id, e.g. `escalate_section_issue`).

For `escalate_page_broken_issue` (uses `validEditors` array), add:

```ts
    dedupKey: makeDedupKey("escalate_page_broken_issue", validEditors.join(",")),
```

- [ ] **Step 3: Build + full test** — `npm run build && npm test` (build OK, all pass).

- [ ] **Step 4: Commit**

```bash
git add src/mcp/tools/*/handler.ts
git commit -m "feat(dedup): pass dedupKey from 6 escalate handlers

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>"
```

---

## Task 4: Verify + restart

- [ ] `npm run build && npm test` (all pass).
- [ ] Restart: `pkill -f "dist/src/server.js"; sleep 1; npm start &; sleep 2; curl -s -o /dev/null -w "health: %{http_code}\n" http://localhost:4001/health` → `200`.

## Manual Verification
1. Escalate an issue on a page → note posted with `[ref:...]` marker.
2. Trigger the SAME tool + SAME page again → NO new note; customer gets the wait message.
3. Trigger a DIFFERENT tool OR a different page → a new note IS posted.

## Self-Review
- Spec coverage: helpers (T1), dedup+marker in tryPost (T2), handler dedupKey (T3), verify (T4). Duplicate → wait message via existing handler path (no output change). All mapped.
- Types: `dedupKey?: string`, `duplicate?: boolean`, `makeDedupKey(string,string)→string` consistent across tasks.
