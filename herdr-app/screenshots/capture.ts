// Re-renders the README screenshots and the gallery preview's cards from made-up readings, in a
// throwaway Herdr window. Run it after a change to how the breakdown looks (macOS, with the Herdr
// app installed):
//
//   bun run screenshots
//
// It writes docs/herdr-app-allowances.png, docs/herdr-app-burndown.png,
// docs/herdr-app-historical.png and docs/herdr-app-sidebar.png (the readout, at 2x), and repaints
// the pictures inside herdr-app/preview.png's cards: Allowances shows Antigravity's card from the
// Usage panel above the sidebar readout, Burndown shows Claude's 5h session and 7d weekly side by
// side, and History shows the tokens-by-model bars. The rest of the preview (its paper, headline, card frames and
// titles) is a fixed design and stays as it is.
//
// Nothing real is read or changed. The window gets its own Herdr home, terminal core, data and
// cache folders, with telemetry off. The installer puts the readout into that home's layout, then
// the mod's bridge is swapped for sample-bridge.js, which makes up every reading. The mod's clock is frozen at the sample's time, so every image shows
// the same moment. The window, its core and its folders are removed at the end, even after a
// failure.
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { type LayoutNode, findNode } from "../layout.ts";
import { SHOT_TIME } from "./sample-bridge.js";

const repo = resolve(import.meta.dir, "..", "..");
const modSource = join(repo, "herdr-app", "mods", "usage-monitor");
const preview = join(repo, "herdr-app", "preview.png");

// The window's size; the breakdown dialog is its middle 90%.
const WIDTH = 1740;
const HEIGHT = 1040;
const DIALOG = [WIDTH * 0.05, HEIGHT * 0.05, WIDTH * 0.9, HEIGHT * 0.9];
// The sidebar's foot at 200%: the readout (its header and the sample's four rows), then
// the footer's first row.
const SIDEBAR = [0, 740, 534, 290];

// A picture in one of the preview's slots. Its strips are rects of a window shot, each inside a
// card's border, so their edges sit on the card's plain background; they're scaled and laid one
// under the other (column) or side by side (row, `gap` apart), centered in the slot. The slot,
// `clear`, is first cleared to its own background, the color at `sample`.
interface Slot {
  strips: number[][];
  scale: number;
  stack: "column" | "row";
  gap?: number;
  clear: number[];
  sample: number[];
}

// The breakdown's slots, each shot in a dialog narrowed (to `dialog`, a share of the window's
// width) so its card is about the slot's width:
// - Burndown: Claude's 5h session and 7d weekly charts, side by side.
// - History: the tokens-by-model bars and their legend, from the shorter plot of the Both mode.
const PREVIEW: Array<Slot & { view: string; dialog: number; prefs?: object }> = [
  {
    view: "burndown", dialog: 0.1925,
    strips: [[726, 304, 288, 160], [726, 481, 288, 160]], scale: 0.74, stack: "row", gap: 14,
    clear: [586, 256, 443, 129], sample: [583, 320],
  },
  {
    view: "historical", dialog: 0.4425, prefs: { groupBy: "model", chartMode: "both", lineMode: "cumulative" },
    strips: [[513, 479, 720, 204]], scale: 0.613, stack: "column",
    clear: [586, 461, 443, 129], sample: [583, 520],
  },
];

// Antigravity's compact allowance card at the foot of the right-hand Usage panel. Zoom out so
// the card fits below the burndowns, and widen the panel to fill the preview slot.
const PANEL_WIDTH = 760;
const ALLOWANCES: Slot = {
  strips: [[1216, 731, 503, 269]], scale: 0.85, stack: "column",
  clear: [81, 261, 446, 232], sample: [80, 380],
};

// The readout's slot under Allowances: the readout's header and four rows,
// shot at 200% with the sidebar widened to READOUT_SIDEBAR px so its bars fill the slot's width.
const READOUT_SIDEBAR = 480;
const READOUT: Slot = {
  strips: [[16, 769, 920, 188]], scale: 0.39, stack: "column",
  clear: [84, 511, 441, 74], sample: [79, 548],
};

const need = (name: string) => {
  const found = Bun.which(name);
  if (!found) throw new Error(`Couldn't find ${name}. This needs macOS with the Herdr app installed.`);
  return found;
};
const herdr = need("herdr-app");
const hc = need("hc");
const swiftc = need("swiftc");

// A short path: the window's and core's sockets live under it, and socket paths are limited to
// about 100 characters.
const root = mkdtempSync("/tmp/herdr-shots-");
const appHome = join(root, "app");
const mod = join(appHome, "mods", "usage-monitor");
// Every command below runs with this environment, so it reaches only the throwaway window and core.
const env = {
  ...process.env,
  HERDR_APP_HOME: appHome,
  HERDR_APP_NO_SOUND: "1",
  HERDR_TELEMETRY: "0",
  XDG_CONFIG_HOME: join(root, "config"),
  XDG_STATE_HOME: join(root, "state"),
  XDG_CACHE_HOME: join(root, "cache"),
  XDG_DATA_HOME: join(root, "data"),
  HC_RUNTIME: join(root, "runtime"),
  HC_SOCKET: join(root, "runtime", "hc.sock"),
  TZ: "UTC",
  // The installer writes the /um skill into each agent's own folder, outside Herdr's: these keep
  // any it might still write inside the throwaway folder, not the person's real skills.
  CLAUDE_CONFIG_DIR: join(root, "agents", "claude"),
  CODEX_HOME: join(root, "agents", "codex"),
  GEMINI_HOME: join(root, "agents", "gemini"),
};

function run(command: string, ...args: string[]): string {
  const result = Bun.spawnSync([command, ...args], { env, stdout: "pipe", stderr: "pipe" });
  if (!result.success) {
    throw new Error(`${[command, ...args].join(" ")} failed: ${result.stderr.toString().trim()}`);
  }
  return result.stdout.toString();
}

// The mod's main.js, opening on one view, with its clock frozen at the sample's time: Date.now()
// and new Date() both, so labels that name the day agree with the sample's.
function mainFor(view: string, prefs?: object): string {
  const source = readFileSync(join(modSource, "main.js"), "utf8");
  const opening = 'this.view = "allowances";';
  if (source.split(opening).length !== 2) throw new Error(`main.js no longer sets ${opening}`);
  const initialView = [`this.view = ${JSON.stringify(view)};`];
  if (view === "historical") {
    const chart = prefs ?? { groupBy: "type", lineMode: "cumulative" };
    initialView.push(`setShared(CHART_PREFS, ${JSON.stringify(chart)});`);
  }
  const lines = source.replace(opening, initialView.join("\n")).split("\n");
  const lastImport = lines.findLastIndex((line) => line.startsWith("import "));
  lines.splice(lastImport + 1, 0, "",
    `const SHOT_NOW = Date.parse(${JSON.stringify(SHOT_TIME)});`,
    "globalThis.Date = class extends Date {",
    "  constructor(...args) { super(...(args.length ? args : [SHOT_NOW])); }",
    "  static now() { return SHOT_NOW; }",
    "};");
  return lines.join("\n");
}

function setUp() {
  for (const dir of ["config", "state", "cache", "data", "runtime"]) mkdirSync(join(root, dir));
  mkdirSync(mod, { recursive: true });
  writeFileSync(join(appHome, "window.json"),
    JSON.stringify({ state: "windowed", bounds: [80, 38, WIDTH, HEIGHT] }));
  // Skips the welcome: a floating window that overlay.close leaves open, over the sidebar.
  writeFileSync(join(appHome, "shared.json"), JSON.stringify({
    "frame.welcomed": "skipped",
    "usage-monitor.pinnedProvider": "antigravity",
  }));
  const skip = new Set(["bridge.js", "main.js", "config.json", "gpui-kit.d.ts", "jsconfig.json"]);
  for (const file of readdirSync(modSource)) {
    if (!skip.has(file)) copyFileSync(join(modSource, file), join(mod, file));
  }
  copyFileSync(join(import.meta.dir, "sample-bridge.js"), join(mod, "bridge.js"));
  writeFileSync(join(mod, "config.json"), JSON.stringify({ bun: process.execPath }));
  writeFileSync(join(mod, "main.js"), mainFor("allowances"));
  run(swiftc, "-O", join(import.meta.dir, "img.swift"), "-o", join(root, "img"));
}

async function waitForWindow() {
  for (let i = 0; i < 60; i += 1) {
    if (Bun.spawnSync([herdr, "status"], { env, stdout: "ignore", stderr: "ignore" }).success) return;
    await Bun.sleep(500);
  }
  throw new Error("The Herdr window didn't start within 30 seconds.");
}

// One of the breakdown's pictures, shot in a narrowed dialog, into its preview slot.
async function capturePreviewCard({ view, dialog, prefs, ...slot }: (typeof PREVIEW)[number]) {
  const manifestFile = join(mod, "mod.json");
  const manifest = readFileSync(manifestFile, "utf8");
  writeFileSync(manifestFile, JSON.stringify({ ...JSON.parse(manifest), overlay: { width: dialog, height: 0.9 } }));
  writeFileSync(join(mod, "main.js"), mainFor(view, prefs));
  await Bun.sleep(1000);
  run(herdr, "do", "mod.open", "--name", "usage-monitor");
  await Bun.sleep(3000);
  const problems = errors();
  if (problems.length) throw new Error(`Herdr reported: ${JSON.stringify(problems)}`);
  const shot = join(root, `${view}-narrow.png`);
  run(herdr, "shot", shot);
  run(herdr, "do", "mod.open", "--name", "usage-monitor");
  writeFileSync(manifestFile, manifest);
  fillSlot(shot, slot);
}

// A slot of the preview, cleared, with its strips of the shot centered in it.
function fillSlot(shot: string, { strips, scale, stack, gap = 0, clear, sample }: Slot) {
  const img = join(root, "img");
  run(img, "fill", preview, ...clear.map(String), ...sample.map(String));
  const along = stack === "row" ? 2 : 3;
  const across = stack === "row" ? 3 : 2;
  const length = strips.reduce((sum, strip) => sum + strip[along] * scale, 0) + gap * (strips.length - 1);
  const breadth = Math.max(...strips.map((strip) => strip[across] * scale));
  const [left, top, width, height] = clear;
  let x = left + (width - (stack === "row" ? length : breadth)) / 2;
  let y = top + (height - (stack === "row" ? breadth : length)) / 2;
  for (const strip of strips) {
    run(img, "paste", shot, ...strip.map(String), String(scale), String(x), String(y), preview);
    if (stack === "row") x += strip[2] * scale + gap;
    else y += strip[3] * scale;
  }
}

// The readout sits in the sidebar of the layout the installer makes. The installer copies the
// real mod, so the sample bridge and the frozen main.js go back in after it.
async function installReadout() {
  // The installer builds on the main layout, which Herdr writes as it starts.
  for (let i = 0; i < 40 && !existsSync(join(appHome, "layouts", "main.json")); i += 1) await Bun.sleep(250);
  // --no-skill: the /um skill would name this window's throwaway bridge, deleted at the end.
  run("bun", join(repo, "herdr-app", "install.ts"), "--no-skill");
  copyFileSync(join(import.meta.dir, "sample-bridge.js"), join(mod, "bridge.js"));
  writeFileSync(join(mod, "config.json"), JSON.stringify({ bun: process.execPath }));
  writeFileSync(join(mod, "main.js"), mainFor("allowances"));
  run(herdr, "do", "layout.switch", "--name", "herdr-with-usage");
  await Bun.sleep(3000);
}

async function capturePanel() {
  run(herdr, "do", "overlay.close");
  writeFileSync(join(appHome, "settings.json"), JSON.stringify({ zoom: 0.7 }));
  await Bun.sleep(2000);
  run(herdr, "do", "layout.resize", "--id", "panel", "--px", String(PANEL_WIDTH));
  run(herdr, "do", "layout.select", "--stack", "panel-body", "--child", "usage-monitor-panel");
  run(herdr, "do", "layout.show", "--id", "panel");
  await Bun.sleep(3000);
  const problems = errors();
  if (problems.length) throw new Error(`Herdr reported: ${JSON.stringify(problems)}`);
  const shot = join(root, "usage-panel.png");
  run(herdr, "shot", shot);
  fillSlot(shot, ALLOWANCES);
  run(herdr, "do", "layout.hide", "--id", "panel");
}

// The readout and the sidebar rows below it, at 2x: Herdr zoomed to 200%, with any dialog
// closed so it doesn't cover the sidebar.
async function captureSidebar() {
  run(herdr, "do", "overlay.close");
  writeFileSync(join(appHome, "settings.json"), JSON.stringify({ zoom: 2 }));
  await Bun.sleep(2000);
  const problems = errors();
  if (problems.length) throw new Error(`Herdr reported: ${JSON.stringify(problems)}`);
  const shot = join(root, "sidebar.png");
  run(herdr, "shot", shot);
  const out = join(repo, "docs", "herdr-app-sidebar.png");
  run(join(root, "img"), "crop", shot, ...SIDEBAR.map(String), out);
  console.log(`Wrote ${out}`);

  // The readout again, in a wider sidebar, for the preview. Switching away and back reloads the
  // layout with the new width.
  const layoutFile = join(appHome, "layouts", "herdr-with-usage.json");
  const layout = JSON.parse(readFileSync(layoutFile, "utf8")) as LayoutNode;
  const sidebar = findNode(layout, "sidebar");
  if (!sidebar) throw new Error("The capture layout has no sidebar.");
  sidebar.size = { px: READOUT_SIDEBAR };
  writeFileSync(layoutFile, JSON.stringify(layout, null, 2));
  run(herdr, "do", "layout.switch", "--name", "main");
  await Bun.sleep(1000);
  run(herdr, "do", "layout.switch", "--name", "herdr-with-usage");
  await Bun.sleep(2500);
  const wide = join(root, "sidebar-wide.png");
  run(herdr, "shot", wide);
  fillSlot(wide, READOUT);
}

function errors(): unknown[] {
  return JSON.parse(run(herdr, "status")).errors ?? [];
}

async function capture(view: string) {
  writeFileSync(join(mod, "main.js"), mainFor(view));
  await Bun.sleep(1000);
  run(herdr, "do", "mod.open", "--name", "usage-monitor");
  await Bun.sleep(3000);
  const problems = errors();
  if (problems.length) throw new Error(`Herdr reported: ${JSON.stringify(problems)}`);
  const shot = join(root, `${view}.png`);
  run(herdr, "shot", shot);
  run(herdr, "do", "mod.open", "--name", "usage-monitor");

  const out = join(repo, "docs", `herdr-app-${view}.png`);
  run(join(root, "img"), "crop", shot, ...DIALOG.map(String), out);
  console.log(`Wrote ${out}`);
}

setUp();
const app = Bun.spawn([herdr], { env, stdout: "ignore", stderr: "ignore" });
try {
  await waitForWindow();
  await installReadout();
  await capture("allowances");
  await capture("burndown");
  await capture("historical");
  for (const card of PREVIEW) await capturePreviewCard(card);
  await capturePanel();
  await captureSidebar();
  console.log(`Updated ${preview}`);
} finally {
  Bun.spawnSync([herdr, "do", "app.quit"], { env, stdout: "ignore", stderr: "ignore" });
  if (await Promise.race([app.exited.then(() => true), Bun.sleep(10_000).then(() => false)]) === false) app.kill();
  Bun.spawnSync([hc, "server", "stop"], { env, stdout: "ignore", stderr: "ignore" });
  rmSync(root, { recursive: true, force: true });
}
