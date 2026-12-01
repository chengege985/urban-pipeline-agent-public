import { chromium } from "playwright";
const origin = "http://127.0.0.1:8000";
const chrome = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const browser = await chromium.launch({ executablePath: chrome, args: ["--no-proxy-server"] });
const page = await browser.newPage({ viewport: { width: 1520, height: 1000 } });
const failed = [];
page.on("response", (r) => {
  if (r.status() >= 400 && r.url().includes("/api/")) failed.push({ status: r.status(), url: r.url() });
});
page.on("requestfailed", (r) => failed.push({ status: "FAILED", url: r.url() }));
await page.goto(origin + "/#/gas?district=500103&cq=main", { waitUntil: "networkidle" });
await page.waitForFunction(() => document.querySelector('[data-testid="gas-gis-view"]')?.getAttribute("data-gis-mode") === "ready", { timeout: 30000 });
await page.waitForTimeout(3000);
await page.getByRole("button", { name: "返回重庆全市", exact: true }).click();
await page.waitForTimeout(6000);
console.log(JSON.stringify(failed, null, 2));
await browser.close();
