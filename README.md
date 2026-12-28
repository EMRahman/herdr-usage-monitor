# Herdr Usage Monitor

**Track AI subscription allowances, burndown pace, and historical model & token usage in the [Herdr desktop app](https://herdr.dev).**

Claude Code · Codex · Antigravity · Cursor · GitHub Copilot · Grok · OpenCode · Pi (OpenRouter, NVIDIA NIM)

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Herdr mod](https://img.shields.io/badge/Herdr-mod-2fbf71)](https://herdr.dev/gallery/?type=mods)
[![Runs on Bun](https://img.shields.io/badge/runs%20on-Bun-f9f1e1)](https://bun.sh)

![Usage Monitor shows Antigravity allowances for Gemini and for Claude and GPT, alongside Claude's burndown charts and historical token usage by model](herdr-app/preview.png)

**Always on screen.** What's left of each subscription's 5-hour session sits at the bottom left of the Herdr app's sidebar, above Settings. Each coding agent gets a row with its logo, a bar showing what's left with a white tick for even pace, and the % left. Antigravity gets a row for each model group. On days you use OpenRouter's free models (from [Pi](https://pi.dev), say), OpenRouter gets a row too, for that day's free requests, and the heading reads **5h session · today**. The bar is green for untapped, yellow for on pace, and red for tight. A figure turns yellow at 30% or less and red at 10% or less. A blue ↻ after a figure means you hold a limit reset for that agent. Hover over an agent to see its limits and resets, and whether a reset is worth using soon (see [Spot unused allowance](#spot-unused-allowance)). When the sidebar is folded, a blue dot on the gauge stands in for the ↻.

<img src="docs/herdr-app-sidebar.png" width="534" alt="Four 5-hour session rows in the Herdr sidebar. Claude has 62% left and one reset, Codex has 82% and three resets, and Antigravity has 64% for Gemini and 8% for Claude and GPT.">

**One shortcut for the full breakdown.** Press <kbd>Cmd</kbd>+<kbd>U</kbd>, or click the readout, to see every limit, when it resets, and where allowance is going unused:

![The breakdown in the Herdr app, with an Untapped allowance panel and traffic-light bars for Claude, Codex and Antigravity](docs/herdr-app-allowances.png)

Press <kbd>B</kbd> for **Burndown** (or <kbd>H</kbd> for **History**, and <kbd>Space</kbd> to cycle views), which charts how each limit has drained through its current window against an even pace (see [Burndown charts](#burndown-charts)):

![Burndown charts for Claude, Codex and Antigravity. A dot marks the last allowance reading on each chart. Faint background shading shows elapsed time. Shading between each allowance line and the dotted even-pace line is green where allowance is ahead of pace and would go unused, yellow where it is a little behind, and red where it is 20 or more points behind.](docs/herdr-app-burndown.png)

Press <kbd>H</kbd> to switch to **History**, which graphs local model usage and token counts with both a stacked bar chart and a line graph across `D/W/M/Y` horizons (see [Usage history](#usage-history)):

![Usage history in Herdr with daily bars split into input, output, and prompt cache. The line graph shows each running count and a dashed combined total.](docs/herdr-app-historical.png)

## Quick start

You need the [Herdr app](https://herdr.dev) (opened at least once), [Bun](https://bun.sh), and at least one supported AI CLI you're signed in to.

```sh
git clone https://github.com/EMRahman/herdr-usage-monitor.git
cd herdr-usage-monitor
bun herdr-app/install.ts --bind-key
```

That's it. The readout appears at the bottom left of the sidebar, above Settings.

- **If you don't see it**, switch layouts with <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>L</kbd>. The installer prints the layout's name: the personal layout you had open, or its own `herdr-with-usage`.
- **Open Usage Monitor** with <kbd>Cmd</kbd>+<kbd>U</kbd> (<kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>U</kbd> on Linux and Windows), or click the readout. In it, <kbd>R</kbd> refreshes, <kbd>A</kbd> shows Allowances (<kbd>U</kbd> also works), <kbd>B</kbd> shows Burndown, <kbd>H</kbd> shows History, and <kbd>Space</kbd> cycles between views.
- **Follow your active agent** with <kbd>Cmd</kbd>+<kbd>Shift</kbd>+<kbd>U</kbd> (macOS, added by `--bind-key`), the **Usage** button beside Files and Changes in the tab bar (on other platforms, the panel button beside the readout), or a right-click on the gauge when the sidebar is folded. The right-hand panel shows the focused agent's 5-hour and weekly account burndowns, with that provider's current allowances, reset times, and credits below. It keeps the last provider in view when you focus a shell. The refresh icon in the panel's header asks every provider now (it turns yellow when the readings are 5 minutes old), and the pin icon holds that provider; click it again to resume following. **Details** opens the full Burndown. The button and shortcut work in layouts with Herdr's Files and Changes panel area. Like Files and Changes, the panel is remembered per space. With the sidebar hidden, the shortcut can close the panel but not open it.
- **Show or hide the bottom-left readout** with the **Show readout** or **Hide readout** button in the full Usage Monitor. You can open **Usage Monitor** from Herdr's command palette whenever the readout is hidden.
- **Without a shortcut:** leave out `--bind-key` and open Usage Monitor from the readout or the command palette. The flag edits Herdr's `keys.json`, and Herdr stops adding new default shortcuts to an edited keys file.

To update, `git pull` and run the installer again.

### `/um` for agents (and Herdr on your phone)

The installer also adds a `/usage-monitor` skill and its `/um` shortcut for Claude Code (and `$usage-monitor` / `$um` for Codex, and `/um` for Antigravity, when they're set up). Type `/um` in an agent and it prints every allowance as plain text, 40 columns wide, with a traffic light, reset time, held resets and suggestion per limit, then an ASCII burndown graph for each 5-hour and weekly limit. That's the readout and breakdown wherever an agent's output shows, such as a mobile Herdr session with no sidebar.

```text
Claude · 5h session: 52% left · on pace
100|###.
   |######.......
 50|##########    ........
   |##########             ........
  0|##########                      ....
   +----------^-------------------------
   8:20 AM                       1:20 PM
```

`/um codex` shows one provider (`/um pi` shows OpenRouter's free requests, `/um nim` NVIDIA NIM), `/um status` or `/um brief` shows the limits, pace and resets without the graphs, `/um refresh` asks every provider now, and `/um wide` widens it to 80 columns. Agents can also run it on their own when you ask how much allowance is left. Pass `--no-skill` to the installer to leave the skills out.

The terminal plugin has been retired. If you installed it, remove its status command and shortcut from your terminal Herdr config and stop any linked plugin or standalone poller.

## Spot unused allowance

Every limit resets on a clock. If you used it evenly, the share left would match the share of time left. The Herdr app's breakdown compares the two and lights each limit:

| Light | Meaning |
|---|---|
| 🟢 **Untapped** | At least 20 points more allowance left than time left: at this pace, some of it resets unused. A window with nothing used yet (100% left) is untapped from its start. Also Claude usage credits expiring within 3 days. |
| 🟡 **On pace** | Within 20 points either way. |
| 🔴 **Tight** | 10% or less left, or 20 points behind: it runs out before the reset. |

Everything green is listed in the **Untapped allowance** panel at the top, soonest reset first. A white tick on each bar marks where an even pace would be.

Each limit also says where it's heading. If you keep using it at your average rate so far, it either runs out before the reset ("Runs out ~4:30 PM at this pace") or some of it goes unused ("≈60% unused at this pace"). A recent burst warns sooner. When the last 20 minutes or more of readings would empty a limit within 8 hours and before it resets, the caption gives that rate and time instead: "Runs out ~3:40 PM at the recent 18%/h". Hover an agent in the readout to see run-out times there too.

Below that, **Resets you hold** lists every Claude limit reset (use it with `/limit-reset`) and Codex reset credit, however far off its expiry. A reset refills whole limits, so an unused one is a lot of allowance on the table. Resets worth using soon are listed first, with the reason in blue. A reset is worth using soon when:

- one of that provider's limits is tight,
- it expires within 3 days, or
- it expires before the weekly limit resets, so this week is the last one it can be used in.

## Burndown charts

Switch the view to **Burndown** (press <kbd>B</kbd>, <kbd>A</kbd> for Allowances, <kbd>H</kbd> for History, or <kbd>Space</kbd> to cycle) to see how each 5-hour and weekly limit has drained through its current window, from 100% at the start to the reset. Claude’s 7d Opus and 7d Sonnet limits have their own charts, and Antigravity shows one chart per 5-hour or weekly limit in each model group. A dotted line shows an even pace to 0% at the reset. A small dot marks the last reading at its recorded percentage. A faint background tint extends from the start of the window to the current time. The area between the allowance line and the dotted line is shaded to show how far ahead or behind an even pace each reading was: green when ahead (allowance that would go unused at that pace), yellow when a little behind, and red when 20 or more points behind. Hover a chart for the allowance reading. On Claude, Codex and Antigravity charts, the tooltip also lists models and reasoning efforts logged in that part of the timeline.

The charts come from readings kept on your machine, recorded each time allowances are read (every few minutes while Herdr is open), so they fill in from when you install this version. Time when Herdr was closed or the machine was asleep shows as a gap.

Click an interval on a Claude Code, Codex, or Antigravity burndown chart in Usage Monitor to see prompts with recorded activity in that interval. The allowance line shows provider readings, and the prompt list shows activity from local sessions.

Upgrading from the JSONL version starts a fresh chart history in `history.sqlite`. Your previous readings remain available in `history.jsonl` in the same directory.

## Usage history

Switch to **History** (press <kbd>H</kbd>, or cycle with <kbd>Space</kbd>) to inspect local model usage and token consumption across **Day (`D`, hourly)**, **Week (`W`, daily)**, **Month (`M`, daily)**, and **Year (`Y`, 52 weekly buckets)** calendar horizons. Use <kbd>[</kbd> and <kbd>]</kbd> to step backward and forward through past periods (<kbd>T</kbd> returns to the current period). Press <kbd>G</kbd> to cycle between **Both**, **Bars**, and **Line** views.

Choose **Input & output** (or press <kbd>I</kbd> to switch from **By model**) to split both graphs by token type. Each bar stacks uncached input and output for one interval. With **Cache** on (<kbd>C</kbd>), prompt cache reads and writes form a third segment. Output includes reported reasoning tokens. On the line graph, choose **Cumulative** to see each type’s running count since the start of the period. The dashed line shows their combined total. Hover either graph for exact counts, or select a model in **Top models** to narrow both graphs.

**Estimated API cost** shows the USD equivalent for the selected period and each chart interval, including cache reads and writes even when cache tokens are hidden. The monitor checks the public [Models.dev catalog](https://models.dev/) during normal refreshes once every 24 hours, with an hourly retry after failure. It downloads the catalog without sending usage data. SQLite stores changed rates by route, model and first observed time. Earlier usage uses the earliest known rate and is flagged until historical rates are available. Missing prices are counted as unpriced calls. Estimates use standard token rates and can differ from actual bills due to discounts, context tiers and other fees.

Pi's sessions are counted too. Pi can reach one model by several routes, so its models are named the way Pi names them, after the route: `nvidia-nim/nvidia/nemotron-…` and `openrouter/nvidia/nemotron-…:free` are counted apart. Free tokens show up even though nothing is billed.

Click a bar or line interval to see up to five recent Claude Code, Codex, Antigravity, and Pi prompts and their matched token counts for that interval. Prompt details show the model and thinking effort when recorded. Prompt previews are read from available local session logs on click. SQLite stores the token counts and session metadata.

## What it shows

| Provider | Limits |
|---|---|
| **Claude Code** | 5-hour session and 7-day weekly limits, limit resets you hold (use them with `/limit-reset`) with their expiry, and usage credits: this month's spend against your limit, plus your credit balance and when it expires |
| **Codex** | 5-hour and weekly limits, plus each reset credit with its expiry |
| **Antigravity** | Every quota group (Gemini models, Claude & GPT models, Gemini 4 Argon) with reset times |
| **Cursor, GitHub Copilot, Grok, OpenCode** | The session, daily, weekly or monthly limits and credits each one reports |
| **OpenRouter** (Pi's sign-in, or `$OPENROUTER_API_KEY`) | Free-model (`:free`) requests used today against the daily limit, which resets at midnight UTC, and the key's spend limit if it has one |
| **NVIDIA NIM** (through Pi) | No quota to count down. Shows today's requests and tokens, the busiest minute, and how often NVIDIA turned requests away as rate-limited |

Providers you aren't signed in to are left out.

**OpenRouter and Pi.** OpenRouter gives free models a daily request limit: 50 a day, or 1,000 a day once the account has bought $10 of credits. The limit OpenRouter reports for the key also says which tier you're on, so Usage Monitor shows it as "1,000 free requests/day" without you entering anything. It finds the key in Pi's `auth.json` (under `PI_CODING_AGENT_DIR` when set), including a key Pi names by environment variable, or else in `OPENROUTER_API_KEY`. A key Pi gets by running a command (`!…`) is skipped, as Usage Monitor never runs commands to sign in. Focus a Pi terminal and the right-hand panel shows OpenRouter's daily burndown, with Pi's requests to free models under the chart.

**NVIDIA NIM.** NVIDIA's API (build.nvidia.com) is free to prototype with and reports no quota: no credits, no daily cap, and a per-minute request limit it doesn't publish. So NVIDIA NIM has no bar and no sidebar row. Its card in the breakdown instead lists what Pi sent through it today, read from Pi's logs with no key or network call: requests, tokens, the busiest minute, and how often NVIDIA answered 429 (rate-limited). The card shows up once Pi has used NVIDIA's API in the last week, through Pi's built-in `nvidia` provider or any provider in Pi's `models.json` whose base URL is NVIDIA's.

## Privacy

- **Sign-ins are only read.** It reads each CLI's existing sign-in on your machine, from its config files or the macOS Keychain, and never changes them. The first time it runs, macOS may ask you to allow Keychain access.
- **It connects only to the providers themselves:** Anthropic, OpenAI and ChatGPT, GitHub, Cursor, Google, Grok, OpenCode and OpenRouter, to read your usage. It has no server of its own and sends nothing anywhere else.
- **Results are cached** in `~/.cache/herdr-usage-monitor/` and shared by the sidebar and breakdown, so the providers aren't asked on every check.
- **History stays on your machine** in `~/.local/share/herdr-usage-monitor/history.sqlite` (under `$XDG_DATA_HOME` when set). Allowance readings and collected model activity are kept indefinitely. Allowance readings include the time, remaining percentage, reset time, and a hashed account identifier when available.
- **Model activity & tokens** are recorded from local Codex, Claude Code, Antigravity and Pi session logs. SQLite stores the reported model ID, timestamp, reasoning effort when available, hashed event and session IDs, and token counts (uncached input, output, cache read, cache write, reasoning). Prompt text, response bodies, and file paths are never stored. Existing local logs are indexed newest-first in bounded slices so recent horizons appear immediately. Deleting `history.sqlite` while Herdr is closed clears the database; the next poll rebuilds history from remaining local logs.

## Troubleshooting

| Problem | Fix |
|---|---|
| The installer says to open Herdr first | Open the Herdr app once so it creates `~/.config/herdr-app`, then run the installer again. |
| The readout says **Usage unavailable**, or its gauge is red | Hover it to see why. |
| "Couldn't find Bun" | Install [Bun](https://bun.sh), then reopen Herdr. |
| A provider is missing | Sign in to its CLI, then press **Refresh** in the breakdown. |

<details>
<summary><b>More ways to install the Herdr app mod</b></summary>

**By hand**, like any Herdr mod: copy `herdr-app/mods/usage-monitor/` into `~/.config/herdr-app/mods/`, merge `herdr-app/keys.json` into yours, and add the block described in [`herdr-app/RECIPE.md`](herdr-app/RECIPE.md) to one of your own layouts. Or ask your agent to add it from the recipe.

**Choosing the layout.** Herdr shows one layout at a time, so mods that each add a panel share one of your own layouts. The installer joins the personal layout on screen, or makes `herdr-with-usage` from Herdr's main layout. Pass `--layout <name>` to pick another. Later runs remember the choice, and `--layout herdr-with-usage` moves the readout back. In a layout the installer didn't make, it only adds its own block.

**Updating.** Like other Herdr mods, this one doesn't update itself. Run the installer again after `git pull` or a Herdr update. It only writes what changed. It rebuilds `herdr-with-usage` from Herdr's current main layout unless you've edited that layout, and it keeps other mods' blocks in place.

**Refresh timing.** While the readout or the right-hand panel shows, or another mod such as [Usage Queue](https://github.com/EMRahman/herdr-usage-queue) asks for readings, the mod checks the cache every minute and asks the providers when the cache is 3 minutes old. Other mods read the allowances from `shared("usage-monitor.windows")`, described in [`herdr-app/RECIPE.md`](herdr-app/RECIPE.md). The breakdown shows sample age in minutes or hours. If providers differ, it shows the oldest known sample. Hover for individual times. The refresh button shows elapsed time in tenths of a second. After a manual refresh, the result shows the total time to the same precision.
</details>

<details>
<summary><b>Developing</b></summary>

`herdr-app/mods/usage-monitor/bridge.js` is the provider code prebuilt for the Herdr app mod. After changing anything in `src/` (provider fetching, and the SQLite history in `src/history/`), rebuild it, and check it before committing:

```sh
bun run build:mod     # rebuild bridge.js
bun run check:mod     # fail if bridge.js is out of date
```

The installer also rebuilds it on every run. Run the tests with `bun test`. Check the mod itself with `herdr-app check herdr-app/mods/usage-monitor`.

After changing how the breakdown looks, refresh the screenshots with `bun run screenshots` (macOS, with the Herdr app installed). It renders sample readings in a throwaway Herdr window, rewrites `docs/herdr-app-*.png` and the cards in `herdr-app/preview.png`, and doesn't touch your own Herdr, terminals or usage history.
</details>

## License

MIT © 2026 Ehsan Rahman
