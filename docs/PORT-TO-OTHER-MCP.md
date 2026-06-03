# Port These Changes To Other Crisp MCP Servers

This document lists EVERY behavior change made to `cms-v1-g1` so they can be applied
**identically** to the other Crisp MCP servers. The goal of each change is to move
decisions from "trust the Crisp AI agent (LLM)" into **deterministic server code**,
and to use **LLM understanding (not keywords)** where language must be interpreted.

> **Reliability rule of thumb used everywhere:** the MCP server can only act when the
> AI agent calls a tool. So: (1) do as much as possible deterministically inside the
> tool; (2) detect intent with a server-side LLM classifier, not keyword matching;
> (3) the strongest in-repo lever over the agent is the server `instructions` and the
> tool descriptions.

## How to apply (fastest + safest = identical)

If the other MCP shares the same base structure as this repo, the most reliable way
to get **identical** behavior is to **copy these shared files verbatim** from
`cms-v1-g1`, then apply the per-tool patterns:

**Copy verbatim (shared, not tool-specific):**
- `src/server.ts`
- `src/mcp/index.ts`  (re-add that MCP's own tool list lines; keep the MANDATORY block)
- `src/lib/crisp.ts`
- `src/lib/anthropic.ts`
- `src/lib/store-access.ts`
- `src/lib/escalation-shared.ts`
- `src/webhooks/note-forwarder.ts`

**Delete:**
- `src/lib/scoring.ts`
- `src/lib/scoring.test.ts`

**Per-tool (apply to EVERY `escalate_*` tool):** `shapes.ts`, `handler.ts`, `main.ts`
— see sections 8–10.

If the other MCP's libs have diverged, apply each change below by hand. After
applying: `npm run build && npm test` must pass, then restart.

---

## 1. `automated: true` on every operator message — keep it in the automated box

**File:** `src/lib/crisp.ts` — `postCrispText` AND `postCrispPrivateNote`.

In the JSON body of BOTH functions, add `automated: true`:

```ts
const body: Record<string, unknown> = {
  type: "text",            // or "note" in postCrispPrivateNote
  from: "operator",
  origin: "chat",
  content,
  // Mark as bot-originated so Crisp does NOT treat this as a human operator
  // takeover (which would move the conversation out of the automated box).
  automated: true,
};
```

**Why:** posting as `from: "operator"` without `automated` makes Crisp treat it as a
human takeover and pulls the conversation out of the automated box.

---

## 2. session_id from the `x-crisp-session-id` header (drop hybrid scoring)

**File:** `src/server.ts` — `injectCrispSessionId`. The header is the SOURCE OF TRUTH
and overrides any LLM-passed `crisp_session_id` (which can be a stale/placeholder
value, e.g. in Review Mode). Use exactly:

```ts
function injectCrispSessionId(
  body: unknown,
  headers: Record<string, string | string[] | undefined>
): void {
  if (!body || typeof body !== "object") return;
  const rpc = body as { method?: string; params?: { arguments?: Record<string, unknown> } };
  if (rpc.method !== "tools/call") return;
  const args = rpc.params?.arguments;
  if (!args) return;
  const headerValue = headers["x-crisp-session-id"];
  const sessionId = Array.isArray(headerValue) ? headerValue[0] : headerValue;
  if (typeof sessionId === "string" && sessionId.length > 0) {
    args.crisp_session_id = sessionId;
  }
}
```

(Keep the existing `injectCrispSessionId(req.body, req.headers)` call before
`mcpLogger("in", ...)` in the `/mcp` POST handler.)

**Files:** `src/lib/escalation-shared.ts` (`tryPostNoteWithScoring`), `src/lib/crisp.ts`,
the 6 handlers, and delete `src/lib/scoring.ts(.test.ts)`.

- Remove the entire "auto-resolve via hybrid scoring" branch in
  `tryPostNoteWithScoring`. When there is no `hintedSessionId`, return an error:
  ```ts
  return {
    posted: false,
    error:
      "Missing crisp_session_id — Crisp did not provide the conversation session on this MCP request, so the escalation note cannot be posted.",
    noteContent: formatNote(fields, providedTicketUrl ?? TICKET_URL_FALLBACK),
  };
  ```
- Remove `scoringInputs` from `TryPostArgs` and from every handler's
  `tryPostNoteWithScoring({...})` call.
- Remove `findBestSession`/`ScoringInputs` imports, and remove
  `fetchHugoConversations`, `HUGO_INBOX_FILTER`, `FetchListResult`, and the
  `import { type ConversationLite } from "@/lib/scoring.js"` from `crisp.ts`.

**Why:** Crisp now sends the real session id on every MCP call; scoring is dead.

---

## 3. Context-aware TS-note classifier (access-instructions vs relay) — LLM, not keyword

**File:** `src/lib/anthropic.ts` — add the classifier (pure builder + parser + network
wrapper). Use exactly:

```ts
type TsNoteIntent = "access_instructions" | "relay";
interface ConversationLine { role: "customer" | "operator"; text: string; }
interface ClassifyArgs { note: string; storeAccessGranted: boolean; history: ConversationLine[]; }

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
  `Judge by the MEANING and INTENT of the note, in ANY language and ANY wording — ` +
  `understand what the operator means; the examples are illustrative ONLY, do NOT ` +
  `rely on matching specific keywords.\n\n` +
  `Output ONLY one token: ACCESS_INSTRUCTIONS or RELAY. No other text.`;

function buildClassifyPrompt(args: ClassifyArgs): BuildPromptOutput {
  const lines: string[] = [];
  lines.push(`Store access granted: ${args.storeAccessGranted ? "YES" : "NO"}`);
  lines.push("");
  if (args.history.length === 0) {
    lines.push("Recent conversation history: (none)");
  } else {
    lines.push("Recent conversation history (most recent last):");
    args.history.forEach((h, i) => { lines.push(`${i + 1}. [${h.role}] ${JSON.stringify(h.text)}`); });
  }
  lines.push("");
  lines.push("TS note to classify:");
  lines.push(JSON.stringify(args.note));
  return { system: CLASSIFY_SYSTEM_PROMPT, userMessage: lines.join("\n") };
}

function parseClassifyResponse(rawText: string): TsNoteIntent {
  return rawText.trim().toUpperCase().startsWith("ACCESS_INSTRUCTIONS") ? "access_instructions" : "relay";
}

async function classifyTsNote(args: ClassifyArgs): Promise<{ ok: boolean; intent?: TsNoteIntent; error?: string }> {
  const result = await callClaude(buildClassifyPrompt(args));
  if (!result.ok || !result.text) return { ok: false, error: result.error ?? "classifier returned no text" };
  return { ok: true, intent: parseClassifyResponse(result.text) };
}
```

Export `classifyTsNote`, `buildClassifyPrompt`, `parseClassifyResponse`, and the
types `TsNoteIntent`, `ConversationLine`, `ClassifyArgs`.

**File:** `src/webhooks/note-forwarder.ts` — wire it in. Add `extractConversationHistory`
(returns `ConversationLine[]` from customer texts + operator notes) and a
**LLM-first** `resolveNoteIntent` (keyword is only a failsafe on classifier error):

```ts
function resolveNoteIntent(args: {
  keywordFallbackMatched: boolean;
  classification: { ok: boolean; intent?: TsNoteIntent };
}): TsNoteIntent {
  if (args.classification.ok && args.classification.intent) return args.classification.intent;
  if (args.keywordFallbackMatched) return "access_instructions";
  return "relay";
}
```

In `forwardNoteToCustomer`, ALWAYS run the classifier first; matchAccessAcknowledged
is only the failsafe:

```ts
const classification = await classifyTsNote({
  note: stripHugoPrefix(noteContent),
  storeAccessGranted,
  history,
});
if (!classification.ok) console.error(`[note-forwarder] ... classifyTsNote failed: ${classification.error}`);
const keywordFallbackMatched = matchAccessAcknowledged(noteContent);
const intent = resolveNoteIntent({ keywordFallbackMatched, classification });
if (intent === "access_instructions") { /* send ENGLISH_ACCESS_INSTRUCTIONS translated */ }
else { /* existing relay path */ }
```

(`storeAccessGranted` comes from `hasStoreAccess(fetchConversationMeta(...))`.)

---

## 4. Relay translator understands TS shorthand like "buy time"; narrow NO_REPLY

**File:** `src/lib/anthropic.ts` — replace `SYSTEM_PROMPT` (the relay translator) with:

```ts
const SYSTEM_PROMPT =
  `You convert an internal support-team note into a friendly customer-facing message.\n\n` +
  `The technical-support operator writes a note (often in Vietnamese, starting with "Hugo:") ` +
  `telling you WHAT to communicate to the customer. The note may be an explicit message OR a ` +
  `short instruction / team shorthand — understand its MEANING and INTENT (in any language) and ` +
  `produce the right customer message. Examples of intent:\n` +
  `- "buy time" / "câu giờ" / "help me buy time" → politely tell the customer the team needs a ` +
  `little more time and to please wait patiently.\n` +
  `- "it's fixed, tell customer to check" → tell the customer the issue is fixed and ask them to check again.\n` +
  `- "ask for X" → ask the customer for X.\n\n` +
  `Your job:\n` +
  `1. Detect the customer's language from their recent messages (provided).\n` +
  `2. Convey the note's INTENT as a friendly, natural customer-facing message in THAT language.\n` +
  `3. Preserve all URLs, image links, and video links exactly as written (do NOT translate or shorten URLs).\n` +
  `4. Use a warm, polite tone matching PageFly support style.\n` +
  `5. Output ONLY the customer-facing message text — no preamble, no "here's the translation:", no markdown.\n\n` +
  `Output the single token NO_REPLY ONLY if the note is clearly NOT meant to be relayed to the ` +
  `customer (e.g. internal coordination between operators, or it is empty/meaningless). An ` +
  `instruction about what to tell the customer — INCLUDING "buy time" — is ALWAYS actionable; ` +
  `never output NO_REPLY for those.`;
```

---

## 5. Verify homepage + editor link are CUSTOMER-SENT (deterministic, not a Hugo flag)

**File:** `src/lib/escalation-shared.ts` — add two helpers and export them:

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

**Per-tool `handler.ts`** (see section 9): the handler fetches the customer texts and
computes `homepageProvidedByCustomer` in code, and requires the editor link to appear
in the customer's messages.

**Remove** the old `homepage_provided_by_customer` tool input (if it exists in that MCP)
from every `shapes.ts` — it is now computed in code, not provided by Hugo.

---

## 6. Proceed when the customer confirms access; stop re-posting `@Logan`

**File:** `src/lib/anthropic.ts` — add the access-granted classifier (LLM, semantic):

```ts
const ACCESS_GRANTED_SYSTEM_PROMPT =
  `The customer was asked to ACCEPT a Shopify collaborator-access request in their ` +
  `Shopify dashboard. Read their latest message and decide whether it CONFIRMS they ` +
  `have already accepted / approved / granted that access.\n\n` +
  `Output ACCESS_GRANTED if the message confirms acceptance (e.g. "ok approved", ` +
  `"done, I accept", "I granted access", "đã đồng ý cấp quyền rồi", "accepted").\n` +
  `Output NOT_YET for anything else (a question, "I don't see it", unrelated text, ` +
  `or only promising to do it later).\n\n` +
  `Judge by the MEANING and INTENT of the message, in ANY language and ANY wording — ` +
  `understand what the customer actually means, even if phrased indirectly. The ` +
  `examples above are illustrative ONLY; do NOT rely on matching specific keywords.\n\n` +
  `Output ONLY one token: ACCESS_GRANTED or NOT_YET.`;

function buildAccessGrantedPrompt(customerMessage: string): BuildPromptOutput {
  return { system: ACCESS_GRANTED_SYSTEM_PROMPT, userMessage: `Customer's latest message:\n${JSON.stringify(customerMessage)}` };
}
function parseAccessGrantedResponse(rawText: string): boolean {
  return rawText.trim().toUpperCase().startsWith("ACCESS_GRANTED");
}
async function classifyAccessGranted(customerMessage: string): Promise<{ ok: boolean; granted?: boolean; error?: string }> {
  const result = await callClaude(buildAccessGrantedPrompt(customerMessage));
  if (!result.ok || !result.text) return { ok: false, error: result.error ?? "classifier returned no text" };
  return { ok: true, granted: parseAccessGrantedResponse(result.text) };
}
```
Export all three.

**File:** `src/lib/crisp.ts` — add a generic meta writer + keep `setStoreAccessMeta`:

```ts
async function patchConversationData(sessionId: string, creds: CrispCreds, data: Record<string, unknown>): Promise<{ ok: boolean; error?: string }> {
  const url = `https://api.crisp.chat/v1/website/${creds.websiteId}/conversation/${sessionId}/meta`;
  try {
    const response = await fetch(url, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", "Authorization": buildAuthHeader(creds), "X-Crisp-Tier": "plugin" },
      body: JSON.stringify({ data }),
    });
    if (!response.ok) return { ok: false, error: `Crisp set-meta ${response.status}: ${(await response.text()).slice(0, 300)}` };
    return { ok: true };
  } catch (err) {
    return { ok: false, error: `Network/exception: ${err instanceof Error ? err.message : String(err)}` };
  }
}
async function setStoreAccessMeta(sessionId: string, creds: CrispCreds, value: string) {
  return patchConversationData(sessionId, creds, { store_access: value });
}
```
Export both. (Also keep `fetchConversationMeta`.)

**File:** `src/lib/store-access.ts`:
- Add `const ACCESS_REQUEST_MARKER = "[access-requested]";` and append it to the `@Logan`
  note content in `requestAccessViaLogan`:
  ```ts
  const noteContent = `${buildAtLoganNoteContent(customerHomepageUrl)}\n${ACCESS_REQUEST_MARKER}`;
  ```
  (NOTE: in `cms-v1-g1` this marker was later moved to meta for the ISSUE note — but the
  `@Logan` access-request note still uses this content marker to know access was already
  requested. Keep it on the `@Logan` note.)
- In `requireStoreAccess`, after the `hasStoreAccess` check (store_access empty), insert:
  ```ts
  const msgs = await fetchConversationMessages(sessionId, creds);
  const alreadyRequested = !msgs.error &&
    msgs.messages.some((m) => typeof m.content === "string" && m.content.includes(ACCESS_REQUEST_MARKER));
  if (alreadyRequested) {
    const customerMsgs = msgs.messages
      .filter((m) => m.from === "user" && m.type === "text" && typeof m.content === "string")
      .map((m) => m.content as string);
    const lastCustomerMsg = customerMsgs[customerMsgs.length - 1] ?? customerLastMessageText ?? "";
    const cls = await classifyAccessGranted(lastCustomerMsg);
    if (cls.ok && cls.granted) {
      const value = customerHomepageUrl?.trim() || "customer-confirmed";
      const set = await setStoreAccessMeta(sessionId, creds, value);
      if (!set.ok) console.error(`[store-access] ... setStoreAccessMeta failed: ${set.error}`);
      return { ready: true };
    }
    return { ready: false, output: { is_ready_for_escalation: false, missing_info: ["store_access"],
      crisp_note: { content: "", formatted_message: "" },
      next_step_for_user: await pickAccessPendingWaitMessage(lastCustomerMsg || customerLastMessageText),
      note_posted: false } };
  }
  // else: first time → existing homepage gate → requestAccessViaLogan(...)
  ```
- Import `fetchConversationMessages`, `setStoreAccessMeta` from crisp and
  `classifyAccessGranted` from anthropic.

**Why:** `store_access` is set externally; without this the bot loops forever on the
access step. Now: customer confirms (LLM) → write store_access to meta → proceed; and
the `@Logan` note is posted only once (marker check).

---

## 7. The tool sends the wait message itself + dedup state lives in meta (not in the note)

**File:** `src/lib/escalation-shared.ts` — in `tryPostNoteWithScoring`:

- Add `customerLastMessageText?: string` to `TryPostArgs`.
- Define `sendWaitMessage` and call it after posting the note AND on duplicate, so the
  customer ALWAYS gets the wait message without depending on the AI agent:
  ```ts
  const sendWaitMessage = async () => {
    const waitMsg = await pickWaitMessage(customerLastMessageText);
    await postCrispText(hintedSessionId, waitMsg, creds);
  };
  ```
- Store dedup state in conversation meta (NOT a visible marker in the note). Add helpers:
  ```ts
  function readConversationData(meta: { data?: { data?: unknown } } | undefined): Record<string, unknown> {
    const d = meta?.data?.data;
    return d && typeof d === "object" ? (d as Record<string, unknown>) : {};
  }
  function readEscalatedRefs(data: Record<string, unknown>): string[] {
    const v = data.escalated_refs;
    if (typeof v !== "string") return [];
    return v.split("\n").map((s) => s.trim()).filter(Boolean);
  }
  ```
- The dedup block (issue notes only):
  ```ts
  let currentData: Record<string, unknown> = {};
  let refs: string[] = [];
  if (dedupKey) {
    const meta = await fetchConversationMeta(hintedSessionId, creds);
    currentData = readConversationData(meta.meta);
    refs = readEscalatedRefs(currentData);
    if (refs.includes(dedupKey)) { await sendWaitMessage(); return { posted: false, duplicate: true, ... }; }
  }
  const r = await postCrispPrivateNote(hintedSessionId, noteContent, creds);   // NOTE: no marker appended
  if (r.ok) {
    if (dedupKey) {
      await patchConversationData(hintedSessionId, creds, { ...currentData, escalated_refs: [...refs, dedupKey].join("\n") });
    }
    await sendWaitMessage();
    return { posted: true, ... };
  }
  ```
- Add `duplicate?: boolean` to `PostNoteResult`. Import `fetchConversationMeta` and
  `patchConversationData` from crisp.

**Dedup key helpers** (also in `escalation-shared.ts`, exported):
```ts
function editorPageId(editorLink: string): string {
  const trimmed = editorLink.trim();
  try { const id = new URL(trimmed).searchParams.get("id"); if (id && id.length > 0) return id; } catch { /* not a URL */ }
  return trimmed;
}
function makeDedupKey(toolName: string, editorLink: string): string { return `${toolName}|${editorPageId(editorLink)}`; }
```

**Why:** the note stays clean (no `[ref:...]` line); duplicate issue (same tool + same
editor page) is skipped; the wait message is delivered deterministically.

---

## 8. Per-tool `shapes.ts`

- If present, **remove** the `homepage_provided_by_customer` input field (now computed
  in code). No new input is needed.

---

## 9. Per-tool `handler.ts` — apply to EVERY escalate tool

Canonical reference: `src/mcp/tools/escalate_section_issue/handler.ts`. Apply these
exact edits to each tool (substituting that tool's own variable names / tool id):

1. Import additions from `@/lib/escalation-shared.js`:
   `makeDedupKey, urlAppearsInMessages, fetchCustomerTexts`.
2. Add the injectable fetcher param to the handler signature:
   ```ts
   accessChecker: AccessChecker = requireStoreAccess,
   textsFetcher: (sessionId: string) => Promise<string[]> = fetchCustomerTexts
   ```
3. At the top of the body, before the access gate:
   ```ts
   const customerTexts = await textsFetcher(input.crisp_session_id ?? "");
   const homepageProvidedByCustomer = urlAppearsInMessages(input.customer_homepage_url, customerTexts);
   ```
4. Pass `homepageProvidedByCustomer` as the 4th arg to `accessChecker(...)`.
5. Editor-link gate — require it to appear in the customer messages:
   ```ts
   if (!input.editor_link || looksLikePlaceholder(input.editor_link) || !urlAppearsInMessages(input.editor_link, customerTexts)) {
     missing.push("editor_link");
   }
   ```
   (For a multi-editor tool: `filterValidUrls(input.editor_links).filter((e) => urlAppearsInMessages(e, customerTexts))`.)
6. In the `tryPostNoteWithScoring({...})` call add:
   ```ts
   customerLastMessageText: input.customer_last_message_text,
   dedupKey: makeDedupKey("<this_tool_id>", editorLink),   // e.g. "escalate_section_issue"
   ```
   and REMOVE `scoringInputs: {...}`.
7. `next_step_for_user` on the success return stays `await pickWaitMessage(input.customer_last_message_text)`
   (the tool also posts it directly via `sendWaitMessage`).

In handler tests, inject the texts fetcher as the 3rd arg, e.g.
`const stubTexts = async () => ["<editor_link_used_in_test>"];` and pass it after the
access stub.

---

## 10. Per-tool `main.ts` (descriptions) + server `instructions`

**Each tool `main.ts`** — add these rule blocks to the description string:

- STRICT WORKFLOW COMPLIANCE (relay `next_step_for_user` verbatim, never skip/reorder
  steps, never fabricate data, never auto-transfer).
- CUSTOMER-SENT URL RULE: `customer_homepage_url` AND `editor_link` MUST be URLs the
  customer actually sent; never infer/guess; the tool verifies against the customer's
  messages.

**File:** `src/mcp/index.ts` — add this MANDATORY block to the server `instructions`
(after the tool list). This is the strongest in-repo lever over when the agent calls
the tool:

```
MANDATORY — HOW YOU MUST HANDLE EVERY PAGEFLY ISSUE (NON-NEGOTIABLE):
1. DRIVE EVERYTHING THROUGH THE TOOL. For ANY PageFly issue, you MUST call the matching escalate_* tool. Never answer from your own knowledge and never improvise the flow.
2. CALL THE TOOL AGAIN AFTER ACCESS IS GRANTED. When the customer confirms they accepted/approved/granted store access, immediately call the same escalate_* tool again with the same arguments. Do NOT reply on your own.
3. NEVER CLAIM THE ISSUE IS HANDLED UNLESS note_posted === true. Only tell the customer it was forwarded/will be fixed AFTER the tool returns note_posted === true.
4. NEVER INVENT MESSAGES ("we'll fix it", "transferred to support", ...). Every customer-facing message about an issue MUST come from the tool's next_step_for_user.
5. NEVER TRANSFER / HAND OFF unless the customer explicitly asks for a human.
6. NEVER SKIP STEPS. Relay the tool's next_step_for_user; if it asks for editor link / editor-exit / consent, ask the customer and call the tool again.
```

**Also (outside the repo):** paste the equivalent rules into the **Hugo AI Agent
instructions on the Crisp dashboard** — that is the strongest lever over whether the
agent calls the tool at all (the MCP server cannot force a tool call).

---

## 11. Access-instructions screenshot link

**File:** `src/lib/store-access.ts` — in `ENGLISH_ACCESS_INSTRUCTIONS`, the screenshot
link is `https://prnt.sc/2064S7B2T0Rv` (was a Google Drive link). Use the same link in
every MCP unless that MCP has its own.

---

## Verification checklist (run in each MCP after applying)

- [ ] `npm run build`  → no TypeScript errors
- [ ] `npm test`       → all pass
- [ ] `npm start` then `curl -s -o /dev/null -w "%{http_code}" http://localhost:$PORT/health` → `200`
- [ ] Live test: homepage → `@Logan` posts once; "I approved" → proceeds; note issue →
      clean note (no `[ref]`) + customer gets the wait message; "buy time" note → wait
      message (not skipped).

## NOT portable (project-specific — keep each MCP's own values)
- Server `name`, `PORT`, the set of tools each MCP exposes, hosted URLs.
