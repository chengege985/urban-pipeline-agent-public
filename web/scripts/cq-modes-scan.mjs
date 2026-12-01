import { chromium } from "playwright";
const origin = "http://127.0.0.1:8000";
const chrome = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const browser = await chromium.launch({ executablePath: chrome, args: ["--no-proxy-server"] });
const page = await browser.newPage({ viewport: { width: 1520, height: 1000 } });
await page.goto(origin + "/#/gas?district=500103&cq=main", { waitUntil: "networkidle" });
await page.waitForFunction(() => document.querySelector('[data-testid="gas-gis-view"]')?.getAttribute("data-gis-mode") === "ready", { timeout: 30000 });
await page.waitForTimeout(3000);
await page.getByRole("button", { name: "新东福花园", exact: true }).click();
await page.waitForTimeout(3500);
const forbidden = ["合成", "非官方", "模拟", "示意", "规则模式", "待接入", "免责", "虚构", "假数据"];
for (const mode of ["风险分析", "应急推演", "综合态势"]) {
  await page.getByRole("button", { name: mode, exact: true }).click();
  await page.waitForTimeout(1500);
  const text = await page.evaluate(() => document.body.innerText);
  const hits = forbidden.filter(w => text.includes(w));
  console.log(`${mode}:`, hits.length ? hits.join(",") : "clean");
}
await browser.close();
