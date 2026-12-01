import { writeFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { chromium } from "playwright";

const origin = "http://127.0.0.1:8000";
const chrome = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const out = resolve("../engineering/outputs/cq-geo");
mkdirSync(out, { recursive: true });

// Main landmarks (id -> search keyword) and site landmarks.
const mainNames = [
  ["M-N01","石油路"],["M-N02","大坪"],["M-N03","重庆医科大学附属第一医院"],["M-N04","长江二路"],
  ["M-N05","重庆新天地"],["M-N06","红岩村"],["M-N07","红岩革命历史博物馆"],["M-N08","鹅岭"],
  ["M-N09","鹅岭公园"],["M-N10","两路口"],["M-N11","皇冠大扶梯"],["M-N12","重庆医科大学附属儿童医院"],
  ["M-N13","牛角沱"],["M-N14","重庆中国三峡博物馆"],["M-N15","曾家岩"],["M-N16","大溪沟"],
  ["M-N17","七星岗"],["M-N18","巴蜀中学"],["M-N19","黄花园"],["M-N20","洪崖洞"],
  ["M-N21","罗汉寺"],["M-N22","人民解放纪念碑"],["M-N23","较场口"],["M-N24","重庆十八梯"],
  ["M-N25","山城步道"],["M-N26","新东福花园"],
];
const siteNames = [
  ["B-N01","新东福花园西门"],["B-N18","杨春阁"],["B-N19","紫烟阁"],["SITE","新东福花园"],
];

const browser = await chromium.launch({ executablePath: chrome, args: ["--no-proxy-server"] });
const page = await browser.newPage({ viewport: { width: 1520, height: 1000 } });
page.on("pageerror", (e) => console.log("PAGEERROR:", String(e).slice(0, 160)));

await page.goto(origin + "/#/gas?district=500103&cq=main", { waitUntil: "networkidle" });
await page.waitForFunction(() => Boolean(window.AMap), { timeout: 30000 });

async function collect(names) {
  return page.evaluate(async (rows) => {
    await new Promise((res) => AMap.plugin(["AMap.PlaceSearch", "AMap.Geocoder"], res));
    const place = new AMap.PlaceSearch({ city: "500103", pageSize: 3 });
    const geocoder = new AMap.Geocoder({ city: "500103" });
    const sleep = (ms) => new Promise(r => setTimeout(r, ms));
    const result = {};
    for (const [id, keyword] of rows) {
      const poiHit = await new Promise((resolve) => {
        place.search(keyword, (status, res) => {
          const pois = res?.poiList?.pois ?? [];
          resolve(pois.map(p => ({ name: p.name, lng: p.location?.lng, lat: p.location?.lat, addr: p.address, adcode: p.adcode })));
        });
      });
      let geoHit = null;
      if (!poiHit.length) {
        await sleep(120);
        geoHit = await new Promise((resolve) => {
          geocoder.getLocation("重庆市渝中区" + keyword, (status, res) => {
            const g = res?.geocodes?.[0];
            resolve(g ? { lng: g.location?.lng, lat: g.location?.lat, addr: g.formattedAddress } : null);
          });
        });
      }
      result[id] = { keyword, pois: poiHit, geo: geoHit };
      await sleep(140);
    }
    return result;
  }, names);
}

const mainResult = await collect(mainNames);
const siteResult = await collect(siteNames);
writeFileSync(resolve(out, "main-poi.json"), JSON.stringify(mainResult, null, 2));
writeFileSync(resolve(out, "site-poi.json"), JSON.stringify(siteResult, null, 2));
await browser.close();

const missing = Object.entries(mainResult).filter(([, v]) => !v.pois.length && !v.geo).map(([k]) => k);
console.log("main collected, missing:", JSON.stringify(missing));
console.log("done");
