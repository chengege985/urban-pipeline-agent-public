import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium } from "playwright";

const base = new URL(process.env.GAS_UI_BASE_URL ?? "http://127.0.0.1:24673");
const evidence = resolve("../docs/evidence/gas-product-exec-02");
const browserExecutable = process.env.BROWSER_EXECUTABLE;
await mkdir(evidence, { recursive: true });

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

async function json(path) {
  const response = await fetch(new URL(path, base), { signal: AbortSignal.timeout(30_000) });
  assert.equal(response.status, 200, path);
  return response.json();
}

async function screenshot(page, name) {
  const path = resolve(evidence, name);
  await page.screenshot({ path });
  return { name, sha256: sha256(await readFile(path)) };
}

async function waitForQwen() {
  const deadline = Date.now() + 10 * 60 * 1000;
  while (Date.now() < deadline) {
    const health = await json("/api/v1/gas/engineering/agent/health");
    if (health.model_status === "ready") return health;
    await new Promise((resolveWait) => setTimeout(resolveWait, 4_000));
  }
  throw new Error("Qwen did not become ready within 10 minutes");
}

const build = await json("/api/preview/build-identity.json");
const runtime = await json("/api/v1/gas/engineering/runtime-identity");
const health = await waitForQwen();
assert.equal(build.sourceCommit, runtime.source_commit);
assert.equal(build.sourceTree, runtime.source_tree);
assert.equal(build.contractSha256, runtime.contract_sha256);

const browser = await chromium.launch({ headless: true, executablePath: browserExecutable });
const report = {
  build,
  runtime,
  health,
  screenshots: [],
  checks: {},
  consoleErrors: [],
  failedResponses: [],
  expectedFallbacks: [],
};

try {
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
  page.on("pageerror", (error) => report.consoleErrors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error" && !message.text().includes("405 (Not Allowed)")) {
      report.consoleErrors.push(message.text().slice(0, 500));
    }
  });
  page.on("response", (response) => {
    if (response.status() < 400) return;
    if (response.url().includes("/_AMapService/v3/log/init")) return;
    if (response.status() === 405
      && new URL(response.url()).pathname === "/api/v1/gas/engineering/agent/query") {
      report.expectedFallbacks.push({ status: 405, url: response.url(), next: "read-only GET" });
      return;
    }
    report.failedResponses.push({ status: response.status(), url: response.url() });
  });

  await page.goto(new URL("/#/gas", base).href, { waitUntil: "networkidle", timeout: 120_000 });
  await page.getByTestId("gas-page").waitFor({ timeout: 120_000 });
  const cockpitText = await page.getByTestId("gas-page").innerText();
  report.checks.cockpit = {
    assets: /资产总数\s+(\d+)/.exec(cockpitText)?.[1] ?? "unknown",
    identity: await page.getByTestId("gas-build-identity").getAttribute("data-identity-state"),
    centralView: await page.getByTestId("gas-central-view").getAttribute("data-central-view"),
  };
  assert.equal(report.checks.cockpit.assets, "158");
  report.screenshots.push(await screenshot(page, "cockpit-1920x1080.png"));

  await page.getByRole("button", { name: "重庆GIS", exact: true }).click();
  await page.getByTestId("gas-gis-view").waitFor({ timeout: 60_000 });
  await page.locator('select[aria-label="选择重庆行政区县"]').selectOption("500157");
  await page.getByTestId("gas-district-panel").waitFor({ timeout: 60_000 });
  report.checks.gis = {
    district: await page.getByTestId("gas-district-panel").getAttribute("data-district-id"),
    text: (await page.getByTestId("gas-district-panel").innerText()).slice(0, 500),
  };
  report.screenshots.push(await screenshot(page, "gis-liangjiang-1920x1080.png"));
  await page.getByRole("button", { name: "返回重庆全市", exact: true }).click();

  await page.getByRole("button", { name: "合成拓扑", exact: true }).click();
  await page.getByTestId("gas-topology-view").waitFor({ timeout: 60_000 });
  await page.locator(".gas-topology-node").first().waitFor();
  await page.getByTestId("gas-spatial-mode-3d").click();
  await page.locator('[data-testid="gas-synthetic-spatial-stage"][data-spatial-mode="3d"]').waitFor();
  report.checks.topology = {
    mode: await page.getByTestId("gas-synthetic-spatial-stage").getAttribute("data-spatial-mode"),
    topologyNodes: await page.locator(".gas-topology-node").count(),
    topologyEdges: await page.locator(".gas-topology-edge").count(),
    edges: await page.locator("[data-edge-id]").count(),
    nodes: await page.locator("[data-node-id]").count(),
  };
  assert.equal(report.checks.topology.topologyNodes, 54);
  assert.equal(report.checks.topology.topologyEdges, 73);
  assert.equal(report.checks.topology.edges, 73);
  assert.equal(report.checks.topology.nodes, 54);
  report.screenshots.push(await screenshot(page, "topology-3d-1920x1080.png"));

  await page.locator('button[data-topic="research"]').click();
  await page.getByTestId("gas-public-data-workbench").waitFor({ timeout: 60_000 });
  await page.getByTestId("gas-phmsa-workbench").waitFor();
  await page.getByText("匹配记录", { exact: true }).waitFor({ timeout: 120_000 });
  assert.match(await page.getByTestId("gas-phmsa-workbench").innerText(), /32587/);
  report.checks.phmsa = {
    records: 32587,
    years: 57,
    evidenceCards: await page.getByTestId("gas-public-evidence").count(),
  };
  report.screenshots.push(await screenshot(page, "research-phmsa-1920x1080.png"));

  await page.getByRole("button", { name: "Dryad 实验回放", exact: true }).click();
  await page.getByTestId("gas-dryad-workbench").waitFor();
  await page.getByText(/时间列 .*返回/).waitFor({ timeout: 180_000 });
  const dryadText = await page.getByTestId("gas-dryad-workbench").innerText();
  assert.match(dryadText, /数据集本地/);
  assert.match(dryadText, /时区 unverified/);
  report.checks.dryad = {
    rows: await page.locator('[data-testid="gas-dryad-workbench"] tbody tr').count(),
    conditionsVisible: dryadText.includes("泄漏埋深 / m"),
    timeBasisVisible: dryadText.includes("dataset_local_unverified"),
  };
  report.screenshots.push(await screenshot(page, "research-dryad-1920x1080.png"));

  await page.getByRole("button", { name: "GasLib 工程基准", exact: true }).click();
  await page.getByTestId("gas-gaslib-workbench").waitFor();
  await page.getByTestId("gas-gaslib-topology").waitFor({ timeout: 180_000 });
  await page.getByTestId("gas-gaslib-boundaries").waitFor();
  await page.getByTestId("gas-gaslib-validation-status").waitFor();
  report.checks.gaslib = {
    instance: await page.locator(".gas-public-select select").inputValue(),
    topologyLines: await page.locator('[data-testid="gas-gaslib-topology"] line').count(),
    engineeringStatus: await page.getByTestId("gas-gaslib-validation-status").innerText(),
  };
  assert.match(report.checks.gaslib.engineeringStatus, /unavailable/);
  report.screenshots.push(await screenshot(page, "research-gaslib-1920x1080.png"));

  await page.getByRole("button", { name: /智能助手/ }).first().click();
  await page.getByTestId("gas-assistant-state").waitFor();
  const input = page.getByLabel("燃气自然语言输入");
  await input.fill("查询 K-003 管段属性及关联事件");
  await page.getByRole("button", { name: "发送查询", exact: true }).click();
  await page.getByTestId("gas-agent-result").waitFor({ timeout: 90_000 });
  const result = page.getByTestId("gas-agent-result");
  const resultText = await result.innerText();
  assert.match(resultText, /event\.query/);
  assert.match(resultText, /asset\.query/);
  assert.match(resultText, /Qwen3\.8-27B/);
  report.checks.assistant = {
    requestId: await result.getAttribute("data-request-id"),
    resultText: resultText.slice(0, 3000),
  };
  report.screenshots.push(await screenshot(page, "assistant-k003-1920x1080.png"));

  await input.fill("结合来源许可解释 PHMSA 历史事故原因统计");
  await page.getByRole("button", { name: "发送查询", exact: true }).click();
  await page.waitForFunction(() => {
    const value = document.querySelector('[data-testid="gas-agent-result"]')?.textContent ?? "";
    return value.includes("phmsa.analytics.query") && value.includes("knowledge.query");
  }, undefined, { timeout: 90_000 });
  report.checks.assistantPublic = {
    requestId: await result.getAttribute("data-request-id"),
    resultText: (await result.innerText()).slice(0, 3000),
  };
  report.screenshots.push(await screenshot(page, "assistant-phmsa-1920x1080.png"));

  await input.fill("查询K-001管段属性并比较推演两案的取舍");
  await page.getByRole("button", { name: "发送查询", exact: true }).click();
  await page.waitForFunction(() => {
    const value = document.querySelector('[data-testid="gas-agent-result"]')?.textContent ?? "";
    return value.includes("cuv.query") && value.includes("asset.query")
      && value.includes("Qwen3.8-27B");
  }, undefined, { timeout: 90_000 });
  report.checks.assistantCuv = {
    requestId: await result.getAttribute("data-request-id"),
    resultText: (await result.innerText()).slice(0, 3000),
  };
  report.screenshots.push(await screenshot(page, "assistant-cuv-1920x1080.png"));

  await page.setViewportSize({ width: 1280, height: 720 });
  await page.waitForTimeout(300);
  report.checks.responsive1280 = await page.evaluate(() => ({
    innerWidth,
    scrollWidth: document.documentElement.scrollWidth,
  }));
  assert(report.checks.responsive1280.scrollWidth <= report.checks.responsive1280.innerWidth + 1);

  await writeFile(
    resolve(evidence, "browser-results.json"),
    `${JSON.stringify(report, null, 2)}\n`,
    "utf8",
  );
  await writeFile(
    resolve(evidence, "qwen-multitool-trace.json"),
    `${JSON.stringify([
      {
        question: "查询 K-003 管段属性及关联事件",
        request_id: report.checks.assistant.requestId,
        result: report.checks.assistant.resultText,
      },
      {
        question: "结合来源许可解释 PHMSA 历史事故原因统计",
        request_id: report.checks.assistantPublic.requestId,
        result: report.checks.assistantPublic.resultText,
      },
      {
        question: "查询K-001管段属性并比较推演两案的取舍",
        request_id: report.checks.assistantCuv.requestId,
        result: report.checks.assistantCuv.resultText,
      },
    ], null, 2)}\n`,
    "utf8",
  );
  console.log(JSON.stringify({
    sourceCommit: report.build.sourceCommit,
    sourceTree: report.build.sourceTree,
    checks: Object.keys(report.checks),
    screenshots: report.screenshots.length,
    qwen: report.health.model_status,
  }));
} finally {
  await browser.close();
}
