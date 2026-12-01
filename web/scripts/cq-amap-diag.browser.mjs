import { chromium } from "playwright";

const origin = "http://127.0.0.1:8000";
const chrome = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const browser = await chromium.launch({ executablePath: chrome });
const page = await browser.newPage({ viewport: { width: 1520, height: 1000 } });

page.on("pageerror", e => {
  console.log("PAGEERROR keys:", Object.getOwnPropertyNames(e));
  console.log("  name:", e.name);
  console.log("  message:", e.message);
  console.log("  stack:", (e.stack || "").split("\n").slice(0, 4).join("\n    "));
  console.log("  toString:", String(e));
});
page.on("console", m => {
  if (m.type() === "error") console.log("CONSOLE.ERROR:", m.text().slice(0, 200));
});

await page.goto(origin + "/#/gas", { waitUntil: "networkidle" });
const btn = page.getByRole("button", { name: "聚焦主城", exact: true }).first();
await btn.waitFor();
await btn.click();
await page.waitForTimeout(8000);
await browser.close();
console.log("diagnostic done");
