import { chromium } from "playwright";
const origin = "http://127.0.0.1:8000";
const chrome = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const outdir = "E:\\大项目\\实习\\管线健康度实施\\urban-pipeline-agent-catiseyeqaq-20261201\\engineering\\outputs\\cq-round-verify";
const browser = await chromium.launch({ executablePath: chrome, args: ["--no-proxy-server"] });
const page = await browser.newPage({ viewport: { width: 1520, height: 1000 } });
const errors = [];
page.on("response", (r) => { if (r.status() >= 400 && r.url().includes("/api/")) errors.push({ status: r.status(), url: r.url() }); });

await page.goto(origin + "/#/gas?district=500103&cq=main", { waitUntil: "networkidle" });
await page.waitForFunction(() => document.querySelector('[data-testid="gas-gis-view"]')?.getAttribute("data-gis-mode") === "ready", { timeout: 30000 });
await page.waitForTimeout(5000);
await page.screenshot({ path: outdir + "\\01-main.png", fullPage: false });
const mainText = await page.locator('[data-window-id="scenario"]').innerText();
const mainRight = await page.locator('[data-window-id="selected"]').innerText();

await page.getByRole("button", { name: "返回重庆全市", exact: true }).click();
await page.waitForTimeout(6000);
await page.screenshot({ path: outdir + "\\02-citywide.png", fullPage: false });
const cityRight = await page.locator('[data-window-id="selected"]').innerText();

console.log("=== API errors ===");
console.log(JSON.stringify(errors, null, 2));
console.log("=== MAIN left (first 400) ===");
console.log(mainText.slice(0, 400));
console.log("=== MAIN right (first 500) ===");
console.log(mainRight.slice(0, 500));
console.log("=== CITYWIDE right (first 600) ===");
console.log(cityRight.slice(0, 600));
await browser.close();
