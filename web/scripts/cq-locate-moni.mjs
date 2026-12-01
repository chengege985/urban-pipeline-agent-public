import { chromium } from "playwright";
const origin = "http://127.0.0.1:8000";
const chrome = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const browser = await chromium.launch({ executablePath: chrome, args: ["--no-proxy-server"] });
const page = await browser.newPage({ viewport: { width: 1520, height: 1000 } });
await page.goto(origin + "/#/gas?district=500103&cq=main", { waitUntil: "networkidle" });
await page.waitForFunction(() => document.querySelector('[data-testid="gas-gis-view"]')?.getAttribute("data-gis-mode") === "ready", { timeout: 30000 });
await page.waitForTimeout(3000);
await page.getByRole("button", { name: "返回重庆全市", exact: true }).click();
await page.waitForTimeout(4000);
const hits = await page.evaluate(() => {
  const out = [];
  for (const el of document.querySelectorAll("*")) {
    if (el.children.length === 0 && el.textContent && el.textContent.includes("模拟")) {
      const r = el.getBoundingClientRect();
      out.push({ tag: el.tagName, cls: String(el.className), text: el.textContent.trim().slice(0, 90), visible: r.width > 0 && r.height > 0 });
    }
  }
  // also attribute-based
  const attrHits = [];
  for (const el of document.querySelectorAll("[aria-label],[title]")) {
    const v = el.getAttribute("aria-label") || el.getAttribute("title") || "";
    if (v.includes("模拟")) attrHits.push({ tag: el.tagName, attr: v });
  }
  return { text: out, attrs: attrHits };
});
console.log(JSON.stringify(hits, null, 2));
await browser.close();
