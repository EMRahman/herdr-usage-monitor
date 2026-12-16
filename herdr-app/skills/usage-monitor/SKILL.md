---
name: usage-monitor
description: "Show what's left of each AI subscription allowance (Claude Code, Codex, Antigravity, Cursor, GitHub Copilot, Grok, OpenCode, OpenRouter's free models for Pi) from Herdr's Usage Monitor, with reset times, pace, held resets and ASCII burndown graphs. Use when the user says /usage-monitor or /um, or asks how much usage, allowance or quota they have left, when a limit resets, or whether they're on pace."
---

# Usage Monitor

Usage Monitor (a Herdr app mod) reads each coding agent's subscription allowances. This command
prints them as plain text, sized for a phone, so they can be checked wherever the agent's output
shows, such as a mobile Herdr session with no sidebar or Cmd+U breakdown.

## As a command

`/usage-monitor [options]` or `/um [options]` (in Codex, `$usage-monitor` or `$um`). The text
after it picks options:

- nothing: every provider, with graphs;
- a provider name (`claude`, `codex`, `antigravity` or `agy`, `cursor`, `copilot`, `grok`,
  `opencode`, `openrouter` or `pi`, `nvidia` or `nim`): only that one, as `--provider=<id>` (`pi` is
  `openrouter`, `nim` is `nvidia`);
- `status` or `brief` (also `no graph`): the limits, pace and resets without the burndown graphs,
  as `--no-graph`;
- `refresh` or `now`: add `--refresh`, which asks every provider now instead of using readings
  under a few minutes old;
- `wide` or a number: `--width=80` or `--width=<number>` (default 40, for phones).

## The command

```sh
{{cli}} --text [--provider=<id>] [--no-graph] [--refresh] [--width=<n>]
```

It reads the same cache as the Herdr readout, asking a provider again only when its reading is
stale, and the graphs come from the history kept on this machine. It needs no Herdr window open.

## Reporting back

Show the output **verbatim inside a fenced code block** (```text), so the bars and graphs keep
their alignment. Don't reformat it into a table or re-wrap lines. After the block, add at most
one or two short sentences, only if something needs attention: a limit marked `tight`, a reset
worth using soon, a `! runs out` warning, or an `untapped` allowance about to reset unused.

Reading it:

- `[####------]  40%`: share of the limit left. `untapped` means more left than time left (some
  will reset unused at this pace), `on pace` within 20 points, `tight` means it runs out first.
- Under a limit, `! runs out ~3:40 PM ...` warns that it runs out before its reset, at the recent
  rate (`at the recent 18%/h`) or its average so far (`at this pace`). `≈60% unused at this pace`
  is how much of an untapped limit would reset unused.
- `↻` lines are limit resets the user holds (Claude: run `/limit-reset`), with why to use one soon.
- `>` lines are Usage Monitor's suggestion for that provider.
- In a graph, `#` is the % left over the window so far, `.` is an even pace from 100% to 0% at
  the reset, and `^` on the axis is now. `#` above the dots is ahead of pace.

If it prints "No allowance readings yet", the user needs to sign in to a supported CLI, or open
Herdr once with Usage Monitor installed.
