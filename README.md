# CMS-V1-G1 — PageFly Escalation MCP Server

**MCP (Model Context Protocol) server that lets Hugo AI escalate common PageFly issues to the technical team via Crisp.**

Each tool gathers the required context (store access, editor link, issue details) and posts an escalation note into the Crisp conversation for the technical team to pick up.

It exposes a MCP endpoint with six escalation tools:

- `escalate_animation_issue` → animations not playing or behaving incorrectly
- `escalate_page_broken_issue` → page rendering broken or not loading
- `escalate_section_issue` → a section is broken or misbehaving
- `escalate_horizontal_scroll_issue` → unwanted horizontal scrolling on the page
- `escalate_theme_override_issue` → the Shopify theme overrides PageFly styles
- `escalate_speed_page_issue` → page loads slowly or has poor performance

_This server is built using the [@modelcontextprotocol Typescript SDK](https://github.com/modelcontextprotocol/typescript-sdk). Visit their repo for more details and documentation on MCP._

## I. Installing & Running

_To get started with this MCP server, you can either run it locally or use the hosted version._

### Using the hosted version

This MCP server comes already hosted at and ready to be connected to your Crisp workspace if you wish to test it out quickly.
You can access it at: https://cms-v1-g1.fly.dev/mcp

### Running locally

#### Pre-requisites:

- Node.js `24.x` installed
- a keyboard (optional, but recommended)

#### Step 1 — Cloning the repo

Open a terminal in your desired folder and run:

```sh
git clone https://github.com/crisp-im/cms-v1-g1.git
cd cms-v1-g1
```

#### Step 2 — Running the server

_You can either build and start the server, or run it directly in dev mode._

To build and run the server, use:

```sh
npm ci
npm run build
npm run start
```

Or to run it in dev mode with tsx (watch mode), use:

```sh
npm ci
npm run dev
```

#### Step 3 — Exposing the server (if running locally)

_If you wish to run the server locally, you will need to expose it through a tunnel
so that Crisp can reach it.
This package is pre-configured to use Cloudflared, though you can use any tunneling solution you prefer._

If Cloudflared is not yet installed on your machine, [follow this link](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/downloads/) to find the installation instructions for your OS:

Once installed, open a new terminal and run:

```sh
npm run tunnel
```

You can visit your tunnel's url to confirm it's working. You should see a greeting message.

#### Available scripts

- `npm run dev` → dev server (watch)
- `npm run build` → compile TypeScript
- `npm run start` → run compiled server
- `npm run tunnel` → expose localhost via Cloudflare Tunnel
- `npm run inspect` → runs the @modelcontextprotocol Inspector

## II. Connecting to Crisp

_This section is a quickstart guide to connect this MCP server to your Crisp workspace.
We recommend also checking out [our official documentation](https://docs.crisp.chat/) for more detailed instructions._

#### Pre-requisites:

- a Crisp account
- a Crisp workspace on Essentials or Plus plan

#### Step 1 — Navigate to [app.crisp.chat](https://app.crisp.chat/)

#### Step 2 — In the **AI Agent** menu, head over to **AI Agent → Automate → Integrations & MCP** → External MCP servers** and click on the **Add MCP server\*\* zone.

![Add MCP server](assets/add-mcp-server.png)

#### Step 3 — Enter your MCP server's URL (either your hosted/tunneled URL our [hosted version](https://cms-v1-g1.fly.dev/mcp)) and hit **Add MCP Server**.

![Add MCP Now](assets/add-mcp-now.png)

#### Step 4 — Configure the MCP server:

1. Name it
2. Hit **Refresh tools from server** if your tools were not fetched automatically
3. Enable the MCP server
4. Hit the **Save changes** button

![MCP Configuration](assets/mcp-configuration.png)

#### Step 5 — Your MCP server should now be registered and ready to use!

![Activated MCP](assets/activated-mcp.png)

## III. Testing the MCP server

_Still in the **Automations** menu, you can go to **Playground** to test your MCP server and different AI models. Describe a PageFly issue and let the AI pick the right escalation tool!_

### Playground examples

#### One-shot questions (each should trigger one escalation tool):

> My PageFly animations stopped playing on the live page. → `escalate_animation_issue`

> My published page is completely broken / won't load. → `escalate_page_broken_issue`

> One of my sections looks broken on the live store. → `escalate_section_issue`

> There's a horizontal scrollbar appearing on my page. → `escalate_horizontal_scroll_issue`

> My theme is overriding the styles I set in PageFly. → `escalate_theme_override_issue`

> My PageFly page loads very slowly. → `escalate_speed_page_issue`

#### Let the AI gather context before escalating:

Each tool needs context (store access confirmation, the PageFly editor link, and a clear
description of the issue). When details are missing, the AI will ask follow-up questions
before posting the escalation note into the Crisp conversation.

## MCP good practices

### MCP Design

- **Server description:** Describe the general purpose of the MCP server
- **Tool naming:** use clear and explicit names (e.g. `escalate_animation_issue`, not `animFix`)
- **Tool descriptions:** Concisely describe what the tool does, when to call it,
  and optionally provide use-case examples
- **Schemas:** Provide precise schemas for tool inputs to ensure correct usage

### User Verification

In your MCP server configuration, you can also optionally require users to authenticate themselves
before the AI can call a MCP tool. This reinforces security over sensitive operations.

If the user is not alredy authenticated, Crisp will send them an OTP code via email or SMS
before allowing the AI to call your MCP tool.

To do that, simply navigate to your MCP server and hit **Manage**.
On each tool, you can toggle the **Require user identification verification** option.

### Server Authentication

In production, you may want to restrict the access to your MCP server and prevent unauthorized usage.
Two authentication methods are available:

- **Bearer Token:** a static token sent in the `Authorization` header of each request
- **Basic Auth:** a username and password sent in the `Authorization` header of each request
