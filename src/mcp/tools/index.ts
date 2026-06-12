/**************************************************************************
 * IMPORTS
 ***************************************************************************/

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import { registerEscalateAnimationIssueTool } from "@/mcp/tools/escalate_animation_issue/main.js";
import { registerEscalatePageBrokenIssueTool } from "@/mcp/tools/escalate_page_broken_issue/main.js";
import { registerEscalateSectionIssueTool } from "@/mcp/tools/escalate_section_issue/main.js";
import { registerEscalateHorizontalScrollIssueTool } from "@/mcp/tools/escalate_horizontal_scroll_issue/main.js";
import { registerEscalateThemeOverrideIssueTool } from "@/mcp/tools/escalate_theme_override_issue/main.js";
import { registerEscalateSpeedPageIssueTool } from "@/mcp/tools/escalate_speed_page_issue/main.js";
import { registerSubmitAdditionalRequestTool } from "@/mcp/tools/submit_additional_request/main.js";
import { registerHandleIssueFollowupTool } from "@/mcp/tools/handle_issue_followup/main.js";

/**************************************************************************
 * MAIN
 ***************************************************************************/

// Helper function to register our tools
function registerTools(server: McpServer): void {
  registerEscalateAnimationIssueTool(server);
  registerEscalatePageBrokenIssueTool(server);
  registerEscalateSectionIssueTool(server);
  registerEscalateHorizontalScrollIssueTool(server);
  registerEscalateThemeOverrideIssueTool(server);
  registerEscalateSpeedPageIssueTool(server);
  registerSubmitAdditionalRequestTool(server);
  registerHandleIssueFollowupTool(server);
}

/**************************************************************************
 * EXPORTS
 ***************************************************************************/

export { registerTools };
