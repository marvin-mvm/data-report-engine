#!/usr/bin/env node
// Rebuild the LA home solar and battery permit dataset behind
// /blog/los-angeles-home-solar-battery-permit-report-2026.
//
// Sources: City of Los Angeles open data (data.lacity.org; .gov does not resolve). Public, no API key, updated daily.
//   ysqd-apz7  Building and Safety - Electrical Permits Issued from 2020 to Present   (the solar and battery permits)
//   pi9x-tg5x  Building and Safety - Building Permits Issued from 2020 to Present    (new houses and ADUs, to tell
//   dyxf-7hc4  Building and Safety - Building Permits Issued Between 2010 and 2019     new construction from existing homes)
//
// Usage:
//   node examples/la-building-permits/la-solar-battery-data.mjs                     # rewrite the published dataset
//   node examples/la-building-permits/la-solar-battery-data.mjs --out /tmp/x        # dry run
//   node examples/la-building-permits/la-solar-battery-data.mjs --cutoff 12-31      # move the matched window (last day counted, MM-DD)
//   node examples/la-building-permits/la-solar-battery-data.mjs --audit             # print classification samples
//
// WHAT IS MEASURED: electrical permits on "1 or 2 Family Dwelling" properties (houses, duplexes and the ADUs on
// those lots) that install a rooftop or ground solar PV system, merged into one SOLAR JOB per address, and whether
// the job includes a battery (energy storage system).
//
// ⚠️ TRAP 1 — THE solar='Y' FLAG IS NOT "A NEW SOLAR SYSTEM". It is also set on companion permits ("Existing service
// panel upgrade to energize the solar photovoltaic system installation under permit ..."), and it is missing from
// some genuine installs ("PERMIT FOR PV SOLAR STANDARD PLAN", "50 MODULES-ROOF MOUNTED ..."). Installs are the flag
// OR install wording, minus panel companions, reinstalls and revisions.
//
// ⚠️ TRAP 2 — REMOVE-AND-REINSTALL. Re-roofs need the panels taken off and put back, under its own permit
// ("REMOVE AND RE-INSTALL EXISTING ROOF MOUNTED SOLAR MODULES", "R&R", "DETACH AND RESET"). Those are not new
// systems. Misspelled "RE-ISNTALL" occurs.
//
// ⚠️ TRAP 3 — REVISIONS. An original's middle block ends in 0000; a supplemental counts up from it. Some
// originals are revisions in all but number ("PV1 PLAN CHECK FOR CHANGE TO APPROVED SET", address changes).
//
// ⚠️ TRAP 4 — ONE SYSTEM, SEVERAL PERMITS. An Express permit that expires or is cancelled is re-pulled, and an
// Express job is sometimes redone through plan check. Same parcel + same address within 180 days = one job.
// A DIFFERENT address on the same parcel (1/2 addresses, the second unit of a duplex, an ADU) is a separate home.
//
// ⚠️ TRAP 5 — BATTERIES. Express solar templates never mention a battery, so a battery bought with an Express
// solar job shows up as its own battery permit. A job counts as "with battery" if its own text names one
// (battery, ESS, energy storage, Powerwall, Encharge, kWh) or a battery permit on the same parcel was issued
// within 180 days either side. A battery permit text that mentions an EXISTING PV system without new modules is
// a battery added to existing solar, not a new solar job. "ESS" must be a whole word ("ACCESS", "LESS").
//
// ⚠️ TRAP 6 — NEW CONSTRUCTION. California's 2019 Energy Code requires solar on new low-rise homes whose permit
// application is dated on or after 2020-01-01 (not on additions or alterations). A job is "with new construction"
// when the parcel had a new single-family house, duplex or ADU building permit issued in the 4 years before it.
// The rest are "existing homes". Electrical permits do not link to building permits, so this is a parcel match
// and a lot that gained an ADU counts as new construction even if the panels went on the old house. After a lot split
// the house is often permitted under the parent APN and the solar under the new one, so the street address is matched
// too (number + direction + street name + type, unit dropped, same assessor map book).
//
// ⚠️ TRAP 7 — AREA NAMES. The cpa field has truncated spellings ("...Woodland Hill", "...Shadow Hls-Tu"), folded by
// prefix, plus reordered or retired names that need RENAMED_AREAS. "Central City" is today's Downtown and must not
// fold into "Central City North". Check the area CSV for near-duplicate rows after every refresh.
//
// Hand audit (2026-12-08, seed 4242, 40-80 permits per group, every text read): solar jobs 80/80, battery jobs 39/40,
// no-battery jobs 40/40, flagged permits left out 39/40, unflagged permits counted 38/40, battery-only 37/40, other
// solar-word permits 35/40 (missed installs such as "27 -Mods & 27 - Micro inverter"). Misses run both ways.
// Address-only new-construction matches 40/40 (seed 99), after the direction and map-book rules were added.
//
// Permits, not finished installations: completion is not measured. Declared valuation is not used.

import { writeFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = process.cwd(); // run from the site root: output defaults to ./public/data/<slug>
const SLUG = "los-angeles-home-solar-battery-permit-report-2026";
const BASE = "https://data.lacity.org/resource";
const ELEC = "ysqd-apz7", BLDG = "pi9x-tg5x", BLDG_OLD = "dyxf-7hc4";
const DATASET_URL = "https://data.lacity.org/City-Infrastructure-Service-Requests/Building-and-Safety-Electrical-Permits-Issued-from/ysqd-apz7";
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0 Safari/537.36";

const arg = (f, d) => { const i = process.argv.indexOf(f); return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : d; };
const OUT = resolve(ROOT, arg("--out", `public/data/${SLUG}`));
const CUTOFF = arg("--cutoff", "11-30");
const AUDIT = process.argv.includes("--audit");
const FIRST_YEAR = 2020, MERGE_DAYS = 180, NEW_BUILD_YEARS = 4, PAL = "Brentwood - Pacific Palisades";

// ---- text rules ---------------------------------------------------------------------------------
// A count of modules: "(16) modules", "8 xModules", "17 Mods", "38 moudules", "24 Q CELL 400W PANELS". Up to two words may
// sit between the number and the noun, but not electrical-panel words ("2 NEW SUB PANELS" is not a solar array).
const COUNT = String.raw`\d+\s*\)?\s*X?\s*((?!SUB|LOAD|BACK|MAIN|DISTRIB|SERVICE|ELECTRIC|BREAKER)[\w./-]+\s+){0,2}(MODULES|MODS|MOUDULES|MODUELS|MODUES|PANELS|TILES)(?![A-Z])`;
export const RE = {
  reinstall: /RE-?\s?INSTAL|REINSTAL|RE-?\s?ISNTAL|\bR\s*&\s*R\b(?!\s+(OF\s+)?(AN?\s+|THE\s+)?(SUB|MAIN|SERVICE|ELECTRICAL|METER|PANEL))|DETACH\s*(&|AND)\s*RE-?SET|RE-?SET\s+(THEM|THE|SOLAR|PV)|REMOVE\s*(&|AND|\/)\s*(RE-?SET|RECONNECT|REPLACE|RELOCATE)|^\s*REMOV|^\s*DISCONNECT/i,
  panel: /PANEL\s+UPGRADE\s+TO\s+ENERGIZE|SOLAR[\s-]+READY|PV[\s-]+READY/i,
  battery: /BATTER|ENERGY\s*STORA|\bB?ESS\b|(?<=PLAN)ESS\b|POWER\s*WALL|POWERALL|\bKWH\b|ENCHARGE/i,
  // "no battery/ESS installation included", "ESS removed from scope", battery-operated smoke alarms
  noBattery: /\bNO\s+(BATTERY|BATTERIES|ESS|ENERGY\s+STORAGE)\b|WITHOUT\s+(A\s+|ANY\s+)?(BATTERY|ESS)\b|ESS\s+REMOVED|BATTERY[\s-]+(OPERATED|POWERED)|COVERED\s+UNDER|SMOKE\s+(DETECTOR|ALARM)|EXIST\w*\s+(PV\s*\/\s*)?(ESS|BATTER)/i,
  // Without the solar flag, the text has to describe a system (modules, a size, "PV system", a standard plan),
  // so "empty PVC for a future solar circuit" and "sub panel for PV system" stay out.
  system: new RegExp(`${COUNT}|(NEW|INSTALL\\w*|ROOF[\\s-]*MOUNT\\w*)\\s+(\\S+\\s+){0,3}(PV|SOLAR|PHOTOVOLTAIC)\\s+(\\w+\\s+)?SYSTEM\\b(?!\\s+(CIRCUIT|SUB|PANEL))|SOLAR\\s+(PV\\s+)?INSTALL|SOLAR\\s+PANELS?\\s+(SYSTEM\\s+)?INSTALL|INSTALL\\w*\\s+OF\\s+[\\d.]+\\s*KW|PV\\s+SOLAR\\s+(AND\\s+ESS\\s+)?STANDARD\\s+PLAN|\\d+(\\.\\d+)?\\s*KW\\s*\\/?\\s*DC|INSTALL\\w*\\s+(OF\\s+)?(NEW\\s+)?(ROOF[\\s-]*MOUNT\\w*\\s+)?SOLAR\\s+PANELS`, "i"),
  solarWord: /SOLAR|PHOTOVOLT|\bPV\d?\b|MODULES|MOUDULES|MODUELS/i,
  notSystem: /FUTURE|EMPTY|CONDUIT\s+ONLY|METER\s+RELEASE|REMOVAL|RE-?INSPECTION|RELOCAT|AC\s+DISCONNECT\s+REQUIRED|ADD\w*\s+(AN?\s+)?(SEPARATE\s+)?AC\s+DISCONNECT/i,
  // Companion electrical work: excluded only when the text names no modules or system size ("de-rate" also appears on installs).
  companionWork: /DE[\s-]?RATE|LOAD\s+CENTER\.?\s*$|SUB[\s-]?PANEL\s+(TO|FOR)\b/i,
  existingPv: /EXIST\w*\s+(SOLAR|PV|PHOTO)|(PV|SOLAR)\s+(SYSTEM\s+)?(IS\s+)?EXISTING|BATTERY\s+(BACKUP\s+)?ADDITION/i,
  newModules: new RegExp(`${COUNT}|PV\\s+SOLAR\\s+(AND\\s+ESS\\s+)?STANDARD|ROOF[\\s-]MOUNTED|PV\\s+ARRAY|MODULES\\s*:|NEW\\s+(\\w+\\s+)?(SOLAR|PV)\\d?\\s+(\\w+\\s+)?SYSTEM|\\d+(\\.\\d+)?\\s*KW\\s*\\/?\\s*(DC|SOLAR)`, "i"),
  revisionWords: /REVISIONS?\s+(TO|FOR|OF)\s+(THE\s+|AN?\s+)?(APPROVED|PERMIT|ORIGINAL|PREVIOUS|SOLAR|PV)|REVISIONS\s+INCLUDE|^\W*REVISION|CHANGES?\s+TO\s+(AN?\s+|THE\s+)?(APPROVED|ORIGINAL)|SUPPLEMENTAL(?!\s+TO\s+(AN?\s+|THE\s+)?(ACTIVE\s+)?BUILDING)/i,
  // An address correction is a revision unless the text also describes new modules ("... *REQUEST ADDRESS CHANGE").
  addressChange: /CHANGE\s+OF\s+ADDRESS|ADDRESS\s+CHANGE|TO\s+CHANGE\s+(THE\s+)?ADDRESS/i,
};
const middle = (nbr) => { const m = /^\d{5}-(\d{5})-\d+/.exec(nbr || ""); return m ? Number(m[1]) : null; };
export function kind(p) {
  const w = p.work_desc || "", m = middle(p.permit_nbr);
  if (m === null || m % 10000 !== 0) return "revision";
  if (RE.reinstall.test(w)) return "reinstall";
  const b = RE.battery.test(w) && !RE.noBattery.test(w), mods = RE.newModules.test(w);
  if (RE.panel.test(w) && !b && !mods) return "panel_companion";
  const pv = p.solar === "Y" || (RE.solarWord.test(w) && RE.system.test(w) && !RE.notSystem.test(w) && (mods || !RE.companionWork.test(w)));
  if (pv && (RE.revisionWords.test(w) || (RE.addressChange.test(w) && !mods))) return "revision";
  // A battery text with no new modules is a battery for an existing system: it says so, or it carries no solar flag.
  if (pv && b) return !mods && (RE.existingPv.test(w) || p.solar !== "Y") ? "battery_only" : "solar_battery";
  if (pv) return "solar";
  if (b) return "battery_only";
  return "other";
}

// ---- helpers ------------------------------------------------------------------------------------
async function soql(ds, q) {
  for (let t = 0; ; t++) {
    const r = await fetch(`${BASE}/${ds}.json?$query=${encodeURIComponent(q)}`, { headers: { "User-Agent": UA } });
    if (r.ok) { const b = await r.json(); if (Array.isArray(b)) return b; throw new Error(`Socrata error: ${JSON.stringify(b).slice(0, 200)}`); }
    if (t >= 2) throw new Error(`Socrata ${r.status}: ${(await r.text()).slice(0, 200)}`);
    await new Promise((s) => setTimeout(s, 3000));
  }
}
async function fetchAll(ds, where, select) {
  const out = [];
  for (let off = 0; ; off += 50000) {
    const page = await soql(ds, `SELECT ${select} WHERE ${where} ORDER BY permit_nbr LIMIT 50000 OFFSET ${off}`);
    out.push(...page);
    if (page.length < 50000) break;
  }
  return out;
}
const day = (s) => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10)) / 86400000;
const pct = (a, b) => (b ? Math.round((1000 * a) / b) / 10 : null);
const inWindow = (iso) => iso.slice(5, 10) <= CUTOFF;
const key = (s) => (s || "").toLowerCase().replace(/[^a-z]/g, "");
// Street address key: house number (with any "1/2"), direction, street name and street type. Anything after the type
// (unit, second address) is dropped. No street type, no key. The direction stays: 816 W 109th Pl and 816 E 109th Pl
// are different houses (the first audit of this rule found four such false matches when it was dropped).
const STREET_TYPES = new Set(["ST", "AVE", "BLVD", "DR", "RD", "PL", "WAY", "CT", "LN", "TER", "CIR", "PKWY", "TRL", "LANE", "HWY", "PATH", "WALK", "ROW", "SQ", "PLZ", "CYN", "MALL"]);
const addrKey = (a) => {
  let t = (a || "").toUpperCase().replace(/[^A-Z0-9/ ]/g, " ").split(/\s+/).filter(Boolean);
  if (!t.length || !/^\d/.test(t[0])) return null;
  let num = t[0]; t = t.slice(1);
  if (t[0] === "1/2") { num += " 1/2"; t = t.slice(1); }
  const out = [];
  for (const w of t) { out.push(w); if (STREET_TYPES.has(w)) return out.filter((x) => !["N", "S", "E", "W"].includes(x)).length > 1 ? `${num} ${out.join(" ")}` : null; }
  return null;
};
// Reordered or retired names the prefix fold below cannot catch. "Central City" must not fold into
// "Central City North" (a different area): it is the plan area now called Downtown.
const RENAMED_AREAS = {
  "Mission Hills - North Hills - Panorama City": "Mission Hills - Panorama City - North Hills",
  "Sunland-La Tuna Cyn-Lakevw Ter-Shadow Hls-Tuj": "Sunland-E LaTuna Cyn-Lakevw Ter-Shadow Hls-Tujunga",
  "Central City": "Downtown",
  "South Central Los Angeles": "South Los Angeles",
};
const RENAMED = new Map(Object.entries(RENAMED_AREAS).map(([a, b]) => [key(a), b]));
function areaNormalizer(labels) {
  const first = (l) => { const f = l.split(", ")[0].trim(); return RENAMED.get(key(f)) ?? f; };
  const freq = new Map();
  for (const l of labels.filter(Boolean)) { const f = first(l); freq.set(f, (freq.get(f) || 0) + 1); }
  // Longest first so truncated names fold into the full one; ties go to the most common spelling.
  const canon = [...freq.keys()].sort((a, b) => b.length - a.length || freq.get(b) - freq.get(a) || (a < b ? -1 : 1));
  const memo = new Map();
  return (label) => {
    if (!label) return null;
    if (!memo.has(label)) { const f = first(label), k = key(f); memo.set(label, canon.find((c) => key(c) === k || key(c).startsWith(k)) ?? f); }
    return memo.get(label);
  };
}

// ---- main ---------------------------------------------------------------------------------------
const main = async () => {
  const where = `permit_sub_type='1 or 2 Family Dwelling' AND issue_date >= '${FIRST_YEAR}-01-01' AND (solar='Y' OR upper(work_desc) like '%SOLAR%' OR upper(work_desc) like '%PHOTOVOLT%' OR upper(work_desc) like '% PV%' OR upper(work_desc) like '%BATTER%' OR upper(work_desc) like '%STORA%' OR upper(work_desc) like '%KWH%' OR upper(work_desc) like '%ESS %' OR upper(work_desc) like '%POWERWALL%' OR upper(work_desc) like '%MODULES%')`;
  const raw = await fetchAll(ELEC, where, "permit_nbr, apn, primary_address, cpa, apc, work_desc, issue_date, solar, business_unit, status_desc");
  const extract = new Date(raw.reduce((m, x) => Math.max(m, day(x.issue_date)), 0) * 86400000).toISOString().slice(0, 10);
  const lastYear = +extract.slice(0, 4);
  const norm = areaNormalizer(raw.map((r) => r.cpa));

  const nbWhere = `permit_type='Bldg-New' AND permit_sub_type='1 or 2 Family Dwelling' AND use_desc in ('Dwelling - Single Family','Duplex','Accessory Dwelling Unit') AND issue_date >= '${FIRST_YEAR - 6}-01-01'`; // 6 so the sensitivity check can look back 6 years
  const nbFields = "permit_nbr, apn, primary_address, use_desc, issue_date";
  const nbRows = [...await fetchAll(BLDG, nbWhere, nbFields), ...await fetchAll(BLDG_OLD, nbWhere, nbFields)];
  // Indexed by parcel AND by street address: after a lot split the new house is often permitted under the parent
  // parcel's APN while its solar permit carries the new lot's APN (about 1% of jobs a year). TRAP 6.
  const newBuild = new Map(), newBuildAddr = new Map(), seenNb = new Set();
  const push = (m, k, v) => { if (!m.has(k)) m.set(k, []); m.get(k).push(v); };
  for (const b of nbRows) {
    if (!b.issue_date || seenNb.has(b.permit_nbr)) continue;
    seenNb.add(b.permit_nbr);
    const v = { id: b.permit_nbr, d: day(b.issue_date), adu: b.use_desc === "Accessory Dwelling Unit", book: (b.apn || "").slice(0, 4) }, a = addrKey(b.primary_address);
    if (b.apn) push(newBuild, b.apn, v);
    if (a) push(newBuildAddr, a, v);
  }

  const classed = raw.map((p) => ({ ...p, k: kind(p), d: day(p.issue_date), iss: p.issue_date.slice(0, 10) }));
  const counts = { electrical_permits_pulled: raw.length };
  for (const k of ["solar", "solar_battery", "battery_only", "panel_companion", "reinstall", "revision", "other"]) counts[k] = classed.filter((p) => p.k === k).length;
  counts.solar_flag_on_non_install = classed.filter((p) => p.solar === "Y" && !["solar", "solar_battery"].includes(p.k)).length;
  counts.install_without_solar_flag = classed.filter((p) => p.solar !== "Y" && ["solar", "solar_battery"].includes(p.k)).length;

  // jobs: same parcel + same address within MERGE_DAYS = one job
  const sol = classed.filter((p) => p.k === "solar" || p.k === "solar_battery")
    .map((p) => ({ ...p, jk: `${p.apn || "NO-" + p.permit_nbr}|${(p.primary_address || "").trim()}` }))
    .sort((a, b) => (a.jk < b.jk ? -1 : a.jk > b.jk ? 1 : a.d - b.d || (a.permit_nbr < b.permit_nbr ? -1 : 1)));
  const jobs = [], open = new Map();
  for (const p of sol) {
    const j = open.get(p.jk);
    if (j && p.d - j.d <= MERGE_DAYS) { j.permits++; j.battery_text ||= p.k === "solar_battery"; j.express_only &&= p.business_unit === "Express Permit"; continue; }
    const nj = { jk: p.jk, apn: p.apn || null, d: p.d, iss: p.iss, permit: p.permit_nbr, permits: 1, battery_text: p.k === "solar_battery",
      express_only: p.business_unit === "Express Permit", area: norm(p.cpa), region: p.apc ? p.apc.split(", ")[0].trim() : null, work_desc: p.work_desc };
    jobs.push(nj); open.set(p.jk, nj);
  }
  counts.solar_install_permits = sol.length;
  counts.solar_jobs = jobs.length;
  counts.repeat_permits_merged = sol.length - jobs.length;

  const batt = new Map();
  for (const p of classed.filter((x) => x.k === "battery_only" && x.apn)) { if (!batt.has(p.apn)) batt.set(p.apn, []); batt.get(p.apn).push(p); }
  const usedBatt = new Set();
  for (const j of jobs) {
    // Some APNs are masked ("2580018***", new lots not yet numbered) and cover many homes: there, match the address too.
    const masked = (j.apn || "").includes("*"), addr = j.jk.split("|")[1];
    const near = (batt.get(j.apn) || []).filter((b) => Math.abs(b.d - j.d) <= MERGE_DAYS && (!masked || (b.primary_address || "").trim() === addr));
    near.forEach((b) => usedBatt.add(b.permit_nbr));
    j.battery_separate = !j.battery_text && near.length > 0;
    j.battery = j.battery_text || near.length > 0;
    // an address match must stay in the same assessor map book (first 4 APN digits): lot splits do
    const byAddr = (newBuildAddr.get(addrKey(addr)) || []).filter((b) => !j.apn || !b.book || b.book === j.apn.slice(0, 4));
    const cand = new Map([...(j.apn && newBuild.get(j.apn) || []), ...byAddr].map((b) => [b.id, b]));
    const before = [...cand.values()].filter((b) => j.d - b.d >= 0);
    j.setting_by_address_only = !(j.apn && newBuild.get(j.apn) || []).some((b) => j.d - b.d >= 0 && j.d - b.d <= NEW_BUILD_YEARS * 365.25);
    const nb = before.filter((b) => j.d - b.d <= NEW_BUILD_YEARS * 365.25);
    j.setting = nb.some((b) => !b.adu) ? "new_house" : nb.length ? "new_adu" : "existing_home";
    j.gap = before.length ? Math.min(...before.map((b) => j.d - b.d)) : Infinity; // for the window sensitivity check
  }
  counts.new_construction_jobs_matched_by_address_only = jobs.filter((j) => j.setting !== "existing_home" && j.setting_by_address_only).length;
  // Sensitivity: a job counted again at the same parcel + address 181-365 days after the last counted one may be the
  // same system re-permitted. Counts if the merge window were 365 days instead of 180.
  const again = new Set(), byKey = new Map();
  for (const j of jobs) push(byKey, j.jk, j);
  for (const js of byKey.values()) { let a = js[0]; for (const j of js.slice(1)) { if (j.d - a.d <= 365) again.add(j); else a = j; } }
  counts.jobs_within_365_days_of_an_earlier_job_same_address = again.size;
  counts.jobs_with_battery = jobs.filter((j) => j.battery).length;
  counts.jobs_battery_in_own_text = jobs.filter((j) => j.battery_text).length;
  counts.jobs_battery_separate_permit = jobs.filter((j) => j.battery_separate).length;
  const battAlone = classed.filter((p) => p.k === "battery_only" && !usedBatt.has(p.permit_nbr));
  counts.battery_permits_without_solar_job = battAlone.length;

  if (AUDIT) {
    const show = (label, xs, n = 15) => { console.log(`\n== ${label} (${xs.length})`); for (let i = 0; i < Math.min(n, xs.length); i++) { const x = xs[Math.floor((i * xs.length) / n)]; console.log("  ", x.permit_nbr || x.permit, x.solar ?? "", "|", (x.work_desc || "").slice(0, 150)); } };
    for (const k of ["solar_battery", "battery_only", "panel_companion", "reinstall", "revision", "other"]) show(k, classed.filter((p) => p.k === k && p.iss >= "2024"));
    show("solar, no flag", classed.filter((p) => p.k === "solar" && p.solar !== "Y"));
    show("flag Y, not an install", classed.filter((p) => p.solar === "Y" && !["solar", "solar_battery"].includes(p.k)));
    show("jobs with separate battery permit", jobs.filter((j) => j.battery_separate));
  }

  const years = Array.from({ length: lastYear - FIRST_YEAR + 1 }, (_, i) => FIRST_YEAR + i);
  const tally = (xs) => ({ solar_jobs: xs.length, existing_home: xs.filter((j) => j.setting === "existing_home").length,
    new_house: xs.filter((j) => j.setting === "new_house").length, new_adu: xs.filter((j) => j.setting === "new_adu").length,
    with_battery: xs.filter((j) => j.battery).length });
  const byYear = years.map((y) => {
    const all = jobs.filter((j) => +j.iss.slice(0, 4) === y), w = all.filter((j) => inWindow(j.iss)), t = tally(w);
    const ex = w.filter((j) => j.setting === "existing_home"), full = y < lastYear ? tally(all) : null;
    return { year: y, window: `Jan 1 - ${CUTOFF}`, ...t, existing_home_pct: pct(t.existing_home, t.solar_jobs), with_battery_pct: pct(t.with_battery, t.solar_jobs),
      existing_home_with_battery_pct: pct(ex.filter((j) => j.battery).length, ex.length),
      battery_added_without_solar_job: battAlone.filter((p) => +p.iss.slice(0, 4) === y && inWindow(p.iss)).length,
      solar_install_permits: sol.filter((p) => +p.iss.slice(0, 4) === y && inWindow(p.iss)).length,
      remove_reinstall_permits: classed.filter((p) => p.k === "reinstall" && +p.iss.slice(0, 4) === y && inWindow(p.iss)).length,
      solar_flag_permits: classed.filter((p) => p.solar === "Y" && middle(p.permit_nbr) % 10000 === 0 && +p.iss.slice(0, 4) === y && inWindow(p.iss)).length,
      solar_jobs_full_year: full ? full.solar_jobs : null, existing_home_full_year: full ? full.existing_home : null, with_battery_full_year: full ? full.with_battery : null };
  });

  const lastMonth = new Date(Date.UTC(+extract.slice(0, 4), +extract.slice(5, 7) - 1, 0)).toISOString().slice(0, 7);
  const months = [];
  for (let y = FIRST_YEAR; y <= lastYear; y++) for (let m = 1; m <= 12; m++) { const ym = `${y}-${String(m).padStart(2, "0")}`; if (ym <= lastMonth) months.push(ym); }
  const byMonth = months.map((ym) => { const t = tally(jobs.filter((j) => j.iss.slice(0, 7) === ym)); return { month: ym, ...t, new_construction: t.new_house + t.new_adu }; });

  // where: existing-home jobs in the matched window, peak year vs last full year vs this year
  const PEAK = byYear.reduce((a, b) => (b.existing_home > a.existing_home ? b : a)).year;
  const exw = (y, f) => jobs.filter((j) => j.setting === "existing_home" && +j.iss.slice(0, 4) === y && inWindow(j.iss) && f(j)).length;
  const regions = [...new Set(jobs.map((j) => j.region))].filter(Boolean).sort();
  const byRegion = regions.map((g) => { const a = exw(PEAK, (j) => j.region === g), b = exw(lastYear - 1, (j) => j.region === g), c = exw(lastYear, (j) => j.region === g);
    return { region: g, [`existing_home_${PEAK}`]: a, [`existing_home_${lastYear - 1}`]: b, [`existing_home_${lastYear}`]: c, change_since_peak_pct: a ? pct(c - a, a) : null,
      all_jobs_with_battery_pct_this_year: pct(jobs.filter((j) => j.region === g && +j.iss.slice(0, 4) === lastYear && inWindow(j.iss) && j.battery).length, jobs.filter((j) => j.region === g && +j.iss.slice(0, 4) === lastYear && inWindow(j.iss)).length) }; });
  const areas = [...new Set(jobs.map((j) => j.area))].filter(Boolean).sort();
  const byArea = areas.map((a) => { const p = exw(PEAK, (j) => j.area === a), c = exw(lastYear, (j) => j.area === a);
    const nc = jobs.filter((j) => j.area === a && j.setting !== "existing_home" && +j.iss.slice(0, 4) === lastYear && inWindow(j.iss)).length;
    return { community_plan_area: a, [`existing_home_${PEAK}`]: p, [`existing_home_${lastYear}`]: c, change_pct: p >= 100 ? pct(c - p, p) : null, [`new_construction_${lastYear}`]: nc }; });

  const half = (y) => jobs.filter((j) => j.iss >= `${y}-01-01` && j.iss <= `${y}-06-30`).length;
  const late = (y) => jobs.filter((j) => j.setting === "existing_home" && j.iss >= `${y}-09-01` && j.iss <= `${y}-12-31`).length;
  const early = (y) => jobs.filter((j) => j.setting === "existing_home" && j.iss >= `${y}-01-01` && j.iss <= `${y}-08-31`).length;
  const pal = years.map((y) => ({ year: y, solar_jobs: jobs.filter((j) => j.area === PAL && +j.iss.slice(0, 4) === y && inWindow(j.iss)).length,
    new_house: jobs.filter((j) => j.area === PAL && j.setting === "new_house" && +j.iss.slice(0, 4) === y && inWindow(j.iss)).length }));

  mkdirSync(OUT, { recursive: true });
  const csv = (rows_, cols) => [cols.join(","), ...rows_.map((r) => cols.map((c) => { const v = r[c] ?? ""; return typeof v === "string" && /[",]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v; }).join(","))].join("\n") + "\n";
  writeFileSync(`${OUT}/solar-jobs-by-year.csv`, csv(byYear, Object.keys(byYear[0])));
  writeFileSync(`${OUT}/solar-jobs-by-month.csv`, csv(byMonth, Object.keys(byMonth[0])));
  writeFileSync(`${OUT}/solar-jobs-by-region.csv`, csv(byRegion, Object.keys(byRegion[0])));
  writeFileSync(`${OUT}/solar-jobs-by-community-plan-area.csv`, csv(byArea, Object.keys(byArea[0])));
  writeFileSync(`${OUT}/solar-battery.json`, JSON.stringify({
    report: "2026 Los Angeles Home Solar and Battery Permit Report",
    source: { portal: "data.lacity.org", dataset: ELEC, dataset_url: DATASET_URL, new_construction_datasets: [BLDG, BLDG_OLD], extract_date: extract },
    measure: "Electrical permits on 1 or 2 family dwelling properties that install a solar PV system (solar flag or install wording, minus panel companions, remove-and-reinstall, and revisions), merged to one job per parcel and address within 180 days; battery = named in the job's text or a battery permit on the parcel within 180 days; new construction = new house, duplex or ADU building permit on the parcel (or at the street address) in the 4 prior years",
    matched_window: `Jan 1 - ${CUTOFF}`,
    caveats: [
      "Permits, not finished installations: a permit can expire without the work being done.",
      "Covers the City of Los Angeles only (LADBS permits), not other cities in the county.",
      "Settings come from matching parcels with new-building permits; a lot that gained an ADU counts as new construction even if the panels went on the original house.",
      "Battery presence is read from permit text and nearby battery permits; a battery installed without any permit wording is missed.",
      "Solar work done without a permit is not in the record.",
      "Declared valuation is not used: it is a fee figure, not a cost.",
    ],
    counts, peak_existing_home_year: PEAK, by_year: byYear, by_month: byMonth, by_region: byRegion, by_community_plan_area: byArea,
    late_year: years.filter((y) => y < lastYear).map((y) => ({ year: y, existing_home_jan_aug: early(y), existing_home_sep_dec: late(y),
      monthly_avg_jan_aug: Math.round((10 * early(y)) / 8) / 10, monthly_avg_sep_dec: Math.round((10 * late(y)) / 4) / 10 })),
    this_year_existing_home_jan_aug: (() => { const n = jobs.filter((j) => j.setting === "existing_home" && j.iss >= `${lastYear}-01-01` && j.iss <= `${lastYear}-08-31`).length; return { existing_home: n, monthly_avg: Math.round((10 * n) / 8) / 10 }; })(),
    // existing-home counts if "new construction" looked back 2 or 6 years instead of 4 (the published choice)
    new_build_window_sensitivity: years.map((y) => ({ year: y, ...Object.fromEntries([2, 4, 6].map((n) => [`existing_home_${n}y`,
      jobs.filter((j) => +j.iss.slice(0, 4) === y && inWindow(j.iss) && !(j.gap <= n * 365.25)).length])) })),
    first_half_jobs: years.map((y) => ({ year: y, jobs_jan_jun: half(y) })),
    // the same tallies with the job merge window at 365 days instead of 180 (published choice: 180)
    merge_window_sensitivity: years.map((y) => { const w = jobs.filter((j) => +j.iss.slice(0, 4) === y && inWindow(j.iss)), m = w.filter((j) => !again.has(j));
      const ex = m.filter((j) => j.setting === "existing_home");
      return { year: y, solar_jobs_180d: w.length, solar_jobs_365d: m.length, existing_home_180d: w.filter((j) => j.setting === "existing_home").length, existing_home_365d: ex.length,
        existing_home_with_battery_pct_365d: pct(ex.filter((j) => j.battery).length, ex.length) }; }),
    palisades: pal,
  }, null, 2) + "\n");

  console.log(`extract ${extract} | window Jan 1 - ${CUTOFF} | wrote 5 files to ${OUT}`);
  console.log("counts:", JSON.stringify(counts));
  console.table(byYear.map(({ year, solar_jobs, existing_home, new_house, new_adu, with_battery, existing_home_pct, with_battery_pct, battery_added_without_solar_job, solar_flag_permits }) =>
    ({ year, solar_jobs, existing_home, new_house, new_adu, with_battery, existing_home_pct, with_battery_pct, battery_added_without_solar_job, solar_flag_permits })));
  console.table(byRegion);
};
main().catch((e) => { console.error(e.message); process.exit(1); });
