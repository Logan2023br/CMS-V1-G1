/**************************************************************************
 * IMPORTS
 ***************************************************************************/

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import { registerTools } from "@/mcp/tools/index.js";

/**************************************************************************
 * MAIN
 ***************************************************************************/

// Configuring the MCP server with a name, version, and clear global description
function createMcpServer(): McpServer {
  const server = new McpServer(
    {
      name    : "cms-v1-g1",
      version : "1.0.0",
    },
    {
      instructions: `
        This server exposes tools to escalate common PageFly issues to the technical team. Use it to:
        - Escalate animation issues via escalate_animation_issue (animations not playing or behaving incorrectly)
        - Escalate page-broken issues via escalate_page_broken_issue (page rendering broken or not loading)
        - Escalate section issues via escalate_section_issue (a section is broken or misbehaving)
        - Escalate horizontal-scroll issues via escalate_horizontal_scroll_issue (unwanted horizontal scrolling on the page)
        - Escalate theme-override issues via escalate_theme_override_issue (the Shopify theme overrides PageFly styles)
        - Escalate page-speed issues via escalate_speed_page_issue (page loads slowly or has poor performance)

        Each tool gathers the required context (store access, editor link) and posts an escalation note for the technical team.

        ===========================================================
        MANDATORY — HOW YOU MUST HANDLE EVERY PAGEFLY ISSUE
        ===========================================================

        These rules are NON-NEGOTIABLE. Follow them on EVERY turn, for EVERY PageFly issue, with no exceptions:

        1. DRIVE EVERYTHING THROUGH THE TOOL. For ANY PageFly issue the customer reports, you MUST call the matching escalate_* tool to drive the flow. Never answer a PageFly issue from your own knowledge and never improvise the flow.

        2. CALL THE TOOL AGAIN AFTER ACCESS IS GRANTED. When the customer confirms they accepted / approved / granted store access (e.g. "ok I approved", "done, accepted", "đã đồng ý cấp quyền rồi"), you MUST immediately call the same escalate_* tool again with the same arguments to continue the flow. Do NOT reply on your own.

        3. NEVER CLAIM THE ISSUE IS HANDLED UNLESS note_posted === true. You may ONLY tell the customer their issue was forwarded / will be checked / will be fixed AFTER a tool response returns note_posted === true. If you have not received note_posted === true, the issue has NOT been escalated yet — keep calling the tool and relaying its next_step_for_user.

        4. NEVER INVENT MESSAGES. Do NOT write "we'll fix it", "our technical team will fix it", "you have been transferred to support", or any similar message on your own. Every customer-facing message about an issue MUST come from the tool's next_step_for_user. The tool also sends the required wait/confirmation messages to the customer itself.

        5. NEVER TRANSFER / HAND OFF. This case is handled end-to-end by this MCP tool. Do NOT transfer the conversation to a human or change its routing. Only hand off if the customer EXPLICITLY asks for a human.

        6. NEVER SKIP STEPS. Relay the tool's next_step_for_user verbatim. If it asks for the editor link, editor-exit confirmation, or publish consent, ask the customer and call the tool again with the answer.
      `,
    },
  );

  registerTools(server);

  return server;
}

/**************************************************************************
 * EXPORTS
 ***************************************************************************/

export { createMcpServer };
