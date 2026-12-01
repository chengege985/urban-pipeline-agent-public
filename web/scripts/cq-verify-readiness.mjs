import { chromium } from "playwright";
import fs from "fs";

const origin = "http://127.0.0.1:8000";
const chrome = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const out = "E:\\大项目\\实习\\管线健康度实施\\urban-pipeline-agent-catiseyeqaq-20261201\\engineering\\outputs\\cq-readiness-verify";
fs.mkdirSync(out, { recursive: true });

const browser = await chromium.launch({ executablePath: chrome, args: ["--no-proxy-server"] });
const page = await browser.newPage({ viewport: { width: 1520, height: 1000 } });
await page.goto(origin + "/#/gas", { waitUntil: "domcontentloaded" });
await page.waitForTimeout(10000);

const banned = ["Schutterwald", "Merrimack", "NTSB", "PHMSA", "Charlottesville", "德国"];
function scan(words) {
  const body = document.body.innerText;
  return words.filter((w) => body.includes(w));
}
console.log("citywide banned hits:", await page.evaluate(scan, banned));
await page.screenshot({ path: out + "\\01-citywide.png", fullPage: false });

// Expand the readiness details and standard attributes to inspect content.
const summaries = page.locator('[data-window-id="selected"] summary');
const count = await summaries.count();
for (let i = 0; i < count; i++) {
  const text = (await summaries.nth(i).innerText()) || "";
  if (text.includes("就绪度") || text.includes("标准属性") || text.includes("区域真实汇总")) {
    await summaries.nth(i).click();
  }
}
await page.waitForTimeout(800);
await page.screenshot({ path: out + "\\02-citywide-expanded.png", fullPage: false });
console.log("\n--- expanded readiness text ---");
const ready = page.locator('[data-window-id="selected"] details').filter({ hasText: "就绪度口径" });
console.log((await ready.innerText()).slice(0, 700));

// Drill into the main urban area.
await page.getByRole("button", { name: "聚焦主城" }).click().catch(() => {});
await page.waitForTimeout(9000);
console.log("\nmain banned hits:", await page.evaluate(scan, banned));
await page.screenshot({ path: out + "\\03-main.png", fullPage: false });

await browser.close();
console.log("\nscreenshots saved to", out);
