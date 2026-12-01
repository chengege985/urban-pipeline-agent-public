import { chromium } from "playwright";

const origin = "http://127.0.0.1:8000";
const chrome = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const browser = await chromium.launch({ executablePath: chrome });
const page = await browser.newPage({ viewport: { width: 1520, height: 1000 } });

page.on("pageerror", e => {
  console.log("PAGEERROR.log:", JSON.stringify(e.log));
});
page.on("requestfailed", r => {
  console.log("REQFAILED:", r.url().slice(0, 140), "|", r.failure()?.errorText);
});
page.on("response", r => {
  if (r.status() >= 400) console.log("BADRESP:", r.status(), r.url().slice(0, 140));
});

await page.goto(origin + "/#/gas", { waitUntil: "networkidle" });
const btn = page.getByRole("button", { name: "聚焦主城", exact: true }).first();
await btn.waitFor();
await btn.click();
await page.waitForTimeout(9000);
await browser.close();
console.log("done");
