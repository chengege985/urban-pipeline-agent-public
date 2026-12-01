import { resolve } from "node:path";
import { chromium } from "playwright";

const origin = "http://127.0.0.1:8000";
const chrome = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const out = resolve("../engineering/outputs/cq-satellite");

// Normal launch; system proxy is now off so this is direct.
const browser = await chromium.launch({ executablePath: chrome });
const page = await browser.newPage({ viewport: { width: 1520, height: 1000 }, reducedMotion: "reduce" });

const tile = { ok: 0, fail: 0 };
page.on("response", (r) => { if (r.url().includes("appmaptile")) r.status() === 200 ? tile.ok++ : tile.fail++; });
page.on("requestfailed", (r) => { if (r.url().includes("autonavi") || r.url().includes("amap")) console.log("REQFAIL:", r.url().slice(0, 120), r.failure()?.errorText); });
page.on("pageerror", (e) => console.log("PAGEERROR:", String(e).slice(0, 200)));
page.on("console", (m) => { if (m.type() === "error") console.log("CONSOLE ERR:", m.text().slice(0, 160)); });

await page.goto(origin + "/#/gas?district=500103&cq=main", { waitUntil: "networkidle" });
await page.waitForFunction(
  () => document.querySelector('[data-testid="gas-gis-view"]')?.getAttribute("data-gis-mode") === "ready",
  { timeout: 30000 },
);
await page.waitForTimeout(3000);
console.log("button before:", await page.getByRole("button", { name: "卫星图" }).count() ? "卫星图" : "other");
await page.getByRole("button", { name: "卫星图", exact: true }).click();
await page.waitForTimeout(7000);
console.log("tile ok/fail:", JSON.stringify(tile));
await page.screenshot({ path: resolve(out, "repro-satellite.png") });
await browser.close();
console.log("done");
