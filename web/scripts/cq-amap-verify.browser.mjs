import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium } from "playwright";

const origin = process.env.CQ_DEMO_URL ?? "http://127.0.0.1:8000";
const chrome =
  process.env.BROWSER_EXECUTABLE ?? "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const out = resolve(process.env.CQ_EVIDENCE ?? "../engineering/outputs/cq-amap");

const browser = await chromium.launch({ executablePath: chrome });
const page = await browser.newPage({ viewport: { width: 1520, height: 1000 }, reducedMotion: "reduce" });

const pageErrors = [];
const amapRequests = [];
page.on("pageerror", e => pageErrors.push(e.message));
page.on("response", r => {
  const url = r.url();
  if (/amap|autonavi/i.test(url)) amapRequests.push({ status: r.status(), url: url.slice(0, 120) });
});

const results = [];
function record(name, ok, detail = "") {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} · ${name}${detail ? " · " + detail : ""}`);
}
async function button(name) {
  const btn = page.getByRole("button", { name, exact: true }).first();
  await btn.waitFor({ state: "visible" });
  return btn;
}

try {
  await mkdir(out, { recursive: true });

  await page.goto(origin + "/#/gas", { waitUntil: "networkidle" });
  await page.getByTestId("gas-gis-view").waitFor();
  await (await button("聚焦主城")).click();
  await page.getByText("渝中区 · 本地试点").waitFor();

  // Wait for the online AMap state (mode pill + data attribute), not the offline fallback.
  await page.waitForFunction(
    () => {
      const el = document.querySelector('[data-testid="gas-gis-view"]');
      return el && el.getAttribute("data-gis-mode") === "ready" && !!window.AMap;
    },
    { timeout: 30000 },
  );

  const gis = page.locator('[data-testid="gas-gis-view"]');
  record("data-gis-mode = ready", (await gis.getAttribute("data-gis-mode")) === "ready");
  record("window.AMap SDK present", await page.evaluate(() => !!window.AMap));

  // Security config must carry the security code (no plaintext value printed).
  const sec = await page.evaluate(() => {
    const cfg = window._AMapSecurityConfig || {};
    return { hasCode: !!cfg.securityJsCode, codeLen: (cfg.securityJsCode || "").length, hasHost: !!cfg.serviceHost };
  });
  record("securityJsCode configured (32 chars)", sec.hasCode && sec.codeLen === 32, JSON.stringify(sec));

  // The pilot topology still overlays on the real base map.
  const status = await page.locator("span.cq-status").first().innerText();
  record("main 26/29 overlay retained", /26\s*节点\s*\/\s*29\s*管段/.test(status), status.replace(/\s+/g, " ").trim());

  // AMap SDK script and tile/style resources loaded over the network with 2xx.
  const sdkOk = amapRequests.some(r => /webapi\.amap\.com\/maps/.test(r.url) && r.status === 200);
  record("AMap JS SDK script 200", sdkOk);
  const tiles = amapRequests.filter(r => r.status === 200);
  record("AMap resources loaded", tiles.length >= 2, `${tiles.length} amap requests`);

  // No invalid-key / auth errors.
  const badKey = pageErrors.concat(amapRequests.map(r => r.url)).join(" ");
  record("no INVALID_USER_KEY / auth errors", !/INVALID_USER_KEY|USERKEY_PLAT_NOMATCH|CUQPS/.test(badKey));

  await page.screenshot({ path: resolve(out, "main-amap.png"), fullPage: false });

  // Site level should also use the real base map.
  await (await button("新东福花园")).click();
  await page.getByRole("button", { name: "返回主城", exact: true }).waitFor();
  await page.waitForFunction(
    () => document.querySelector('[data-testid="gas-gis-view"]')?.getAttribute("data-gis-mode") === "ready",
    { timeout: 20000 },
  );
  const siteStatus = await page.locator("span.cq-status").first().innerText();
  record("site 19/19 on AMap", /19\s*节点\s*\/\s*19\s*管段/.test(siteStatus), siteStatus.replace(/\s+/g, " ").trim());
  await page.screenshot({ path: resolve(out, "site-amap.png"), fullPage: false });

  record("no uncaught page errors", pageErrors.length === 0, pageErrors.join(" | ").slice(0, 120));
} finally {
  await browser.close();
}

const failed = results.filter(r => !r.ok);
console.log(`\nTOTAL ${results.length} · FAIL ${failed.length}`);
if (failed.length) process.exitCode = 1;
