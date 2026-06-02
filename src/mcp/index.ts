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
