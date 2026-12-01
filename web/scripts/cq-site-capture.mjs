import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { chromium } from "playwright";

const origin = "http://127.0.0.1:8000";
const chrome = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const out = resolve("../engineering/outputs/cq-geo");
mkdirSync(out, { recursive: true });

const browser = await chromium.launch({ executablePath: chrome, args: ["--no-proxy-server"] });
const page = await browser.newPage({ viewport: { width: 1200, height: 1100 } });

await page.goto(origin + "/#/gas?district=500103&cq=site", { waitUntil: "networkidle" });
await page.waitForFunction(() => Boolean(window.__cqMap), { timeout: 30000 });
await page.getByRole("button", { name: "卫星图", exact: true }).click();
await page.waitForTimeout(4000);
await page.evaluate(() => window.__cqMap.setZoomAndCenter(17, [106.523099, 29.532096]));
await page.waitForTimeout(3000);
await page.screenshot({ path: resolve(out, "site-sat-raw.png") });
await browser.close();
console.log("captured site-sat-raw.png");
