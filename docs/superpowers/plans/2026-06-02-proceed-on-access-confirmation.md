# Proceed When Customer Confirms Access — Implementation Plan

> Executed inline. Checkboxes (`- [ ]`).

**Goal:** When the `@Logan` access note was already posted and the customer confirms they accepted access, persist `store_access` and proceed; stop re-posting `@Logan`.

## Task 1 — access-granted classifier (`anthropic.ts`) TDD
- [ ] Add `buildAccessGrantedPrompt`, `parseAccessGrantedResponse` (pure) + `classifyAccessGranted` (network); export.
- [ ] Tests: `parseAccessGrantedResponse("ACCESS_GRANTED")→true`, `"NOT_YET"/""/other→false`; `buildAccessGrantedPrompt` embeds message + system has both tokens.
- [ ] `node --import tsx --test src/lib/anthropic.test.ts` green; commit.

## Task 2 — `setStoreAccessMeta` (`crisp.ts`)
- [ ] Add `setStoreAccessMeta(sessionId, creds, value)` → `PATCH .../conversation/{id}/meta` body `{ data: { store_access: value } }`; export.
- [ ] `npm run build` OK; commit.

## Task 3 — restructure `requireStoreAccess` (`store-access.ts`)
- [ ] Add `ACCESS_REQUEST_MARKER = "[access-requested]"`; export.
- [ ] `requestAccessViaLogan`: append `\n${ACCESS_REQUEST_MARKER}` to the posted note content.
- [ ] Import `fetchConversationMessages` + `setStoreAccessMeta` from crisp, `classifyAccessGranted` from anthropic.
- [ ] Rewrite the store_access-empty branch:
      - fetch messages; `alreadyRequested = some note content includes ACCESS_REQUEST_MARKER`.
      - if alreadyRequested: classify last `from:user` text; granted → `setStoreAccessMeta` + `{ ready:true }`; else → access-pending wait output (no `@Logan` re-post).
      - else: existing homepage gate → `requestAccessViaLogan`.
- [ ] `npm run build && npm test` green; commit.

## Task 4 — verify + restart
- [ ] build + full test green; restart server; health 200.

## Manual
1. Customer gives homepage → `@Logan` posts once (marker), wait message.
2. Customer sends unrelated/again → NO new `@Logan`; wait message.
3. Customer "I accept / approved / done" → `store_access` set → bot proceeds to next step (asks editor-exit / notes the issue).
