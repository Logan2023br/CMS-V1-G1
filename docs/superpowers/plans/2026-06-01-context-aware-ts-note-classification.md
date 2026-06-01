# Context-Aware TS Note Classification Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make Hugo's note-forwarder send the access-accept instructions when a TS note acknowledges an access request (even free-form like "done"/"done access"), instead of mis-relaying a "fix is finished" message.

**Architecture:** Replace the single hard-coded keyword gate in `forwardNoteToCustomer` with a two-intent LLM classifier (`access_instructions` vs `relay`) that reads the TS note, the `store_access` meta state, and recent conversation history (including operator notes). Keep the existing exact-phrase match as a fast-path, and degrade to `relay` on any failure.

**Tech Stack:** TypeScript (ESM), `@anthropic-ai/sdk` (via existing `callClaude`), Crisp REST API, `node:test` + `node:assert/strict`.

---

## File Structure

- `src/lib/anthropic.ts` — **modify**: add classifier types, pure `buildClassifyPrompt`, pure `parseClassifyResponse`, network `classifyTsNote`. Export them.
- `src/lib/anthropic.test.ts` — **modify**: unit tests for `buildClassifyPrompt` + `parseClassifyResponse`.
- `src/webhooks/note-forwarder.ts` — **modify**: add pure `extractConversationHistory` + pure `resolveNoteIntent`; fetch meta + classify inside `forwardNoteToCustomer`; switch branch on the resolved intent.
- `src/webhooks/note-forwarder.test.ts` — **modify**: unit tests for `extractConversationHistory` + `resolveNoteIntent`.

**Shared types** (defined in `anthropic.ts`, imported by note-forwarder):
- `type TsNoteIntent = "access_instructions" | "relay"`
- `interface ConversationLine { role: "customer" | "operator"; text: string }`

**Test commands:**
- Single file: `node --import tsx --test src/lib/anthropic.test.ts`
- Full suite: `npm test`

---

## Task 1: Classifier pure helpers (`buildClassifyPrompt`, `parseClassifyResponse`)

**Files:**
- Modify: `src/lib/anthropic.ts`
- Test: `src/lib/anthropic.test.ts`

- [ ] **Step 1: Write the failing tests**

Append to `src/lib/anthropic.test.ts`. First add the imports to the existing import block at the top (`src/lib/anthropic.test.ts:3`) so it also pulls the new symbols:

```ts
import {
  buildPrompt,
  parseClaudeResponse,
  hasHugoPrefix,
  stripHugoPrefix,
  buildClassifyPrompt,
  parseClassifyResponse,
} from "./anthropic.ts";
```

Then append these tests at the end of the file:

```ts
test("parseClassifyResponse: ACCESS_INSTRUCTIONS token => access_instructions", () => {
  assert.equal(parseClassifyResponse("ACCESS_INSTRUCTIONS"), "access_instructions");
  assert.equal(parseClassifyResponse("  access_instructions  "), "access_instructions");
});

test("parseClassifyResponse: RELAY token => relay", () => {
  assert.equal(parseClassifyResponse("RELAY"), "relay");
});

test("parseClassifyResponse: anything unclear => relay (safe default)", () => {
  assert.equal(parseClassifyResponse(""), "relay");
  assert.equal(parseClassifyResponse("I think this is access"), "relay");
});

test("buildClassifyPrompt: embeds store-access state, note, and history", () => {
  const out = buildClassifyPrompt({
    note: "done",
    storeAccessGranted: false,
    history: [
      { role: "operator", text: "@Logan please request collaborator access" },
      { role: "customer", text: "ok" },
    ],
  });
  assert.match(out.userMessage, /Store access granted: NO/);
  assert.match(out.userMessage, /\[operator\] "@Logan please request collaborator access"/);
  assert.match(out.userMessage, /\[customer\] "ok"/);
  assert.match(out.userMessage, /"done"/);
  assert.ok(out.system.includes("ACCESS_INSTRUCTIONS"));
  assert.ok(out.system.includes("RELAY"));
});

test("buildClassifyPrompt: store access granted shows YES and empty history", () => {
  const out = buildClassifyPrompt({
    note: "done",
    storeAccessGranted: true,
    history: [],
  });
  assert.match(out.userMessage, /Store access granted: YES/);
  assert.match(out.userMessage, /Recent conversation history: \(none\)/);
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `node --import tsx --test src/lib/anthropic.test.ts`
Expected: FAIL — `buildClassifyPrompt`/`parseClassifyResponse` are not exported (import error / undefined).

- [ ] **Step 3: Implement the helpers**

In `src/lib/anthropic.ts`, add the types and helpers. Place the types just below the existing `BuildPromptOutput` interface (`src/lib/anthropic.ts:19`):

```ts
type TsNoteIntent = "access_instructions" | "relay";

interface ConversationLine {
  role: "customer" | "operator";
  text: string;
}

interface ClassifyArgs {
  note: string; // prefix-stripped TS note
  storeAccessGranted: boolean;
  history: ConversationLine[]; // recent messages incl. operator notes, most-recent last
}
```

Add the classifier section after the existing `parseClaudeResponse` block (`src/lib/anthropic.ts:67`):

```ts
/**************************************************************************
 * TS-NOTE INTENT CLASSIFIER
 ***************************************************************************/

const CLASSIFY_SYSTEM_PROMPT =
  `You classify an internal support note (written by a technical-support operator, ` +
  `prefixed "Hugo:") into exactly one of two intents, then output ONLY that intent token.\n\n` +
  `Intents:\n` +
  `- ACCESS_INSTRUCTIONS: the team has SENT/REQUESTED Shopify collaborator access and the ` +
  `customer should now be told to check their Shopify notification and ACCEPT the request. ` +
  `Typical when store access is NOT yet granted. Examples: "done", "done access", ` +
  `"đã xin access xong", "requested access, tell client to accept".\n` +
  `- RELAY: anything else — the fix is finished, or the operator asks you to relay a specific ` +
  `message. Examples: "done" when access is ALREADY granted (means fix done), ` +
  `"please tell the client to send their theme name", "you can publish now".\n\n` +
  `Decision rules:\n` +
  `1. If store access is ALREADY GRANTED, the note is almost never ACCESS_INSTRUCTIONS — ` +
  `prefer RELAY.\n` +
  `2. If store access is NOT granted AND recent history shows an access request was just made, ` +
  `an acknowledgement/"done"-type note means ACCESS_INSTRUCTIONS.\n` +
  `3. If the note clearly asks to relay a specific message, output RELAY regardless.\n\n` +
  `Output ONLY one token: ACCESS_INSTRUCTIONS or RELAY. No other text.`;

function buildClassifyPrompt(args: ClassifyArgs): BuildPromptOutput {
  const lines: string[] = [];
  lines.push(`Store access granted: ${args.storeAccessGranted ? "YES" : "NO"}`);
  lines.push("");
  if (args.history.length === 0) {
    lines.push("Recent conversation history: (none)");
  } else {
    lines.push("Recent conversation history (most recent last):");
    args.history.forEach((h, i) => {
      lines.push(`${i + 1}. [${h.role}] ${JSON.stringify(h.text)}`);
    });
  }
  lines.push("");
  lines.push("TS note to classify:");
  lines.push(JSON.stringify(args.note));
  return { system: CLASSIFY_SYSTEM_PROMPT, userMessage: lines.join("\n") };
}

function parseClassifyResponse(rawText: string): TsNoteIntent {
  return rawText.trim().toUpperCase().startsWith("ACCESS_INSTRUCTIONS")
    ? "access_instructions"
    : "relay";
}
```

Then add the new symbols to the `export { ... }` block at the bottom (`src/lib/anthropic.ts:246`). Add these lines inside the existing export list:

```ts
  buildClassifyPrompt,
  parseClassifyResponse,
  type TsNoteIntent,
  type ConversationLine,
  type ClassifyArgs,
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `node --import tsx --test src/lib/anthropic.test.ts`
Expected: PASS (all tests in the file, including the 5 new ones).

- [ ] **Step 5: Commit**

```bash
git add src/lib/anthropic.ts src/lib/anthropic.test.ts
git commit -m "feat(classifier): add TS-note intent prompt builder + parser

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>"
```

---

## Task 2: `classifyTsNote` network wrapper

**Files:**
- Modify: `src/lib/anthropic.ts`

No unit test (it performs a network LLM call, matching how `callClaude` /
`translateAccessInstructions` / `generateCustomerReply` are left untested in this
codebase). Its pure parts are already covered by Task 1.

- [ ] **Step 1: Implement `classifyTsNote`**

In `src/lib/anthropic.ts`, immediately after `parseClassifyResponse` (added in Task 1), add:

```ts
async function classifyTsNote(
  args: ClassifyArgs
): Promise<{ ok: boolean; intent?: TsNoteIntent; error?: string }> {
  const result = await callClaude(buildClassifyPrompt(args));
  if (!result.ok || !result.text) {
    return { ok: false, error: result.error ?? "classifier returned no text" };
  }
  return { ok: true, intent: parseClassifyResponse(result.text) };
}
```

Note: `classifyTsNote` is declared after `callClaude` is defined (`callClaude` is at
`src/lib/anthropic.ts:106`), so place this block below the `CLASSIFY` helpers — function
hoisting also makes order safe.

Add `classifyTsNote` to the `export { ... }` block:

```ts
  classifyTsNote,
```

- [ ] **Step 2: Type-check via build**

Run: `npm run build`
Expected: build succeeds, no TypeScript errors.

- [ ] **Step 3: Commit**

```bash
git add src/lib/anthropic.ts
git commit -m "feat(classifier): add classifyTsNote network wrapper

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>"
```

---

## Task 3: Note-forwarder pure helpers (`extractConversationHistory`, `resolveNoteIntent`)

**Files:**
- Modify: `src/webhooks/note-forwarder.ts`
- Test: `src/webhooks/note-forwarder.test.ts`

- [ ] **Step 1: Write the failing tests**

In `src/webhooks/note-forwarder.test.ts`, update the import line (`src/webhooks/note-forwarder.test.ts:3`) to also import the new helpers:

```ts
import {
  extractCustomerTexts,
  extractConversationHistory,
  resolveNoteIntent,
} from "./note-forwarder.ts";
```

Append these tests at the end of the file:

```ts
test("extractConversationHistory: keeps customer texts + operator texts/notes, maps roles", () => {
  const result = extractConversationHistory([
    { from: "user", type: "text", content: "my page is slow" },
    { from: "operator", type: "note", content: "@Logan please request access" },
    { from: "operator", type: "text", content: "we're requesting access now" },
    { from: "user", type: "note", content: "ignored user note" },
  ]);
  assert.deepEqual(result, [
    { role: "customer", text: "my page is slow" },
    { role: "operator", text: "@Logan please request access" },
    { role: "operator", text: "we're requesting access now" },
  ]);
});

test("extractConversationHistory: drops empty/non-string, caps at 8 most-recent", () => {
  const many = Array.from({ length: 10 }, (_, i) => ({
    from: "user",
    type: "text",
    content: `m${i + 1}`,
  }));
  const result = extractConversationHistory([
    { from: "user", type: "text", content: "   " },
    { from: "user", type: "text", content: 5 as unknown as string },
    ...many,
  ]);
  assert.equal(result.length, 8);
  assert.equal(result[0].text, "m3");
  assert.equal(result[7].text, "m10");
});

test("resolveNoteIntent: fast-path keyword wins => access_instructions", () => {
  const intent = resolveNoteIntent({
    fastPathMatched: true,
    classification: { ok: true, intent: "relay" },
  });
  assert.equal(intent, "access_instructions");
});

test("resolveNoteIntent: uses classifier intent when ok", () => {
  assert.equal(
    resolveNoteIntent({ fastPathMatched: false, classification: { ok: true, intent: "access_instructions" } }),
    "access_instructions"
  );
  assert.equal(
    resolveNoteIntent({ fastPathMatched: false, classification: { ok: true, intent: "relay" } }),
    "relay"
  );
});

test("resolveNoteIntent: classifier failure => relay fallback", () => {
  assert.equal(
    resolveNoteIntent({ fastPathMatched: false, classification: { ok: false } }),
    "relay"
  );
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `node --import tsx --test src/webhooks/note-forwarder.test.ts`
Expected: FAIL — `extractConversationHistory`/`resolveNoteIntent` not exported.

- [ ] **Step 3: Implement the helpers**

In `src/webhooks/note-forwarder.ts`, add an import for the shared types at the top of the imports from `@/lib/anthropic.js` (`src/webhooks/note-forwarder.ts:11`). Update that import block to add the two types and `classifyTsNote`:

```ts
import {
  buildPrompt,
  callClaude,
  parseClaudeResponse,
  stripHugoPrefix,
  translateAccessInstructions,
  classifyTsNote,
  type CustomerMessage,
  type TsNoteIntent,
  type ConversationLine,
} from "@/lib/anthropic.js";
```

Add the two pure helpers right after `extractCustomerTexts` (`src/webhooks/note-forwarder.ts:48`):

```ts
const MAX_HISTORY_LINES = 8;

function extractConversationHistory(
  messages: CrispLikeMessage[],
  max = MAX_HISTORY_LINES
): ConversationLine[] {
  const out: ConversationLine[] = [];
  for (const m of messages) {
    if (typeof m.content !== "string") continue;
    const text = m.content.trim();
    if (!text) continue;
    if (m.from === "user" && m.type === "text") {
      out.push({ role: "customer", text });
    } else if (m.from === "operator" && (m.type === "text" || m.type === "note")) {
      out.push({ role: "operator", text });
    }
  }
  return out.slice(-max);
}

function resolveNoteIntent(args: {
  fastPathMatched: boolean;
  classification: { ok: boolean; intent?: TsNoteIntent };
}): TsNoteIntent {
  if (args.fastPathMatched) return "access_instructions";
  if (args.classification.ok && args.classification.intent) {
    return args.classification.intent;
  }
  return "relay"; // fallback when the classifier fails
}
```

Update the `export { ... }` line at the bottom (`src/webhooks/note-forwarder.ts:185`) to expose the new helpers for testing:

```ts
export {
  forwardNoteToCustomer,
  extractCustomerTexts,
  extractConversationHistory,
  resolveNoteIntent,
};
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `node --import tsx --test src/webhooks/note-forwarder.test.ts`
Expected: PASS (existing `extractCustomerTexts` tests + 5 new ones).

- [ ] **Step 5: Commit**

```bash
git add src/webhooks/note-forwarder.ts src/webhooks/note-forwarder.test.ts
git commit -m "feat(note-forwarder): add history extraction + intent resolver helpers

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>"
```

---

## Task 4: Wire classifier into `forwardNoteToCustomer`

**Files:**
- Modify: `src/webhooks/note-forwarder.ts`

This replaces the hard-coded `if (matchAccessAcknowledged(noteContent))` gate with the
resolved intent. No new unit test (the orchestrator does network I/O); behaviour is
covered by Task 1/Task 3 unit tests plus a manual live test.

- [ ] **Step 1: Add the Crisp meta + store-access imports**

In `src/webhooks/note-forwarder.ts`, update the import block from `@/lib/crisp.js`
(`src/webhooks/note-forwarder.ts:5`) to add `fetchConversationMeta`:

```ts
import {
  readCrispCreds,
  postCrispPrivateNote,
  postCrispText,
  fetchConversationMessages,
  fetchConversationMeta,
} from "@/lib/crisp.js";
```

Update the import block from `@/lib/store-access.js` (`src/webhooks/note-forwarder.ts:19`)
to add `hasStoreAccess`:

```ts
import {
  matchAccessAcknowledged,
  hasStoreAccess,
  ENGLISH_ACCESS_INSTRUCTIONS,
} from "@/lib/store-access.js";
```

- [ ] **Step 2: Compute store-access state, history, and resolved intent**

In `forwardNoteToCustomer`, find the line that builds `customerMessages`
(`src/webhooks/note-forwarder.ts:82`):

```ts
  const customerMessages = extractCustomerTexts(fetched.messages);
```

Immediately AFTER it, insert:

```ts
  const history = extractConversationHistory(fetched.messages);

  // Determine store-access state (best-effort; on failure treat as NOT granted).
  const metaResult = await fetchConversationMeta(sessionId, creds);
  const storeAccessGranted = !metaResult.error && hasStoreAccess(metaResult.meta);

  // Resolve intent: exact-phrase fast-path, else LLM classifier (fallback => relay).
  const fastPathMatched = matchAccessAcknowledged(noteContent);
  let classification: { ok: boolean; intent?: TsNoteIntent } = {
    ok: true,
    intent: "access_instructions",
  };
  if (!fastPathMatched) {
    classification = await classifyTsNote({
      note: stripHugoPrefix(noteContent),
      storeAccessGranted,
      history,
    });
    if (!classification.ok) {
      console.error(
        `[note-forwarder] session=${sessionId}: classifyTsNote failed: ${classification.error}`
      );
    }
  }
  const intent = resolveNoteIntent({ fastPathMatched, classification });
```

- [ ] **Step 3: Switch the branch from keyword to resolved intent**

Find the access branch opener (`src/webhooks/note-forwarder.ts:86`):

```ts
  if (matchAccessAcknowledged(noteContent)) {
```

Replace ONLY that line with:

```ts
  if (intent === "access_instructions") {
```

Leave the entire body of that `if` block unchanged (translation + send + audit note).
The `else`/relay path that follows is also unchanged.

- [ ] **Step 4: Build and run the FULL test suite**

Run: `npm run build`
Expected: build succeeds, no TypeScript errors.

Run: `npm test`
Expected: all tests pass (170 existing + 10 new = 180), `fail 0`.

- [ ] **Step 5: Restart the running server with the new build**

Run:
```bash
pkill -f "dist/src/server.js" 2>/dev/null; sleep 1
npm start &
sleep 2
curl -s -o /dev/null -w "health: %{http_code}\n" http://localhost:4001/health
```
Expected: `health: 200`.

- [ ] **Step 6: Commit**

```bash
git add src/webhooks/note-forwarder.ts
git commit -m "feat(note-forwarder): classify TS notes by context (access vs relay)

Use store_access state + recent history to send access-accept instructions
when a TS note acknowledges an access request, instead of mis-relaying a
'fix done' message. Falls back to keyword fast-path then relay on failure.

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>"
```

---

## Manual Verification (live, after Task 4)

Test in a real Crisp conversation (not Review Mode):

1. Customer reports an issue → escalate tool runs → `@Logan` access note + "requesting access" reply. (`store_access` is NOT yet set.)
2. TS posts note `Hugo: done` (or `Hugo: done access`).
3. **Expected:** Hugo sends the customer the access-accept instructions (check Shopify notification + accept collaborator request), NOT a "your page is fixed" message.
4. After access is granted (`store_access` set) and the team fixes the issue, TS posts `Hugo: done`.
5. **Expected:** Hugo relays a normal "fix done / you can publish" style message.

---

## Self-Review Notes

- **Spec coverage:** classifier (Task 1+2), context fetch incl. meta + operator-note history (Task 3+4), branch swap with fast-path + relay fallback (Task 4), tests table (Task 1+3), error handling = relay fallback (Task 3 `resolveNoteIntent` + Task 4 meta best-effort). All spec sections mapped.
- **Type consistency:** `TsNoteIntent` and `ConversationLine` defined in `anthropic.ts` (Task 1), imported by note-forwarder (Task 3). `classifyTsNote` return shape `{ ok, intent?, error? }` matches `resolveNoteIntent`'s `classification` param.
- **No placeholders:** every code step shows complete code and exact paths.
