import { chromium } from "playwright";
const origin = "http://127.0.0.1:8000";
const chrome = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const outdir = "E:\\大项目\\实习\\管线健康度实施\\urban-pipeline-agent-catiseyeqaq-20261201\\engineering\\outputs\\cq-round-verify";
const browser = await chromium.launch({ executablePath: chrome, args: ["--no-proxy-server"] });
const page = await browser.newPage({ viewport: { width: 1520, height: 1000 } });

// Citywide
await page.goto(origin + "/#/gas", { waitUntil: "domcontentloaded" });
await page.waitForTimeout(9000);
await page.screenshot({ path: outdir + "\\10-citywide-real.png" });
const cityRight = (await page.locator('[data-window-id="selected"]').innerText()).slice(0, 500);

// Main
await page.goto(origin + "/#/gas?district=500103&cq=main", { waitUntil: "domcontentloaded" });
await page.waitForTimeout(9000);
await page.screenshot({ path: outdir + "\\11-main-real.png" });
const mainRight = (await page.locator('[data-window-id="selected"]').innerText()).slice(0, 500);

console.log("=== CITYWIDE right ==="); console.log(cityRight);
console.log("=== MAIN right ==="); console.log(mainRight);
await browser.close();
