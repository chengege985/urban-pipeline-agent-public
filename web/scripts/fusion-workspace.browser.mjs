import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium } from "playwright";

const site = process.env.FUSION_FRONTEND_URL ?? "http://127.0.0.1:5176";
const api = new URL("/api/v1/gas/public-data/fusion/", process.env.FUSION_BACKEND_URL ?? "http://127.0.0.1:18106").href;
const out = resolve(process.env.FUSION_BROWSER_EVIDENCE ?? "../engineering/outputs/fusion");
const browser = await chromium.launch({ executablePath: process.env.BROWSER_EXECUTABLE });
const page = await browser.newPage({ viewport: { width: 1600, height: 1050 }, reducedMotion: "reduce" });
page.setDefaultTimeout(18000);
const errors = [];
page.on("pageerror", error => errors.push(error.message));
const coverage = [];
const select = page.getByTestId("gas-dataset-switcher");
const asset = page.getByTestId("fusion-asset");
const scenario = page.getByTestId("fusion-scenario");
const stages = page.getByTestId("fusion-stages");
const current = page.getByTestId("fusion-current-stage");
const generate = scenario.getByRole("button", { name: "生成研究草案" });
const confirm = scenario.getByRole("button", { name: "确认并执行研究情景" });
const selectPreset = id => scenario.getByRole("button", { name: new RegExp(`${id}$`) }).click();

async function backendPost(path, data, expected) {
  const result = await page.request.post(api + path, { data });
  assert.equal(result.status(), expected, await result.text());
  return result.json();
}

async function run(id) {
  await selectPreset(id);
  await asset.getByRole("heading", { name: `Schutterwald · ${id}` }).waitFor();
  await generate.click();
  await scenario.getByText("待确认 · 尚未执行").waitFor();
  const response = page.waitForResponse(r => r.url() === api + "run" && r.request().method() === "POST", { timeout: 90000 });
  await confirm.click();
  const result = await response;
  assert.ok(result.ok(), await result.text());
  const data = await result.json();
  assert.equal(data.execution_status, "completed");
  assert.equal(data.confirmation.confirmed, true);
  assert.equal(data.input.target_pipe_id, id);
  await scenario.getByText("研究情景已完成").waitFor();
  return data;
}

try {
  await page.goto(site + "/#/gas");
  await select.selectOption("fusion");
  const overview = await (await page.request.get(api + "overview")).json();
  assert.deepEqual([overview.counts.pipes, overview.counts.pipe_cohorts, overview.counts.historical_cohort_stats,
    overview.counts.accident_cases, overview.counts.case_topics, overview.counts.case_evidence], [2559, 3, 4, 1, 6, 10]);
  await page.getByTestId("fusion-summary").getByText("2,559", { exact: true }).waitFor();
  const mapPipe = page.locator('[data-edge-id="p-399"]');
  await mapPipe.waitFor();
  await mapPipe.press("Enter");
  await asset.getByRole("heading", { name: "Schutterwald · p-399" }).waitFor();
  const text = await asset.innerText();
  for (const expected of ["111,120 / 509,763", "36,719 / 196,317", "36,719 / 111,120", "专属历史统计不可用", "安装年\n未知"]) {
    assert.ok(text.includes(expected), text);
  }
  const knowledge = asset.getByTestId("fusion-knowledge");
  await knowledge.locator("summary").first().click();
  assert.match(await knowledge.getByRole("link", { name: "NTSB 官方事故报告" }).getAttribute("href"), /ntsb\.gov/);
  await page.getByRole("button", { name: "PHMSA 历史风险参考", exact: true }).click();
  const history = page.getByRole("dialog");
  await history.getByLabel("参考类别").selectOption("SERVICE");
  await history.getByText(/398,643 \/ 509,763/).waitFor();
  assert.match(await history.innerText(), /159,598 \/ 196,317/);
  assert.match(await history.innerText(), /159,598 \/ 398,643/);
  await page.keyboard.press("Escape");
  coverage.push("three-source asset detail, MAIN/SERVICE denominators, PE unavailable, NTSB link, null installation year");

  const old = { pipe: "p-399", cohort: "MAIN", model_version: "stale", fusion_snapshot_sha256: overview.stable_sha256, mode: "topology" };
  await backendPost("draft", old, 409);
  const model = overview.snapshots.find(item => item.model_file_sha256);
  const pending = await backendPost("draft", { ...old, model_version: model.version }, 200);
  await backendPost("run", { draft_id: pending.draft_id, draft_sha256: pending.draft_sha256, confirmed: false }, 409);
  coverage.push("stale version and missing confirmation rejected");

  const first = await run("p-399");
  assert.deepEqual(first.stages.map(stage => stage.reachable_load_points), [1506, 1505, 1506]);
  assert.equal(first.stages[1].newly_disconnected_demand_kg_s, 0.000051613333333);
  await current.getByText("1,505", { exact: true }).waitFor();
  await stages.getByRole("button", { name: /恢复原始模型/ }).click();
  await current.getByText("恢复输入和可达拓扑与基准一致。").waitFor();
  await current.getByText("1,506", { exact: true }).waitFor();
  await mkdir(out, { recursive: true });
  await page.screenshot({ path: resolve(out, "fusion-06-browser-restored.png"), fullPage: true });
  const second = await run("p-359");
  assert.deepEqual(second.stages.map(stage => stage.reachable_load_points), [1506, 1506, 1506]);
  await page.getByRole("button", { name: "已完成情景对比", exact: true }).click();
  const comparison = page.getByTestId("fusion-comparison");
  await comparison.getByLabel("基准参考情景 A").selectOption(first.result_sha256);
  await comparison.getByLabel("比较情景 B").selectOption(second.result_sha256);
  const comparisonResponse = page.waitForResponse(r => r.url() === api + "compare" && r.request().method() === "POST");
  await comparison.getByRole("button", { name: "比较两个情景" }).click();
  const compared = await (await comparisonResponse).json();
  assert.equal(compared.second_minus_first.newly_disconnected_load_points, -1);
  await comparison.getByText("流量最大绝对变化").waitFor();
  await page.screenshot({ path: resolve(out, "fusion-06-browser-comparison.png"), fullPage: true });
  await page.keyboard.press("Escape");
  coverage.push("two real steady-state runs, restoration and common hydraulic comparison");

  // Hold a genuine response until a newer selection has already rendered.
  let release;
  const held = new Promise(resolve => { release = resolve; });
  let entered;
  const reached = new Promise(resolve => { entered = resolve; });
  const pattern = "**/fusion/asset/p-399";
  await page.route(pattern, async route => {
    const reply = await route.fetch();
    entered();
    await held;
    await route.fulfill({ response: reply }).catch(() => {});
  }, { times: 1 });
  await selectPreset("p-399");
  await reached;
  await selectPreset("p-359");
  await asset.getByRole("heading", { name: "Schutterwald · p-359" }).waitFor();
  release();
  await page.unrouteAll({ behavior: "wait" });
  assert.equal(await asset.getByRole("heading", { name: "Schutterwald · p-399" }).count(), 0);
  assert.equal(await current.count(), 0);
  await select.selectOption("schutterwald");
  await page.getByRole("heading", { name: "配气管段故障演练" }).waitFor();
  await select.selectOption("charlottesville");
  assert.equal(await page.getByTestId("fusion-summary").count(), 0);
  await select.selectOption("sicily_transmission");
  await page.getByRole("button", { name: /智能助手/ }).filter({ hasText: "西西里 CUV" }).waitFor();
  await select.selectOption("fusion");
  await page.getByTestId("fusion-summary").getByText("2,559", { exact: true }).waitFor();
  assert.equal(await current.count(), 0);
  coverage.push("late-response isolation and existing workspace switching");
  assert.deepEqual(errors, []);
  await writeFile(resolve(out, "fusion-06-browser-results.json"), JSON.stringify({ coverage, overview: overview.counts,
    runs: [first, second].map(result => ({ target: result.input.target_pipe_id, snapshot: result.input.fusion_snapshot_sha256,
      version: result.input.model_version, result_sha256: result.result_sha256, restoration: result.restoration,
      stages: result.stages.map(stage => ({ phase: stage.phase, reachable: stage.reachable_load_points,
        newly_disconnected: stage.newly_disconnected_load_points, lost_demand: stage.demand_loss_kg_s,
        hydraulics: stage.hydraulics.status, mass_balance_error: stage.hydraulics.mass_balance_error_kg_s })) })),
    comparison: { difference: compared.second_minus_first, hydraulics: compared.hydraulic_changes } }, null, 2));
  console.log(`PASS ${coverage.length} browser acceptance groups`);
} finally {
  await browser.close();
}
