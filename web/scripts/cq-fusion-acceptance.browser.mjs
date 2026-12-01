import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium } from "playwright";

const origin = process.env.CQ_DEMO_URL ?? "http://127.0.0.1:8000";
const chrome =
  process.env.BROWSER_EXECUTABLE ?? "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const out = resolve(process.env.CQ_EVIDENCE ?? "../engineering/outputs/cq-acceptance");

const browser = await chromium.launch({ executablePath: chrome });
const page = await browser.newPage({ viewport: { width: 1520, height: 1000 }, reducedMotion: "reduce" });
const pageErrors = [];
const consoleErrors = [];
page.on("pageerror", e => pageErrors.push(e.message));
page.on("console", m => { if (m.type() === "error") consoleErrors.push(m.text()); });
const badResponses = [];
page.on("response", r => { if (r.status() >= 400) badResponses.push({ status: r.status(), url: r.url() }); });

const results = [];
function record(name, ok, detail = "") {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} · ${name}${detail ? " · " + detail : ""}`);
}
async function shot(name) {
  await page.screenshot({ path: resolve(out, `${name}.png`), fullPage: false });
}
async function expectButton(name) {
  const btn = page.getByRole("button", { name, exact: true }).first();
  await btn.waitFor({ state: "visible" });
  return btn;
}
async function selectPipe(pipeId) {
  // Asset directory -> pipe list -> filter by id -> click the row.
  await (await expectButton("资产目录")).click();
  const search = page.getByLabel("搜索试点资产");
  await search.fill(pipeId);
  const row = page.locator("button.cq-list-row", { hasText: pipeId }).first();
  await row.waitFor();
  await row.click();
  await search.fill("");
}
async function runScenario(pipeId, a, b, window) {
  await selectPipe(pipeId);
  await page.getByLabel("方案 A 恢复小时").fill(String(a));
  await page.getByLabel("方案 B 恢复小时").fill(String(b));
  await page.getByLabel("共同评价窗口小时").fill(String(window));
  await (await expectButton("计算并比较")).click();
  await page.locator("section[aria-label='推演结果']").waitFor();
}

try {
  await mkdir(out, { recursive: true });

  // ---------- City first screen ----------
  await page.goto(origin + "/#/gas", { waitUntil: "networkidle" });
  await page.getByTestId("gas-gis-view").waitFor();
  await expectButton("聚焦主城");
  await shot("01-city");
  record("全市首屏 GIS 与聚焦主城入口", true);

  // ---------- Focus main city ----------
  await (await expectButton("聚焦主城")).click();
  await page.getByText("渝中区 · 本地试点").waitFor();
  await expectButton("新东福花园");
  const mainStatus = page.locator("span.cq-status").first();
  await mainStatus.waitFor();
  assert.match(await mainStatus.innerText(), /26\s*节点\s*\/\s*29\s*管段/);
  await shot("02-main");
  record("主城 26 节点 / 29 管段", true);

  // ---------- Solver research baseline through the UI ----------
  await selectPipe("M-P03");
  await (await expectButton("监测预警")).click();
  await (await expectButton("计算工况回放")).click();
  await page.locator("p", { hasText: "模型计算" }).waitFor({ timeout: 60000 });
  const baselineText = await page.locator("p", { hasText: "模型计算" }).innerText();
  record("研究模型真实工况回放（pandapipes）", /bar\(g\)/.test(baselineText), baselineText.slice(0, 80));
  await shot("03-baseline");

  // ---------- Main: no new disconnection ----------
  await runScenario("M-P03", 4, 8, 24);
  let body = await page.locator("section[aria-label='推演结果']").innerText();
  record("主城无新增断连情景", /新增断连\s*0\s*节点/.test(body) && /影响\s*0\/26/.test(body));

  // ---------- Main: with new disconnection ----------
  await runScenario("M-P10", 4, 8, 24);
  body = await page.locator("section[aria-label='推演结果']").innerText();
  record(
    "主城新增断连情景（17 节点）",
    /新增断连\s*17\s*节点/.test(body) && /影响\s*17\/26/.test(body) && /居民估算不适用/.test(body),
  );
  await shot("04-main-outage");

  // ---------- Enter site ----------
  await (await expectButton("新东福花园")).click();
  await page.getByText("渝中区 · 本地试点").waitFor();
  await expectButton("返回主城");
  const siteStatus = page.locator("span.cq-status").first();
  assert.match(await siteStatus.innerText(), /19\s*节点\s*\/\s*19\s*管段/);
  await shot("05-site");
  record("小区 19 节点 / 19 管段", true);

  // ---------- Site: with new disconnection + residents ----------
  await runScenario("B-P11", 4, 8, 24);
  body = await page.locator("section[aria-label='推演结果']").innerText();
  const residentsOk =
    /新增断连\s*1\s*节点/.test(body) &&
    /影响\s*1\/12\s*建筑/.test(body) &&
    /估算受影响居民\s*4\s*人/.test(body) &&
    /居民·小时/.test(body);
  record("小区断连与居民估算（4 人）", residentsOk);
  // Expand the provenance details.
  const details = page.locator("section[aria-label='推演结果'] details").last();
  await details.locator("summary").click();
  const detailText = await details.innerText();
  record(
    "居民估算口径与来源（26 家庭 / 52 居民）",
    /26\s*个家庭\s*\/\s*52\s*位居民/.test(detailText),
    detailText.replace(/\s+/g, " ").slice(0, 100),
  );
  await shot("06-site-outage");

  // ---------- Site: no new disconnection ----------
  await runScenario("B-P01", 4, 8, 24);
  body = await page.locator("section[aria-label='推演结果']").innerText();
  record("小区无新增断连情景", /新增断连\s*0\s*节点/.test(body) && /影响\s*0\/12/.test(body));

  // ---------- Illegal parameters: framework 422 and business-rule 409, both surfaced ----------
  async function reject(a, b, window) {
    await selectPipe("B-P11");
    await page.getByLabel("方案 A 恢复小时").fill(String(a));
    await page.getByLabel("方案 B 恢复小时").fill(String(b));
    await page.getByLabel("共同评价窗口小时").fill(String(window));
    await (await expectButton("计算并比较")).click();
    const statusMsg = page.locator("p[role='status']").first();
    await statusMsg.waitFor();
    return statusMsg.innerText();
  }
  const outOfRange = await reject(999, 8, 24); // exceeds Query le=168 -> 422
  record("超范围参数被框架拒绝（422，无结果）", /推演未完成/.test(outOfRange), outOfRange);
  const ruleBreak = await reject(20, 4, 10); // a > window, both within range -> 409
  record("业务规则冲突被拒绝（409，无结果）", /推演未完成/.test(ruleBreak), ruleBreak);

  // ---------- Back navigation ----------
  await (await expectButton("返回主城")).click();
  await expectButton("新东福花园");
  await (await expectButton("返回重庆全市")).click();
  await expectButton("聚焦主城");
  await shot("07-back-to-city");
  record("返回路径（小区→主城→全市）", true);

  // ---------- Error surface ----------
  record("无未捕获页面脚本错误", pageErrors.length === 0, pageErrors.join(" | ").slice(0, 120));
  const expected = r =>
    /data-m2\/datasets/.test(r.url) ||
    (/research-pilot\/cq\/[^/]+\/scenario/.test(r.url) && (r.status === 422 || r.status === 409));
  const unexpectedBad = badResponses.filter(r => !expected(r));
  record(
    "异常响应均为已知降级或预期校验拒绝",
    unexpectedBad.length === 0,
    JSON.stringify(badResponses),
  );

  await writeFile(
    resolve(out, "cq-acceptance-results.json"),
    JSON.stringify({ origin, results, pageErrors, consoleErrors, badResponses }, null, 2),
  );
} finally {
  await browser.close();
}

const failed = results.filter(r => !r.ok);
console.log(`\nTOTAL ${results.length} · FAIL ${failed.length}`);
if (failed.length) process.exitCode = 1;
