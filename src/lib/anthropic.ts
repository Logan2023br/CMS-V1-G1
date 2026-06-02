import Anthropic from "@anthropic-ai/sdk";

/**************************************************************************
 * TYPES
 ***************************************************************************/

interface CustomerMessage {
  text: string;
}

interface BuildPromptInputs {
  noteContentWithoutPrefix: string;
  customerMessages: CustomerMessage[];
}

interface BuildPromptOutput {
  system: string;
  userMessage: string;
}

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

/**************************************************************************
 * PROMPT BUILDER
 ***************************************************************************/

function buildPrompt(inputs: BuildPromptInputs): BuildPromptOutput {
  const lines: string[] = [];
  if (inputs.customerMessages.length === 0) {
    lines.push(
      "Customer's recent messages: (none — default to English if note language is ambiguous)"
    );
  } else {
    lines.push("Customer's recent messages (most recent last):");
    inputs.customerMessages.forEach((m, i) => {
      lines.push(`${i + 1}. ${JSON.stringify(m.text)}`);
    });
  }
  lines.push("");
  lines.push("TS note (translate intent + preserve URLs):");
  lines.push(JSON.stringify(inputs.noteContentWithoutPrefix));

  return {
    system: SYSTEM_PROMPT,
    userMessage: lines.join("\n"),
  };
}

/**************************************************************************
 * RESPONSE PARSER
 ***************************************************************************/

function parseClaudeResponse(rawText: string): { kind: "reply"; text: string } | { kind: "skip" } {
  const trimmed = rawText.trim();
  if (trimmed === "NO_REPLY" || trimmed === "") {
    return { kind: "skip" };
  }
  return { kind: "reply", text: trimmed };
}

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

async function classifyTsNote(
  args: ClassifyArgs
): Promise<{ ok: boolean; intent?: TsNoteIntent; error?: string }> {
  const result = await callClaude(buildClassifyPrompt(args));
  if (!result.ok || !result.text) {
    return { ok: false, error: result.error ?? "classifier returned no text" };
  }
  return { ok: true, intent: parseClassifyResponse(result.text) };
}

/**************************************************************************
 * ACCESS-GRANTED CLASSIFIER — has the customer confirmed they accepted the
 * Shopify collaborator-access request?
 ***************************************************************************/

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
  return {
    system: ACCESS_GRANTED_SYSTEM_PROMPT,
    userMessage: `Customer's latest message:\n${JSON.stringify(customerMessage)}`,
  };
}

function parseAccessGrantedResponse(rawText: string): boolean {
  return rawText.trim().toUpperCase().startsWith("ACCESS_GRANTED");
}

async function classifyAccessGranted(
  customerMessage: string
): Promise<{ ok: boolean; granted?: boolean; error?: string }> {
  const result = await callClaude(buildAccessGrantedPrompt(customerMessage));
  if (!result.ok || !result.text) {
    return { ok: false, error: result.error ?? "classifier returned no text" };
  }
  return { ok: true, granted: parseAccessGrantedResponse(result.text) };
}

/**************************************************************************
 * NOTE PREFIX UTIL
 ***************************************************************************/

const NOTE_TRIGGER_PREFIX = "hugo:";

// Crisp's Slack integration prefixes notes with the operator's Slack
// profile link in markdown form: "[Logan TS](https://...): Hugo: ...".
// Strip that wrapper if present so downstream prefix matching still works.
function stripSlackBridgePrefix(content: string): string {
  const m = content.match(/^\s*\[[^\]]+\]\([^)]+\):\s*([\s\S]+)$/);
  return m ? m[1] : content;
}

function stripHugoPrefix(content: string): string {
  const cleaned = stripSlackBridgePrefix(content).trim();
  if (cleaned.toLowerCase().startsWith(NOTE_TRIGGER_PREFIX)) {
    return cleaned.slice(NOTE_TRIGGER_PREFIX.length).trim();
  }
  return cleaned;
}

function hasHugoPrefix(content: string | undefined): boolean {
  if (!content) return false;
  return stripSlackBridgePrefix(content).trim().toLowerCase().startsWith(NOTE_TRIGGER_PREFIX);
}

/**************************************************************************
 * CLAUDE CLIENT
 ***************************************************************************/

interface CallClaudeResult {
  ok: boolean;
  text?: string;
  error?: string;
}

async function callClaude(
  prompt: BuildPromptOutput
): Promise<CallClaudeResult> {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    return { ok: false, error: "ANTHROPIC_API_KEY not configured." };
  }
  const model = process.env.ANTHROPIC_MODEL ?? "claude-haiku-4-5";

  const client = new Anthropic({ apiKey });
  try {
    const response = await client.messages.create({
      model,
      max_tokens: 600,
      temperature: 0.3,
      system: prompt.system,
      messages: [{ role: "user", content: prompt.userMessage }],
    });
    const textBlock = response.content.find((b) => b.type === "text");
    if (!textBlock || textBlock.type !== "text") {
      return { ok: false, error: "Claude response had no text block." };
    }
    return { ok: true, text: textBlock.text };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { ok: false, error: `Anthropic SDK error: ${message}` };
  }
}

/**************************************************************************
 * ACCESS INSTRUCTIONS TRANSLATOR
 ***************************************************************************/

async function translateAccessInstructions(
  englishInstructions: string,
  customerMessages: CustomerMessage[]
): Promise<{ ok: boolean; text?: string; error?: string }> {
  const customerLines = customerMessages.length === 0
    ? "(none — default to English)"
    : customerMessages.map((m, i) => `${i + 1}. ${JSON.stringify(m.text)}`).join("\n");

  const result = await callClaude({
    system:
      "You translate a customer-facing message to the customer's chat language. " +
      "Detect the language from the customer's recent messages provided. " +
      "Preserve URLs EXACTLY (do not shorten or change). " +
      "Preserve technical terms like 'Shopify Dashboard', 'collaborator access', " +
      "'notification', 'permissions'. Preserve line breaks. Keep the friendly tone. " +
      "Output ONLY the translated message — no preamble, no quotes.",
    userMessage:
      `Customer's recent messages (most recent last):\n${customerLines}\n\n` +
      `Message to translate (English source):\n${englishInstructions}`,
  });

  return result;
}

/**************************************************************************
 * CUSTOMER REPLY GENERATOR — multi-language, intent-driven
 ***************************************************************************/

type CustomerReplyIntent =
  | "missing_info"
  | "wait_message"
  | "access_pending"
  | "editor_exit"
  | "ask_homepage";

interface GenerateCustomerReplyArgs {
  intent: CustomerReplyIntent;
  customerLastMessage?: string;
  // English source text for variable substitution (Claude translates naturally).
  missingLabelsEn?: string;
}

const REPLY_BASE_SYSTEM =
  "You write polite, concise PageFly customer support replies. PageFly is a " +
  "Shopify page builder app.\n\n" +
  "Match the SAME LANGUAGE as the customer's most recent message. Match their " +
  "formality level. Output ONLY the reply text — no preamble, no quotes, no " +
  "explanation, no markdown. Keep it warm and brief (1-2 sentences). You may " +
  "include ONE friendly emoji like 😊 if it matches the customer's tone.";

const REPLY_INTENT_SYSTEM: Record<CustomerReplyIntent, string> = {
  missing_info:
    "CONTEXT: The customer reported an issue but has not yet shared the " +
    "information you need to investigate. Ask them politely to share the " +
    "missing items so the technical team can help. The missing items are " +
    "given to you in English — translate them naturally into the customer's " +
    "language as part of your reply.",
  wait_message:
    "CONTEXT: The customer just provided enough information for you to " +
    "investigate their issue. Thank them, and tell them you've forwarded " +
    "the issue to the technical team who will reply shortly.",
  access_pending:
    "CONTEXT: To investigate the customer's issue, the technical team needs " +
    "access to their Shopify store. The team is currently requesting that " +
    "access. Tell the customer to wait a moment while access is being requested.",
  editor_exit:
    "CONTEXT: Before the technical team can debug the customer's PageFly page, " +
    "the customer must first exit the PageFly editor — concurrent editing " +
    "creates a save conflict so the latest version cannot be preserved. Politely " +
    "ask the customer to exit the editor and confirm once done. State the reason " +
    "(save conflict) in one short sentence.",
  ask_homepage:
    "CONTEXT: Before the technical team can request collaborator access to the " +
    "customer's Shopify store, they need the customer's store homepage URL so " +
    "they know which store to send the access request to. Politely ask the " +
    "customer to share their store homepage link (e.g. https://yourstore.com).",
};

function buildReplyUserMessage(args: GenerateCustomerReplyArgs): string {
  const lines: string[] = [];
  const customerMsg = args.customerLastMessage?.trim();
  if (customerMsg && customerMsg.length > 0) {
    lines.push(`Customer's most recent message: ${JSON.stringify(customerMsg)}`);
  } else {
    lines.push(
      "Customer's most recent message: (none provided — default to English)"
    );
  }
  if (args.intent === "missing_info") {
    const labels = args.missingLabelsEn ?? "(unspecified)";
    lines.push(`Missing items (English source, translate naturally): ${labels}`);
  }
  return lines.join("\n");
}

async function generateCustomerReply(
  args: GenerateCustomerReplyArgs
): Promise<CallClaudeResult> {
  const system = `${REPLY_BASE_SYSTEM}\n\n${REPLY_INTENT_SYSTEM[args.intent]}`;
  const userMessage = buildReplyUserMessage(args);
  return callClaude({ system, userMessage });
}

/**************************************************************************
 * EXPORTS
 ***************************************************************************/

export {
  buildPrompt,
  parseClaudeResponse,
  stripHugoPrefix,
  hasHugoPrefix,
  stripSlackBridgePrefix,
  callClaude,
  translateAccessInstructions,
  generateCustomerReply,
  buildClassifyPrompt,
  parseClassifyResponse,
  classifyTsNote,
  buildAccessGrantedPrompt,
  parseAccessGrantedResponse,
  classifyAccessGranted,
  NOTE_TRIGGER_PREFIX,
  SYSTEM_PROMPT,
  type TsNoteIntent,
  type ConversationLine,
  type ClassifyArgs,
  type CustomerMessage,
  type BuildPromptInputs,
  type BuildPromptOutput,
  type CustomerReplyIntent,
  type GenerateCustomerReplyArgs,
};
