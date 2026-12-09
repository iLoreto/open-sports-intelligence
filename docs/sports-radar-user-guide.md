# Sports Radar for ChatGPT
### Your sports research companion — no coding required

Sports Radar by iLoreto Development connects ChatGPT to our sports data API. Ask about a game in plain English and ChatGPT can request structured scores, statistics and other available data directly from our service, without you having to hunt through websites or copy screenshots.

## What do I need?

**Your ChatGPT account must allow custom plugins (also called custom MCP apps or connectors).** You must be able to connect and enable Sports Radar in ChatGPT. A paid subscription alone does not guarantee this capability; check your account and workspace permissions before subscribing. See OpenAI's [custom MCP connection guide](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt).

### Free development beta

Sports Radar is currently free for invited friends and testers. Available premium features will be included at no extra charge during the development beta as they are released. We welcome real-world usage and feedback to help improve reliability and coverage.

Any required ChatGPT subscription is paid separately to OpenAI, not iLoreto Development. A separate Sports Radar premium tier is planned for the future. The current general read-only endpoint is not technically invite-restricted; invitations describe our beta distribution policy, not an implemented access-control system.

## Install Sports Radar — browser setup required

You cannot add a custom MCP server from the native ChatGPT iPhone or Android app. Open [chatgpt.com](https://chatgpt.com) in a browser and sign in to your eligible account. On a phone, try the browser's Request Desktop Website option if controls are missing; if that does not work, use a computer browser.

1. Open **Plugins** in ChatGPT.
2. Click **+**, then **Add custom MCP server**.
3. Enter the settings below.
4. Read the risk notice. If you agree, acknowledge it and choose **Create as a plugin**.
5. Review the seven discovered tools and check that the plugin is available in your account.
6. Start a new chat, enable or select Sports Radar from your available plugins, and ask: "Use Sports Radar to show today's Champions League scores." Check the returned source and retrieval timestamp.

| Setting | Enter this value |
|---|---|
| Name | Sports Radar |
| Description (optional) | Live sports scores, statistics and sports intelligence by iLoreto Development. |
| Connection | Public HTTPS MCP server |
| MCP server URL | `https://open-sports-intelligence.iloreto97.workers.dev/mcp` |
| Authentication | No authentication |

These settings are for the general read-only Sports Radar beta, not the private DevOps MCP. No API key is required. Only connect to servers you trust.

### If the installation menu looks different

Some accounts still have the older interface: open Settings > Apps > Create (workspace administrators may need Workspace settings > Apps > Create). Enter the same settings, choose the tool scan option, then Create. The current Plugins interface does not require a separate Developer Mode toggle.

### If you cannot add the plugin

- Check that you are on ChatGPT web rather than the mobile app.
- Confirm that the account and selected workspace allow custom MCP connections. OpenAI's current documentation lists Business and Enterprise/Edu for custom MCP server connections; workspace role permissions may restrict creation. Other account eligibility must be checked individually. Buying a subscription by itself is not a guarantee of access.
- If the custom server option is absent, ask your workspace administrator or consult the official [installation and permissions guide](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt). Do not share credentials or attempt to bypass account restrictions.
- If tools cannot be discovered, recheck the URL including the /mcp ending. If a request fails, report the sport, date, error and retrieval time to the beta owner. Do not send sensitive account details.

After the browser setup, try Sports Radar on the same ChatGPT account in the mobile app. Mobile conversation use has been verified on the project owner's account, but availability and installation on every tester's account have not been verified. Use the browser if the plugin is unavailable on mobile.

Installation references (checked December 9, 2026): [OpenAI Help Center](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt) and [OpenAI connection guide](https://developers.openai.com/plugins/deploy/connect-chatgpt).

## Why connect Sports Radar?

| Without Sports Radar | With Sports Radar |
|---|---|
| ChatGPT may search sports websites or use other available sources. | ChatGPT can also call our dedicated sports API directly. |
| You may have to find statistics or paste screenshots yourself. | Available match statistics arrive as structured data. |
| Information may come from different pages and update times. | Our API includes provider provenance and retrieval timestamps. |
| Comparing multiple games can require several manual lookups. | Ask ChatGPT to retrieve and compare supported games in one conversation. |
| General sports explanations and analysis are possible. | The assistant can analyze the specific data returned by our connector and show what is missing. |

Ordinary ChatGPT can also access live sports information through other tools. Our advantage is direct access to a dedicated, controlled data integration — not exclusive access to every sports fact.

## Try these questions

After connecting Sports Radar, start a conversation and ask:

- Use Sports Radar to show me today's Champions League scores.
- What just happened in the Liverpool match? Show the latest game clock, scorer and assist.
- Compare possession, total shots and shots on target for both teams.
- Show today's NBA schedule and convert start times to my time zone.
- Show the NHL standings and compare these two teams' available records.
- Check the available injury reports for these teams. Tell me what could not be verified.
- Create a table or chart from the latest match statistics, including the source and retrieval time.

## Sports coverage

The general connector advertises NBA, WNBA, NFL, NHL, MLB, ATP, WTA, Premier League, Champions League, Serie A, La Liga and UFC. Coverage differs by sport and endpoint. Live scores, schedules, selected game statistics, standings and team profiles are available where the provider returns usable data. Some injury reports, tennis match statistics and UFC fight details remain incomplete. A successful connection is not proof that every league or feature works.

In a verified December 9, 2026 test, the connector returned Liverpool's live score, Florian Wirtz's 60th-minute goal, Bradley Barcola's assist, possession and shot statistics directly through ChatGPT. This is an example of a successful historical test, not a current score.

## What's next?

We are developing shared web and chat analytics, verified historical comparisons, sport-specific statistics and independently validated probability models. These are not all available today. Our research separates sports statistics from market prices; a quote is not an independent prediction. Sports Radar is read-only and cannot place orders or guarantee outcomes.

Data is retrieved when requested, not continuously monitored in the background. Missing data is not zero, and an empty injury report is not proof that everyone is healthy.

**iLoreto Development — Software should make people's lives better, not worse.**

[Project homepage](https://github.com/iLoreto/open-sports-intelligence) · [Technical coverage and QA](espn-api/mcp.md)
