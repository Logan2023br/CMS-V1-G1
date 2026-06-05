# Additional-Request → Slack — Implementation Plan (Phase 1: deterministic core)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the shared, fully-tested Slack relay core that any MCP tool can call to post a customer's additional request into the conversation's Slack thread and tag the TS who took the case.

**Architecture:** Three small libs. `slack-route.ts` reads the route from notes already in the conversation (`Slack: <link>` → channel + thread_ts; `<Name> start` → TS Slack member ID). `slack.ts` is a thin Slack Web API client (`chat.postMessage` into a thread). `relay-additional-request.ts` is the shared orchestrator: resolve route → if no `start` note yet, hold the summary as pending in Crisp meta → once a `start` note exists, post into the thread and tag the TS, with dedup. All units use dependency injection and are tested with `node:test`.

**Tech Stack:** TypeScript (ESM, NodeNext), `node:test` + `node:assert/strict`, Crisp REST (existing `src/lib/crisp.ts`), Slack Web API, bot token via env.

**Spec:** `docs/superpowers/specs/2026-06-05-additional-request-slack-design.md`

**Out of scope (Phase 2, blocked on open items):** the `classifyWaitingMessage` classifier, how Hugo invokes this (thin MCP tool vs re-invoked escalate_*), "issue resolved" detection, the `@BBBot` leading mention, and the precise trigger that flushes a pending summary when a `start` note appears. These need the user's confirmation first.

---

## File Structure

- Create `src/lib/slack-route.ts` — parse notes → route; TS name→ID map; `resolveSlackRoute(messages)`.
- Create `src/lib/slack-route.test.ts` — unit tests.
- Create `src/lib/slack.ts` — `readSlackToken`, `buildAdditionalRequestText`, `postToThread`.
- Create `src/lib/slack.test.ts` — unit tests (mocked fetch).
- Create `src/lib/relay-additional-request.ts` — shared orchestrator `relayAdditionalRequest` + production deps factory.
- Create `src/lib/relay-additional-request.test.ts` — unit tests (in-memory deps).
- Modify `.env` — add `SLACK_BOT_TOKEN` placeholder + comment.

---

## Task 1: Parse the Slack thread permalink

**Files:**
- Create: `src/lib/slack-route.ts`
- Test: `src/lib/slack-route.test.ts`

- [ ] **Step 1: Write the failing test**

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseSlackThreadLink } from "./slack-route.ts";

test("parseSlackThreadLink: extracts channel and thread_ts from a permalink", () => {
  const content =
    "Slack: https://bravebits.slack.com/archives/C010M60AV8C/p1780629232311489";
  assert.deepEqual(parseSlackThreadLink(content), {
    channel: "C010M60AV8C",
    threadTs: "1780629232.311489",
  });
});

test("parseSlackThreadLink: returns null when there is no Slack link", () => {
  assert.equal(parseSlackThreadLink("Logan start"), null);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import tsx --test src/lib/slack-route.test.ts`
Expected: FAIL — `parseSlackThreadLink` is not exported / not defined.

- [ ] **Step 3: Write minimal implementation**

```ts
/**************************************************************************
 * SLACK ROUTE — derive {channel, thread_ts, member_id} from Crisp notes
 ***************************************************************************/

// Crisp's Slack integration auto-posts a note containing the permalink of the
// conversation's mirror thread, e.g.
//   "Slack: https://workspace.slack.com/archives/C0123/p1780629232311489"
// The 16 digits after "p" are <10-digit seconds><6-digit micros> → thread_ts.
const SLACK_LINK_RE =
  /https?:\/\/[a-z0-9.\-]+\.slack\.com\/archives\/([A-Z0-9]+)\/p(\d{10})(\d{6})\b/;

function parseSlackThreadLink(
  content: string
): { channel: string; threadTs: string } | null {
  const m = content.match(SLACK_LINK_RE);
  if (!m) return null;
  return { channel: m[1], threadTs: `${m[2]}.${m[3]}` };
}

export { parseSlackThreadLink };
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --import tsx --test src/lib/slack-route.test.ts`
Expected: PASS (2 tests).

- [ ] **Step 5: Commit**

```bash
git add src/lib/slack-route.ts src/lib/slack-route.test.ts
git commit -m "feat(slack-route): parse Slack thread permalink → channel + thread_ts"
```

---

## Task 2: TS name→ID map and `<Name> start` note parser

**Files:**
- Modify: `src/lib/slack-route.ts`
- Test: `src/lib/slack-route.test.ts`

- [ ] **Step 1: Write the failing test (append)**

```ts
import { parseStartNote } from "./slack-route.ts";

test("parseStartNote: 'Logan start' → Logan's member id", () => {
  assert.deepEqual(parseStartNote("Logan start"), {
    name: "logan",
    memberId: "U069AGKJH0C",
  });
});

test("parseStartNote: case-insensitive and ignores Slack bridge prefix", () => {
  const content = "[Hew TS](https://bravebits.slack.com/team/U07M3A6Q57Y): HEW START";
  assert.deepEqual(parseStartNote(content), {
    name: "hew",
    memberId: "U07M3A6Q57Y",
  });
});

test("parseStartNote: note without 'start' → null", () => {
  assert.equal(parseStartNote("Logan is looking into this"), null);
});

test("parseStartNote: unknown name with 'start' → null", () => {
  assert.equal(parseStartNote("Bob start"), null);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import tsx --test src/lib/slack-route.test.ts`
Expected: FAIL — `parseStartNote` not defined.

- [ ] **Step 3: Write minimal implementation (append, before `export`)**

```ts
import { stripSlackBridgePrefix } from "@/lib/anthropic.js";

// Lower-cased TS first name → Slack member ID. Extend as the team grows.
const TS_SLACK_IDS: Record<string, string> = {
  logan: "U069AGKJH0C",
  hew: "U07M3A6Q57Y",
  bevis: "U08FH57615F",
  alfie: "U07P8DN757X",
  max: "U014K1NJFB3",
  aasim: "U03PF8LDR1Q",
};

// A TS signals they took the case with a note like "Logan start". We require
// both the word "start" and a known TS name (the name carries the member ID).
function parseStartNote(
  content: string
): { name: string; memberId: string } | null {
  const cleaned = stripSlackBridgePrefix(content).trim().toLowerCase();
  if (!/\bstart\b/.test(cleaned)) return null;
  for (const name of Object.keys(TS_SLACK_IDS)) {
    if (new RegExp(`\\b${name}\\b`).test(cleaned)) {
      return { name, memberId: TS_SLACK_IDS[name] };
    }
  }
  return null;
}
```

Add `parseStartNote` and `TS_SLACK_IDS` to the `export { ... }` list.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --import tsx --test src/lib/slack-route.test.ts`
Expected: PASS (6 tests).

- [ ] **Step 5: Commit**

```bash
git add src/lib/slack-route.ts src/lib/slack-route.test.ts
git commit -m "feat(slack-route): map '<Name> start' note → TS Slack member id"
```

---

## Task 3: `resolveSlackRoute` over a list of Crisp notes

**Files:**
- Modify: `src/lib/slack-route.ts`
- Test: `src/lib/slack-route.test.ts`

- [ ] **Step 1: Write the failing test (append)**

```ts
import { resolveSlackRoute } from "./slack-route.ts";

const linkNote = (ts: number) => ({
  type: "note",
  timestamp: ts,
  content: "Slack: https://bravebits.slack.com/archives/C010M60AV8C/p1780629232311489",
});

test("resolveSlackRoute: link present, no start yet → memberId null", () => {
  const route = resolveSlackRoute([linkNote(1000)]);
  assert.deepEqual(route, {
    channel: "C010M60AV8C",
    threadTs: "1780629232.311489",
    memberId: null,
    name: null,
  });
});

test("resolveSlackRoute: link + start → full route", () => {
  const route = resolveSlackRoute([
    linkNote(1000),
    { type: "note", timestamp: 2000, content: "Logan start" },
  ]);
  assert.equal(route?.memberId, "U069AGKJH0C");
  assert.equal(route?.name, "logan");
});

test("resolveSlackRoute: most recent start wins", () => {
  const route = resolveSlackRoute([
    linkNote(1000),
    { type: "note", timestamp: 2000, content: "Logan start" },
    { type: "note", timestamp: 3000, content: "Hew start" },
  ]);
  assert.equal(route?.memberId, "U07M3A6Q57Y");
});

test("resolveSlackRoute: no link note → null", () => {
  assert.equal(resolveSlackRoute([{ type: "note", timestamp: 1, content: "Logan start" }]), null);
});

test("resolveSlackRoute: ignores non-note messages", () => {
  const route = resolveSlackRoute([
    { type: "text", from: "user", timestamp: 1, content: "Logan start" },
    linkNote(1000),
  ]);
  assert.equal(route?.memberId, null);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import tsx --test src/lib/slack-route.test.ts`
Expected: FAIL — `resolveSlackRoute` not defined.

- [ ] **Step 3: Write minimal implementation (append, before `export`)**

```ts
import type { CrispMessage } from "@/lib/crisp.js";

interface SlackRoute {
  channel: string;
  threadTs: string;
  memberId: string | null; // null until a "<Name> start" note exists
  name: string | null;
}

// Scan all notes (oldest → newest) keeping the LATEST link note and the LATEST
// start note. Returns null when no Slack-thread link note exists yet.
function resolveSlackRoute(messages: CrispMessage[]): SlackRoute | null {
  const notes = messages
    .filter((m) => m.type === "note" && typeof m.content === "string")
    .sort((a, b) => (a.timestamp ?? 0) - (b.timestamp ?? 0));

  let link: { channel: string; threadTs: string } | null = null;
  let start: { name: string; memberId: string } | null = null;

  for (const n of notes) {
    const content = n.content as string;
    const l = parseSlackThreadLink(content);
    if (l) link = l;
    const s = parseStartNote(content);
    if (s) start = s;
  }

  if (!link) return null;
  return {
    channel: link.channel,
    threadTs: link.threadTs,
    memberId: start?.memberId ?? null,
    name: start?.name ?? null,
  };
}
```

Add `resolveSlackRoute` and `type SlackRoute` to the `export { ... }` list.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --import tsx --test src/lib/slack-route.test.ts`
Expected: PASS (11 tests).

- [ ] **Step 5: Commit**

```bash
git add src/lib/slack-route.ts src/lib/slack-route.test.ts
git commit -m "feat(slack-route): resolveSlackRoute over conversation notes"
```

---

## Task 4: `buildAdditionalRequestText` message builder

**Files:**
- Create: `src/lib/slack.ts`
- Test: `src/lib/slack.test.ts`

- [ ] **Step 1: Write the failing test**

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildAdditionalRequestText } from "./slack.ts";

test("buildAdditionalRequestText: mentions the TS and leads with the fixed sentence", () => {
  const text = buildAdditionalRequestText("U069AGKJH0C", "Customer also wants a sticky header.");
  assert.equal(
    text,
    "<@U069AGKJH0C>\nThe customer wants to ask more questions: Customer also wants a sticky header."
  );
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import tsx --test src/lib/slack.test.ts`
Expected: FAIL — `buildAdditionalRequestText` not defined.

- [ ] **Step 3: Write minimal implementation**

```ts
/**************************************************************************
 * SLACK WEB API CLIENT — post an additional-request comment into a thread
 ***************************************************************************/

// NOTE: a leading "@BBBot" mention is still TBD with the user (Phase 2). For now
// the message tags only the resolved TS, which is the confirmed requirement.
function buildAdditionalRequestText(memberId: string, summaryEn: string): string {
  return `<@${memberId}>\nThe customer wants to ask more questions: ${summaryEn}`;
}

export { buildAdditionalRequestText };
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --import tsx --test src/lib/slack.test.ts`
Expected: PASS (1 test).

- [ ] **Step 5: Commit**

```bash
git add src/lib/slack.ts src/lib/slack.test.ts
git commit -m "feat(slack): build additional-request thread message text"
```

---

## Task 5: `postToThread` client + `readSlackToken`

**Files:**
- Modify: `src/lib/slack.ts`
- Test: `src/lib/slack.test.ts`

- [ ] **Step 1: Write the failing test (append)**

```ts
import { postToThread } from "./slack.ts";

function fakeFetch(response: { status?: number; json?: unknown; text?: string }) {
  return async () =>
    ({
      ok: (response.status ?? 200) >= 200 && (response.status ?? 200) < 300,
      status: response.status ?? 200,
      json: async () => response.json ?? { ok: true },
      text: async () => response.text ?? "",
    }) as unknown as Response;
}

test("postToThread: posts channel + thread_ts + text and returns ok", async () => {
  let captured: { url: string; body: unknown } | null = null;
  const fetchImpl = (async (url: string, init: { body: string }) => {
    captured = { url, body: JSON.parse(init.body) };
    return {
      ok: true,
      status: 200,
      json: async () => ({ ok: true }),
      text: async () => "",
    } as unknown as Response;
  }) as unknown as typeof fetch;

  const res = await postToThread(
    { channel: "C010M60AV8C", threadTs: "1780629232.311489", text: "hi" },
    "xoxb-token",
    fetchImpl
  );

  assert.equal(res.ok, true);
  assert.equal(captured!.url, "https://slack.com/api/chat.postMessage");
  assert.deepEqual(captured!.body, {
    channel: "C010M60AV8C",
    thread_ts: "1780629232.311489",
    text: "hi",
  });
});

test("postToThread: Slack logical error (ok:false) → ok:false with error", async () => {
  const res = await postToThread(
    { channel: "C1", threadTs: "1.2", text: "x" },
    "xoxb-token",
    fakeFetch({ json: { ok: false, error: "not_in_channel" } }) as unknown as typeof fetch
  );
  assert.equal(res.ok, false);
  assert.match(res.error ?? "", /not_in_channel/);
});

test("postToThread: HTTP error → ok:false", async () => {
  const res = await postToThread(
    { channel: "C1", threadTs: "1.2", text: "x" },
    "xoxb-token",
    fakeFetch({ status: 500, text: "boom" }) as unknown as typeof fetch
  );
  assert.equal(res.ok, false);
  assert.match(res.error ?? "", /500/);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import tsx --test src/lib/slack.test.ts`
Expected: FAIL — `postToThread` not defined.

- [ ] **Step 3: Write minimal implementation (append, before `export`)**

```ts
function readSlackToken(): string | null {
  const t = process.env.SLACK_BOT_TOKEN;
  return t && t.trim().length > 0 ? t : null;
}

interface PostToThreadArgs {
  channel: string;
  threadTs: string;
  text: string;
}

// Slack returns HTTP 200 with { ok: false, error } on logical failures, so we
// must check the JSON `ok` field too — not just the HTTP status.
async function postToThread(
  args: PostToThreadArgs,
  token: string,
  fetchImpl: typeof fetch = fetch
): Promise<{ ok: boolean; error?: string }> {
  try {
    const response = await fetchImpl("https://slack.com/api/chat.postMessage", {
      method: "POST",
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Authorization": `Bearer ${token}`,
      },
      body: JSON.stringify({
        channel: args.channel,
        thread_ts: args.threadTs,
        text: args.text,
      }),
    });
    if (!response.ok) {
      const body = await response.text();
      return { ok: false, error: `Slack HTTP ${response.status}: ${body.slice(0, 300)}` };
    }
    const json = (await response.json()) as { ok?: boolean; error?: string };
    if (!json.ok) {
      return { ok: false, error: `Slack API error: ${json.error ?? "unknown"}` };
    }
    return { ok: true };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { ok: false, error: `Network/exception: ${message}` };
  }
}
```

Update exports to: `export { buildAdditionalRequestText, postToThread, readSlackToken };`

- [ ] **Step 4: Run test to verify it passes**

Run: `node --import tsx --test src/lib/slack.test.ts`
Expected: PASS (4 tests).

- [ ] **Step 5: Commit**

```bash
git add src/lib/slack.ts src/lib/slack.test.ts
git commit -m "feat(slack): chat.postMessage thread client + token reader"
```

---

## Task 6: Shared orchestrator `relayAdditionalRequest`

**Files:**
- Create: `src/lib/relay-additional-request.ts`
- Test: `src/lib/relay-additional-request.test.ts`

This is the single shared function every MCP tool calls. It takes a session id and
an optional English summary, resolves the route, holds the summary as pending when
no `start` note exists yet, and posts (with dedup) once a `start` note appears.

- [ ] **Step 1: Write the failing test**

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { relayAdditionalRequest, type RelayDeps } from "./relay-additional-request.ts";
import type { CrispMessage } from "./crisp.ts";

const LINK = "Slack: https://bravebits.slack.com/archives/C010M60AV8C/p1780629232311489";

function makeDeps(over: Partial<RelayDeps> & { messages: CrispMessage[] }): {
  deps: RelayDeps;
  posted: string[];
  pending: { value: string | null };
  postedMark: { value: string | null };
} {
  const posted: string[] = [];
  const pending = { value: null as string | null };
  const postedMark = { value: null as string | null };
  const deps: RelayDeps = {
    fetchMessages: async () => over.messages,
    fetchState: async () => ({ pending: pending.value, posted: postedMark.value }),
    savePending: async (_s, summary) => {
      pending.value = summary;
    },
    markPosted: async (_s, summary) => {
      postedMark.value = summary;
      pending.value = null;
    },
    post: async (_route, text) => {
      posted.push(text);
      return { ok: true };
    },
    warnNoThread: async () => {},
    ...over,
  };
  return { deps, posted, pending, postedMark };
}

test("relay: no start note yet → holds pending, does not post", async () => {
  const { deps, posted, pending } = makeDeps({
    messages: [{ type: "note", timestamp: 1, content: LINK }],
  });
  const res = await relayAdditionalRequest("sess", "Wants a sticky header.", deps);
  assert.deepEqual(res, { posted: false, reason: "awaiting_start" });
  assert.equal(posted.length, 0);
  assert.equal(pending.value, "Wants a sticky header.");
});

test("relay: start note present → posts, tags TS, marks posted", async () => {
  const { deps, posted, postedMark } = makeDeps({
    messages: [
      { type: "note", timestamp: 1, content: LINK },
      { type: "note", timestamp: 2, content: "Logan start" },
    ],
  });
  const res = await relayAdditionalRequest("sess", "Wants a sticky header.", deps);
  assert.deepEqual(res, { posted: true });
  assert.equal(posted.length, 1);
  assert.match(posted[0], /<@U069AGKJH0C>/);
  assert.match(posted[0], /Wants a sticky header\./);
  assert.equal(postedMark.value, "Wants a sticky header.");
});

test("relay: flush pending when start appears (called with null summary)", async () => {
  const { deps, posted } = makeDeps({
    messages: [
      { type: "note", timestamp: 1, content: LINK },
      { type: "note", timestamp: 2, content: "Hew start" },
    ],
    fetchState: async () => ({ pending: "Earlier pending request.", posted: null }),
  });
  const res = await relayAdditionalRequest("sess", null, deps);
  assert.deepEqual(res, { posted: true });
  assert.match(posted[0], /<@U07M3A6Q57Y>/);
});

test("relay: nothing to do when no summary and no pending", async () => {
  const { deps } = makeDeps({
    messages: [{ type: "note", timestamp: 1, content: LINK }],
  });
  const res = await relayAdditionalRequest("sess", null, deps);
  assert.deepEqual(res, { posted: false, reason: "nothing_pending" });
});

test("relay: no Slack thread note → no_slack_thread + warns", async () => {
  let warned = false;
  const { deps } = makeDeps({
    messages: [{ type: "note", timestamp: 1, content: "Logan start" }],
    warnNoThread: async () => {
      warned = true;
    },
  });
  const res = await relayAdditionalRequest("sess", "Wants X.", deps);
  assert.equal(res.posted, false);
  assert.equal((res as { reason: string }).reason, "no_slack_thread");
  assert.equal(warned, true);
});

test("relay: dedup — same summary already posted → already_posted, no second post", async () => {
  const { deps, posted } = makeDeps({
    messages: [
      { type: "note", timestamp: 1, content: LINK },
      { type: "note", timestamp: 2, content: "Logan start" },
    ],
    fetchState: async () => ({ pending: null, posted: "Wants a sticky header." }),
  });
  const res = await relayAdditionalRequest("sess", "Wants a sticky header.", deps);
  assert.deepEqual(res, { posted: false, reason: "already_posted" });
  assert.equal(posted.length, 0);
});

test("relay: post failure → keeps pending, reason post_failed", async () => {
  const { deps, pending } = makeDeps({
    messages: [
      { type: "note", timestamp: 1, content: LINK },
      { type: "note", timestamp: 2, content: "Logan start" },
    ],
    post: async () => ({ ok: false, error: "channel_not_found" }),
  });
  const res = await relayAdditionalRequest("sess", "Wants X.", deps);
  assert.equal(res.posted, false);
  assert.equal((res as { reason: string }).reason, "post_failed");
  assert.equal(pending.value, "Wants X.");
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import tsx --test src/lib/relay-additional-request.test.ts`
Expected: FAIL — module/exports not defined.

- [ ] **Step 3: Write minimal implementation**

```ts
/**************************************************************************
 * RELAY ADDITIONAL REQUEST — shared function called by every MCP tool.
 *
 * Resolves the Slack route from conversation notes, holds the summary as
 * pending until a "<Name> start" note exists, then posts a threaded comment
 * tagging the TS. Dedups on the exact summary text.
 ***************************************************************************/

import { resolveSlackRoute, type SlackRoute } from "@/lib/slack-route.js";
import { buildAdditionalRequestText } from "@/lib/slack.js";
import type { CrispMessage } from "@/lib/crisp.js";

interface RelayDeps {
  fetchMessages: (sessionId: string) => Promise<CrispMessage[]>;
  fetchState: (sessionId: string) => Promise<{ pending: string | null; posted: string | null }>;
  savePending: (sessionId: string, summary: string) => Promise<void>;
  markPosted: (sessionId: string, summary: string) => Promise<void>;
  post: (route: SlackRoute, text: string) => Promise<{ ok: boolean; error?: string }>;
  warnNoThread: (sessionId: string) => Promise<void>;
}

type RelayResult =
  | { posted: true }
  | {
      posted: false;
      reason:
        | "no_slack_thread"
        | "awaiting_start"
        | "nothing_pending"
        | "already_posted"
        | "post_failed";
      error?: string;
    };

async function relayAdditionalRequest(
  sessionId: string,
  summaryEn: string | null,
  deps: RelayDeps
): Promise<RelayResult> {
  const messages = await deps.fetchMessages(sessionId);
  const route = resolveSlackRoute(messages);
  const state = await deps.fetchState(sessionId);

  const effective = (summaryEn ?? state.pending)?.trim() || null;
  if (!effective) return { posted: false, reason: "nothing_pending" };

  if (!route) {
    await deps.warnNoThread(sessionId);
    if (summaryEn) await deps.savePending(sessionId, effective);
    return { posted: false, reason: "no_slack_thread" };
  }

  if (state.posted && state.posted === effective) {
    return { posted: false, reason: "already_posted" };
  }

  if (!route.memberId) {
    await deps.savePending(sessionId, effective);
    return { posted: false, reason: "awaiting_start" };
  }

  const text = buildAdditionalRequestText(route.memberId, effective);
  const res = await deps.post(route, text);
  if (!res.ok) {
    await deps.savePending(sessionId, effective);
    return { posted: false, reason: "post_failed", error: res.error };
  }

  await deps.markPosted(sessionId, effective);
  return { posted: true };
}

export { relayAdditionalRequest, type RelayDeps, type RelayResult };
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --import tsx --test src/lib/relay-additional-request.test.ts`
Expected: PASS (7 tests).

- [ ] **Step 5: Commit**

```bash
git add src/lib/relay-additional-request.ts src/lib/relay-additional-request.test.ts
git commit -m "feat(relay): shared relayAdditionalRequest orchestrator (pend until start, post, dedup)"
```

---

## Task 7: Production deps factory + env wiring

**Files:**
- Modify: `src/lib/relay-additional-request.ts`
- Modify: `.env`
- Test: `src/lib/relay-additional-request.test.ts`

- [ ] **Step 1: Write the failing test (append)**

```ts
import { buildRelayDeps } from "./relay-additional-request.ts";

test("buildRelayDeps: returns a deps object with all required functions", () => {
  const deps = buildRelayDeps(
    { websiteId: "w", identifier: "i", key: "k" },
    "xoxb-token"
  );
  for (const fn of ["fetchMessages", "fetchState", "savePending", "markPosted", "post", "warnNoThread"]) {
    assert.equal(typeof (deps as unknown as Record<string, unknown>)[fn], "function");
  }
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import tsx --test src/lib/relay-additional-request.test.ts`
Expected: FAIL — `buildRelayDeps` not defined.

- [ ] **Step 3: Write minimal implementation (append to `relay-additional-request.ts`, before `export`)**

```ts
import {
  fetchConversationMessages,
  fetchConversationMeta,
  patchConversationData,
  postCrispPrivateNote,
  type CrispCreds,
} from "@/lib/crisp.js";
import { postToThread } from "@/lib/slack.js";

const PENDING_KEY = "additional_request_pending";
const POSTED_KEY = "additional_request_posted";

// Wire the orchestrator to the real Crisp + Slack clients. MCP tools call
// relayAdditionalRequest(sessionId, summary, buildRelayDeps(creds, token)).
function buildRelayDeps(creds: CrispCreds, token: string): RelayDeps {
  return {
    fetchMessages: async (sessionId) =>
      (await fetchConversationMessages(sessionId, creds)).messages,

    fetchState: async (sessionId) => {
      const { meta } = await fetchConversationMeta(sessionId, creds);
      const data = meta?.data?.data ?? {};
      const pending = typeof data[PENDING_KEY] === "string" ? (data[PENDING_KEY] as string) : null;
      const posted = typeof data[POSTED_KEY] === "string" ? (data[POSTED_KEY] as string) : null;
      return { pending, posted };
    },

    savePending: async (sessionId, summary) => {
      await patchConversationData(sessionId, creds, { [PENDING_KEY]: summary });
    },

    markPosted: async (sessionId, summary) => {
      await patchConversationData(sessionId, creds, {
        [POSTED_KEY]: summary,
        [PENDING_KEY]: "",
      });
    },

    post: async (route, text) =>
      postToThread({ channel: route.channel, threadTs: route.threadTs, text }, token),

    warnNoThread: async (sessionId) => {
      await postCrispPrivateNote(
        sessionId,
        "Hugo: customer has a new request but no Slack thread link note was found yet — cannot relay to TS.",
        creds
      );
    },
  };
}
```

Update exports to include `buildRelayDeps`:
`export { relayAdditionalRequest, buildRelayDeps, type RelayDeps, type RelayResult };`

- [ ] **Step 4: Add the env var**

Append to `.env` (and create the same line in any `.env.example` if present):

```
# Slack bot token (xoxb-...) for posting additional-request comments into the
# conversation's Slack thread. Bot needs scope chat:write and must be invited
# into the target channel.
SLACK_BOT_TOKEN=
```

- [ ] **Step 5: Run tests to verify they pass**

Run: `node --import tsx --test src/lib/relay-additional-request.test.ts`
Expected: PASS (8 tests).

- [ ] **Step 6: Commit**

```bash
git add src/lib/relay-additional-request.ts .env
git commit -m "feat(relay): production deps factory (Crisp meta + Slack) + SLACK_BOT_TOKEN env"
```

---

## Task 8: Full suite + lint green

**Files:** none (verification only)

- [ ] **Step 1: Run the whole test suite**

Run: `npm test`
Expected: PASS — all existing tests plus the new `slack-route` / `slack` / `relay-additional-request` tests.

- [ ] **Step 2: Lint**

Run: `npm run lint`
Expected: no errors in the new files.

- [ ] **Step 3: Type-check via build**

Run: `npm run build`
Expected: compiles with no type errors.

- [ ] **Step 4: Commit any lint/type fixes (only if needed)**

```bash
git add -A
git commit -m "chore(slack): lint/type fixes for additional-request relay core"
```

---

## Phase 2 (follow-up plan — needs user confirmation first)

Write a second plan once these are answered:

1. **`@BBBot` mention** — fixed leading mention (need its member/group ID) or just the bot author? Update `buildAdditionalRequestText`.
2. **`classifyWaitingMessage`** classifier in `src/lib/anthropic.ts` → `in_flow_signal | hugo_can_answer | new_request` (mirror `classifyTsNote`), with the "when unsure, do not self-answer" rule.
3. **Hugo invocation** — one thin MCP tool Hugo calls (e.g. `submit_additional_request`) vs re-invoking the existing escalate_* tools. The handler calls `relayAdditionalRequest(sessionId, summary, buildRelayDeps(creds, token))`.
4. **"Issue resolved" detection** — how to gate so the relay is used only while waiting on TS and not after resolution.
5. **Pending-flush trigger** — whether to flush on the next customer message, on a `start` note webhook event, or both (the orchestrator already supports being called with `summaryEn = null` to flush).
6. **Conversation flow** — Hugo asks for detail → asks "any other request?" → aggregates → then calls the tool (so one Slack post per request set).
