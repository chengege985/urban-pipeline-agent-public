import { chromium } from "playwright";
const origin = "http://127.0.0.1:8000";
const chrome = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const browser = await chromium.launch({ executablePath: chrome, args: ["--no-proxy-server"] });
const page = await browser.newPage({ viewport: { width: 1520, height: 1000 } });
await page.goto(origin + "/#/gas?district=500103&cq=main", { waitUntil: "networkidle" });
await page.waitForFunction(() => document.querySelector('[data-testid="gas-gis-view"]')?.getAttribute("data-gis-mode") === "ready", { timeout: 30000 });
await page.waitForTimeout(3000);
await page.getByRole("button", { name: "新东福花园", exact: true }).click();
await page.waitForTimeout(4000);
const hits = await page.evaluate(() => {
  const out = [];
  const walker = document.querySelectorAll("*");
  for (const el of walker) {
    if (el.children.length === 0 && el.textContent && el.textContent.includes("示意")) {
      const r = el.getBoundingClientRect();
      out.push({ tag: el.tagName, cls: el.className, text: el.textContent.trim().slice(0, 80), visible: r.width > 0 && r.height > 0 });
    }
  }
  return out;
});
console.log(JSON.stringify(hits, null, 2));
await browser.close();
