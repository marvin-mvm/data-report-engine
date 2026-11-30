#!/usr/bin/env node
// Rebuild the LA SB 9 dataset behind /blog/los-angeles-sb-9-report-2026.
//
// Source: City of Los Angeles open data, dataset pi9x-tg5x
// ("Building and Safety - Building Permits Issued from 2020 to Present").
// Public, no API key, updated daily. Portal is data.lacity.org — .gov does not resolve.
// Cross-check only: the City's Annual Progress Report data on data.ca.gov (APR Table A2). Its SB 9 tags are
// matched to this report's permits by permit number, never mixed into the counts.
//
// Usage:
//   node examples/la-building-permits/la-sb9-data.mjs                  # rewrite the published dataset
//   node examples/la-building-permits/la-sb9-data.mjs --out /tmp/x     # dry run
//   node examples/la-building-permits/la-sb9-data.mjs --cutoff 12-31   # move the matched window
//   node examples/la-building-permits/la-sb9-data.mjs --audit          # print classification samples
//
// WHAT IS MEASURED: homes created by building permits that cite SB 9 (Gov Code 65852.21 two-unit
// developments, 66411.7 urban lot splits), and the share of new single-family house permits that cite it.
//
// ⚠️ TRAP 1 — THERE IS NO SB 9 FIELD. Permits are found from the work description, which names the law
// about ten ways ("SB9", "SB-9", "Senate Bill 9", "Sentae Bill 9", "WB9", the code sections, "two-unit
// development"). Run-on text matters: "per SB91 OF 2" is "SB9" then "1 of 2". Projects that never name the
// law can't be found, so every count is a floor. Hand audit: 30/30 matches were SB 9 work.
//
// ⚠️ TRAP 2 — REVISIONS. An original's permit-number middle block ends in 0000; a revision counts up from
// it. Original-numbered permits described as "supplemental to permit #..." are revisions too.
//
// ⚠️ TRAP 3 — UNITS. The City's du_changed field is trusted and corrected only where the text contradicts
// it: a new duplex counts 2, anything else at most 1 (house-to-duplex conversions read 2 but add one).
// Permits with no unit recorded (carports, grading, pools, remodels) count 0. A hand read of the 80 such
// building permits found ~29 that do describe a unit, so homes are a floor by ~1.5%.
//
// ⚠️ TRAP 4 — RE-DESIGNATIONS ARE NOT NEW HOMES. A permit that turns an existing ADU, junior ADU or older
// "second unit" into the SB 9 unit (adu_changed -1, or conversion wording) counts 0 and is reported apart.
//
// ⚠️ TRAP 5 — SINGLE-FAMILY ZONES CARRY PREFIXES. "(T)(Q)RE20-1" and "[Q]R1-1" are single-family lots;
// the zone test must skip any run of (X) / [X] prefixes, or 77 new houses since 2023 drop out.
//
// ⚠️ TRAP 6 — LOT SPLITS ARE NOT BUILDING PERMITS. They are parcel maps filed with City Planning, so they
// barely appear here; and a split can change the parcel number, so the "no demolition" share is an upper bound.
//
// ⚠️ TRAP 7 — the cpa field has truncated duplicates of three areas; merge them.
// Timing includes applicant time and covers only issued permits. Completion is a fixed-horizon share of a
// whole issue-year cohort, published only once every permit in it has had the full horizon (survivorship).
// square_footage and declared valuation are not used.

import { writeFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = process.cwd(); // run from the site root: output defaults to ./public/data/<slug>
const SLUG = "los-angeles-sb-9-report-2026";
const API = "https://data.lacity.org/resource/pi9x-tg5x.json";
const DATASET_URL = "https://data.lacity.org/City-Infrastructure-Service-Requests/Building-and-Safety-Building-Permits-Issued-from-2/pi9x-tg5x";
const APR_SQL = "https://data.ca.gov/api/3/action/datastore_search_sql";
const APR_RESOURCE = "fe505d9b-8c36-42ba-ba30-08bc4f34e022";
const APR_URL = "https://data.ca.gov/dataset/housing-element-annual-progress-report-apr-data-by-jurisdiction-and-year";
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0 Safari/537.36";

const arg = (f, d) => { const i = process.argv.indexOf(f); return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : d; };
const OUT = resolve(ROOT, arg("--out", `public/data/${SLUG}`));
const CUTOFF = arg("--cutoff", "10-31");
const AUDIT = process.argv.includes("--audit");
const FIRST_YEAR = 2020, SB9_FIRST_YEAR = 2022, AREA_FROM = "2023-01-01";
const PAL = "Brentwood - Pacific Palisades";
const KINDS = ["new_house", "new_duplex", "addition", "conversion"];

// ---- text rules ---------------------------------------------------------------------------------
const LIKES = ["%SB9%", "%SB 9%", "%SB-9%", "%S.B. 9%", "%S.B.9%", "%S.B 9%", "%SENATE BILL 9%", "%65852.21%", "%66411.7%",
  "%TWO UNIT DEV%", "%TWO-UNIT DEV%", "%2 UNIT DEV%", "%2-UNIT DEV%", "%URBAN LOT SPLIT%", "%LOT SPLIT%", "%TWO UNIT HOUSING%"];
// "SENATE BILL 9TWO-UNIT DEVELOPMENT" is run on too, so the bill number ends at a non-digit, not a word boundary.
const SB9 = /S\s?\.?\s?B\s?\.?\s*-?\s*9(?!\d)|S\s?\.?\s?B\s?\.?\s*-?\s*9(?=\d\s*(OF\b|\.))|\bWB9\b|SEN\w*\s+BILL\s+9(?!\d)|65852\.21|66411\.7|\b(TWO|2)[\s-]*UNITS?\s+DEVELOP/i;
const SUPPL = /SUPP?L\w*\.?\s+(PERMIT\s+)?(TO|FOR|REF)|SUPP?L\w*\s*#|SUPP?L\w*\s+\d{5}-|REVISION\s+TO\s+PERMIT|EPLANSUPPL/i;
const WILD = /WILDFIRE|FIRE\s+REBUILD|EO\s*-?\s*[18]\b/i;
const SRC = String.raw`(\(E\)|EXIST\w*|EX\.?)?\s*(\d+[\s-]*STORY\s+)?(DETACHED\s+|ATTACHED\s+|DET\.?\s+)?(\d+[\s-]*STORY\s+)?(ACCESSORY\s+DWELLING(\s+UNIT)?|ADU|JADU|JUNIOR\s+ACCESSORY\s+DWELLING(\s+UNIT)?|(2ND|SECOND)\s+(DWELLING\s+)?UNIT\s+PER\s+(ZA|AB)[^.;]{0,20}?|(2ND|SECOND)\s+DWELLING\s+PER\s+ZA[^.;]{0,20}?)`;
const RELAB = new RegExp(String.raw`CONVER\w*\s+(A\s+|AN\s+|THE\s+)?(PORTION\s+OF\s+(AN?\s+)?)?` + SRC +
  String.raw`\b(?:(?!\bINTO\b|\bTO\b)[^.;]){0,70}\b(IN)?TO\s+(?!(BE\s+)?(AN?\s+)?(\(N\)\s*|NEW\s+)?(ATTACHED\s+|DETACHED\s+)?(ACCESSORY|ADU|JADU|JUNIOR))`, "i");
const DUPW = /DUPLEX|TWO\s+UNITS|2\s+UNITS|\(2\)\s*UNITS|ATTACHED\s+SB\s*9\s+UNIT/i;
const SFZ = /^(\[\w+\]|\(\w+\))*(R1|RS|RA|RE)/;
const HOUSE = /\bSFD\b|S\.F\.D|SINGLE[\s-]+FAMILY|DWELLING|RESIDENCE|\bHOUSE\b|DUPLEX/i;
const TWO_STORY = /(2|TWO|3|THREE)[\s-]*STOR(Y|IES)|2ND\s+(FLOOR|STORY)/i;
const LOT_SPLIT = /LOT\s+SPLIT/i;

const int = (v) => { const x = Math.trunc(Number(v)); return Number.isFinite(x) ? x : 0; };
const isOrig = (p) => ((p.permit_nbr || "").split("-")[1] || "").endsWith("0000");
const isRevision = (p) => !isOrig(p) || SUPPL.test(p.work_desc || "");

export function sb9Kind(p) {
  const t = p.permit_type || "", w = p.work_desc || "", du = int(p.du_changed), adu = int(p.adu_changed);
  if (!t.startsWith("Bldg") || t === "Bldg-Demolition") return "no_unit";
  if (du < 0) return "to_adu";
  if (du === 0) return "no_unit";
  if (adu < 0 || RELAB.test(w)) return "re_designation";
  if (t === "Bldg-New") return p.use_desc === "Duplex" || (du >= 2 && DUPW.test(w)) ? "new_duplex" : "new_house";
  return t === "Bldg-Addition" ? "addition" : "conversion";
}
export const homesFor = (kind) => (kind === "new_duplex" ? 2 : KINDS.includes(kind) ? 1 : 0);

// ---- helpers ------------------------------------------------------------------------------------
async function soql(q) {
  const r = await fetch(`${API}?$query=${encodeURIComponent(q)}`, { headers: { "User-Agent": UA } });
  if (!r.ok) throw new Error(`Socrata ${r.status}: ${(await r.text()).slice(0, 200)}`);
  const b = await r.json();
  if (!Array.isArray(b)) throw new Error(`Socrata error: ${JSON.stringify(b).slice(0, 200)}`);
  return b;
}
async function fetchAll(where, select) {
  const out = [];
  for (let off = 0; ; off += 50000) {
    const page = await soql(`SELECT ${select} WHERE ${where} ORDER BY permit_nbr LIMIT 50000 OFFSET ${off}`);
    out.push(...page);
    if (page.length < 50000) break;
  }
  return out;
}
async function aprSb9() {
  // City of LA rows the state tags as SB 9, building permit issued in the report year.
  const sql = `SELECT "YEAR", "JURS_TRACKING_ID" FROM "${APR_RESOURCE}" WHERE "JURIS_NAME"='LOS ANGELES' AND "APPROVE_SB35" ILIKE '%SB 9%'
    AND "BP_ISSUE_DT1" IS NOT NULL AND LEFT(CAST("BP_ISSUE_DT1" AS text),4)=CAST("YEAR" AS text) AND CAST("NO_BUILDING_PERMITS" AS numeric) > 0`;
  try {
    const r = await fetch(`${APR_SQL}?sql=${encodeURIComponent(sql)}`, { headers: { "User-Agent": UA } });
    const b = await r.json();
    if (!b.success) throw new Error(JSON.stringify(b.error).slice(0, 200));
    const by = new Map();
    for (const x of b.result.records) { if (!by.has(+x.YEAR)) by.set(+x.YEAR, new Set()); by.get(+x.YEAR).add(x.JURS_TRACKING_ID); }
    return by;
  } catch (e) { console.warn(`APR cross-check unavailable: ${e.message}`); return null; }
}
const day = (s) => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10)) / 86400000;
const pct = (a, b) => (b ? Math.round((1000 * a) / b) / 10 : null);
const median = (xs) => { const s = [...xs].sort((a, b) => a - b), n = s.length; return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2; };
const atFrac = (xs, q) => { const s = [...xs].sort((a, b) => a - b); return s[Math.floor(q * (s.length - 1))]; };
const inWindow = (iso) => iso.slice(5, 10) <= CUTOFF;
const key = (s) => (s || "").toLowerCase().replace(/[^a-z]/g, "");
function areaNormalizer(labels) {
  const canon = [...new Set(labels.filter(Boolean).map((l) => l.split(", ")[0].trim()))].sort((a, b) => b.length - a.length);
  const memo = new Map();
  return (label) => {
    if (!label) return null;
    if (!memo.has(label)) { const f = label.split(", ")[0].trim(), k = key(f); memo.set(label, canon.find((c) => key(c) === k || key(c).startsWith(k)) ?? f); }
    return memo.get(label);
  };
}
const yr = (r) => +r.iss.slice(0, 4);
const homes = (xs) => xs.reduce((s, r) => s + r.homes, 0);
const valley = (r) => /Valley/.test(r.apc || "");
const sfz = (r) => SFZ.test(r.zone || "");

// ---- main ---------------------------------------------------------------------------------------
const main = async () => {
  const COLS = "permit_nbr, permit_type, use_desc, apc, cpa, zone, hl, zip_code, apn, du_changed, adu_changed, junior_adu, work_desc, submitted_date, issue_date, cofo_date";
  const raw = await fetchAll(LIKES.map((p) => `upper(work_desc) like '${p}'`).join(" OR "), COLS);
  const housesRaw = await fetchAll(`permit_type='Bldg-New' AND use_desc in('Dwelling - Single Family','Duplex')`, COLS);
  const demo = await fetchAll(`permit_type='Bldg-Demolition' AND permit_sub_type='1 or 2 Family Dwelling'`, "permit_nbr, use_desc, work_desc, apn, issue_date");
  const extract = new Date(Math.max(...[...raw, ...housesRaw].filter((x) => x.issue_date).map((x) => day(x.issue_date))) * 86400000).toISOString().slice(0, 10);
  const lastYear = +extract.slice(0, 4), END = `${lastYear}-${CUTOFF}`, WINDOW = `Jan 1 - ${CUTOFF}`;
  const norm = areaNormalizer([...raw, ...housesRaw].map((a) => a.cpa));

  const matched = raw.filter((p) => SB9.test(p.work_desc || "") && p.issue_date && p.issue_date.slice(0, 10) <= END);
  const S = matched.filter((p) => !isRevision(p)).map((p) => {
    const kind = sb9Kind(p), h = homesFor(kind);
    return { ...p, iss: p.issue_date.slice(0, 10), kind, homes: h, adus: h ? Math.max(0, int(p.adu_changed)) : 0, jadus: h ? Math.max(0, int(p.junior_adu)) : 0, area: norm(p.cpa) };
  });
  const U = S.filter((p) => p.homes > 0);
  const H = housesRaw.filter((h) => h.use_desc === "Dwelling - Single Family" && h.issue_date && !isRevision(h) && h.issue_date.slice(0, 10) <= END)
    .map((h) => ({ ...h, iss: h.issue_date.slice(0, 10), area: norm(h.cpa), sb9: SB9.test(h.work_desc || ""), wild: WILD.test(h.work_desc || "") }));
  const first = U.map((r) => r.iss).sort()[0];

  const counts = {
    permits_naming_sb9: matched.length, revisions_removed: matched.length - S.length, permits_counted: S.length, permits_with_homes: U.length,
    homes: homes(U), adus_alongside: U.reduce((s, r) => s + r.adus, 0), junior_adus_alongside: U.reduce((s, r) => s + r.jadus, 0),
    re_designations: S.filter((r) => r.kind === "re_designation").length, re_designations_by_adu_field: S.filter((r) => r.kind === "re_designation" && int(r.adu_changed) < 0).length,
    sb9_unit_to_adu: S.filter((r) => r.kind === "to_adu").length, no_unit_recorded: S.filter((r) => r.kind === "no_unit").length,
    no_unit_building_permits: S.filter((r) => r.kind === "no_unit" && (r.permit_type || "").startsWith("Bldg") && r.permit_type !== "Bldg-Demolition").length, lot_split_mentions: S.filter((r) => LOT_SPLIT.test(r.work_desc || "")).length,
    single_family_zone_pct: pct(U.filter(sfz).length, U.length), first_sb9_permit_issued: first,
    by_kind: Object.fromEntries(KINDS.map((k) => [k, { permits: U.filter((r) => r.kind === k).length, homes: homes(U.filter((r) => r.kind === k)) }])),
  };

  if (AUDIT) for (const k of [...KINDS, "re_designation", "to_adu", "no_unit"]) {
    const xs = S.filter((r) => r.kind === k); console.log(`\n== ${k} (${xs.length})`);
    for (let i = 0; i < Math.min(12, xs.length); i++) { const r = xs[Math.floor((i * xs.length) / 12)]; console.log(`   du ${int(r.du_changed)} adu ${int(r.adu_changed)}`, (r.work_desc || "").slice(0, 130)); }
  }

  const span = (from) => Array.from({ length: lastYear - from + 1 }, (_, i) => from + i);
  const byYear = span(SB9_FIRST_YEAR).map((y) => {
    const m = U.filter((r) => yr(r) === y && inWindow(r.iss));
    const row = { year: y, window: WINDOW, sb9_homes: homes(m), sb9_permits: m.length };
    for (const k of KINDS) row[`${k}_homes`] = homes(m.filter((r) => r.kind === k));
    return Object.assign(row, {
      adus_alongside: m.reduce((s, r) => s + r.adus, 0), permits_adding_adu_pct: pct(m.filter((r) => r.adus > 0).length, m.length),
      re_designations: S.filter((r) => yr(r) === y && inWindow(r.iss) && r.kind === "re_designation").length,
      sb9_homes_full_year: y < lastYear ? homes(U.filter((r) => yr(r) === y)) : null,
    });
  });
  const share = span(FIRST_YEAR).map((y) => {
    const L = H.filter((h) => yr(h) === y && inWindow(h.iss)), R = L.filter((h) => h.area !== PAL);
    return { year: y, window: WINDOW, new_houses_citywide: L.length, sb9_citywide: L.filter((h) => h.sb9).length, sb9_share_citywide_pct: pct(L.filter((h) => h.sb9).length, L.length),
      new_houses_outside_palisades: R.length, sb9_outside_palisades: R.filter((h) => h.sb9).length, sb9_share_outside_palisades_pct: pct(R.filter((h) => h.sb9).length, R.length) };
  });

  const recent = U.filter((r) => r.iss >= AREA_FROM), recentH = H.filter((h) => h.iss >= AREA_FROM);
  const areaNames = [...new Set([...recent.map((r) => r.area), ...recentH.map((h) => h.area)])].filter(Boolean).sort();
  const byArea = areaNames.map((a) => {
    const xs = recent.filter((r) => r.area === a), hs = recentH.filter((h) => h.area === a);
    return { community_plan_area: a, area_planning_commission: [...xs, ...hs].map((r) => r.apc).find(Boolean) ?? null, sb9_homes_since_2023: homes(xs),
      new_houses_since_2023: hs.length, sb9_new_houses_since_2023: hs.filter((h) => h.sb9).length, sb9_share_of_new_houses_pct: pct(hs.filter((h) => h.sb9).length, hs.length) };
  }).sort((x, y) => y.sb9_homes_since_2023 - x.sb9_homes_since_2023 || x.community_plan_area.localeCompare(y.community_plan_area));

  const rest = recentH.filter((h) => h.area !== PAL);
  const apcs = [...new Set(rest.map((h) => h.apc).filter(Boolean))].sort();
  const flatLots = apcs.map((apc) => {
    const L = rest.filter((h) => h.apc === apc && !h.hl && sfz(h));
    return { area_planning_commission: apc, new_houses: L.length, sb9: L.filter((h) => h.sb9).length, sb9_share_pct: pct(L.filter((h) => h.sb9).length, L.length) };
  }).sort((x, y) => (y.sb9_share_pct ?? -1) - (x.sb9_share_pct ?? -1));
  const hillside = ["Valley", "Rest of city"].flatMap((g) => ["flat", "hillside"].map((lot) => {
    const L = rest.filter((h) => (valley(h) ? "Valley" : "Rest of city") === g && (h.hl ? "hillside" : "flat") === lot);
    return { group: g, lot, new_houses: L.length, sb9: L.filter((h) => h.sb9).length, sb9_share_pct: pct(L.filter((h) => h.sb9).length, L.length) };
  }));

  const demolished = new Set(demo.filter((d) => d.issue_date && isOrig(d) && (["Dwelling - Single Family", "Duplex"].includes(d.use_desc) || (d.use_desc === "Demolition" && HOUSE.test(d.work_desc || "")))).map((d) => d.apn));
  const P = new Map();
  for (const r of U) { if (!P.has(r.apn)) P.set(r.apn, []); P.get(r.apn).push(r); }
  const dupParcels = [...P].filter(([, L]) => L.some((r) => r.kind === "new_duplex"));
  const perParcel = {};
  for (const L of P.values()) { const n = L.reduce((s, r) => s + r.homes + r.adus, 0); perParcel[n] = (perParcel[n] || 0) + 1; }
  const parcels = { parcels: P.size, with_house_demolition: [...P.keys()].filter((k) => demolished.has(k)).length, new_duplex_parcels: dupParcels.length,
    new_duplex_parcels_with_house_demolition: dupParcels.filter(([k]) => demolished.has(k)).length, homes_and_adus_per_parcel: perParcel };
  parcels.no_house_demolition_pct = pct(parcels.parcels - parcels.with_house_demolition, parcels.parcels);
  parcels.new_duplex_with_demolition_pct = pct(parcels.new_duplex_parcels_with_house_demolition, parcels.new_duplex_parcels);

  const like = (h) => valley(h) && !h.hl && sfz(h) && !h.wild;
  const groups = [["outside_palisades", (h) => h.area !== PAL && !h.wild], ["valley_flat_single_family_lots", like]];
  const timing = groups.flatMap(([g, f]) => [true, false].map((flag) => {
    const v = recentH.filter((h) => f(h) && h.sb9 === flag && h.submitted_date).map((h) => day(h.iss) - day(h.submitted_date));
    return { comparison: g, group: flag ? "sb9" : "other_new_houses", permits: v.length, median_days: median(v), p25_days: atFrac(v, 0.25), p75_days: atFrac(v, 0.75) };
  }));
  const completion = [];
  for (const [g, f] of groups) for (const y of span(2023)) for (const N of [12, 18, 24]) {
    const hz = (iss) => day(iss) + Math.round(N * 30.44);
    const sb = H.filter((h) => yr(h) === y && f(h) && h.sb9), ot = H.filter((h) => yr(h) === y && f(h) && !h.sb9);
    if ([...sb, ...ot].some((h) => hz(h.iss) > day(extract))) continue;
    const done = (xs) => xs.filter((h) => h.cofo_date && day(h.cofo_date) <= hz(h.iss)).length;
    completion.push({ comparison: g, issue_year: y, horizon_months: N, sb9_permits: sb.length, sb9_completed: done(sb), sb9_completed_pct: pct(done(sb), sb.length),
      other_permits: ot.length, other_completed: done(ot), other_completed_pct: pct(done(ot), ot.length) });
  }
  const lk = recentH.filter(like);
  const twoStory = Object.fromEntries([["sb9", true], ["other_new_houses", false]].map(([k, flag]) => {
    const L = lk.filter((h) => h.sb9 === flag); return [k, { new_houses: L.length, two_or_more_stories: L.filter((h) => TWO_STORY.test(h.work_desc || "")).length, share_pct: pct(L.filter((h) => TWO_STORY.test(h.work_desc || "")).length, L.length) }];
  }));

  const pal = U.filter((r) => r.area === PAL);
  const palisades = { sb9_homes_by_year: Object.fromEntries(span(SB9_FIRST_YEAR).map((y) => [y, homes(pal.filter((r) => yr(r) === y))])),
    new_houses_since_2023: recentH.filter((h) => h.area === PAL).length,
    permits_since_2023: pal.filter((r) => r.iss >= AREA_FROM).map((r) => ({ permit_nbr: r.permit_nbr, zip_code: r.zip_code ?? null, kind: r.kind, homes: r.homes, submitted: (r.submitted_date || "").slice(0, 10) || null, issued: r.iss, wildfire_rebuild_wording: WILD.test(r.work_desc || "") })) };

  const apr = await aprSb9();
  const byNbr = new Map(S.map((r) => [r.permit_nbr, r])), namesSb9 = new Set(raw.filter((p) => SB9.test(p.work_desc || "")).map((p) => p.permit_nbr));
  const stateCheck = apr ? [...apr.keys()].filter((y) => y >= 2023).sort().map((y) => {
    const A = apr.get(y), M = new Set(U.filter((r) => yr(r) === y).map((r) => r.permit_nbr)), agree = [...M].filter((p) => A.has(p)).length;
    const only = [...A].filter((p) => !M.has(p));
    return { year: y, this_report_permits: M.size, tagged_sb9_by_state: agree, agreement_pct: pct(agree, M.size), state_only_rows: only.length,
      state_only_re_designations: only.filter((p) => byNbr.get(p)?.kind === "re_designation").length,
      state_only_counted_with_no_new_home: only.filter((p) => ["to_adu", "no_unit"].includes(byNbr.get(p)?.kind)).length,
      state_only_counted_in_another_year: only.filter((p) => byNbr.get(p)?.homes > 0).length,
      state_only_revisions_or_supplementals: only.filter((p) => !byNbr.has(p) && namesSb9.has(p)).length,
      state_only_not_found_here: only.filter((p) => !byNbr.has(p) && !namesSb9.has(p)).length };
  }) : null;

  mkdirSync(OUT, { recursive: true });
  const csv = (rows_, cols) => [cols.join(","), ...rows_.map((r) => cols.map((c) => { const v = r[c] ?? ""; return typeof v === "string" && /[",]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v; }).join(","))].join("\n") + "\n";
  writeFileSync(`${OUT}/sb9-homes-by-year.csv`, csv(byYear, Object.keys(byYear[0])));
  writeFileSync(`${OUT}/sb9-share-of-new-houses.csv`, csv(share, Object.keys(share[0])));
  writeFileSync(`${OUT}/sb9-by-community-plan-area.csv`, csv(byArea, Object.keys(byArea[0])));
  writeFileSync(`${OUT}/sb9-permit-timing.csv`, csv(timing, Object.keys(timing[0])));
  writeFileSync(`${OUT}/sb9-permits.json`, JSON.stringify({
    report: "2026 Los Angeles SB 9 (Senate Bill 9) Report",
    source: { portal: "data.lacity.org", dataset: "pi9x-tg5x", dataset_url: DATASET_URL, extract_date: extract },
    measure: "Homes created by City of Los Angeles building permits whose work description cites SB 9 (Gov Code 65852.21 / 66411.7), counted from the du_changed field checked against the description; revisions and re-designations of existing units removed; matched January 1 - cutoff window each year",
    matched_window: WINDOW,
    kinds: { new_house: "a new detached house (1 home)", new_duplex: "a new duplex building (2 homes)", addition: "an addition to the existing house that creates the SB 9 unit (1 home)",
      conversion: "an existing garage, rec room, storage building or accessory quarters converted to the SB 9 unit (1 home)",
      re_designation: "an existing ADU, junior ADU or older second unit re-designated as the SB 9 unit (0 homes, reported separately)" },
    caveats: [
      "Permits, not finished homes. Completion is measured only through certificates of occupancy, and that measure is a floor.",
      "Every count is a floor: it covers only SB 9 projects whose permit description names the law, and only units the City's dwelling-unit field records (about 1.5% of units are missed this way).",
      "Urban lot splits are parcel maps filed with City Planning, not building permits, so they are not measured.",
      "Net new homes are not computed. House demolitions are reported as a share of parcels instead, and because a lot split can change the parcel number that share is an upper bound for 'no demolition'.",
      "Application-to-issue days include time the application spends with the applicant, and cover only permits that were issued.",
      "Single-family zone means a zone beginning R1, RS, RA or RE after any (T), (Q) or [Q] prefixes. Hillside means the record's Hillside Ordinance Area flag.",
      "The square_footage field and declared valuation are not used. The community plan area field contains truncated duplicates of three areas; they are merged.",
    ],
    counts, sb9_homes_by_year: byYear, sb9_share_of_new_houses: share, by_community_plan_area: byArea,
    valley_share_since_2023_pct: pct(homes(recent.filter(valley)), homes(recent)), valley_share_all_years_pct: pct(homes(U.filter(valley)), homes(U)),
    homes_since_2023: homes(recent), flat_single_family_lots_since_2023: flatLots, hillside_test_since_2023: hillside, parcels,
    application_to_issue_days_since_2023: timing, completion_fixed_horizon: completion, two_story_share_valley_flat_since_2023: twoStory, palisades,
    state_crosscheck: stateCheck ? { source: "California HCD Annual Progress Report data, Table A2, City of Los Angeles rows tagged SB 9, building permit issued in the report year, matched by permit number", url: APR_URL, by_year: stateCheck } : null,
  }, null, 2) + "\n");

  console.log(`extract ${extract} | window ${WINDOW} | wrote 5 files to ${OUT}`);
  console.log("counts:", JSON.stringify(counts));
  console.table(byYear.map(({ window, ...r }) => r));
  console.table(share.map(({ window, ...r }) => r));
  console.table(flatLots);
  console.table(timing);
  console.table(completion.map(({ comparison, ...r }) => ({ c: comparison.slice(0, 12), ...r })));
  if (stateCheck) console.table(stateCheck);
};
main().catch((e) => { console.error(e.message); process.exit(1); });
