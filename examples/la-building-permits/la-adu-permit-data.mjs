#!/usr/bin/env node
// Rebuild the LA ADU permit dataset behind /blog/los-angeles-adu-permit-report-2026.
//
// Source: City of Los Angeles open data, dataset pi9x-tg5x
// ("Building and Safety - Building Permits Issued from 2020 to Present").
// Public, no API key, updated daily. Portal is data.lacity.org — .gov does not resolve.
// Reference only: the City's Annual Progress Report data on data.ca.gov (APR Table A2), for the ADU
// share of all homes permitted. It is fetched for context, never mixed into the permit counts.
//
// Usage:
//   node examples/la-building-permits/la-adu-permit-data.mjs                  # rewrite the published dataset
//   node examples/la-building-permits/la-adu-permit-data.mjs --out /tmp/x     # dry run
//   node examples/la-building-permits/la-adu-permit-data.mjs --cutoff 12-31   # move the matched window
//   node examples/la-building-permits/la-adu-permit-data.mjs --audit          # print classification samples
//
// WHAT IS MEASURED: accessory dwelling units (ADUs) and junior ADUs created by building permits (new,
// addition, alteration), counted from the City's adu_changed and junior_adu fields, checked against the
// work description. Every way an ADU is permitted is counted. The Sept 2026 permit report counted only
// brand-new ADU *buildings*, so its numbers are smaller.
//
// ⚠️ TRAP 1 — THE COUNT FIELD HAS TYPING ERRORS. Square footage was keyed into adu_changed ("1,178 ADUs"
// on one garage addition, "859" on an 859 sq ft ADU). Values over 60 count 1; 3-60 count only when the
// description is plural ("43 storage rooms ... to accessory dwellings"); 1 and 2 are kept (most 2s state
// two units).
//
// ⚠️ TRAP 2 — RE-DESIGNATIONS ARE NOT NEW UNITS. An ADU turned into a junior ADU reads adu_changed -1,
// junior_adu +1 and counts 0. Permits whose description mentions an ADU but whose fields record none
// (remodels of an existing ADU, related work) count 0, which makes every count a floor.
//
// ⚠️ TRAP 3 — REVISIONS. An original's permit-number middle block ends in 0000; a revision counts up from
// it. Original-numbered permits described as "supplemental to permit #..." are revisions too.
//
// ⚠️ TRAP 4 — TYPE COMES FROM FREE TEXT. Garage conversion vs other conversion vs addition vs new building
// is read from the description, ~95% right on hand audit. A clause-by-clause parser was tried and missed
// more than it fixed; the simple rule below won. Misspellings ("Coversion") are common.
//
// ⚠️ TRAP 5 — SEPARATE PERMITS ON ONE PARCEL ARE SEPARATE UNITS (ADU + JADU, "A-1"/"A-2", two factory-built
// units). Hand-checked; nothing is merged.
//
// ⚠️ TRAP 6 — square_footage IS NOT USED. On new single-ADU buildings it matches a stated size only ~65%.
// ⚠️ TRAP 7 — the cpa field has truncated duplicates of three areas; merge them.
// Declared valuation is not used: it is a fee figure.

import { writeFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = process.cwd(); // run from the site root: output defaults to ./public/data/<slug>
const SLUG = "los-angeles-adu-permit-report-2026";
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
const FIRST_YEAR = 2020, AREA_FROM = "2023-01-01";
const PAL = "Brentwood - Pacific Palisades";
const MAINHOUSE = new Set(["Dwelling - Single Family", "Duplex", "Condo-Single Family"]);
const NEW_CONSTRUCTION = new Set(["new_building", "with_new_house", "addition"]);
const KINDS = ["new_building", "with_new_house", "addition", "garage_conversion", "other_conversion", "multifamily"];

// ---- text rules ---------------------------------------------------------------------------------
const SUPPL_TO = /SUPP?L\w*\.?\s+(PERMIT\s+)?(TO|FOR|REF)|SUPP?L\w*\s*#|SUPP?L\w*\s+\d{5}-|REVISION\s+TO\s+PERMIT/i;
const PLURAL = /ADUS\b|ADU'S|ADU\(S\)|UNITS\b|DWELLINGS\b|\(\d+\)|\b\d+[\s-]*(STATE\s+|DETACHED\s+|UNIT\s+)?ADU|\bTWO\b|\bTHREE\b|\bFOUR\b/i;
const CONV = /CONVER\w*|CONV\b|COVNERT|CONVET\w*|CONVRT|COVERSION|CONVESION|CONVRESION/i;
const GAR = /GARAGE|CARPORT|GARGE|GRAGE/i;
const GARPHRASE = /(GARAGE|CARPORT)\s+(CONVERSION|CONVERTED|TO\s+BE\s+CONVERT\w*)/i;
const NEWHOUSE_TXT = /(NEW|\(N\)|PROPOSED)\s+(\S+\s+){0,4}?(SFD|S\.F\.D|SINGLE[\s-]+FAMIL\w*\s+(DWELLING|RESIDENCE|HOME|HOUSE)|RESIDENCE)\b/i;
const WILD = /WILDFIRE|FIRE\s+REBUILD|\bEO\s*-?\s*\d\b|EO1\b|EO8\b/i;
const TWO_STOREY = /(2|TWO|3|THREE)[\s-]*STOR(Y|IES|EY)|2ND\s+(FLOOR|STORY)|SECOND\s+(FLOOR|STORY)/i;
const LEGALIZE = /UNPERMITTED|UN-PERMITTED|LEGALIZ|65852\.23|66331|WITHOUT\s+(A\s+)?PERMIT|BUILT\s+WITHOUT/i;
const MF_DETACHED = /66323\s*\(a\)\s*\(4\)|65852\.2\s*\(e\)\s*\(1\)\s*\(D\)|\(e\)\(1\)\(D\)|SB\s*-?\s*1211/i;

const int = (v) => { const x = Math.trunc(Number(v)); return Number.isFinite(x) ? x : 0; };
const middle = (nbr) => { const m = /^\d{5}-(\d{5})-\d+/.exec(nbr || ""); return m ? Number(m[1]) : null; };
const isRevision = (p) => { const m = middle(p.permit_nbr); return m === null || m % 10000 !== 0 || SUPPL_TO.test(p.work_desc || ""); };

export function aduCount(p) {
  const n = int(p.adu_changed);
  if (n <= 0) return 0;
  if (n <= 2) return n;
  return n <= 60 && PLURAL.test(p.work_desc || "") ? n : 1;
}
export const jaduCount = (p) => (int(p.junior_adu) > 0 && int(p.adu_changed) >= 0 ? 1 : 0);
export function aduType(p) {
  const w = p.work_desc || "";
  if (p.permit_sub_type !== "1 or 2 Family Dwelling") return "multifamily";
  if (p.permit_type === "Bldg-New") return MAINHOUSE.has(p.use_desc) || NEWHOUSE_TXT.test(w) ? "with_new_house" : "new_building";
  if (CONV.test(w) || GARPHRASE.test(w)) return GAR.test(w) ? "garage_conversion" : "other_conversion";
  return p.permit_type === "Bldg-Addition" ? "addition" : "other_conversion";
}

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
async function aprShare() {
  // City of LA (not the county): units in building permits issued in the report year, ADU vs all.
  const sql = `SELECT "YEAR", "UNIT_CAT", SUM(CAST("NO_BUILDING_PERMITS" AS numeric)) AS u FROM "${APR_RESOURCE}"
    WHERE "JURIS_NAME"='LOS ANGELES' AND "BP_ISSUE_DT1" IS NOT NULL AND LEFT(CAST("BP_ISSUE_DT1" AS text),4)=CAST("YEAR" AS text) GROUP BY "YEAR", "UNIT_CAT"`;
  try {
    const r = await fetch(`${APR_SQL}?sql=${encodeURIComponent(sql)}`, { headers: { "User-Agent": UA } });
    const b = await r.json();
    if (!b.success) throw new Error(JSON.stringify(b.error).slice(0, 200));
    const by = {}, col = { ADU: "adu_units", SFD: "single_family_units", "2 to 4": "two_to_four_units", "5+": "five_plus_units" };
    for (const x of b.result.records) {
      const v = (by[x.YEAR] ||= { adu_units: 0, single_family_units: 0, two_to_four_units: 0, five_plus_units: 0, other_units: 0, all_units: 0 }), u = Number(x.u || 0);
      v[col[x.UNIT_CAT] || "other_units"] += u; v.all_units += u;
    }
    return Object.entries(by).filter(([y]) => +y >= FIRST_YEAR).sort().map(([y, v]) => ({ year: +y, ...v, adu_share_pct: pct(v.adu_units, v.all_units) }));
  } catch (e) { console.warn(`APR reference unavailable: ${e.message}`); return null; }
}
const day = (s) => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10)) / 86400000;
const pct = (a, b) => (b ? Math.round((1000 * a) / b) / 10 : null);
const r1 = (x) => (x === null ? null : Math.round(x * 10) / 10);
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
const units = (xs) => xs.reduce((s, r) => s + r.adus + r.jadus, 0);

// ---- main ---------------------------------------------------------------------------------------
const main = async () => {
  const raw = await fetchAll(`permit_type in('Bldg-New','Bldg-Addition','Bldg-Alter/Repair') AND (adu_changed::number > 0 OR junior_adu::number > 0) AND issue_date >= '${FIRST_YEAR}-01-01'`,
    "permit_nbr, permit_type, permit_sub_type, use_desc, apc, cpa, adu_changed, junior_adu, work_desc, submitted_date, issue_date");
  const housesRaw = await fetchAll(`permit_type='Bldg-New' AND use_desc='Dwelling - Single Family' AND issue_date >= '${FIRST_YEAR}-01-01'`,
    "permit_nbr, cpa, adu_changed, junior_adu, work_desc, issue_date");
  const extract = new Date(Math.max(...[...raw, ...housesRaw].map((x) => day(x.issue_date))) * 86400000).toISOString().slice(0, 10);
  const lastYear = +extract.slice(0, 4), END = `${lastYear}-${CUTOFF}`;
  const norm = areaNormalizer([...raw.map((a) => a.cpa), ...housesRaw.map((h) => h.cpa)]);

  const counts = { permits_with_adu_fields: raw.length, revisions_removed: raw.filter(isRevision).length };
  const A = raw.filter((p) => !isRevision(p) && p.issue_date.slice(0, 10) <= END)
    .map((p) => ({ ...p, iss: p.issue_date.slice(0, 10), adus: aduCount(p), jadus: jaduCount(p), kind: aduType(p), area: norm(p.cpa), wild: WILD.test(p.work_desc || "") }))
    .filter((p) => p.adus + p.jadus > 0);
  const H = housesRaw.filter((h) => !isRevision(h) && h.issue_date.slice(0, 10) <= END)
    .map((h) => ({ ...h, iss: h.issue_date.slice(0, 10), area: norm(h.cpa), withAdu: int(h.adu_changed) > 0 || int(h.junior_adu) > 0 }));
  Object.assign(counts, { permits_counted: A.length, adus: A.reduce((s, r) => s + r.adus, 0), junior_adus: A.reduce((s, r) => s + r.jadus, 0), units: units(A),
    adu_field_over_60_counted_as_1: raw.filter((p) => !isRevision(p) && int(p.adu_changed) > 60).length, new_house_permits: H.length });

  if (AUDIT) for (const k of KINDS) {
    const xs = A.filter((r) => r.kind === k); console.log(`\n== ${k} (${xs.length})`);
    for (let i = 0; i < Math.min(12, xs.length); i++) { const r = xs[Math.floor((i * xs.length) / 12)]; console.log(`   ${r.adus}/${r.jadus}`, (r.work_desc || "").slice(0, 130)); }
  }

  const years = Array.from({ length: lastYear - FIRST_YEAR + 1 }, (_, i) => FIRST_YEAR + i);
  const byYear = years.map((y) => {
    const m = A.filter((r) => +r.iss.slice(0, 4) === y && inWindow(r.iss)), house = m.filter((r) => r.kind !== "multifamily");
    const nb = m.filter((r) => r.kind === "new_building"), nh = H.filter((h) => +h.iss.slice(0, 4) === y && inWindow(h.iss));
    const nhRest = nh.filter((h) => h.area !== PAL), nhPal = nh.filter((h) => h.area === PAL);
    const row = { year: y, window: `Jan 1 - ${CUTOFF}`, units: units(m), adus: m.reduce((s, r) => s + r.adus, 0), junior_adus: m.reduce((s, r) => s + r.jadus, 0) };
    for (const k of KINDS) row[k] = units(m.filter((r) => r.kind === k));
    Object.assign(row, {
      house_lot_new_construction: units(house.filter((r) => NEW_CONSTRUCTION.has(r.kind))), house_lot_conversion: units(house.filter((r) => !NEW_CONSTRUCTION.has(r.kind))),
      new_construction_share_house_lots_pct: pct(units(house.filter((r) => NEW_CONSTRUCTION.has(r.kind))), units(house)),
      new_adu_buildings: nb.length, two_storey_new_adu_buildings: nb.filter((r) => TWO_STOREY.test(r.work_desc || "")).length,
      two_storey_share_pct: pct(nb.filter((r) => TWO_STOREY.test(r.work_desc || "")).length, nb.length),
      new_houses_outside_palisades: nhRest.length, new_houses_with_adu_outside_palisades: nhRest.filter((h) => h.withAdu).length,
      new_houses_with_adu_outside_palisades_pct: pct(nhRest.filter((h) => h.withAdu).length, nhRest.length),
      new_houses_palisades: nhPal.length, new_houses_with_adu_palisades: nhPal.filter((h) => h.withAdu).length,
      wildfire_rebuild_units: units(m.filter((r) => r.wild)),
      detached_on_multifamily_lots: units(m.filter((r) => r.permit_type === "Bldg-New" && MF_DETACHED.test(r.work_desc || ""))),
      apartment_lot_new_buildings: units(m.filter((r) => r.kind === "multifamily" && r.permit_type === "Bldg-New")),
      apartment_lot_conversions: units(m.filter((r) => r.kind === "multifamily" && r.permit_type !== "Bldg-New")),
      legalization_permits: m.filter((r) => LEGALIZE.test(r.work_desc || "")).length,
      units_full_year: y < lastYear ? units(A.filter((r) => +r.iss.slice(0, 4) === y)) : null,
    });
    return row;
  });

  const recent = A.filter((r) => r.iss >= AREA_FROM), recentH = H.filter((h) => h.iss >= AREA_FROM);
  const areaNames = [...new Set([...recent.map((r) => r.area), ...recentH.map((h) => h.area)])].filter(Boolean).sort();
  const byArea = areaNames.map((a) => {
    const xs = recent.filter((r) => r.area === a), house = xs.filter((r) => r.kind !== "multifamily"), nh = recentH.filter((h) => h.area === a).length;
    return { community_plan_area: a, adu_units_since_2023: units(xs), new_houses_since_2023: nh, adus_per_new_house: nh ? r1(units(xs) / nh) : null,
      garage_conversion_share_pct: pct(units(house.filter((r) => r.kind === "garage_conversion")), units(house)),
      new_construction_share_pct: pct(units(house.filter((r) => NEW_CONSTRUCTION.has(r.kind))), units(house)),
      apartment_lot_units: units(xs.filter((r) => r.kind === "multifamily")) };
  }).sort((x, y) => y.adu_units_since_2023 - x.adu_units_since_2023);
  const valley = units(recent.filter((r) => /Valley/.test(r.apc || "")));

  const approval = KINDS.map((k) => {
    const v = recent.filter((r) => r.kind === k && r.submitted_date).map((r) => day(r.iss) - day(r.submitted_date)).filter((x) => x >= 0);
    return { adu_type: k, permits: v.length, median_days: median(v), p25_days: atFrac(v, 0.25), p75_days: atFrac(v, 0.75) };
  });
  const state = await aprShare();

  mkdirSync(OUT, { recursive: true });
  const csv = (rows_, cols) => [cols.join(","), ...rows_.map((r) => cols.map((c) => { const v = r[c] ?? ""; return typeof v === "string" && /[",]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v; }).join(","))].join("\n") + "\n";
  writeFileSync(`${OUT}/adu-permits-by-year.csv`, csv(byYear, Object.keys(byYear[0])));
  writeFileSync(`${OUT}/adu-permits-by-community-plan-area.csv`, csv(byArea, Object.keys(byArea[0])));
  writeFileSync(`${OUT}/adu-permits-by-type-and-year.csv`, csv(byYear.map((r) => Object.fromEntries(["year", "window", ...KINDS, "junior_adus"].map((k) => [k, r[k]]))), ["year", "window", ...KINDS, "junior_adus"]));
  writeFileSync(`${OUT}/adu-permit-approval-days.csv`, csv(approval, ["adu_type", "permits", "median_days", "p25_days", "p75_days"]));
  writeFileSync(`${OUT}/adu-permits.json`, JSON.stringify({
    report: "2026 Los Angeles ADU Permit Report",
    source: { portal: "data.lacity.org", dataset: "pi9x-tg5x", dataset_url: DATASET_URL, extract_date: extract },
    measure: "ADUs and junior ADUs created by City of Los Angeles building permits (new, addition, alteration), counted from the adu_changed and junior_adu fields checked against the work description; revisions removed; matched January 1 - cutoff window each year",
    matched_window: `Jan 1 - ${CUTOFF}`,
    types: { new_building: "a new building that is or contains an ADU, on a house lot", with_new_house: "an ADU on the same permit as a new main house", addition: "an ADU built as an addition, with no conversion",
      garage_conversion: "a garage or carport converted, with or without an addition", other_conversion: "other existing space converted (rec room, storage, part of the house, basement)", multifamily: "any ADU on a lot permitted as an apartment or commercial building" },
    caveats: [
      "Permits, not finished units: completion is not measured.",
      "Every way an ADU is permitted is counted. The September 2026 Residential Building Permit Report counted only new ADU buildings, so its figures are smaller.",
      "Counts depend on the City's ADU fields. Typing errors (square footage keyed as a unit count) are corrected; permits that describe an ADU but record none are not counted, so counts are a floor.",
      "ADU type is read from the work description and was hand-audited at about 95% accuracy.",
      "Detached ADUs on multifamily lots are counted from permits that cite the multifamily detached-ADU provision; citation habits can change.",
      "Application-to-issue days include time the application spends with the applicant, and cover only permits that were issued.",
      "The square_footage field is not used for sizes (it matches a stated ADU size only about 65% of the time). Declared valuation is not used: it is a fee figure.",
      "The community plan area field contains truncated duplicates of three areas; they are merged.",
    ],
    counts, adu_permits_by_year: byYear, by_community_plan_area: byArea, valley_share_since_2023_pct: pct(valley, units(recent)),
    units_since_2023: units(recent), new_houses_since_2023: recentH.length, approval_days_since_2023: approval,
    state_reference: state ? { source: "California HCD Annual Progress Report data, Table A2, City of Los Angeles, units in building permits issued in the report year", url: APR_URL, by_year: state } : null,
  }, null, 2) + "\n");

  console.log(`extract ${extract} | window Jan 1 - ${CUTOFF} | wrote 5 files to ${OUT}`);
  console.log("counts:", JSON.stringify(counts));
  console.table(byYear.map(({ window, house_lot_new_construction, house_lot_conversion, new_adu_buildings, two_storey_new_adu_buildings, new_houses_outside_palisades, new_houses_with_adu_outside_palisades, new_houses_palisades, new_houses_with_adu_palisades, ...r }) => r));
  console.table(approval);
  if (state) console.table(state);
};
main().catch((e) => { console.error(e.message); process.exit(1); });
