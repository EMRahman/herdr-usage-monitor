import { expect, mock, test } from "bun:test";

function element(): unknown {
  return new Proxy({}, { get: () => () => element() });
}
mock.module("gpui-kit", () => ({
  div: element,
  svg: element,
  PathBuilder: { stroke: () => element(), fill: () => element() },
  Background: { solid: () => ({ opacity: () => ({}) }) },
}));
mock.module("gpui-base", () => ({
  h_flex: element,
  v_flex: element,
  Button: { new: () => element() },
  HoverCard: { new: () => element() },
  Popover: { new: () => element() },
}));
const { arrangeColumns } = await import("../../herdr-app/mods/usage-monitor/breakdown.js");

const cards = [
  { provider: "claude", weight: 5, el: "claude" },
  { provider: "codex", weight: 3, el: "codex" },
  { provider: "openrouter", weight: 2, el: "openrouter" },
  { provider: "antigravity", weight: 8, el: "antigravity" },
  { provider: "cursor", weight: 2, el: "cursor" },
  { provider: "nvidia", weight: 4, el: "nvidia" },
];

test("Pi's OpenRouter and NVIDIA NIM cards sit together at the top of the right-hand column", () => {
  const cols = arrangeColumns(cards, 3).map((col: { els: string[] }) => col.els);
  expect(cols[2].slice(0, 2)).toEqual(["openrouter", "nvidia"]);
  expect(cols.flat().sort()).toEqual(cards.map((c) => c.el).sort());
  for (const els of [cols[0], cols[1]]) {
    expect(els).not.toContain("openrouter");
    expect(els).not.toContain("nvidia");
  }
});

test("a single column keeps the usual order", () => {
  expect(arrangeColumns(cards, 1)[0].els).toEqual(cards.map((c) => c.el));
});
