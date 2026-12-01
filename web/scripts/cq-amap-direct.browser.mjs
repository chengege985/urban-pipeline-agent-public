import { resolve } from "node:path";
import { chromium } from "playwright";

const origin = "http://127.0.0.1:8000";
const chrome = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const out = resolve("../engineering/outputs/cq-amap");

// Launch Chrome bypassing the system proxy entirely; direct AMap connection was verified to work.
const browser = await chromium.launch({
  executablePath: chrome,
  args: ["--no-proxy-server"],
});
const page = await browser.newPage({ viewport: { width: 1520, height: 1000 }, reducedMotion: "reduce" });

const failed = [];
page.on("requestfailed", r => failed.push(r.url().slice(0, 100)));

await page.goto(origin + "/#/gas", { waitUntil: "networkidle" });
await page.getByTestId("gas-gis-view").waitFor();
await page.getByRole("button", { name: "聚焦主城", exact: true }).first().click();
await page.waitForFunction(
  () => document.querySelector('[data-testid="gas-gis-view"]')?.getAttribute("data-gis-mode") === "ready",
  { timeout: 30000 },
);
await page.waitForTimeout(6000);
const status = await page.locator("span.cq-status").first().innerText();
console.log("status:", status.replace(/\s+/g, " ").trim());
console.log("failed requests:", failed.length);
failed.slice(0, 8).forEach(u => console.log("  FAIL:", u));
await page.screenshot({ path: resolve(out, "main-amap-direct.png"), fullPage: false });
await browser.close();
console.log("done");
