# Sports Radar for ChatGPT
### Your sports research companion — no coding required

Sports Radar by iLoreto Development connects ChatGPT to our sports data API. Ask about a game in plain English and ChatGPT can request structured scores, statistics and other available data directly from our service, without you having to hunt through websites or copy screenshots.

## What do I need?

An eligible ChatGPT subscription or workspace with access to the Sports Radar plugin, and the plugin connected and enabled. A ChatGPT subscription is paid to OpenAI, not iLoreto Development. No separate Sports Radar subscription is currently required by the general read-only connector.

Availability depends on your plan, permissions and how the plugin is distributed. Do not purchase a plan solely for Sports Radar until you confirm that you can access it. OpenAI's [custom MCP connection guide](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt) explains the current requirements. Public plugin availability and support on every paid plan have not yet been established.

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
