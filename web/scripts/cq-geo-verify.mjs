import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { chromium } from "playwright";

const origin = "http://127.0.0.1:8000";
const chrome = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const out = resolve("../engineering/outputs/cq-geo-verify");
mkdirSync(out, { recursive: true });

const browser = await chromium.launch({ executablePath: chrome, args: ["--no-proxy-server"] });
const page = await browser.newPage({ viewport: { width: 1520, height: 1000 }, reducedMotion: "reduce" });
const tile = { ok: 0, fail: 0 };
page.on("response", (r) => { if (r.url().includes("appmaptile")) r.status() === 200 ? tile.ok++ : tile.fail++; });

// Main, vector first.
await page.goto(origin + "/#/gas?district=500103&cq=main", { waitUntil: "networkidle" });
await page.waitForFunction(() => document.querySelector('[data-testid="gas-gis-view"]')?.getAttribute("data-gis-mode") === "ready", { timeout: 30000 });
await page.waitForTimeout(4000);
await page.screenshot({ path: resolve(out, "main-vector.png") });
await page.getByRole("button", { name: "卫星图", exact: true }).click();
await page.waitForTimeout(6000);
await page.screenshot({ path: resolve(out, "main-satellite.png") });

// Site, satellite persists.
await page.getByRole("button", { name: "新东福花园", exact: true }).click();
await page.waitForTimeout(6000);
await page.screenshot({ path: resolve(out, "site-satellite.png") });
await page.getByRole("button", { name: "矢量图", exact: true }).click();
await page.waitForTimeout(3500);
await page.screenshot({ path: resolve(out, "site-vector.png") });

await browser.close();
console.log("satellite tiles ok/fail:", JSON.stringify(tile));
console.log("done");
