import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { chromium } from "playwright";

const origin = "http://127.0.0.1:8000";
const chrome = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const out = resolve("../engineering/outputs/cq-satellite");
mkdirSync(out, { recursive: true });

// Bypass the system proxy; direct AMap satellite tile host returns 200.
const browser = await chromium.launch({
  executablePath: chrome,
  args: ["--no-proxy-server"],
});
const page = await browser.newPage({ viewport: { width: 1520, height: 1000 }, reducedMotion: "reduce" });

const tileStatus = [];
const failed = [];
page.on("response", (r) => {
  const u = r.url();
  if (u.includes("appmaptile") || u.includes("webst")) tileStatus.push(r.status());
});
page.on("requestfailed", (r) => failed.push(r.url().slice(0, 110)));

await page.goto(origin + "/#/gas", { waitUntil: "networkidle" });
await page.getByTestId("gas-gis-view").waitFor();
await page.getByRole("button", { name: "聚焦主城", exact: true }).first().click();
await page.waitForFunction(
  () => document.querySelector('[data-testid="gas-gis-view"]')?.getAttribute("data-gis-mode") === "ready",
  { timeout: 30000 },
);
await page.waitForTimeout(4000);

// Switch to satellite.
await page.getByRole("button", { name: "卫星图", exact: true }).click();
await page.waitForTimeout(6000);
const pressed = await page.getByRole("button", { name: "矢量图" }).getAttribute("aria-pressed");
await page.screenshot({ path: resolve(out, "main-satellite.png") });
console.log("main toggle aria-pressed:", pressed);

// Drill into the residential site; satellite mode persists.
await page.getByRole("button", { name: "新东福花园", exact: true }).click();
await page.waitForTimeout(6000);
await page.screenshot({ path: resolve(out, "site-satellite.png") });

// Switch back to the dark vector base.
await page.getByRole("button", { name: "矢量图", exact: true }).click();
await page.waitForTimeout(3000);
await page.screenshot({ path: resolve(out, "site-vector.png") });

await browser.close();
const ok = tileStatus.filter((s) => s === 200).length;
console.log("satellite tile 200 responses:", ok, "of", tileStatus.length);
console.log("failed requests:", failed.length);
failed.slice(0, 8).forEach((u) => console.log("  FAIL:", u));
console.log("done");
