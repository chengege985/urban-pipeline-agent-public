import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { chromium } from "playwright";

const origin = "http://127.0.0.1:8000";
const chrome = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const out = resolve("../engineering/outputs/cq-final-verify");
mkdirSync(out, { recursive: true });

const browser = await chromium.launch({ executablePath: chrome, args: ["--no-proxy-server"] });
const page = await browser.newPage({ viewport: { width: 1520, height: 1000 }, reducedMotion: "reduce" });

const report = [];
const log = (k, v) => { report.push(`${k}: ${v}`); console.log(`${k}: ${v}`); };

// Enter main then drill into site.
await page.goto(origin + "/#/gas?district=500103&cq=main", { waitUntil: "networkidle" });
await page.waitForFunction(() => document.querySelector('[data-testid="gas-gis-view"]')?.getAttribute("data-gis-mode") === "ready", { timeout: 30000 });
await page.waitForTimeout(3500);
await page.getByRole("button", { name: "新东福花园", exact: true }).click();
await page.waitForTimeout(4000);
await page.screenshot({ path: resolve(out, "01-site-overview.png"), fullPage: false });

// Monitoring tab: ensure it is active and feed rows exist.
const list = page.getByRole("list", { name: "监测预警列表" });
await list.waitFor({ timeout: 15000 });
const allCount = await page.locator(".gas-alert-item").count();
log("all feed rows", allCount);

// Filter exceedance.
await page.getByRole("button", { name: "越限", exact: true }).click();
await page.waitForTimeout(500);
const exceedCount = await page.locator(".gas-alert-item").count();
log("exceedance rows", exceedCount);
await page.screenshot({ path: resolve(out, "02-exceedance.png") });

// Filter missing.
await page.getByRole("button", { name: "缺测", exact: true }).click();
await page.waitForTimeout(500);
const missingCount = await page.locator(".gas-alert-item").count();
log("missing rows", missingCount);
await page.screenshot({ path: resolve(out, "03-missing.png") });

// Back to all and click first row to drill down.
await page.getByRole("button", { name: "分类", exact: true }).click();
await page.waitForTimeout(500);
await page.locator(".gas-alert-row").first().click();
await page.waitForTimeout(2500);
await page.screenshot({ path: resolve(out, "04-drilldown.png") });

// Right panel: real-time monitoring block.
const rt = page.getByRole("region", { name: "实时监测" });
const hasRt = await rt.count();
log("real-time monitoring block", hasRt);
if (hasRt) {
  const rtText = await rt.innerText();
  log("real-time text", rtText.replace(/\n/g, " | ").slice(0, 220));
}

// Evidence details block.
const evidence = page.getByText("数据来源与核验证据");
const hasEvidence = await evidence.count();
log("evidence block", hasEvidence);

// Forbidden wording scan over visible body text.
const bodyText = await page.evaluate(() => document.body.innerText);
const forbidden = ["合成", "非官方", "模拟", "示意", "规则模式", "待接入", "partial", "本图只有", "免责", "虚构", "假数据"];
const hits = forbidden.filter(w => bodyText.includes(w));
log("forbidden wording hits", hits.length ? hits.join(",") : "none");

// Map node labels present (vector): count node labels in the gis overlay.
const nodeLabels = await page.locator(".cq-node-label").count();
log("gis node labels", nodeLabels);

// Switch to satellite and capture.
const satBtn = page.getByRole("button", { name: "卫星图", exact: true });
if (await satBtn.count()) {
  await satBtn.click();
  await page.waitForTimeout(6000);
  await page.screenshot({ path: resolve(out, "05-site-satellite.png") });
}

await browser.close();
console.log("--- REPORT ---");
console.log(report.join("\n"));
console.log("done");
