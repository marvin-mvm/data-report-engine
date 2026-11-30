#!/usr/bin/env node
// Rebuild the LA home remodel permit dataset behind
// /blog/los-angeles-home-remodel-permit-report-2026.
//
// Source: City of Los Angeles open data, dataset pi9x-tg5x
// ("Building and Safety - Building Permits Issued from 2020 to Present").
// Public, no API key, updated daily. Portal is data.lacity.org — .gov does not resolve.
//
// Usage:
//   node examples/la-building-permits/la-remodel-permit-data.mjs                  # rewrite the published dataset
//   node examples/la-building-permits/la-remodel-permit-data.mjs --out /tmp/x     # dry run
//   node examples/la-building-permits/la-remodel-permit-data.mjs --cutoff 12-31   # move the matched window
//   node examples/la-building-permits/la-remodel-permit-data.mjs --audit          # print classification samples
//
// WHAT IS MEASURED: Bldg-Alter/Repair permits on single-family houses (use_desc 'Dwelling - Single
// Family'), classified by the kind of work in work_desc. One permit can carry several kinds (a kitchen
// and two bathrooms, or a re-roof plus windows), so the categories overlap and do not sum to the total.
//
// ⚠️ TRAP 1 — REVISIONS. A supplemental permit revises an earlier one. An original's middle block
// ends in 0000; a revision counts up from it. In this category most "2025 WILDFIRE" wording sits on
// revisions of earlier Palisades permits (385 of 474 at 2026-11-23), not on repairs: count originals only, or fire-damage repairs
// come out about three times too high.
//
// ⚠️ TRAP 2 — EXPRESS PERMIT BOILERPLATE. About four in five of these permits are Express Permits,
// whose work_desc is standard text. Every re-roof carries "Class A roof covering is required within
// Very High Fire Hazard Severity Zone (VHFHSZ)": that is a rule, NOT the house's location, so no fire
// zone can be read from it. Combined Express permits list several jobs in one text, so a match can sit
// hundreds of characters in; the whole text is searched.
//
// ⚠️ TRAP 3 — "RE ROOF" HIDES INSIDE OTHER WORDS ("ENTIRE ROOF", "FIRE ROOF"), but a word boundary
// drops run-on Express text ("INCLUDEDRe-roof"). Match the hyphenated and closed forms anywhere and
// the spaced form only at a word start. Roof coatings and roof framing are not re-roofs.
//
// ⚠️ TRAP 4 — "EARTHQUAKE" IS NOT ALWAYS A RETROFIT: chimney repairs after earthquake damage and gas
// "earthquake valves" use it too. Only retrofit wording counts; "retrofit windows" is a window job.
//
// ⚠️ TRAP 5 — APPROVAL TIME EXISTS ONLY FOR THE PLAN-CHECKED MINORITY. Express permits carry no
// submitted_date, so application-to-issue days describe plan-checked permits only and must be labelled so.
//
// ⚠️ TRAP 6 — "2025 WILDFIRE ... PROJECT" IS AN ELIGIBILITY LABEL, not damage. The City stamps it (eligible,
// ineligible, EO-1, EO-8) on ANY permit at a fire-area property, including bathroom remodels and foundation
// upgrades. Only explicit damage or repair wording counts as a fire-damage repair.
//
// ⚠️ TRAP 7 — the cpa field has truncated duplicates of three areas; merge them. Same-parcel permits
// for the same kinds of work within 180 days count once (re-pulled or split permits).
//
// Misspellings handled: KITCH* (KITCHECN, KITCHE, KITCHEM), powder rooms and showers as bathrooms.
// Every rule was hand-audited on random samples; see the report's Method section.
// Declared valuation is NOT used: it is a fee figure.

import { writeFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = process.cwd(); // run from the site root: output defaults to ./public/data/<slug>
const SLUG = "los-angeles-home-remodel-permit-report-2026";
const API = "https://data.lacity.org/resource/pi9x-tg5x.json";
const DATASET_URL = "https://data.lacity.org/City-Infrastructure-Service-Requests/Building-and-Safety-Building-Permits-Issued-from-2/pi9x-tg5x";
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0 Safari/537.36";

const arg = (f, d) => { const i = process.argv.indexOf(f); return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : d; };
const OUT = resolve(ROOT, arg("--out", `public/data/${SLUG}`));
const CUTOFF = arg("--cutoff", "10-31");
const AUDIT = process.argv.includes("--audit");
const FIRST_YEAR = 2020, AREA_FROM = "2023-01-01", FIRE_FROM = "2025-01-01";
const PAL = "Brentwood - Pacific Palisades";
const MIN_AREA = 300, DEDUPE_DAYS = 180;

// ---- text rules ---------------------------------------------------------------------------------
const SUPPL_TO = /SUPPL\w*\.?\s+(PERMIT\s+)?(TO|FOR|REF)|SUPPL\w*\s*#|SUPPL\w*\s+\d{5}-|REVISION TO PERMIT/i;
const RENEWAL = /\bRENEW|EXPIRED|COMPLETE WORK|\d+\s*%\s*COMPLETE/i;
const ADU = /\bADU\b|ACCESSORY\s+DWELLING|\bJADU\b/i;
export const CAT = {
  reroof: /RE-\s?ROOF|REROOF|\bRE\s+ROOF|ROOF\s+TILES|RESET\s+(ROOF\s+)?TILES|(REPLACE|NEW|CHANGE)\s+(THE\s+|EXISTING\s+|\(E\)\s+)?ROOF(ING)?\b(?![\s-]*(DECK|FRAMING|RAFTER|STRUCTURE|JOIST|BEAM|TOP|MOUNT))/i, // "-MOUNTED CONDENSER" is not a re-roof
  seismic: /SILL\s+PLATE|CRIPPLE|ANCHOR\s+BOLT|SEISMIC|EARTHQUAKE\s+(HAZARD|RETROFIT|BRACE|UPGRADE|STRENGTHEN)|(?<!WINDOW )(?<!WINDOWS )RETROFIT(?!\s+(WINDOW|DOOR))/i,
  windows_doors: /WINDOW|\bDOORS?\b|SLIDER|FENESTRATION/i,
  bathroom: /BATH|BTHRM|POWDER\s*ROOM|SHOWER|RESTROOM/i,
  kitchen: /KITCH/i,
  fire_damage: /FIRE[\s-]*DAMAG|DAMAGED\s+BY\s+FIRE|FIRE\s+(REPAIR|RESTORATION|RESTORE)|WILDFIRE\s+(DAMAGE|REPAIR|RESTOR)|SMOKE\s+DAMAG/i,
};
const KEYS = Object.keys(CAT);
const SQUARES = /(\d{1,3}(?:\.\d+)?)\s*_*\s*\)?\s*(SQUARES|SQRS|SQS\b)/i;
const NEW_SHEATH = /OVER\s*NEW\s+(SOLID\s+)?SHEATHING|NEW\s+(PLYWOOD\s+|OSB\s+)?SHEATHING/i;
const OLD_SHEATH = /OVER\s*EXISTING\s+(SOLID\s+)?SHEATHING|EXISTING\s+SOLID\s+SHEATHING/i;
const STD_PLAN = /SILL\s+PLATE|CRIPPLE|STANDARD\s+PLAN|STD\.?\s*PLAN|STANDARD\s+DETAIL/i;

const middle = (nbr) => { const m = /^\d{5}-(\d{5})-\d+/.exec(nbr || ""); return m ? Number(m[1]) : null; };
export function kind(p) {
  const w = p.work_desc || "", m = middle(p.permit_nbr);
  if (m === null || m % 10000 !== 0 || SUPPL_TO.test(w)) return "revision";
  if (RENEWAL.test(w)) return "renewal";
  if (ADU.test(w)) return "adu";
  return "remodel";
}
export const cats = (p) => KEYS.filter((k) => CAT[k].test(p.work_desc || ""));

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
const day = (s) => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10)) / 86400000;
const pct = (a, b) => (b ? Math.round((1000 * a) / b) / 10 : null);
const median = (xs) => { const s = [...xs].sort((a, b) => a - b), n = s.length; return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : null; };
const atFrac = (xs, q) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor(q * (s.length - 1))] : null; };
const inWindow = (iso) => iso.slice(5, 10) <= CUTOFF;
const key = (s) => (s || "").toLowerCase().replace(/[^a-z]/g, "");
function areaNormalizer(labels) {
  const freq = new Map();
  for (const l of labels.filter(Boolean)) { const f = l.split(", ")[0].trim(); freq.set(f, (freq.get(f) || 0) + 1); }
  // Longest first so truncated names fold into the full one; ties go to the most common spelling
  // ("Wilshire" 5,996 vs a stray "WILSHIRE" 1), so the label can't flip with row order.
  const canon = [...freq.keys()].sort((a, b) => b.length - a.length || freq.get(b) - freq.get(a) || (a < b ? -1 : 1));
  const memo = new Map();
  return (label) => {
    if (!label) return null;
    if (!memo.has(label)) { const f = label.split(", ")[0].trim(), k = key(f); memo.set(label, canon.find((c) => key(c) === k || key(c).startsWith(k)) ?? f); }
    return memo.get(label);
  };
}
const tally = (xs) => Object.fromEntries(KEYS.map((k) => [k, xs.filter((r) => r.c.includes(k)).length]));

// ---- main ---------------------------------------------------------------------------------------
const main = async () => {
  const raw = await fetchAll(`permit_type='Bldg-Alter/Repair' AND use_desc='Dwelling - Single Family' AND issue_date >= '${FIRST_YEAR}-01-01'`,
    "permit_nbr, apn, cpa, apc, work_desc, submitted_date, issue_date, business_unit");
  const extract = new Date(raw.reduce((m, x) => Math.max(m, day(x.issue_date)), 0) * 86400000).toISOString().slice(0, 10); // spread overflows at 160k rows
  const lastYear = +extract.slice(0, 4);
  const norm = areaNormalizer(raw.map((r) => r.cpa));

  const counts = { single_family_alter_repair_permits: raw.length };
  const classed = raw.map((p) => ({ ...p, k: kind(p) }));
  for (const k of ["revision", "renewal", "adu"]) counts[k] = classed.filter((p) => p.k === k).length;
  const rows = classed.filter((p) => p.k === "remodel").map((p) => {
    const c = cats(p);
    return { ...p, c, sig: c.length ? c.join("+") : "uncategorized", apn: p.apn || `NO-${p.permit_nbr}`, iss: p.issue_date.slice(0, 10), d: day(p.issue_date),
      area: norm(p.cpa), region: p.apc ? p.apc.split(", ")[0].trim() : null, express: p.business_unit === "Express Permit" };
  });
  rows.sort((x, y) => (x.apn < y.apn ? -1 : x.apn > y.apn ? 1 : x.sig < y.sig ? -1 : x.sig > y.sig ? 1 : x.iss < y.iss ? -1 : x.iss > y.iss ? 1 : 0));
  const kept = [], last = new Map();
  for (const r of rows) {
    const kk = `${r.apn}|${r.sig}`;
    if (last.has(kk) && r.d - last.get(kk) <= DEDUPE_DAYS) continue;
    last.set(kk, r.d); kept.push(r);
  }
  counts.remodel_permits_before_repeats = rows.length;
  counts.same_parcel_repeats_removed = rows.length - kept.length;
  counts.remodel_permits = kept.length;
  counts.uncategorized = kept.filter((r) => !r.c.length).length;
  Object.assign(counts, Object.fromEntries(KEYS.map((k) => [`${k}_all_years`, kept.filter((r) => r.c.includes(k)).length])));
  counts.express_permits = kept.filter((r) => r.express).length;

  if (AUDIT) for (const k of [...KEYS, "uncategorized"]) {
    const xs = k === "uncategorized" ? kept.filter((r) => !r.c.length) : kept.filter((r) => r.c.includes(k));
    console.log(`\n== ${k} (${xs.length})`);
    for (let i = 0; i < Math.min(12, xs.length); i++) console.log("  ", (xs[Math.floor((i * xs.length) / 12)].work_desc || "").slice(0, 140));
  }

  const years = Array.from({ length: lastYear - FIRST_YEAR + 1 }, (_, i) => FIRST_YEAR + i);
  const ofYear = (y) => kept.filter((r) => +r.iss.slice(0, 4) === y);
  const byYear = years.map((y) => {
    const all = ofYear(y), w = all.filter((r) => inWindow(r.iss)), t = tally(w), kw = w.filter((r) => r.c.includes("kitchen"));
    const full = y < lastYear ? tally(all) : null;
    return { year: y, window: `Jan 1 - ${CUTOFF}`, remodel_permits: w.length, ...t, uncategorized: w.filter((r) => !r.c.length).length,
      reroof_share_pct: pct(t.reroof, w.length), kitchen_plan_checked: kw.filter((r) => !r.express).length, kitchen_plan_checked_pct: pct(kw.filter((r) => !r.express).length, kw.length),
      remodel_permits_full_year: full ? all.length : null, ...Object.fromEntries(KEYS.map((k) => [`${k}_full_year`, full ? full[k] : null])) };
  });

  const lastMonth = new Date(Date.UTC(+extract.slice(0, 4), +extract.slice(5, 7) - 1, 0)).toISOString().slice(0, 7);
  const months = [];
  for (let y = FIRST_YEAR; y <= lastYear; y++) for (let m = 1; m <= 12; m++) { const ym = `${y}-${String(m).padStart(2, "0")}`; if (ym <= lastMonth) months.push(ym); }
  const byMonth = months.map((ym) => { const xs = kept.filter((r) => r.iss.slice(0, 7) === ym); return { month: ym, remodel_permits: xs.length, ...tally(xs) }; });

  const recent = kept.filter((r) => r.iss >= AREA_FROM);
  const areaNames = [...new Set(recent.map((r) => r.area))].filter(Boolean).sort();
  const regionOf = (a) => { const c = {}; for (const r of recent) if (r.area === a && r.region) c[r.region] = (c[r.region] || 0) + 1; return Object.entries(c).sort((x, y) => y[1] - x[1])[0]?.[0] ?? null; };
  const byArea = areaNames.map((a) => {
    const xs = recent.filter((r) => r.area === a), t = tally(xs), ok = xs.length >= MIN_AREA;
    return { community_plan_area: a, region: regionOf(a), remodel_permits_since_2023: xs.length, ...t,
      reroof_pct: ok ? pct(t.reroof, xs.length) : null, kitchen_pct: ok ? pct(t.kitchen, xs.length) : null, bathroom_pct: ok ? pct(t.bathroom, xs.length) : null,
      windows_doors_pct: ok ? pct(t.windows_doors, xs.length) : null, seismic_pct: ok ? pct(t.seismic, xs.length) : null };
  });
  const regions = [...new Set(recent.map((r) => r.region))].filter(Boolean).sort();
  const byRegion = regions.map((g) => { const xs = recent.filter((r) => r.region === g), t = tally(xs);
    return { region: g, remodel_permits_since_2023: xs.length, ...t, ...Object.fromEntries(KEYS.map((k) => [`${k}_pct`, pct(t[k], xs.length)])) }; });

  const days = (xs) => { const v = xs.filter((r) => !r.express && r.submitted_date).map((r) => r.d - day(r.submitted_date)).filter((x) => x >= 0);
    return { plan_checked_permits: v.length, median_days: median(v), p25_days: atFrac(v, 0.25), p75_days: atFrac(v, 0.75) }; };
  const approval = [...KEYS.map((k) => [k, recent.filter((r) => r.c.includes(k))]), ["all_remodel_permits", recent]]
    .map(([category, xs]) => ({ category, permits_since_2023: xs.length, express_pct: pct(xs.filter((r) => r.express).length, xs.length), ...days(xs) }));

  const RR = kept.filter((r) => r.c.includes("reroof"));
  const reroofDetail = years.map((y) => {
    const xs = RR.filter((r) => +r.iss.slice(0, 4) === y);
    const sq = xs.map((r) => { const m = SQUARES.exec(r.work_desc || ""); return m ? Number(m[1]) : null; }).filter((v) => v !== null && v >= 3 && v <= 150);
    const nw = xs.filter((r) => NEW_SHEATH.test(r.work_desc || "")).length, old = xs.filter((r) => !NEW_SHEATH.test(r.work_desc || "") && OLD_SHEATH.test(r.work_desc || "")).length;
    return { year: y, reroof_permits: xs.length, squares_stated: sq.length, median_squares: median(sq), new_sheathing: nw, existing_sheathing: old, new_sheathing_pct: pct(nw, nw + old), partial_year: y === lastYear };
  });
  const SE = kept.filter((r) => r.c.includes("seismic"));
  // The same standard-plan wording on ANY permit type or use, so a drop can't be a filing change.
  const cutNum = Number(CUTOFF.slice(0, 2)) * 100 + Number(CUTOFF.slice(3));
  const anyType = await soql(`SELECT date_extract_y(issue_date) AS y, count(*) AS n WHERE issue_date >= '${FIRST_YEAR}-01-01' AND (upper(work_desc) like '%SILL PLATE%' OR upper(work_desc) like '%CRIPPLE WALL%') AND date_extract_m(issue_date) * 100 + date_extract_d(issue_date) <= ${cutNum} GROUP BY y ORDER BY y`);
  const seismicDetail = years.map((y) => { const xs = SE.filter((r) => +r.iss.slice(0, 4) === y), w = xs.filter((r) => inWindow(r.iss));
    return { year: y, seismic_permits: xs.length, standard_plan: xs.filter((r) => STD_PLAN.test(r.work_desc || "")).length, standard_plan_pct: pct(xs.filter((r) => STD_PLAN.test(r.work_desc || "")).length, xs.length),
      window_seismic_permits: w.length, window_standard_plan_wording_any_permit_type: Number(anyType.find((a) => +a.y === y)?.n ?? 0), partial_year: y === lastYear }; });
  const FD = kept.filter((r) => r.c.includes("fire_damage") && r.iss >= FIRE_FROM);
  const fire = { since: FIRE_FROM, permits: FD.length, palisades: FD.filter((r) => r.area === PAL).length, palisades_pct: pct(FD.filter((r) => r.area === PAL).length, FD.length) };

  mkdirSync(OUT, { recursive: true });
  const csv = (rows_, cols) => [cols.join(","), ...rows_.map((r) => cols.map((c) => { const v = r[c] ?? ""; return typeof v === "string" && /[",]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v; }).join(","))].join("\n") + "\n";
  writeFileSync(`${OUT}/remodel-permits-by-year.csv`, csv(byYear, Object.keys(byYear[0])));
  writeFileSync(`${OUT}/remodel-permits-by-month.csv`, csv(byMonth, Object.keys(byMonth[0])));
  writeFileSync(`${OUT}/remodel-permits-by-community-plan-area.csv`, csv(byArea, Object.keys(byArea[0])));
  writeFileSync(`${OUT}/remodel-permit-approval-days.csv`, csv(approval, Object.keys(approval[0])));
  writeFileSync(`${OUT}/remodel-permits.json`, JSON.stringify({
    report: "2026 Los Angeles Home Remodel Permit Report",
    source: { portal: "data.lacity.org", dataset: "pi9x-tg5x", dataset_url: DATASET_URL, extract_date: extract },
    measure: "Bldg-Alter/Repair permits on single-family houses, revisions, renewals and ADU work removed, same-parcel repeats within 180 days merged, classified by kind of work from the work description; matched January 1 - cutoff window each year",
    matched_window: `Jan 1 - ${CUTOFF}`,
    categories: { reroof: "roof replacement (re-roof), including tile reset", seismic: "seismic retrofit, mostly the City's standard foundation bolting plan", windows_doors: "work involving windows or doors, mostly same-size replacements",
      bathroom: "bathroom remodel or repair", kitchen: "kitchen remodel or repair", fire_damage: "repair of fire damage" },
    caveats: [
      "Permits, not finished work: completion is not measured.",
      "One permit can include several kinds of work, so category counts overlap and do not sum to the total.",
      "Revisions of earlier permits, renewals of expired permits and any permit creating or converting an accessory dwelling unit are removed.",
      "Kinds of work are read from the permit's free-text description and were hand-audited on random samples; counts carry small error rates.",
      "Work done without a permit is not in the record.",
      "Express Permits are issued without plan review and carry no application date, so application-to-issue days cover plan-checked permits only and include time with the applicant.",
      "The fire hazard zone sentence on re-roof permits is standard text, not the property's location.",
      "Declared valuation is not used: it is a fee figure, not a construction cost.",
    ],
    counts, by_year: byYear, by_month: byMonth, by_community_plan_area: byArea, by_region_since_2023: byRegion, approval_days_since_2023: approval,
    reroof_detail: reroofDetail, seismic_detail: seismicDetail, fire_damage_since_2025: fire,
  }, null, 2) + "\n");

  console.log(`extract ${extract} | window Jan 1 - ${CUTOFF} | wrote 5 files to ${OUT}`);
  console.log("counts:", JSON.stringify(counts));
  console.table(byYear.map(({ year, remodel_permits, reroof, kitchen, bathroom, windows_doors, seismic, fire_damage, reroof_share_pct, kitchen_plan_checked_pct }) =>
    ({ year, remodel_permits, reroof, kitchen, bathroom, windows_doors, seismic, fire_damage, reroof_share_pct, kitchen_plan_checked_pct })));
  console.table(approval);
  console.log("fire:", JSON.stringify(fire));
};
main().catch((e) => { console.error(e.message); process.exit(1); });
