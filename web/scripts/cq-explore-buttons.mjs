import { chromium } from "playwright";

const origin = "http://127.0.0.1:8000";
const chrome = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const browser = await chromium.launch({ executablePath: chrome, args: ["--no-proxy-server"] });
const page = await browser.newPage({ viewport: { width: 1520, height: 1000 } });
await page.goto(origin + "/#/gas", { waitUntil: "domcontentloaded" });
await page.waitForTimeout(9000);
await page.getByRole("button", { name: "聚焦主城" }).click().catch(() => {});
await page.waitForTimeout(7000);
const names = await page.getByRole("button").evaluateAll((btns) => btns.map((b) => b.innerText.trim()).filter(Boolean));
console.log("buttons after entering main:\n", names.join("\n"));
await browser.close();
