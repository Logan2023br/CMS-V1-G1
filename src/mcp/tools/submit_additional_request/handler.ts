/**************************************************************************
 * IMPORTS
 ***************************************************************************/

import { readCrispCreds } from "@/lib/crisp.js";
import { readSlackToken } from "@/lib/slack.js";
import { generateCustomerReply } from "@/lib/anthropic.js";
import {
  relayAdditionalRequest,
  buildRelayDeps,
} from "@/lib/relay-additional-request.js";

import type {
  SubmitAdditionalRequestInput,
  SubmitAdditionalRequestOutput,
} from "@/mcp/tools/submit_additional_request/shapes.js";

/**************************************************************************
 * RELAY RUNNER (injectable for tests)
 *
 * Wraps the shared relayAdditionalRequest with real Crisp + Slack wiring.
 * Returns a flat { posted, status, error } so the handler stays simple.
 ***************************************************************************/

interface RelayOutcome {
  posted: boolean;
  status:
    | "posted"
    | "awaiting_start"
    | "already_posted"
    | "no_slack_thread"
    | "post_failed"
    | "nothing_pending"
    | "not_configured";
  error?: string;
}

type RelayRunner = (
  sessionId: string,
  summary: string
) => Promise<RelayOutcome>;

async function defaultRelayRunner(
  sessionId: string,
  summary: string
): Promise<RelayOutcome> {
  const creds = readCrispCreds();
  if (!creds) {
    return { posted: false, status: "not_configured", error: "Crisp credentials missing." };
  }
  const token = readSlackToken();
  if (!token) {
    return { posted: false, status: "not_configured", error: "SLACK_BOT_TOKEN missing." };
  }
  const result = await relayAdditionalRequest(
    sessionId,
    summary,
    buildRelayDeps(creds, token)
  );
  if (result.posted) return { posted: true, status: "posted" };
  return { posted: false, status: result.reason, error: result.error };
}

/**************************************************************************
 * CUSTOMER REPLY (injectable for tests)
 ***************************************************************************/

type ReplyFn = (customerLastMessage: string | undefined) => Promise<string>;

// Neutral fallback (English) if the language-aware generation fails.
const FALLBACK_REPLY_EN =
  "Got it 👍 We're on it and will reply right here with an update soon.";

async function defaultReply(
  customerLastMessage: string | undefined
): Promise<string> {
  const result = await generateCustomerReply({
    intent: "wait_message",
    customerLastMessage,
  });
  if (result.ok && result.text && result.text.trim().length > 0) {
    return result.text.trim();
  }
  return FALLBACK_REPLY_EN;
}

/**************************************************************************
 * MAIN HANDLER
 ***************************************************************************/

async function submitAdditionalRequestHandler(
  input: SubmitAdditionalRequestInput,
  relayRunner: RelayRunner = defaultRelayRunner,
  replyFn: ReplyFn = defaultReply
): Promise<SubmitAdditionalRequestOutput> {
  const sessionId = input.crisp_session_id ?? "";

  const outcome = await relayRunner(sessionId, input.request_summary);

  // The customer-facing reply is positive in every case — we never expose an
  // internal relay failure to the customer; failures are surfaced to logs and
  // to Hugo via `status`/`error` instead.
  const nextStep = await replyFn(input.customer_last_message_text);

  if (!outcome.posted) {
    console.error(
      `[submit_additional_request] not posted: status=${outcome.status} error=${outcome.error ?? ""}`
    );
  }

  return {
    relayed: outcome.posted,
    status: outcome.status,
    next_step_for_user: nextStep,
    error: outcome.error,
  };
}

/**************************************************************************
 * EXPORTS
 ***************************************************************************/

export { submitAdditionalRequestHandler };
