// Rebuilds a published report's dataset:
// heating and cooling (HVAC) permits at houses, sorted by the equipment the permit text names (heat pump, mini split,
// furnace, wall heater, air conditioner), plus water heater permits (heat pump, tankless), for every year from 2020,
// cut to the same window (Jan 1 – CUTOFF) so a partial year is compared like-for-like.
//
// Source: City of Los Angeles open data, "Building and Safety - Mechanical Permits Issued from 2020 to Present (N)"
// (67is-svtd), permit_type 'HVAC' and 'Plumbing', permit_sub_type '1 or 2 Family Dwelling'. New houses and ADUs for
// the parcel match come from the building permits (pi9x-tg5x). Electrical permits (ysqd-apz7) are a cross-check only.
// Public, no key, updated daily.
//
// Usage:
//   node examples/la-building-permits/la-heat-pump-permit-data.mjs                     # rewrite the published dataset
//   node examples/la-building-permits/la-heat-pump-permit-data.mjs --out /tmp/x        # dry run
//   node examples/la-building-permits/la-heat-pump-permit-data.mjs --cutoff 12-31      # move the matched window (last day counted, MM-DD)
//   node examples/la-building-permits/la-heat-pump-permit-data.mjs --audit             # print classification samples (SEED=n to change)
//
// ⚠️ TRAP 1 — "HP" IS ALSO HORSEPOWER. The fee schedule wording "AC <= 25 HP COMPRESSOR" and motor sizes ("1/2 HP")
// sit in hundreds of permits. "HP" counts as a heat pump only when no number or "<=" comes before it and no
// compressor, motor or fan after it.
//
// ⚠️ TRAP 2 — THE TEXT NAMES EQUIPMENT, NOT FUEL. A furnace named in a heat pump permit is usually the furnace being
// taken out ("REPLACE ATTIC FAU WITH HP AIR HANDLER"). So each permit gets ONE primary type in a fixed order: heat pump,
// mini split, furnace, wall or floor heater, air conditioning with no heating named, equipment not specified, and
// ducts / vents / other. A mini split counts as a mini split, not a heat pump, unless the text says heat pump: the
// permit does not say whether it heats.
//
// ⚠️ TRAP 3 — A THIRD OF HOME HVAC PERMITS NAME NO EQUIPMENT TYPE ("HVAC CHANGE OUT", "REPLACE EXISTING SYSTEM"). Every
// type count is a floor, and shares are published against all heating and cooling permits, never against the named ones.
//
// ⚠️ TRAP 4 — TEMPLATED TEXT. Hundreds of 2026 permits carry the same one-line text ("INSTALL MINI SPLIT", "ONE MINI
// SPLIT INSTALLATION"), concentrated in a few plan areas. The record does not name the contractor or a program. The
// templates are counted (template_counts) so the article can say how much of the rise they make up, and nothing more.
//
// ⚠️ TRAP 5 — REVISIONS AND RE-ISSUES. The permit number's middle block ends in 0000 on an original (26042-90000-…) and
// not on a supplement (…-10001-…). Some supplements carry an original-looking number and say so ("Supplemental permit
// to …"), so wording is checked too. Express permits expire fast and get pulled again: identical text on the same
// parcel within 180 days is merged.
//
// ⚠️ TRAP 6 — NEW CONSTRUCTION. A permit is tied to new construction when a new house, duplex or ADU permit (new
// building, or any building permit naming an ADU) was issued on the same parcel within 365 days either side. That share
// is a floor for the latest year (a later building permit may not exist yet), so a backward-only share is published
// beside it. Masked parcel numbers ("2580018***") are left out of the match and counted.
//
// ⚠️ TRAP 7 — WATER HEATERS. "HYBRID" water heaters are heat pump water heaters; "HP" here has the same horsepower
// trap. Water heater swaps are often done without any permit, so these counts are permits, not installs.
//
// ⚠️ TRAP 8 — AREA NAMES. The cpa field has truncated spellings, folded by prefix, plus reordered or retired names in
// RENAMED_AREAS. Ties go to the most common spelling.

import { writeFileSync, mkdirSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = process.cwd(); // run from the site root: output defaults to ./public/data/<slug>
const SLUG = "los-angeles-home-heat-pump-hvac-permit-report-2026";
const BASE = "https://data.lacity.org/resource";
const MECH = "67is-svtd", BLDG = "pi9x-tg5x", ELEC = "ysqd-apz7";
const DATASET_URL = "https://data.lacity.org/Housing-and-Real-Estate/Building-and-Safety-Mechanical-Permits-Issued-from/67is-svtd";
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0 Safari/537.36";

const arg = (f, d) => { const i = process.argv.indexOf(f); return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : d; };
const OUT = resolve(ROOT, arg("--out", `public/data/${SLUG}`));
const CUTOFF = arg("--cutoff", "11-30");
const AUDIT = process.argv.includes("--audit");
const FIRST_YEAR = 2020, BUILD_DAYS = 365, REPEAT_DAYS = 180, HOMES = "1 or 2 Family Dwelling", PAL = "Brentwood - Pacific Palisades";

// ---- rules --------------------------------------------------------------------------------------
// "HP" as heat pump: not after a number, "<=" or "=", not before compressor / motor / fan (TRAP 1).
const HP_ABBR = String.raw`(?<![\d.\/<=]\s{0,2})\bH\.?\s?\/?\s?P\b\.?(?!\s*(?:COMPRESSOR|MOTOR|FAN|\())`;
export const RE = {
  revisionWords: /SUPPLEMENT|REVISION|\bREVISE|CHANGE\s+(?:THE\s+)?WORK\s+DESC|TO\s+CORRECT\b|CORRECTION\s+TO/i,
  heat_pump: new RegExp(String.raw`HEAT\s*-?\s*PUM\s?PS?|HEATPUMP|\bHPS\b|${HP_ABBR}`, "i"),
  // Typos found in the audit: "Mininsplit", "mionisplit".
  mini_split: /\bMI[A-Z]{0,5}\s*-?\s*SPLITS?\b|DUCT\s*-?\s*LESS|MULTI\s*-?\s*SPLIT|\bMINI\b/i,
  // Typos found in the audit: "FURANCE", "FUA". A direct-vent furnace is a wall furnace.
  furnace: /(?<!(?:WALL|FLOOR|GRAVITY|VENT\s+WITH)\s{0,2})(?:FURNACE|FURANCE)|\bFURNC|\bF\.?A\.?U\b|\bFUA\b|FORCED\s*-?\s*AIR|GAS\s*-?\s*(?:PACK|PACKAGE|HEAT)|\bG\s*\/\s*E\b|GAS\s*(?:[\/&-]|AND)?\s*ELEC|\bAFUE\b/i,
  wall_heater: /WALL\s*-?\s*(?:HEATER|FURNACE|FURANCE)|FLOOR\s*-?\s*(?:FURNACE|HEATER)|GRAVITY\s*FURNACE|DIRECT\s*-?\s*VENT(?![^.]{0,40}FIRE\s*PLACE)|PANEL\s*HEATER/i,
  ac: /\bA\s*[\/\\]\s*C\b|\bAC\b|AIR\s*-?\s*COND|CON(?:DEN|DNE|DE)S(?:ER|ING|OR)|COOLING|EVAP(?:ORATOR)?\s*COIL|\bCOIL\b|SWAMP\s*COOLER|EVAPORATIVE/i,
  equipment: /HVAC|H\.V\.A\.C|HAVC|AIR\s*HANDL|\bAHU?\b|PACKAGE|PACK\s*UNIT|\bSPLIT\b|CHANGE\s*-?\s*OUT|CHANGEOUT|\bC\s*\/\s*O\b|\bTONS?\b|BTU|\bUNITS?\b|\bSYSTEMS?\b|HEAT|COOL|BOILER|RADIANT|HYDRONIC|\bSEER|EQUIPMENT|FAN\s*COIL/i,
  // A heat pump permit that names the gas or furnace equipment it replaces, or says fuel switch.
  gas_named: /FURNACE|\bFURNC|\bF\.?A\.?U\b|\bGAS\b|\bG\s*\/\s*E\b|FUEL\s*-?\s*SWITCH|\bAFUE\b/i,
  water_heater: /WATER\s*-?\s*HEATER|WATERHEATER|\bW\s*\/\s*H\b|\bWH\b|HPWH|\bW\.H\.|WATER\s+TANK/i,
  hpwh: new RegExp(String.raw`HEAT\s*-?\s*PUMP|HEATPUMP|HPWH|HYBRID|${HP_ABBR}`, "i"),
  tankless: /TANK\s*-?\s*LESS|ON\s*-?\s*DEMAND/i,
  templates: {
    install_mini_split: /^\s*INSTALL\s+MINI\s+SPLIT\s*\.?\s*$/i,
    one_mini_split_installation: /^\s*ONE\s+(?:\(1\)\s*)?MINI\s+SPLIT\s+INSTALLATION/i,
  },
};
const middle = (nbr) => { const m = /^\d{5}-(\d{5})-\d+/.exec(nbr || ""); return m ? Number(m[1]) : null; };
export const isRevision = (p) => { const m = middle(p.permit_nbr); return m === null || m % 10000 !== 0 || RE.revisionWords.test(p.work_desc || ""); };
export const TYPES = ["heat_pump", "mini_split", "furnace", "wall_heater", "ac_no_heating_named", "not_specified", "ducts_vents_other"];
export function primaryType(text) {
  const t = text || "";
  if (RE.heat_pump.test(t)) return "heat_pump";
  if (RE.mini_split.test(t)) return "mini_split";
  if (RE.furnace.test(t)) return "furnace";
  if (RE.wall_heater.test(t)) return "wall_heater";
  if (RE.ac.test(t)) return "ac_no_heating_named";
  if (RE.equipment.test(t)) return "not_specified";
  return "ducts_vents_other";
}
export function waterHeaterType(text) {
  const t = text || "";
  if (!RE.water_heater.test(t)) return null;
  if (RE.hpwh.test(t)) return "heat_pump";
  if (RE.tankless.test(t)) return "tankless";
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
    for (const r of page) out.push(r);
    if (page.length < 50000) break;
  }
  return out;
}
const day = (s) => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10)) / 86400000;
const pct = (a, b) => (b ? Math.round((1000 * a) / b) / 10 : null);
const chg = (a, b) => (b ? Math.round((1000 * (a - b)) / b) / 10 : null);
const inWindow = (iso) => iso.slice(5, 10) <= CUTOFF;
const key = (s) => (s || "").toLowerCase().replace(/[^a-z]/g, "");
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
  const canon = [...freq.keys()].sort((a, b) => b.length - a.length || freq.get(b) - freq.get(a) || (a < b ? -1 : 1));
  const memo = new Map();
  return (label) => {
    if (!label) return null;
    if (!memo.has(label)) { const f = first(label), k = key(f); memo.set(label, canon.find((c) => key(c) === k || key(c).startsWith(k)) ?? f); }
    return memo.get(label);
  };
}
const csv = (rows) => {
  const cols = Object.keys(rows[0]);
  const esc = (v) => (v === null || v === undefined ? "" : /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
  return [cols.join(","), ...rows.map((r) => cols.map((c) => esc(r[c])).join(","))].join("\n") + "\n";
};
// Originals only, exact re-issues merged (TRAP 5).
function originals(rows) {
  const all = rows.filter((p) => p.issue_date && +p.issue_date.slice(0, 4) >= FIRST_YEAR);
  const revisions = all.filter(isRevision);
  const seen = new Map(), jobs = []; let repeats = 0;
  for (const p of all.filter((x) => !isRevision(x)).sort((a, b) => (a.issue_date < b.issue_date ? -1 : a.issue_date > b.issue_date ? 1 : a.permit_nbr < b.permit_nbr ? -1 : 1))) {
    const k = `${p.apn || p.primary_address}|${(p.work_desc || "").toUpperCase().replace(/\s+/g, " ").trim().slice(0, 40)}`;
    const prev = seen.get(k), d = day(p.issue_date);
    seen.set(k, d);
    if (prev !== undefined && d - prev <= REPEAT_DAYS) { repeats++; continue; }
    jobs.push(p);
  }
  return { all, revisions, jobs, repeats };
}

// ---- main ---------------------------------------------------------------------------------------
const main = async () => {
  const extract = new Date().toISOString().slice(0, 10);
  const SEL = "permit_nbr, apn, primary_address, cpa, apc, permit_type, permit_sub_type, work_desc, issue_date, business_unit";
  const hvacRaw = await fetchAll(MECH, `permit_type='HVAC' AND permit_sub_type='${HOMES}'`, SEL);
  const plumbRaw = await fetchAll(MECH, `permit_type='Plumbing' AND permit_sub_type='${HOMES}'`, SEL);
  const build = [
    ...await fetchAll(BLDG, `permit_type='Bldg-New' AND permit_sub_type='${HOMES}' AND (use_desc='Dwelling - Single Family' OR use_desc='Duplex' OR use_desc='Accessory Dwelling Unit')`, "permit_nbr, apn, issue_date"),
    ...await fetchAll(BLDG, `permit_type!='Bldg-New' AND permit_sub_type='${HOMES}' AND (upper(work_desc) like '%ADU%' OR upper(work_desc) like '%ACCESSORY DWELLING%')`, "permit_nbr, apn, issue_date"),
  ];
  const elec = await soql(ELEC, `SELECT date_extract_y(issue_date) AS y, count(*) AS n WHERE permit_sub_type='${HOMES}' AND (upper(work_desc) like '%HEAT PUMP WATER%' OR upper(work_desc) like '%HPWH%') AND date_extract_m(issue_date) <= ${+CUTOFF.slice(0, 2)} GROUP BY y ORDER BY y`);

  const norm = areaNormalizer([...hvacRaw, ...plumbRaw].map((r) => r.cpa));
  const lastYear = +extract.slice(0, 4) - (extract.slice(5, 10) > CUTOFF ? 0 : 1);
  const years = []; for (let y = FIRST_YEAR; y <= lastYear; y++) years.push(y);

  // New construction by parcel (TRAP 6).
  const buildDays = new Map();
  for (const b of build) {
    if (isRevision(b) || !b.issue_date || !b.apn || b.apn.includes("*")) continue;
    (buildDays.get(b.apn) || buildDays.set(b.apn, []).get(b.apn)).push(day(b.issue_date));
  }
  const near = (p, back) => {
    if (!p.apn || p.apn.includes("*")) return false;
    const d = day(p.issue_date);
    return (buildDays.get(p.apn) || []).some((x) => (back ? d - x >= 0 && d - x <= BUILD_DAYS : Math.abs(x - d) <= BUILD_DAYS));
  };

  const H = originals(hvacRaw);
  const hv = H.jobs.map((p) => {
    const t = p.work_desc || "", type = primaryType(t);
    return { ...p, area: norm(p.cpa), region: p.apc ? p.apc.split(", ")[0].trim() : null, type,
      heating_cooling: type !== "ducts_vents_other",
      gas_named: type === "heat_pump" && RE.gas_named.test(t),
      template: Object.entries(RE.templates).find(([, rx]) => rx.test(t))?.[0] ?? null,
      new_build: near(p, false), build_before: near(p, true), masked: (p.apn || "").includes("*") };
  });
  const P = originals(plumbRaw);
  const wh = P.jobs.map((p) => ({ ...p, wh: waterHeaterType(p.work_desc) })).filter((p) => p.wh);
  const win = (rows, y) => rows.filter((p) => +p.issue_date.slice(0, 4) === y && inWindow(p.issue_date));

  // ---- by year ----
  const byYear = years.map((y) => {
    const h = win(hv, y), hc = h.filter((p) => p.heating_cooling), w = win(wh, y);
    const n = (t) => h.filter((p) => p.type === t).length;
    const hpOrMini = n("heat_pump") + n("mini_split");
    return {
      year: y,
      home_hvac_permits: h.length,
      heating_cooling_permits: hc.length,
      ...Object.fromEntries(TYPES.map((t) => [t, n(t)])),
      heat_pump_or_mini_split: hpOrMini,
      heat_pump_or_mini_split_pct: pct(hpOrMini, hc.length),
      heat_pump_pct: pct(n("heat_pump"), hc.length),
      furnace_pct: pct(n("furnace"), hc.length),
      not_specified_pct: pct(n("not_specified"), hc.length),
      heat_pump_naming_gas_or_furnace: h.filter((p) => p.gas_named).length,
      template_install_mini_split: h.filter((p) => p.template === "install_mini_split").length,
      template_one_mini_split_installation: h.filter((p) => p.template === "one_mini_split_installation").length,
      tied_to_new_house_or_adu: y >= FIRST_YEAR + 1 ? h.filter((p) => p.new_build).length : null,
      tied_to_new_house_or_adu_pct: y >= FIRST_YEAR + 1 ? pct(h.filter((p) => p.new_build).length, h.length) : null,
      building_permit_in_year_before_pct: y >= FIRST_YEAR + 1 ? pct(h.filter((p) => p.build_before).length, h.length) : null,
      palisades_plan_area: h.filter((p) => p.area === PAL).length,
      express_permit_pct: pct(h.filter((p) => p.business_unit === "Express Permit").length, h.length),
      water_heater_permits: w.length,
      heat_pump_water_heaters: w.filter((p) => p.wh === "heat_pump").length,
      tankless_water_heaters: w.filter((p) => p.wh === "tankless").length,
      electrical_permits_naming_heat_pump_water_heater: +(elec.find((e) => +e.y === y)?.n ?? 0),
    };
  });

  // ---- by month (homes, every full month) ----
  const byMonth = [];
  for (let y = FIRST_YEAR; y <= +extract.slice(0, 4); y++) for (let m = 1; m <= 12; m++) {
    const ym = `${y}-${String(m).padStart(2, "0")}`;
    if (ym >= extract.slice(0, 7)) break;
    const h = hv.filter((p) => p.issue_date.slice(0, 7) === ym), hc = h.filter((p) => p.heating_cooling);
    const hp = h.filter((p) => p.type === "heat_pump").length, ms = h.filter((p) => p.type === "mini_split").length;
    byMonth.push({ month: ym, home_hvac_permits: h.length, heat_pump: hp, mini_split: ms, heat_pump_or_mini_split_pct: pct(hp + ms, hc.length),
      heat_pump_water_heaters: wh.filter((p) => p.issue_date.slice(0, 7) === ym && p.wh === "heat_pump").length });
  }

  // ---- by area (homes, last three windows) ----
  // An area's region is the one most of its permits carry: the apc field disagrees on a few (20 Palisades permits say "South Valley").
  const regionVotes = new Map();
  for (const p of hv) if (p.area && p.region) { const v = regionVotes.get(p.area) || regionVotes.set(p.area, new Map()).get(p.area); v.set(p.region, (v.get(p.region) || 0) + 1); }
  const regionOf = (a) => [...(regionVotes.get(a) || new Map()).entries()].sort((x, y) => y[1] - x[1] || (x[0] < y[0] ? -1 : 1))[0]?.[0] ?? null;
  const ys = years.slice(-3), areas = new Map();
  for (const p of hv) {
    const y = +p.issue_date.slice(0, 4);
    if (!ys.includes(y) || !inWindow(p.issue_date) || !p.area) continue;
    const a = areas.get(p.area) || areas.set(p.area, { region: regionOf(p.area), ...Object.fromEntries(ys.map((v) => [v, 0])), hc: 0, hpm: 0, tpl: 0 }).get(p.area);
    a[y]++;
    if (y === lastYear) { if (p.heating_cooling) a.hc++; if (p.type === "heat_pump" || p.type === "mini_split") a.hpm++; if (p.template) a.tpl++; }
  }
  const byArea = [...areas.entries()].map(([area, a]) => ({
    community_plan_area: area, region: a.region,
    ...Object.fromEntries(ys.map((v) => [`hvac_permits_${v}`, a[v]])),
    [`change_${ys[1]}_to_${lastYear}_pct`]: chg(a[lastYear], a[ys[1]]),
    [`heat_pump_or_mini_split_pct_${lastYear}`]: pct(a.hpm, a.hc),
    [`templated_mini_split_${lastYear}`]: a.tpl,
  })).sort((x, y) => y[`hvac_permits_${lastYear}`] - x[`hvac_permits_${lastYear}`] || (x.community_plan_area < y.community_plan_area ? -1 : 1));

  // ---- regions (homes) ----
  const regions = [...new Set(hv.map((p) => p.region).filter(Boolean))].sort().map((r) => {
    const n = (y) => win(hv, y).filter((p) => p.region === r).length;
    return { region: r, [`hvac_permits_${lastYear - 1}`]: n(lastYear - 1), [`hvac_permits_${lastYear}`]: n(lastYear), change_pct: chg(n(lastYear), n(lastYear - 1)) };
  });

  // ---- type mix table (homes, every window) ----
  const typeMix = years.map((y) => {
    const h = win(hv, y).filter((p) => p.heating_cooling);
    return { year: y, heating_cooling_permits: h.length, ...Object.fromEntries(TYPES.filter((t) => t !== "ducts_vents_other").map((t) => [`${t}_pct`, pct(h.filter((p) => p.type === t).length, h.length)])) };
  });

  const json = {
    title: "2026 Los Angeles Home Heat Pump and HVAC Permit Report",
    slug: SLUG,
    source: { dataset: MECH, url: DATASET_URL, extract_date: extract, window: `Jan 1 – ${CUTOFF} of each year, ${FIRST_YEAR}–${lastYear}`,
      parcel_match_dataset: BLDG, crosscheck_dataset: ELEC },
    measure: "Original HVAC and plumbing permits (revisions removed, identical re-issues on the same parcel within 180 days merged) on 1 or 2 family dwelling lots, counted by issue date. Each HVAC permit gets one primary equipment type read from its work description, in the order heat pump, mini split, furnace, wall or floor heater, air conditioning with no heating named, equipment not specified, ducts / vents / other. Shares are of heating and cooling permits (everything except ducts / vents / other). 'Tied to a new house or ADU' means a new house, duplex or ADU building permit, or any building permit naming an ADU, on the same parcel within 365 days either side.",
    counts: {
      hvac_permits_since_2020: H.all.length, hvac_revisions_removed: H.revisions.length, hvac_reissues_merged: H.repeats, hvac_original_permits: H.jobs.length,
      hvac_masked_apn: hv.filter((p) => p.masked).length,
      plumbing_permits_since_2020: P.all.length, plumbing_revisions_removed: P.revisions.length, plumbing_reissues_merged: P.repeats, water_heater_permits: wh.length,
    },
    by_year: byYear,
    type_mix: typeMix,
    regions,
  };
  if (AUDIT) {
    const rnd = (seed) => () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
    const r = rnd(+(process.env.SEED || 7));
    const pick = (rows, n) => { const a = [...rows]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a.slice(0, n); };
    const show = (label, rows) => { console.log(`\n== ${label} (${rows.length})`); for (const p of pick(rows, 40)) console.log(` ${p.permit_nbr} | ${(p.work_desc || "").replace(/\s+/g, " ").slice(0, 160)}`); };
    for (const t of TYPES) show(t, hv.filter((p) => p.type === t));
    show("heat pump naming gas or furnace", hv.filter((p) => p.gas_named));
    show("revisions", H.revisions);
    show("heat pump water heaters", wh.filter((p) => p.wh === "heat_pump"));
    show("tankless", wh.filter((p) => p.wh === "tankless"));
    show("tied to new house or ADU", hv.filter((p) => p.new_build && +p.issue_date.slice(0, 4) === lastYear));
  }

  mkdirSync(OUT, { recursive: true });
  writeFileSync(resolve(OUT, "heat-pump-hvac.json"), JSON.stringify(json, null, 2) + "\n");
  writeFileSync(resolve(OUT, "hvac-by-year.csv"), csv(byYear));
  writeFileSync(resolve(OUT, "hvac-by-month.csv"), csv(byMonth));
  writeFileSync(resolve(OUT, "hvac-by-community-plan-area.csv"), csv(byArea));
  writeFileSync(resolve(OUT, "hvac-equipment-mix.csv"), csv(typeMix));
  console.log(`wrote ${OUT}`);
  console.table(byYear.map((r) => ({ y: r.year, n: r.home_hvac_permits, hc: r.heating_cooling_permits, hp: r.heat_pump, mini: r.mini_split, pct: r.heat_pump_or_mini_split_pct, furn: r.furnace, gas: r.heat_pump_naming_gas_or_furnace, tpl: r.template_install_mini_split + r.template_one_mini_split_installation, nb: r.tied_to_new_house_or_adu_pct, hpwh: r.heat_pump_water_heaters })));
};
if (process.argv[1] && process.argv[1].endsWith("la-heat-pump-permit-data.mjs")) main().catch((e) => { console.error(e); process.exit(1); });
