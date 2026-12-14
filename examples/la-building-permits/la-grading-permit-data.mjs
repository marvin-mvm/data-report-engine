// Rebuilds the dataset behind /blog/los-angeles-grading-retaining-wall-permit-report-2026:
// grading permits at houses (earthwork: digging pools, filling in old pools, backfilling retaining walls,
// site grading for new houses and basements, slope repair) and the structural retaining-wall permits that
// usually go with them, for every year from 2020, cut to the same window (Jan 1 – CUTOFF) so a partial year
// is compared like-for-like.
//
// Source: City of Los Angeles open data, "Building and Safety - Building Permits Issued from 2020 to Present"
// (pi9x-tg5x), permit_type 'Grading' plus the non-grading permits whose text names a retaining wall.
// Public, no key, updated daily.
//
// Usage:
//   node examples/la-building-permits/la-grading-permit-data.mjs                     # rewrite the published dataset
//   node examples/la-building-permits/la-grading-permit-data.mjs --out /tmp/x        # dry run
//   node examples/la-building-permits/la-grading-permit-data.mjs --cutoff 12-31      # move the matched window (last day counted, MM-DD)
//   node examples/la-building-permits/la-grading-permit-data.mjs --audit             # print classification samples (SEED=n to change)
//
// ⚠️ TRAP 1 — REVISIONS. About one grading permit in ten revises an earlier one. The permit number's middle block
// ends in 0000 on an original (24030-10000-01234) and not on a supplement (24030-10001-…, 19020-70001-…). Some
// supplements carry an original-looking number and say so in the text ("SUPPLEMENTAL TO PERMIT# …"), so wording
// is checked too.
//
// ⚠️ TRAP 2 — "BACKFILL" IS NOT ALWAYS A FILLED-IN POOL. "EXCAVATION AND BACKFILL FOR NEW SWIMMING POOL" is the
// backfill around a new pool. A pool counts as filled in only when the text names the EXISTING pool ((E),
// existing, old), the shell coming out, the pool being demolished, or "backfill (the) pool" with nothing between.
// Pool houses, pool equipment and pool decks are not pools.
//
// ⚠️ TRAP 3 — RETAINING WALLS ARE PERMITTED TWICE. The wall itself is a structural permit (mostly 'Nonbldg-New'),
// and the earth behind it is a grading permit. 90% of grading permits that name a wall have a structural wall
// permit on the same parcel within 180 days. Counting both double-counts the wall: the wall table counts the
// structural permits only, and reports the grading share as its own figure.
//
// ⚠️ TRAP 4 — "NEW HOUSE" COMES FROM THE PARCEL, NOT THE TEXT. Grading for a new house is often worded
// "SITE GRADING" or "REMOVE AND RECOMPACT" with no mention of the house, while "(E) 2-STORY SFD" describes the
// existing one. A grading permit is tied to a new house when a new single-family house or duplex permit was issued
// on the same parcel within 365 days either side. The building data starts in 2020, so that share is published
// from 2021 only, and for the latest year it is a floor (a later house permit may not exist yet), so a backward-only
// share is published beside it. Masked parcel numbers ("2580018***") are matched by street address as well.
//
// ⚠️ TRAP 5 — THE WILDFIRE LABEL IS ELIGIBILITY, NOT DAMAGE. "2025 WILDFIRE PROJECT" goes on any permit at an
// eligible property, including new pools. The fire area is measured by the Brentwood - Pacific Palisades plan area,
// and the label is published only as a cross-check.
//
// ⚠️ TRAP 6 — CUBIC YARDS ARE NOT MEASURABLE. Only ~10% of home permits state a quantity, in a dozen formats
// ("59.14 CY", "3,705 C.Y.", "EXPORT OF 4,935 CUBIC YARDS"). No volume figures are published.
//
// ⚠️ TRAP 7 — APPROVAL DAYS DESCRIBE ISSUED PERMITS ONLY. The source holds permits that were issued, so the days
// from submittal to issue leave out applications still in review or abandoned. Medians are by issue year and by
// plan-check route, never pooled across routes (counter review takes weeks, regular plan check months).
//
// ⚠️ TRAP 9 — A NEW POOL NEEDS A GRADING PERMIT MAINLY IN THE HILLSIDE AREA, A FILLED-IN POOL NEEDS ONE ANYWHERE.
// LADBS requires grading permits "for any grading work in the hillside grading area, removal and re-compaction, or
// backfill", and its pool-backfill bulletin (P/BC 2026-111) says a grading permit is required whether the shell is
// removed or left in place. So new-pool counts cover hillside lots (90-96% of them) while fill-ins cover the whole City.
// Never compare the two citywide: the pool columns are split into hillside and flat lots.
//
// ⚠️ TRAP 8 — AREA NAMES. The cpa field has truncated spellings, folded by prefix, plus reordered or retired names in
// RENAMED_AREAS. Ties go to the most common spelling.

import { writeFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = process.cwd(); // run from the site root: output defaults to ./public/data/<slug>
const SLUG = "los-angeles-grading-retaining-wall-permit-report-2026";
const BASE = "https://data.lacity.org/resource";
const BLDG = "pi9x-tg5x";
const DATASET_URL = "https://data.lacity.org/Housing-and-Real-Estate/Building-and-Safety-Building-Permits-Issued-from-2/pi9x-tg5x";
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0 Safari/537.36";

const arg = (f, d) => { const i = process.argv.indexOf(f); return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : d; };
const OUT = resolve(ROOT, arg("--out", `public/data/${SLUG}`));
const CUTOFF = arg("--cutoff", "11-30");
const AUDIT = process.argv.includes("--audit");
const FIRST_YEAR = 2020, HOUSE_DAYS = 365, WALL_DAYS = 180, PAL = "Brentwood - Pacific Palisades", HOMES = "1 or 2 Family Dwelling";

// ---- classification -----------------------------------------------------------------------------
// A pool or spa, not a pool house, pool equipment or a pool deck.
// Run-on text is common ("POOLCUT 73 CY", "POOL2 OF 2"), so no word boundary after POOL. Never inside "CESSPOOL".
const POOL = String.raw`(?:SWIMMING\s*|SWIMING\s*|SWIM\s+)?(?<![A-Z])(?:POOLS?|SPAS?(?![A-Z]))(?!\s*(?:HOUSE|EQUIP|DECK|ROOM|CABANA|BATH|FENCE|BARRIER|COVER|BUILDING))`;
// Words allowed between "(E)" and "POOL" ("(E) 725 SQFT SWIMMING POOL", "(E) DETACHED SPA"), never another structure or
// a new thing ("EXISTING SFD, NEW POOL" is a new pool).
const GAP = String.raw`(?:(?!NEW\b|PROPOSED\b|\(N\)|FOR\b|TO\b|WITH\b|AND\b|&|SFD|SFR|S\.F\.D|DWELLING|HOUSE|RESIDENCE|HOME|ADU|GARAGE|BUILDING|STRUCTURE|ADDITION|EXCAVATION|LOT|SITE)[\w.,'/-]+\s+)`;
// The existing pool: "(E) POOL", "EXISTING 500 SQ.FT POOL", "(E)SWIMMING POOL", "E SWIMMING POOL", typos ("EXISITNG").
const EXIST = String.raw`(?:\(E\)|\bE\)|\bE(?=\s)|\bEXIST\w*|\bEXISIT\w*|\bEXSIT\w*|\bEXSIST\w*|\bEXITING|\bEX\b\.?|\bOLD)`;
export const RE = {
  revisionWords: /SUPPLE?L?E?MENTAL\s+APPLICATION|SUPPLE?L?E?MENTAL\s+(PERMIT\s+)?(TO|FOR)\s+(PERMIT|P\/C|PC|PLAN\s+CHECK|#|\d)|^\W*REVISION|REVISIONS?\s+(TO|FOR|OF)\s+(THE\s+|AN?\s+)?(APPROVED|PERMIT|ORIGINAL|PREVIOUS|GRADING)|CHANGES?\s+TO\s+(AN?\s+|THE\s+)?(APPROVED|ORIGINAL)/i,
  pool: new RegExp(POOL, "i"),
  existingPool: new RegExp(String.raw`${EXIST}\s*${GAP}{0,3}${POOL}`, "i"),
  // The pool itself being filled or taken out.
  fillPool: new RegExp([
    String.raw`BACK\s*-?\s*FIL+\w*\s+(?:OF\s+|IN\s+)?(?:THE\s+|AN?\s+)?(?:${EXIST}\s*)?${GAP}{0,2}${POOL}`,
    String.raw`${POOL}\s+(?:AND\s+SPA\s+)?BACK\s*-?\s*FIL`,
    String.raw`\bFILL\s+(?:IN\s+)?(?:THE\s+)?${EXIST}`,
    String.raw`(?:POOL|SPA)\s+SHELL|\bSHELL\s+(?:TO\s+|SHALL\s+|WILL\s+)|REMOV\w*\s+(?:OF\s+)?(?:THE\s+)?(?:\w+\s+){0,2}SHELL`,
    String.raw`(?:REMOV\w*|DEMO\w*|ABANDON\w*)\s+(?:OF\s+)?(?:THE\s+)?${EXIST}?\s*${GAP}{0,2}${POOL}`,
    String.raw`(?:BACK\s*-?\s*FIL+\w*|\bFILL)[^.]{0,25}${EXIST}\s*${GAP}{0,3}${POOL}`,
    String.raw`${EXIST}\s*${GAP}{0,3}${POOL}[^.]{0,40}(?:BACK\s*-?\s*FIL|\bFILL|REMOV|DEMO|ABANDON)`,
  ].join("|"), "i"),
  newPool: new RegExp(String.raw`(?:NEW\s+|\(N\)\s*|PROPOSED\s+|RELOCATED\s+)(?:IN-?GROUND\s+|IRREGULAR\s+SHAPED\s+)?${POOL}|EXCAVAT\w*\s+(?:AND\s+BACKFILL\s+)?FOR\s+(?:THE\s+)?(?:\(N\)\s*|NEW\s+)${POOL}`, "i"),
  // Changing a pool: these words must sit next to the pool, so "ALTERATION TO (E) SFD" elsewhere does not count, and
  // "REPLACE WITH CERTIFIED FILL" is filling, not replacing.
  remodelPool: new RegExp(String.raw`(?:REMODEL|ALTER|RESHAP|ENLARG|REDUC|NARROW|REPLAC\w*(?!\s+WITH)|PORTION|PARTIAL|PART\s+OF|RENOVAT|MODIF|EXPAN|CONVERT|DEEPEN|RAIS\w*\s+(?:THE\s+)?(?:DEPTH|FLOOR|BOTTOM)|IN\s+PLACE\s+OF)[^.]{0,30}${POOL}|${POOL}[^.]{0,30}(?:REMODEL|ALTER|RESHAP|ENLARG|REDUC|NARROW|EXPAN|RENOVAT|MODIF|DEEPEN|DEPTH)`, "i"),
  // Misspellings are common ("REATINING", "RETAINIG", "RATAINING", "ERTAINING", "RT WALL"). Any R..T word right before
  // WALL counts, except "RATED" (a fire-rated wall).
  wall: /RETAINING|RETAING|RET\.?\s*WALL|\bR\/W\b|PROTO\s*-?\s*TYPE\s+(II|I|2|1)\b|\b(?:REA?T|RT|ERT|RAT)(?!ED\b)[A-Z]{0,8}[.,]?\s*WALLS?\b/i,
  basement: /(?<!\(E\)\s{0,2}|EXISTING\s{1,2}|EXIST\.?\s{1,2})(BASEMENT|SUBTERRANEAN|CELLAR)/i,
  // Soil nails and plain "stabilize" also describe shoring for a new house, so only slope wording counts.
  slope: /SLOPE\s+(REPAIR|STABILI|RESTOR|FAILURE|REMEDIA)|REMEDIAL\s+(SLOPE|REPAIR)|LANDSLIDE|SLIDE\s+(AREA\s+)?REPAIR|EROSION|DEBRIS\s+(FLOW|BASIN)|MUDFLOW|SURFICIAL\s+(SLOPE\s+)?FAILURE/i,
  // An old septic tank, seepage pit or cesspool filled in. A NEW septic system (OWTS) is not grading of this kind.
  septic: /(BACK\s*-?\s*FIL|\bFILL|INFILL|ABANDON|COVER|SLURRY|CLSM|REMOV)[^.]{0,60}(SEPTIC|SEEPAGE|CESSPOOL)|(SEPTIC|SEEPAGE|CESSPOOL)[^.]{0,40}(BACK\s*-?\s*FIL|\bFILL|INFILL|ABANDON|SLURRY|CLSM)/i,
  wildfire: /WILDFIRE|WILD\s+FIRE/i,
};
const middle = (nbr) => { const m = /^\d{5}-(\d{5})-\d+/.exec(nbr || ""); return m ? Number(m[1]) : null; };
export const isRevision = (p) => { const m = middle(p.permit_nbr); return m === null || m % 10000 !== 0 || RE.revisionWords.test(p.work_desc || ""); };
// Multi-label: one permit can grade for a pool and backfill a wall. Pool work is split three ways (TRAP 2):
//   pool_fill_in  the existing pool is filled in or taken out, and no new pool or remodel is named;
//   pool_remodel  the existing pool is changed: partly filled, reshaped, enlarged, or replaced by a new one;
//   new_pool      any other pool or spa named in a grading permit (a new pool, often listed with a new house).
export function kinds(p) {
  const w = p.work_desc || "";
  const k = [];
  if (RE.pool.test(w)) {
    const existing = RE.existingPool.test(w), fill = RE.fillPool.test(w), isNew = RE.newPool.test(w), remodel = RE.remodelPool.test(w);
    // A new pool with backfill wording but no existing pool named ("(N) POOL AND POOL BACKFILL") is a new pool.
    if (isNew && !existing && !remodel) k.push("new_pool");
    else if (fill && !isNew && !remodel) k.push("pool_fill_in");
    else if (existing || fill || remodel) k.push("pool_remodel");
    else k.push("new_pool");
  }
  if (RE.wall.test(w)) k.push("retaining_wall");
  if (RE.basement.test(w)) k.push("basement");
  if (RE.slope.test(w)) k.push("slope_repair");
  if (RE.septic.test(w)) k.push("septic_backfill");
  return k;
}
export const KINDS = ["new_pool", "pool_fill_in", "pool_remodel", "retaining_wall", "basement", "slope_repair", "septic_backfill"];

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
const median = (xs) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const key = (s) => (s || "").toLowerCase().replace(/[^a-z]/g, "");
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

// ---- main ---------------------------------------------------------------------------------------
const main = async () => {
  const extract = new Date().toISOString().slice(0, 10);
  const SEL = "permit_nbr, apn, primary_address, cpa, apc, permit_type, permit_sub_type, use_desc, work_desc, issue_date, submitted_date, business_unit, status_desc";
  const grading = await fetchAll(BLDG, "permit_type='Grading'", SEL);
  // Structural wall permits: every non-grading permit spelling "RETAINING" out, plus Nonbldg permits that mention a wall
  // under a misspelling, kept only if the wall rule matches.
  const wallsRaw = [...await fetchAll(BLDG, "permit_type!='Grading' AND upper(work_desc) like '%RETAINING%'", SEL),
    ...(await fetchAll(BLDG, "starts_with(permit_type, 'Nonbldg') AND upper(work_desc) like '%WALL%' AND upper(work_desc) not like '%RETAINING%'", SEL)).filter((p) => RE.wall.test(p.work_desc || ""))];
  const newBld = await fetchAll(BLDG, "permit_type='Bldg-New' AND (use_desc='Dwelling - Single Family' OR use_desc='Duplex')", "permit_nbr, apn, primary_address, issue_date");
  const norm = areaNormalizer([...grading, ...wallsRaw].map((r) => r.cpa));
  const lastYear = +extract.slice(0, 4) - (extract.slice(5, 10) > CUTOFF ? 0 : 1);
  const years = []; for (let y = FIRST_YEAR; y <= lastYear; y++) years.push(y);

  // New houses by parcel and by address (TRAP 4).
  const houseByApn = new Map(), houseByAddr = new Map();
  for (const b of newBld) {
    if (isRevision(b) || !b.issue_date) continue;
    const d = day(b.issue_date);
    if (b.apn && !b.apn.includes("*")) (houseByApn.get(b.apn) || houseByApn.set(b.apn, []).get(b.apn)).push(d);
    const a = addrKey(b.primary_address); if (a) (houseByAddr.get(a) || houseByAddr.set(a, []).get(a)).push(d);
  }
  // Backward-only version: a house permit issued in the 365 days up to the grading permit. Recent grading permits have
  // had less time for a LATER house permit to appear, so the two-sided share is a floor for them; this one is not.
  const houseBefore = (p) => {
    const d = day(p.issue_date), hit = (xs) => (xs || []).some((x) => d - x >= 0 && d - x <= HOUSE_DAYS);
    if (p.apn && !p.apn.includes("*")) return hit(houseByApn.get(p.apn));
    const a = addrKey(p.primary_address); return a ? hit(houseByAddr.get(a)) : false;
  };
  const nearHouse = (p) => {
    const d = day(p.issue_date), hit = (xs) => (xs || []).some((x) => Math.abs(x - d) <= HOUSE_DAYS);
    if (p.apn && !p.apn.includes("*")) return hit(houseByApn.get(p.apn));
    const a = addrKey(p.primary_address); return a ? hit(houseByAddr.get(a)) : false;
  };

  const all = grading.filter((p) => p.issue_date && +p.issue_date.slice(0, 4) >= FIRST_YEAR);
  const revisions = all.filter(isRevision);
  const orig = all.filter((p) => !isRevision(p));
  // Exact repeats: same parcel, same first 40 characters of text, within 180 days (re-issued permits).
  const seen = new Map(); let repeats = 0;
  const jobs = [];
  for (const p of [...orig].sort((a, b) => (a.issue_date < b.issue_date ? -1 : 1))) {
    const k = `${p.apn || addrKey(p.primary_address)}|${(p.work_desc || "").toUpperCase().replace(/\s+/g, " ").slice(0, 40)}`;
    const prev = seen.get(k);
    if (prev !== undefined && day(p.issue_date) - prev <= WALL_DAYS) { repeats++; seen.set(k, day(p.issue_date)); continue; }
    seen.set(k, day(p.issue_date));
    jobs.push({ ...p, area: norm(p.cpa), region: p.apc ? p.apc.split(", ")[0].trim() : null, kinds: kinds(p),
      hillside: p.use_desc === "Grading - Hillside", pal: norm(p.cpa) === PAL, fire_label: RE.wildfire.test(p.work_desc || "") });
  }
  const homes = jobs.filter((p) => p.permit_sub_type === HOMES);
  for (const p of homes) { p.new_house = nearHouse(p); p.house_before = houseBefore(p); }
  const win = (rows, y) => rows.filter((p) => +p.issue_date.slice(0, 4) === y && inWindow(p.issue_date));

  // Structural retaining-wall permits at homes (TRAP 3).
  const wallPermits = wallsRaw.filter((p) => p.issue_date && +p.issue_date.slice(0, 4) >= FIRST_YEAR && p.permit_sub_type === HOMES && !isRevision(p));
  const newWalls = wallPermits.filter((p) => p.permit_type === "Nonbldg-New").map((p) => ({ ...p, area: norm(p.cpa), pal: norm(p.cpa) === PAL, hillside: null }));
  const wallRepairs = wallPermits.filter((p) => p.permit_type === "Nonbldg-Alter/Repair");
  const wallDays = new Map();
  for (const p of wallPermits) { const k = p.apn && !p.apn.includes("*") ? p.apn : addrKey(p.primary_address); if (k) (wallDays.get(k) || wallDays.set(k, []).get(k)).push(day(p.issue_date)); }
  const gradingWalls = homes.filter((p) => p.kinds.includes("retaining_wall"));
  const paired = gradingWalls.filter((p) => { const k = p.apn && !p.apn.includes("*") ? p.apn : addrKey(p.primary_address); return (wallDays.get(k) || []).some((x) => Math.abs(x - day(p.issue_date)) <= WALL_DAYS); });

  // ---- by year ----
  const byYear = years.map((y) => {
    const h = win(homes, y), pal = h.filter((p) => p.pal), w = win(newWalls, y);
    const row = {
      year: y,
      home_grading_permits: h.length,
      palisades_plan_area: pal.length,
      rest_of_city: h.length - pal.length,
      hillside: h.filter((p) => p.hillside).length,
      hillside_pct: pct(h.filter((p) => p.hillside).length, h.length),
    };
    for (const k of KINDS) row[k] = h.filter((p) => p.kinds.includes(k)).length;
    row.new_pool_rest_of_city = h.filter((p) => !p.pal && p.kinds.includes("new_pool")).length;
    row.pool_fill_in_rest_of_city = h.filter((p) => !p.pal && p.kinds.includes("pool_fill_in")).length;
    // TRAP 9: compare pools only within the same kind of lot.
    row.new_pool_hillside_rest_of_city = h.filter((p) => !p.pal && p.hillside && p.kinds.includes("new_pool")).length;
    row.pool_fill_in_hillside_rest_of_city = h.filter((p) => !p.pal && p.hillside && p.kinds.includes("pool_fill_in")).length;
    row.pool_fill_in_flat_rest_of_city = h.filter((p) => !p.pal && !p.hillside && p.kinds.includes("pool_fill_in")).length;
    row.new_pool_hillside_pct = pct(h.filter((p) => p.hillside && p.kinds.includes("new_pool")).length, h.filter((p) => p.kinds.includes("new_pool")).length);
    row.no_kind_named = h.filter((p) => !p.kinds.length).length;
    row.tied_to_new_house = y >= FIRST_YEAR + 1 ? h.filter((p) => p.new_house).length : null;
    row.tied_to_new_house_pct = y >= FIRST_YEAR + 1 ? pct(h.filter((p) => p.new_house).length, h.length) : null;
    row.house_permit_in_year_before_pct = y >= FIRST_YEAR + 1 ? pct(h.filter((p) => p.house_before).length, h.length) : null;
    row.pool_fill_in_tied_to_new_house = y >= FIRST_YEAR + 1 ? h.filter((p) => p.new_house && p.kinds.includes("pool_fill_in")).length : null;
    row.outside_west_la_region = h.filter((p) => p.region !== "West Los Angeles").length;
    row.wildfire_label = h.filter((p) => p.fire_label).length;
    row.new_retaining_wall_permits = w.length;
    row.new_retaining_wall_permits_palisades = w.filter((p) => p.pal).length;
    row.all_grading_permits_all_property_types = win(jobs, y).length;
    return row;
  });

  // ---- by month (homes) ----
  const byMonth = [];
  for (let y = FIRST_YEAR; y <= +extract.slice(0, 4); y++) for (let m = 1; m <= 12; m++) {
    const ym = `${y}-${String(m).padStart(2, "0")}`;
    if (ym > extract.slice(0, 7) || (ym === extract.slice(0, 7))) break;
    const h = homes.filter((p) => p.issue_date.slice(0, 7) === ym);
    byMonth.push({ month: ym, home_grading_permits: h.length, palisades_plan_area: h.filter((p) => p.pal).length, new_pool: h.filter((p) => p.kinds.includes("new_pool")).length, pool_fill_in: h.filter((p) => p.kinds.includes("pool_fill_in")).length });
  }

  // ---- by area (homes, last three windows) ----
  const ys = years.slice(-3), areas = new Map();
  for (const p of homes) {
    const y = +p.issue_date.slice(0, 4);
    if (!ys.includes(y) || !inWindow(p.issue_date) || !p.area) continue;
    const a = areas.get(p.area) || areas.set(p.area, { region: p.region, ...Object.fromEntries(ys.map((v) => [v, 0])), hill: 0 }).get(p.area);
    a[y]++; if (y === lastYear && p.hillside) a.hill++;
  }
  const byArea = [...areas.entries()].map(([area, a]) => ({
    community_plan_area: area, region: a.region,
    ...Object.fromEntries(ys.map((v) => [`permits_${v}`, a[v]])),
    [`change_${ys[0]}_to_${lastYear}_pct`]: chg(a[lastYear], a[ys[0]]),
    [`hillside_pct_${lastYear}`]: pct(a.hill, a[lastYear]),
  })).sort((x, y) => y[`permits_${lastYear}`] - x[`permits_${lastYear}`] || (x.community_plan_area < y.community_plan_area ? -1 : 1));

  // ---- approval days by route (homes, by issue year; TRAP 7) ----
  const ROUTES = ["Plan Check at Counter", "Expanded Counter Plan Check", "Regular Plan Check"];
  const approval = years.map((y) => {
    const h = win(homes, y).filter((p) => p.submitted_date && p.submitted_date <= p.issue_date);
    const row = { year: y, with_submitted_date: h.length };
    for (const r of ROUTES) { const d = h.filter((p) => p.business_unit === r).map((p) => day(p.issue_date) - day(p.submitted_date)); row[`${key(r)}_n`] = d.length; row[`${key(r)}_median_days`] = median(d); }
    return row;
  });

  // ---- regions (homes, last window vs 2024 and first) ----
  const regions = [...new Set(homes.map((p) => p.region).filter(Boolean))].sort().map((r) => {
    const n = (y) => win(homes, y).filter((p) => p.region === r).length;
    return { region: r, [`permits_${FIRST_YEAR}`]: n(FIRST_YEAR), [`permits_${lastYear - 1}`]: n(lastYear - 1), [`permits_${lastYear}`]: n(lastYear) };
  });

  const last = byYear.at(-1);
  const json = {
    title: "2026 Los Angeles Grading and Retaining Wall Permit Report",
    slug: SLUG,
    source: { dataset: BLDG, url: DATASET_URL, extract_date: extract, window: `Jan 1 – ${CUTOFF} of each year, ${FIRST_YEAR}–${lastYear}` },
    measure: "Original grading permits (revisions removed, exact re-issues merged) on 1 or 2 family dwelling lots, counted by issue date. Kinds of work are read from the work description and can overlap. 'Tied to a new house' means a new single-family house or duplex permit on the same parcel (or, for masked parcel numbers, the same street address) within 365 days either side. New retaining walls are the structural 'Nonbldg-New' permits whose text names a retaining wall.",
    counts: {
      grading_permits_since_2020: all.length,
      revisions_removed: revisions.length,
      exact_reissues_merged: repeats,
      original_permits: jobs.length,
      home_permits: homes.length,
      masked_apn_home_permits: homes.filter((p) => (p.apn || "").includes("*")).length,
      grading_wall_permits_at_homes: gradingWalls.length,
      grading_wall_permits_with_structural_wall_permit_within_180_days: paired.length,
      grading_wall_permits_paired_pct: pct(paired.length, gradingWalls.length),
      structural_wall_permits_at_homes: wallPermits.length,
      new_wall_permits_at_homes: newWalls.length,
      wall_repair_permits_at_homes: wallRepairs.length,
    },
    by_year: byYear,
    approval_days_by_route: approval,
    regions,
  };
  if (AUDIT) {
    const rnd = (seed) => () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
    const r = rnd(+(process.env.SEED || 7));
    const pick = (rows, n) => { const a = [...rows]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a.slice(0, n); };
    const show = (label, rows) => { console.log(`\n== ${label} (${rows.length})`); for (const p of pick(rows, 40)) console.log(` ${p.permit_nbr} | ${p.kinds ? p.kinds.join(",") : ""} | ${(p.work_desc || "").slice(0, 160)}`); };
    for (const k of KINDS) show(k, homes.filter((p) => p.kinds.includes(k)));
    show("no kind named", homes.filter((p) => !p.kinds.length));
    show("revisions", revisions.filter((p) => p.permit_sub_type === HOMES));
    show("new walls (structural)", newWalls);
    show("tied to new house", homes.filter((p) => p.new_house && +p.issue_date.slice(0, 4) >= 2021));
  }

  mkdirSync(OUT, { recursive: true });
  writeFileSync(resolve(OUT, "grading-retaining-walls.json"), JSON.stringify(json, null, 2) + "\n");
  writeFileSync(resolve(OUT, "grading-by-year.csv"), csv(byYear));
  writeFileSync(resolve(OUT, "grading-by-month.csv"), csv(byMonth));
  writeFileSync(resolve(OUT, "grading-by-community-plan-area.csv"), csv(byArea));
  writeFileSync(resolve(OUT, "grading-approval-days.csv"), csv(approval));
  console.log(`wrote ${OUT}`);
  console.log(`homes ${lastYear}: ${last.home_grading_permits} (Palisades ${last.palisades_plan_area}, rest ${last.rest_of_city}); new walls ${last.new_retaining_wall_permits}`);
  console.table(byYear.map((r) => ({ y: r.year, n: r.home_grading_permits, pal: r.palisades_plan_area, rest: r.rest_of_city, pool: r.new_pool, fill: r.pool_fill_in, wall: r.retaining_wall, house: r.tied_to_new_house_pct, walls: r.new_retaining_wall_permits })));
};
if (process.argv[1] && process.argv[1].endsWith("la-grading-permit-data.mjs")) main().catch((e) => { console.error(e); process.exit(1); });
