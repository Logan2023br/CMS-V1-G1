import {
  readCrispCreds,
  postCrispPrivateNote,
  postCrispText,
  fetchConversationMessages,
  fetchConversationMeta,
  patchConversationData,
} from "@/lib/crisp.js";
import { callClaude, generateCustomerReply } from "@/lib/anthropic.js";

/**************************************************************************
 * DEDUP HELPERS — one escalation note per (tool + editor page)
 ***************************************************************************/

function editorPageId(editorLink: string): string {
  const trimmed = editorLink.trim();
  try {
    const id = new URL(trimmed).searchParams.get("id");
    if (id && id.length > 0) return id;
  } catch {
    // not a URL — fall through to the raw link
  }
  return trimmed;
}

function makeDedupKey(toolName: string, editorLink: string): string {
  return `${toolName}|${editorPageId(editorLink)}`;
}

// Dedup state lives in the conversation custom data (meta.data.data), NOT in the
// visible note. escalated_refs is a newline-joined list of dedup keys.
function readConversationData(
  meta: { data?: { data?: unknown } } | undefined
): Record<string, unknown> {
  const d = meta?.data?.data;
  return d && typeof d === "object" ? (d as Record<string, unknown>) : {};
}

function readEscalatedRefs(data: Record<string, unknown>): string[] {
  const v = data.escalated_refs;
  if (typeof v !== "string") return [];
  return v.split("\n").map((s) => s.trim()).filter(Boolean);
}

/**************************************************************************
 * CUSTOMER-SENT URL VERIFICATION — a URL is trusted only when the customer
 * actually typed it in chat (deterministic; not a Hugo-set flag).
 ***************************************************************************/

function urlAppearsInMessages(
  url: string | undefined,
  customerTexts: string[]
): boolean {
  if (!url) return false;
  const needle = url.trim().toLowerCase().replace(/\/+$/, "");
  if (!needle) return false;
  return customerTexts.some(
    (t) => typeof t === "string" && t.toLowerCase().includes(needle)
  );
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

/**************************************************************************
 * CONSTANTS
 ***************************************************************************/

// Customer-facing "we forwarded it, please wait" fallback messages. In
// production Claude generates a reply in whatever language the customer is
// chatting in (see generateCustomerReply). These two strings are the last-
// resort fallback used when the Claude call fails or no API key is set —
// the VI/EN heuristic picks one based on diacritics in customer_last_message_text.
const WAIT_MESSAGE_VI =
  "Cảm ơn bạn đã cung cấp đầy đủ thông tin nhé 😊 Mình đã chuyển vấn đề này đến team technical để kiểm tra chi tiết. Bạn vui lòng chờ trong vài phút, team sẽ xem xét và phản hồi bạn sớm nhất có thể!";

const WAIT_MESSAGE_EN =
  "Thank you for sharing all the details 😊 I've forwarded this to our technical team for a closer look. Please give them a few minutes — they'll review and reply as soon as possible!";

const TICKET_URL_FALLBACK = "(unknown — tool was called without ticket_url)";

// Vietnamese has unique combining diacritics that no other Latin-based
// language uses. Presence of any of these characters strongly indicates
// the customer is writing Vietnamese. Absence defaults to English, which
// covers the vast majority of non-Vietnamese PageFly customers.
const VIETNAMESE_DIACRITIC_RE =
  /[ăâđêôơưàằầèềìòồờùừỳáắấéếíóốớúứýảẳẩẻểỉỏổởủửỷãẵẫẽễĩõỗỡũữỹạặậẹệịọộợụựỵ]/i;

function hasVietnameseDiacritics(text: string | undefined): boolean {
  if (!text) return false;
  return VIETNAMESE_DIACRITIC_RE.test(text);
}

// Heuristic VI/EN fallback when Claude generation fails. Used only as a
// safety net — production path is Claude (any language).
function fallbackWaitMessage(customerText: string | undefined): string {
  return hasVietnameseDiacritics(customerText) ? WAIT_MESSAGE_VI : WAIT_MESSAGE_EN;
}

function fallbackMissingInfoMessage(
  customerText: string | undefined,
  labelsText: string
): string {
  if (hasVietnameseDiacritics(customerText)) {
    return `Để team technical kiểm tra giúp bạn nhanh nhất, bạn vui lòng gửi giúp mình ${labelsText} nhé 😊 Khi có đủ thông tin, mình sẽ chuyển ngay cho team xử lý.`;
  }
  return `To help our technical team check this as fast as possible, please share ${labelsText} with me 😊 Once I have all the info, I'll forward it to the team right away.`;
}

async function pickWaitMessage(
  customerText: string | undefined
): Promise<string> {
  const result = await generateCustomerReply({
    intent: "wait_message",
    customerLastMessage: customerText,
  });
  if (result.ok && result.text && result.text.trim().length > 0) {
    return result.text.trim();
  }
  return fallbackWaitMessage(customerText);
}

async function pickMissingInfoMessage(
  customerText: string | undefined,
  labelsEnglish: string
): Promise<string> {
  const result = await generateCustomerReply({
    intent: "missing_info",
    customerLastMessage: customerText,
    missingLabelsEn: labelsEnglish,
  });
  if (result.ok && result.text && result.text.trim().length > 0) {
    return result.text.trim();
  }
  return fallbackMissingInfoMessage(customerText, labelsEnglish);
}

// Hugo sometimes ignores the "issue_description must be English" rule in the
// tool description and sends Vietnamese. Auto-translate so the note posted to
// the TS team is always English. Returns the original text on any failure so
// the escalation never blocks on translation.
async function translateIssueToEnglish(text: string): Promise<string> {
  if (!hasVietnameseDiacritics(text)) return text;
  const result = await callClaude({
    system:
      "You translate Vietnamese support-ticket issue descriptions to concise English. " +
      "Output ONLY the translated English text. No preamble, no quotes, no markdown. " +
      "Preserve technical terms exactly: 'cart drawer', 'ATC', 'bundle', 'editor', " +
      "'page', 'preview', 'app', 'PageFly', URLs, product names. Keep it one short line.",
    userMessage: text,
  });
  if (result.ok && result.text && result.text.trim().length > 0) {
    return result.text.trim();
  }
  // Translation failed — fall back to original to avoid blocking escalation.
  console.warn(
    `[escalation] translateIssueToEnglish failed (${result.error ?? "no text"}); keeping original text.`
  );
  return text;
}

const PLACEHOLDER_PATTERNS: RegExp[] = [
  /YOUR_STORE/i,
  /YOUR_SHOP/i,
  /YOUR_DOMAIN/i,
  /STORE_NAME/i,
  /SHOP_NAME/i,
  /PAGE_ID/i,
  /<[^<>]+>/, // angle-bracket placeholders like <store_name>
  /\{[^{}]+\}/, // curly-brace placeholders like {store_name}
  /dummyimage\.com/i,
  /placehold(er|it|\.co)/i,
  /\bexample\.(com|org|net)\b/i,
  /\bfake[-_/]/i,
  /\bsample[-_/]/i,
  /\btest[-_/]?(image|url|store|page)\b/i,
  /lorempixel/i,
  /loremipsum/i,
];

/**************************************************************************
 * FUNCTIONS
 ***************************************************************************/

function looksLikePlaceholder(url: string | undefined): boolean {
  if (!url) return false;
  return PLACEHOLDER_PATTERNS.some((re) => re.test(url));
}

function buildTicketUrl(websiteId: string, sessionId: string): string {
  return `https://app.crisp.chat/website/${websiteId}/inbox/${sessionId}`;
}

/**************************************************************************
 * REFERENCE MEDIA — URL or attached file
 ***************************************************************************/

// Many escalation tools collect "media" the customer provides as evidence or
// reference (screenshots, screen recordings, design mockups). The customer
// might either paste a URL (Loom, Imgur, a website) OR attach a file directly
// in the Crisp chat. Hugo sees the file as an attachment in the conversation
// but cannot extract a URL for it. To handle both cases uniformly, tools
// accept BOTH a `urls` array AND a `hasAttachedFiles` boolean — at least
// one must be true for the media field to count as provided.
interface ReferenceMediaInput {
  urls?: string[];
  hasAttachedFiles?: boolean;
}

function filterValidUrls(urls: string[] | undefined): string[] {
  if (!Array.isArray(urls)) return [];
  return urls.filter(
    (u) => typeof u === "string" && u.length > 0 && !looksLikePlaceholder(u)
  );
}

function hasAnyReferenceMedia(media: ReferenceMediaInput): boolean {
  const validUrls = filterValidUrls(media.urls);
  return validUrls.length > 0 || media.hasAttachedFiles === true;
}

// Builds the note fragment for a media field. Examples:
//   formatReferenceMedia({urls:["https://loom/a"]},"reference") →
//     "reference: https://loom/a"
//   formatReferenceMedia({hasAttachedFiles:true},"reference") →
//     "reference: customer attached files in ticket"
//   formatReferenceMedia({urls:["https://loom/a"],hasAttachedFiles:true},"reference") →
//     "reference: https://loom/a (customer also attached files in ticket)"
//   formatReferenceMedia({},"reference") → "" (caller should gate with hasAnyReferenceMedia first)
function formatReferenceMedia(
  media: ReferenceMediaInput,
  label: string
): string {
  const validUrls = filterValidUrls(media.urls);
  const hasFiles = media.hasAttachedFiles === true;
  if (validUrls.length === 0 && !hasFiles) return "";
  if (validUrls.length === 0 && hasFiles) {
    return `${label}: customer attached files in ticket`;
  }
  if (validUrls.length > 0 && !hasFiles) {
    return `${label}: ${validUrls.join(", ")}`;
  }
  return `${label}: ${validUrls.join(", ")} (customer also attached files in ticket)`;
}

/**************************************************************************
 * POST-WITH-SCORING GENERIC
 ***************************************************************************/

interface SessionMatchInfo {
  score: number;
  signalsMatched: string[];
  thresholdMet: boolean;
}

interface PostNoteResult {
  posted: boolean;
  error?: string;
  duplicate?: boolean;
  sessionUsed?: string;
  sessionSource?: "input";
  match?: SessionMatchInfo;
  noteContent: string;
}

interface TryPostArgs<TFields> {
  hintedSessionId?: string;
  dedupKey?: string;
  customerLastMessageText?: string;
  fields: TFields;
  providedTicketUrl?: string;
  formatNote: (fields: TFields, ticketUrl: string) => string;
}

async function tryPostNoteWithScoring<TFields>(
  args: TryPostArgs<TFields>
): Promise<PostNoteResult> {
  const { hintedSessionId, dedupKey, customerLastMessageText, fields, providedTicketUrl, formatNote } = args;

  const creds = readCrispCreds();
  if (!creds) {
    return {
      posted: false,
      error:
        "Crisp API credentials not configured (set CRISP_WEBSITE_ID, CRISP_IDENTIFIER, CRISP_KEY in .env).",
      noteContent: formatNote(fields, providedTicketUrl ?? TICKET_URL_FALLBACK),
    };
  }

  // 1) crisp_session_id (injected from the x-crisp-session-id header on every
  //    Crisp MCP call) → POST the note directly to that conversation.
  if (hintedSessionId) {
    const ticketUrl = providedTicketUrl ?? buildTicketUrl(creds.websiteId, hintedSessionId);
    let noteContent = formatNote(fields, ticketUrl);

    // Send the "we've forwarded it, please wait" message to the customer
    // DIRECTLY (server-side, automated) so delivery does not depend on the AI
    // agent relaying next_step_for_user.
    const sendWaitMessage = async () => {
      const waitMsg = await pickWaitMessage(customerLastMessageText);
      await postCrispText(hintedSessionId, waitMsg, creds);
    };

    // Dedup: one note per (tool + editor page). The dedup state is stored in the
    // conversation custom data (meta), NOT in the visible note. A failed read does
    // NOT block escalation (better one extra note than a dropped one).
    let currentData: Record<string, unknown> = {};
    let refs: string[] = [];
    if (dedupKey) {
      const meta = await fetchConversationMeta(hintedSessionId, creds);
      currentData = readConversationData(meta.meta);
      refs = readEscalatedRefs(currentData);
      if (refs.includes(dedupKey)) {
        await sendWaitMessage();
        return {
          posted: false,
          duplicate: true,
          sessionUsed: hintedSessionId,
          sessionSource: "input",
          noteContent,
        };
      }
    }

    const r = await postCrispPrivateNote(hintedSessionId, noteContent, creds);
    if (r.ok) {
      if (dedupKey) {
        // Persist the dedup ref in meta (merge with existing data to preserve
        // other keys like store_access). Best-effort; failure does not block.
        await patchConversationData(hintedSessionId, creds, {
          ...currentData,
          escalated_refs: [...refs, dedupKey].join("\n"),
        });
      }
      await sendWaitMessage();
      return {
        posted: true,
        sessionUsed: hintedSessionId,
        sessionSource: "input",
        noteContent,
      };
    }
    return {
      posted: false,
      error: `Posting to provided session ${hintedSessionId} failed: ${r.error}`,
      sessionUsed: hintedSessionId,
      sessionSource: "input",
      noteContent,
    };
  }

  // 2) No session_id on the request. Crisp injects `x-crisp-session-id` into
  //    crisp_session_id on every MCP call, so reaching here means it was absent
  //    — we cannot resolve the conversation, so do not post.
  return {
    posted: false,
    error:
      "Missing crisp_session_id — Crisp did not provide the conversation session on this MCP request, so the escalation note cannot be posted.",
    noteContent: formatNote(fields, providedTicketUrl ?? TICKET_URL_FALLBACK),
  };
}

/**************************************************************************
 * EXPORTS
 ***************************************************************************/

export {
  WAIT_MESSAGE_VI,
  WAIT_MESSAGE_EN,
  TICKET_URL_FALLBACK,
  PLACEHOLDER_PATTERNS,
  looksLikePlaceholder,
  filterValidUrls,
  buildTicketUrl,
  hasVietnameseDiacritics,
  pickWaitMessage,
  pickMissingInfoMessage,
  translateIssueToEnglish,
  tryPostNoteWithScoring,
  editorPageId,
  makeDedupKey,
  urlAppearsInMessages,
  fetchCustomerTexts,
  formatReferenceMedia,
  hasAnyReferenceMedia,
  type SessionMatchInfo,
  type PostNoteResult,
  type ReferenceMediaInput,
};
