import { chromium } from "playwright";

const origin = "http://127.0.0.1:8000";
const chrome = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const browser = await chromium.launch({ executablePath: chrome, args: ["--no-proxy-server"] });
const page = await browser.newPage({ viewport: { width: 1520, height: 1000 } });
await page.goto(origin + "/#/gas", { waitUntil: "domcontentloaded" });
await page.waitForTimeout(9000);

await page.getByRole("button", { name: "聚焦主城" }).click().catch(() => {});
await page.waitForTimeout(7000);
await page.getByRole("button", { name: "新东福花园" }).click();
await page.waitForTimeout(7000);

// Select B-N01 from the left alert feed.
await page.locator("text=B-N01").first().click();
await page.waitForTimeout(3000);

const evidence = page.locator("details").filter({ hasText: "数据来源与核验证据" });
await evidence.waitFor({ timeout: 15000 });
await evidence.evaluate((el) => { el.open = true; });
await page.waitForTimeout(800);
const text = await evidence.innerText();
console.log(text.slice(0, 1200));
const banned = ["Schutterwald", "Merrimack", "NTSB", "PHMSA", "Charlottesville"];
console.log("\nbanned hits in evidence:", banned.filter((w) => text.includes(w)));
await page.screenshot({ path: "E:\\大项目\\实习\\管线健康度实施\\urban-pipeline-agent-catiseyeqaq-20261201\\engineering\\outputs\\cq-readiness-verify\\04-site-selected.png" });
await browser.close();
