import { chromium } from "playwright";

const origin = "http://127.0.0.1:8000";
const chrome = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const browser = await chromium.launch({ executablePath: chrome });
const page = await browser.newPage({ viewport: { width: 1520, height: 1000 } });

page.on("response", r => {
  const status = r.status();
  if (status >= 400) console.log(status, r.request().method(), r.url());
});
page.on("requestfailed", r => console.log("FAILED", r.url(), r.failure()?.errorText));

await page.goto(origin + "/#/gas", { waitUntil: "networkidle" });
await page.getByRole("button", { name: "聚焦主城", exact: true }).click();
await page.getByText("渝中区 · 本地试点").waitFor();
await page.waitForTimeout(2000);
await browser.close();
