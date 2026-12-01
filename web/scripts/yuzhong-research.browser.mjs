import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium } from "playwright";

const origin = process.env.YUZHONG_PREVIEW_URL ?? "http://127.0.0.1:5181";
const api = "/api/v1/gas/engineering/research-pilot";
const out = resolve(process.env.YUZHONG_BROWSER_EVIDENCE ?? "../engineering/outputs/yuzhong");
const browser = await chromium.launch({ executablePath: process.env.BROWSER_EXECUTABLE });
const page = await browser.newPage({ viewport: { width: 1520, height: 1000 }, reducedMotion: "reduce" });
const errors = [];
page.on("pageerror", error => errors.push(error.message));
const pilot = page.getByTestId("yuzhong-research-pilot");
const fieldMap = page.getByTestId("research-field-map");
const sourcePanels = page.getByTestId("research-source-panels");
const scenario = page.getByTestId("research-scenario");

try {
  await page.goto(origin + "/#/gas?map=gis&district=500103");
  const gis = page.getByTestId("gas-gis-view");
  await gis.getByRole("button", { name: "公开数据试点", exact: true }).click();
  await pilot.getByRole("heading", { name: "渝中区公开数据试点", exact: true }).waitFor();
  await page.getByTestId("research-model-map").waitFor();
  assert.equal(await page.locator("[data-testid=research-model-map] [data-pipe]").count(), 2559);

  async function select(pipe) {
    await pilot.getByLabel("模型管段").selectOption(pipe);
    await fieldMap.getByRole("heading", { name: `${pipe} · 项目字段映射` }).waitFor();
  }

  await select("p-399");
  assert.match(await fieldMap.getByRole("row", { name: /G02/ }).innerText(), /PE/);
  assert.match(await fieldMap.getByRole("row", { name: /G04/ }).innerText(), /不可用/);
  assert.match(await fieldMap.getByRole("row", { name: /G09/ }).innerText(), /类别参考/);
  assert.match(await sourcePanels.innerText(), /111,120 \/ 509,763/);
  assert.match(await sourcePanels.innerText(), /36,719 \/ 196,317/);
  assert.match(await sourcePanels.innerText(), /MAIN_PE · 专属统计不可用/);
  const sourceEvidence = sourcePanels.locator("details").first();
  await sourceEvidence.locator("summary").click();
  await sourceEvidence.getByRole("link", { name: "NTSB 官方事故报告" }).waitFor();
  await mkdir(out, { recursive: true });
  await fieldMap.screenshot({ path: resolve(out, "yuzhong-field-mapping.png") });
  await pilot.getByRole("heading", { name: "渝中区公开数据试点", exact: true }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: resolve(out, "yuzhong-model-map.png") });

  async function run(pipe) {
    await select(pipe);
    await scenario.getByRole("button", { name: "生成研究草案", exact: true }).click();
    const confirm = scenario.getByRole("button", { name: "确认并运行模型", exact: true });
    await confirm.waitFor();
    const pending = page.waitForResponse(r => new URL(r.url()).pathname === api + "/run", { timeout: 90000 });
    await confirm.click();
    const response = await pending;
    assert.equal(response.status(), 200);
    const run = await response.json();
    assert.equal(run.execution_status, "completed", JSON.stringify(run.errors));
    assert.equal(run.input.target_pipe_id, pipe);
    assert.ok(run.stages.every(row => row.hydraulics.status === "ok" && row.hydraulics.mass_balance_error_kg_s <= 1e-6));
    await scenario.getByText(/结果哈希/).waitFor();
    return run;
  }

  const outage = await run("p-399");
  assert.deepEqual(outage.stages.map(row => row.reachable_load_points), [1506, 1505, 1506]);
  assert.equal(outage.stages[1].newly_disconnected_demand_kg_s, 0.000051613333333);
  await scenario.getByRole("button", { name: /恢复原模型/ }).click();
  await scenario.getByText("恢复输入与拓扑已核验，与基准一致。").waitFor();
  await scenario.screenshot({ path: resolve(out, "yuzhong-restoration.png") });
  const alternative = await run("p-359");
  assert.deepEqual(alternative.stages.map(row => row.reachable_load_points), [1506, 1506, 1506]);
  const compare = page.getByTestId("research-compare");
  await compare.getByLabel("参考情景 A").selectOption(outage.result_sha256);
  await compare.getByLabel("比较情景 B").selectOption(alternative.result_sha256);
  await compare.getByRole("button", { name: "比较情景", exact: true }).click();
  assert.match(await page.getByTestId("research-comparison-result").innerText(), /新增断连变化 -1/);

  const requests = [];
  page.on("request", r => requests.push(new URL(r.url()).pathname));
  await page.goto(origin + "/#/gas?district=500103&topic=research-pilot");
  await page.reload();
  await page.getByTestId("research-model-map").waitFor();
  assert.ok(!requests.some(path => path.startsWith("/api/v1/gas/cases/") || path.includes("/data-m2/")));
  assert.deepEqual(errors, []);
  const evidence = { modelPipes: 2559, mappedPipe: "p-399", syntheticRequests: 0, runs: [outage, alternative].map(run => ({
    target: run.input.target_pipe_id, result_sha256: run.result_sha256,
    reachable: run.stages.map(row => row.reachable_load_points), massBalance: run.stages.map(row => row.hydraulics.mass_balance_error_kg_s),
    restored: run.restoration,
  })) };
  await writeFile(resolve(out, "yuzhong-browser-results.json"), JSON.stringify(evidence, null, 2));
  console.log(JSON.stringify(evidence));
} finally {
  await browser.close();
}
