#!/usr/bin/env node
// Rebuilds a published report's dataset: homes finished in Los Angeles.
//
// What it measures: homes FINISHED, meaning a Certificate of Occupancy was issued, from Jan 1 to the cutoff
// (default Dec 15) of each of the last three years, by kind of home. Sources, all public, no key:
//   1. pi9x-tg5x  Building Permits Issued 2020-present: the permit's own cofo_date, use, units, ADU and JADU fields.
//   2. 3f9m-afei  Building and Safety Certificate of Occupancy: adds certificates on permits issued before 2020.
//   3. data.ca.gov Housing Element Annual Progress Report (APR) Table A2: the City's own completion report to
//      the State, published beside ours as a reference only.
//
// Usage:
//   node examples/la-building-permits/la-home-completions-data.mjs                # rewrite the published dataset
//   node examples/la-building-permits/la-home-completions-data.mjs --out /tmp/x   # dry run
//   node examples/la-building-permits/la-home-completions-data.mjs --cutoff 12-31 # move the matched window (MM-DD)
//   node examples/la-building-permits/la-home-completions-data.mjs --audit        # print classification samples (SEED=n)
//   node examples/la-building-permits/la-home-completions-data.mjs --dump f.json  # also write every finished-permit record
//
// ⚠️ TRAP 1 — THE CERTIFICATE DATASET IS INCOMPLETE. 3f9m-afei holds only ~70-74% of the certificates that
// pi9x-tg5x records with a cofo_date, the same share in every year, area, kind of building and weekday, and the
// State's completion records are found in it at 65-78% (2018-2025). So it is never the base for counts. Counts
// come from pi9x (complete for permits issued 2020+), with 3f9m adding the pre-2020 permits it does hold. Those
// older permits are still only ~72% captured, so each year is a floor; the gap is printed per year
// (pre2020_from_cofo_dataset) and is largest for the earliest year.
//
// ⚠️ TRAP 2 — A CERTIFICATE IS NOT A HOME. New-building certificates also cover patio covers, garages, carports,
// rec rooms and storage. Kind comes from use_desc (pi9x) or, for pre-2020 permits, from the certificate's unit
// field and wording. Tested on 10,947 certificates that have both: 98.7% agree.
//
// ⚠️ TRAP 3 — THE CERTIFICATE'S UNIT FIELD LEAVES OUT ADUs (empty on 4,289 of 4,336 ADU certificates), and its
// wording is cut at ~70 characters, so on conversions "ADU" is often lost ("CONVERT ... GARAGE INTO ACC"):
// wording misses ~30% of conversion ADUs. ADUs are counted from pi9x adu_changed (+ junior_adu) wherever the
// permit is there, with the ADU report's aduCount caps (one permit types 859 into the field).
//
// ⚠️ TRAP 4 — ONE PERMIT, MORE THAN ONE HOME. 1 in 10 new ADU buildings holds two ADUs, and 12% of new house
// permits also carry an ADU. A re-designated unit (an existing ADU becoming an SB 9 unit: du +1, adu -1) is 0.
//
// ⚠️ TRAP 5 — MIXED-USE BUILDINGS ARE FILED AS "COMMERCIAL" and carry thousands of apartments a year. Emergency
// homeless shelters (Gov. Code 8698.4) also carry "units" and are excluded. One tower can move a year by 800
// units, so building counts are published beside unit counts.
//
// ⚠️ TRAP 6 — SUPPLEMENTAL PERMITS. A certificate can sit on a supplemental permit number; two supplementals of
// one duplex both carried a certificate. Units count once per base permit (year-type, office, sequence).
//
// Not counted (floors): homes in existing buildings created without a dwelling-unit or ADU change on the
// permit, and pre-2020 permits missing from 3f9m-afei. Area names use the la-permit-data.mjs normalizer.

import { writeFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = process.cwd(); // run from the site root: output defaults to ./public/data/<slug>
const SLUG = "los-angeles-new-home-completions-report-2026";
const PERMITS = "https://data.lacity.org/resource/pi9x-tg5x.json";
const COFO = "https://data.lacity.org/resource/3f9m-afei.json";
const APR_SQL = "https://data.ca.gov/api/3/action/datastore_search_sql";
const APR_RESOURCE = "fe505d9b-8c36-42ba-ba30-08bc4f34e022";
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0 Safari/537.36";

const arg = (f, d) => { const i = process.argv.indexOf(f); return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : d; };
const OUT = resolve(ROOT, arg("--out", `public/data/${SLUG}`));
const CUTOFF = arg("--cutoff", "12-15");
const AUDIT = process.argv.includes("--audit");
const DUMP = arg("--dump", null); // write every finished-permit record to this file (reconciliation, xcheck)
const LAST = new Date().getFullYear(), YEARS = [LAST - 2, LAST - 1, LAST];
const MIX_FROM = 2015;
const PAL = "Brentwood - Pacific Palisades";

// ---- rules ----------------------------------------------------------------------------------------------
const int = (v) => { const x = Math.trunc(Number(v)); return Number.isFinite(x) ? x : 0; };
// ADU wording on a certificate: run-on "ADUPER", accessory misspelled (ACCESORY, ACCESSOTY, ACESORY), "DEWLLING",
// cut at the field width ("ACCESSORY DWEL"). Never a bare trailing "ACCES": that is "exterior access" on rec rooms.
export const ADU_TXT = /(?<![A-Z])A\.?\s?D\.?\s?U(?:S|'S)?(?![A-Z])|(?<![A-Z])ADU(?=AND|PER|WITH|W\/)|\bA[CS]+E+S*\w{0,5}\s+D(?:W|EW|\s*$)|SECOND\s+(?:DWELLING\s+)?UNIT|2ND\s+(?:DWELLING\s+)?UNIT|(?<![A-Z])J\.?A\.?D\.?U|GRANNY|DWEE?LLING\s+UNIT\s+TO\s+MAIN/i;
const SHELTER = /SHELTER|8698\.4|BRIDGE\s+HOUSING|TINY\s+HOME/i;
const PLURAL = /ADUS\b|ADU'S|ADU\(S\)|UNITS\b|DWELLINGS\b|\(\d+\)|\b\d+[\s-]*(STATE\s+|DETACHED\s+|UNIT\s+)?ADU|\bTWO\b|\bTHREE\b|\bFOUR\b/i;
const MANY_UNITS = /UNIT|APART|DWELLINGS/i;
// on a permit that adds an ADU, a +1 dwelling unit is often the same ADU again ("convert garage to attached ADU",
// du 1 and adu 1): keep it only when the wording names a second dwelling. Hand audit 2026-12-28: 4 of 40 were this.
const NEW_UNIT_TXT = /SB\s*-?\s*9|DUPLEX|TWO[\s-]*UNIT|2[\s-]*UNIT|APART|\bUNITS\b|(NEW|\(N\)|TO|INTO)\s+(A\s+)?(\S+[\s-]STORY\s+|DETACHED\s+|ATTACHED\s+){0,2}(SFD|S\.F\.D|SINGLE[\s-]+FAMILY)/i;
// a permit that only corrects the record ("Correct certificate of occupancy to reflect 7 units instead of 4") adds no home
const RECORD_FIX = /CORRECT\w*\s+(THE\s+)?(CERTIFICATE|C\.?\s?OF\s?O\b|COFO|RECORD)|TO\s+REFLECT\s+\d+\s+UNITS/i;
const HOUSE_USES = new Set(["Dwelling - Single Family", "Condo-Single Family", "State Approved Dwelling/Mobile Home"]);
const WILDFIRE = /2025\s*WILD\s*FIRE|WILDFIRE\s+REBUILD|FIRE\s+REBUILD/i;

// same as la-adu-permit-data.mjs: values over 2 are square feet typed into the field unless the text is plural
export function aduCount(n, w) {
  n = int(n);
  if (n <= 0) return 0;
  if (n <= 2) return n;
  return n <= 60 && PLURAL.test(w || "") ? n : 1;
}

// A new building from the permit record. kind: house | duplex | apartment | adu | shelter | none
export function fromPermit(p) {
  const use = p.use_desc || "", w = p.work_desc || "", du = int(p.du_changed);
  const adus = aduCount(p.adu_changed, w), jadu = int(p.junior_adu) > 0 ? 1 : 0;
  if (SHELTER.test(w) && !HOUSE_USES.has(use) && use !== "Accessory Dwelling Unit") return { kind: "shelter", units: 0, adus: 0, jadu: 0 };
  if (HOUSE_USES.has(use)) return { kind: "house", units: 1, adus, jadu };
  if (use === "Duplex") return { kind: "duplex", units: 2, adus, jadu };
  if (du >= 3) return { kind: "apartment", units: du, adus, jadu };
  if (use === "Accessory Dwelling Unit") return { kind: "adu", units: 0, adus: Math.max(adus, 1), jadu };
  if (du > 0) return { kind: du === 1 ? "house" : "duplex", units: du, adus, jadu }; // shortcut: rare 1-2 unit non-house uses, counted by units
  return { kind: adus || jadu ? "adu" : "none", units: 0, adus, jadu };
}

// A new building known only from the certificate (permit issued before 2020).
export function fromCertificate(r) {
  const st = r.permit_sub_type, w = r.work_description || "";
  const u = r.of_residential_dwelling_units == null || r.of_residential_dwelling_units === "" ? 0 : int(r.of_residential_dwelling_units);
  if (st === "Apartment" || st === "Commercial") {
    if (u <= 0) return { kind: "none", units: 0, adus: 0, jadu: 0 };
    if (SHELTER.test(w)) return { kind: "shelter", units: 0, adus: 0, jadu: 0 };
    return { kind: u >= 3 ? "apartment" : u === 1 ? "house" : "duplex", units: u, adus: 0, jadu: 0 };
  }
  if (u === 1) return { kind: "house", units: 1, adus: 0, jadu: 0 };
  if (u === 2) return { kind: "duplex", units: 2, adus: 0, jadu: 0 };
  if (u >= 3) return { kind: "apartment", units: u, adus: 0, jadu: 0 };
  return ADU_TXT.test(w) ? { kind: "adu", units: 0, adus: 1, jadu: 0 } : { kind: "none", units: 0, adus: 0, jadu: 0 };
}

// Homes added to an existing building (conversion or addition permit).
export function fromAlteration(p) {
  const w = p.work_desc || "", a = int(p.adu_changed);
  let units = Math.max(0, int(p.du_changed) + Math.min(0, a)); // re-designation (du +1, adu -1) nets to 0
  if (units > 2 && !MANY_UNITS.test(w)) units = 1;
  if (RECORD_FIX.test(w)) units = 0;
  const adus = aduCount(a, w);
  if (adus > 0 && units > 0 && !NEW_UNIT_TXT.test(w)) units = 0;
  return { kind: "existing", units, adus, jadu: int(p.junior_adu) > 0 ? 1 : 0 };
}

const base = (n) => (n || "").slice(0, 7) + (n || "").slice(11); // "20010-10002-02904" -> "20010-1-02904"

// ---- area names (copied from la-permit-data.mjs, audited 2026-12-28) --------------------------------------
const key = (s) => (s || "").toLowerCase().replace(/[^a-z]/g, "");
const RENAMED_AREAS = {
  "Mission Hills - North Hills - Panorama City": "Mission Hills - Panorama City - North Hills",
  "Sunland-La Tuna Cyn-Lakevw Ter-Shadow Hls-Tuj": "Sunland-E LaTuna Cyn-Lakevw Ter-Shadow Hls-Tujunga",
  "Central City": "Downtown",
  "South Central Los Angeles": "South Los Angeles",
  "South Los Angles": "South Los Angeles",
  "Southeast LA": "Southeast Los Angeles",
  "Palms - Del Rey - Mar Vista": "Palms - Mar Vista - Del Rey",
  "West Adams - Baldwin Park - Leimert Park": "West Adams - Baldwin Hills - Leimert",
  "North Hollywood - Vally Village": "North Hollywood - Valley Village",
  "Silver Lake-Rcho Park-Elysian Valley": "Silver Lake - Echo Park - Elysian Valley",
  "West LA": "West Los Angeles",
  "WLA": "West Los Angeles",
};
const RENAMED = new Map(Object.entries(RENAMED_AREAS).map(([a, b]) => [key(a), key(b)]));
const RENAMED_NAME = new Map(Object.values(RENAMED_AREAS).map((b) => [key(b), b]));
function areaNormalizer(weights) {
  const firstKey = (l) => { const k = key(l.split(", ")[0]); return RENAMED.get(k) ?? k; };
  const keys = [...new Set([...weights.keys()].filter(Boolean).map(firstKey))].sort((a, b) => b.length - a.length);
  const target = new Map(keys.map((k) => [k, keys.find((c) => c === k || (k.length >= 8 && c.startsWith(k)))]));
  const votes = new Map();
  for (const [l, w] of weights) {
    if (!l) continue;
    const f = l.split(", ")[0].trim(), k = key(f), t = target.get(firstKey(l));
    const name = RENAMED.has(k) ? RENAMED_NAME.get(RENAMED.get(k)) : f;
    if (key(name) !== t && name.length >= 45) continue;
    const v = votes.get(t) ?? votes.set(t, new Map()).get(t);
    v.set(name, (v.get(name) || 0) + w);
  }
  const best = new Map(keys.map((t) => {
    const v = [...(votes.get(target.get(t)) ?? new Map([[t, 0]]))].sort((x, y) => y[1] - x[1] || (x[0] < y[0] ? -1 : 1));
    return [target.get(t), v[0]];
  }));
  return (label) => (label ? best.get(target.get(firstKey(label)))[0] : null);
}

// ---- fetch ----------------------------------------------------------------------------------------------
async function getJSON(url) {
  for (let i = 0; ; i++) {
    const r = await fetch(url, { headers: { "User-Agent": UA } });
    if (r.ok) return r.json();
    if (i >= 2) throw new Error(`${r.status} ${url.slice(0, 120)}: ${(await r.text()).slice(0, 200)}`);
    await new Promise((s) => setTimeout(s, 3000 * (i + 1)));
  }
}
async function socrata(api, select, where, order) {
  const out = [];
  for (let off = 0; ; off += 50000) {
    const q = `SELECT ${select} WHERE ${where} ORDER BY ${order} LIMIT 50000 OFFSET ${off}`;
    const page = await getJSON(`${api}?$query=${encodeURIComponent(q)}`);
    if (!Array.isArray(page)) throw new Error(`Socrata error: ${JSON.stringify(page).slice(0, 200)}`);
    out.push(...page);
    if (page.length < 50000) return out;
  }
}
const P_FIELDS = "permit_nbr,apn,permit_type,permit_sub_type,use_desc,du_changed,adu_changed,junior_adu,cpa,cofo_date,status_desc,work_desc";
// personal names in 3f9m-afei (owner, applicant, contractor principal) are never requested
const C_FIELDS = "cofo_number,cofo_issue_date,pcis_permit,permit_type,permit_sub_type,event_code,assessor_book,assessor_page,assessor_parcel,zip_code,work_description,of_residential_dwelling_units";
const ALT = "permit_type in('Bldg-Alter/Repair','Bldg-Addition')";

const [newPermits, altPermits, certs, meta] = await Promise.all([
  socrata(PERMITS, P_FIELDS, "permit_type='Bldg-New'", "permit_nbr"),
  socrata(PERMITS, P_FIELDS, `${ALT} AND (adu_changed IS NOT NULL OR junior_adu IS NOT NULL OR du_changed IS NOT NULL)`, "permit_nbr"),
  socrata(COFO, C_FIELDS, `permit_type='Bldg-New' OR (${ALT} AND permit_sub_type in('1 or 2 Family Dwelling','Apartment'))`, "cofo_number"),
  getJSON(`${PERMITS}?$select=max(cofo_date) AS p,count(1) AS n`).then(async (p) => [p[0], (await getJSON(`${COFO}?$select=max(cofo_issue_date) AS c,count(1) AS n`))[0]]),
]);
// ⚠️ datastore_search_sql returns at most 32,000 rows and says nothing when it cuts off: page by _id.
const apr = await (async () => {
  const rows = [];
  try {
    for (let off = 0; ; off += 30000) {
      const sql = `SELECT "_id","YEAR","JURS_TRACKING_ID","UNIT_CAT","CO_ISSUE_DT1","NO_OTHER_FORMS_OF_READINESS" FROM "${APR_RESOURCE}"
        WHERE "JURIS_NAME"='LOS ANGELES' AND "YEAR">=${YEARS[0]} ORDER BY "_id" LIMIT 30000 OFFSET ${off}`;
      const b = await getJSON(`${APR_SQL}?sql=${encodeURIComponent(sql)}`);
      if (!b.success) throw new Error(JSON.stringify(b.error).slice(0, 200));
      rows.push(...b.result.records);
      if (b.result.records.length < 30000) return rows;
    }
  } catch (e) { console.warn(`APR reference unavailable: ${e.message}`); return null; }
})();

// ---- build one record per finished permit ---------------------------------------------------------------
const permitByNbr = new Map([...newPermits, ...altPermits].map((p) => [p.permit_nbr, p]));
const allPermitNbrs = new Set(permitByNbr.keys());
const seenBase = new Map(); // base -> record, so a supplemental of the same building counts once
const records = [];
function add(rec) {
  const b = base(rec.permit);
  const prev = seenBase.get(b);
  if (prev && prev.kind === rec.kind && prev.route === rec.route) { prev.dup = (prev.dup || 0) + 1; return; }
  seenBase.set(b, rec);
  records.push(rec);
}
const cofoByPermit = new Map();
for (const c of certs) if (c.pcis_permit && !cofoByPermit.has(c.pcis_permit)) cofoByPermit.set(c.pcis_permit, c);

for (const p of newPermits) {
  const date = (p.cofo_date || cofoByPermit.get(p.permit_nbr)?.cofo_issue_date || "").slice(0, 10);
  if (!date) continue;
  add({ permit: p.permit_nbr, date, route: "new", source: p.cofo_date ? "permit" : "certificate", cpa: p.cpa, apn: p.apn,
        wildfire: WILDFIRE.test(p.work_desc || ""), text: p.work_desc, use: p.use_desc, ...fromPermit(p) });
}
for (const p of altPermits) {
  const date = (p.cofo_date || cofoByPermit.get(p.permit_nbr)?.cofo_issue_date || "").slice(0, 10);
  if (!date) continue;
  const r = fromAlteration(p);
  if (!r.units && !r.adus && !r.jadu) continue;
  add({ permit: p.permit_nbr, date, route: "existing", source: p.cofo_date ? "permit" : "certificate", cpa: p.cpa, apn: p.apn,
        wildfire: WILDFIRE.test(p.work_desc || ""), text: p.work_desc, use: p.use_desc, ...r });
}
let pre2020 = 0;
for (const c of cofoByPermit.values()) {
  if (allPermitNbrs.has(c.pcis_permit)) continue; // the permit record already decides this one
  const isNew = c.permit_type === "Bldg-New";
  const r = isNew ? fromCertificate(c)
    : ADU_TXT.test(c.work_description || "") ? { kind: "existing", units: 0, adus: 1, jadu: 0 } : null;
  if (!r) continue;
  pre2020++;
  add({ permit: c.pcis_permit, date: c.cofo_issue_date.slice(0, 10), route: isNew ? "new" : "existing", source: "certificate_only",
        apn: `${c.assessor_book || ""}${c.assessor_page || ""}${c.assessor_parcel || ""}`, cpa: null,
        wildfire: c.event_code === "WF1-25" || WILDFIRE.test(c.work_description || ""), text: c.work_description, use: null, ...r });
}

// area: the permit's own plan area, else any building permit on the same parcel
const normArea = areaNormalizer([...newPermits, ...altPermits].reduce((m, p) => m.set(p.cpa, (m.get(p.cpa) || 0) + 1), new Map()));
const cpaByApn = new Map();
for (const p of [...newPermits, ...altPermits]) if (p.apn && p.cpa && !cpaByApn.has(p.apn)) cpaByApn.set(p.apn, p.cpa);
// older permits are not in the pulls above: look their parcels up among ALL building permits (any type) since 2020
const missing = [...new Set(records.filter((r) => !r.cpa && r.apn && !cpaByApn.has(r.apn) && +r.date.slice(0, 4) >= LAST - 1).map((r) => r.apn))];
for (let i = 0; i < missing.length; i += 150) {
  const list = missing.slice(i, i + 150).map((a) => `'${a.replace(/'/g, "")}'`).join(",");
  for (const p of await socrata(PERMITS, "apn,cpa", `apn in(${list}) AND cpa IS NOT NULL`, "apn"))
    if (!cpaByApn.has(p.apn)) cpaByApn.set(p.apn, p.cpa);
}
for (const r of records) r.area = normArea(r.cpa || cpaByApn.get(r.apn) || "") || "Not matched to a plan area";

// ---- tables ---------------------------------------------------------------------------------------------
const inWin = (d) => d.slice(5, 10) <= CUTOFF;
const homes = (r) => r.units + r.adus + r.jadu;
const tally = (rs) => {
  const t = { houses: 0, duplex_buildings: 0, duplex_units: 0, apartment_buildings: 0, apartment_units: 0,
              adu_buildings_new: 0, adus_new_building: 0, adus_with_new_home: 0, adus_existing_building: 0, junior_adus: 0,
              units_in_existing_buildings: 0, shelters_excluded: 0, homes_total: 0, from_pre2020_permits: 0, largest_apartment_building_units: 0 };
  for (const r of rs) {
    if (r.kind === "house") t.houses += r.units;
    if (r.kind === "duplex") { t.duplex_buildings++; t.duplex_units += r.units; }
    if (r.kind === "apartment") { t.apartment_buildings++; t.apartment_units += r.units; t.largest_apartment_building_units = Math.max(t.largest_apartment_building_units, r.units); }
    if (r.kind === "adu") { t.adu_buildings_new++; t.adus_new_building += r.adus; }
    else if (r.route === "new") t.adus_with_new_home += r.adus;
    if (r.route === "existing") { t.adus_existing_building += r.adus; t.units_in_existing_buildings += r.units; }
    if (r.kind === "shelter") t.shelters_excluded++;
    t.junior_adus += r.jadu;
    t.homes_total += homes(r);
    if (r.source === "certificate_only") t.from_pre2020_permits += homes(r);
  }
  t.adus_all = t.adus_new_building + t.adus_with_new_home + t.adus_existing_building + t.junior_adus;
  t.adu_share_pct = t.homes_total ? Math.round(1000 * t.adus_all / t.homes_total) / 10 : null;
  return t;
};
const winLabel = `Jan 1 - ${new Date(2000, +CUTOFF.slice(0, 2) - 1, +CUTOFF.slice(3)).toLocaleString("en-US", { month: "short" })} ${+CUTOFF.slice(3)}`;
const byYear = YEARS.map((y) => ({ year: y, window: winLabel, ...tally(records.filter((r) => r.date.startsWith(`${y}-`) && inWin(r.date))) }));

// plan areas, latest year and the one before
const areas = new Map();
for (const r of records) {
  const y = +r.date.slice(0, 4);
  if (!inWin(r.date) || y < LAST - 1) continue;
  const a = areas.get(r.area) ?? areas.set(r.area, { [LAST - 1]: [], [LAST]: [] }).get(r.area);
  a[y].push(r);
}
const byArea = [...areas].map(([area, v]) => {
  const t = tally(v[LAST]), p = tally(v[LAST - 1]);
  return { community_plan_area: area, [`homes_${LAST - 1}`]: p.homes_total, [`homes_${LAST}`]: t.homes_total,
           [`houses_${LAST}`]: t.houses, [`duplex_units_${LAST}`]: t.duplex_units, [`apartment_units_${LAST}`]: t.apartment_units,
           [`apartment_buildings_${LAST}`]: t.apartment_buildings, [`adus_${LAST}`]: t.adus_all };
}).filter((a) => a[`homes_${LAST - 1}`] || a[`homes_${LAST}`])
  .sort((a, b) => b[`homes_${LAST}`] - a[`homes_${LAST}`] || (a.community_plan_area < b.community_plan_area ? -1 : 1));

// Palisades: homes finished on permits carrying the City's 2025 wildfire wording (or event code)
const palisades = YEARS.map((y) => {
  const rs = records.filter((r) => r.date.startsWith(`${y}-`) && inWin(r.date) && r.wildfire && r.area === PAL);
  return { year: y, wildfire_permits_finished: rs.length, houses: rs.filter((r) => r.kind === "house").length, homes: rs.reduce((s, r) => s + homes(r), 0) };
});

// long view: mix of finished new buildings in the certificate dataset (~72% sample), shares only
const mix = [];
for (let y = MIX_FROM; y <= LAST; y++) {
  const c = { house: 0, duplex: 0, apartment: 0, adu: 0 };
  for (const x of cofoByPermit.values()) {
    if (x.permit_type !== "Bldg-New" || !x.cofo_issue_date.startsWith(`${y}-`) || !inWin(x.cofo_issue_date.slice(0, 10))) continue;
    const k = fromCertificate(x).kind;
    if (k in c) c[k]++;
  }
  const n = c.house + c.duplex + c.apartment + c.adu;
  const pct = (v) => (n ? Math.round(1000 * v / n) / 10 : null);
  mix.push({ year: y, window: winLabel, home_buildings_in_certificate_dataset: n, house_pct: pct(c.house), adu_building_pct: pct(c.adu),
             duplex_pct: pct(c.duplex), apartment_building_pct: pct(c.apartment) });
}

// State APR reference (full calendar years; the City's own report, not re-derived here)
const STATE_CAT = { SFD: "single_family", SFA: "single_family", ADU: "adu", "2 to 4": "two_to_four", "5+": "five_plus" };
let state = null;
if (apr) {
  const digits = (v) => String(v || "").replace(/\D/g, "");
  const ids = (x) => String(x.JURS_TRACKING_ID || "").split(/[\s,;]+/).map(digits).filter(Boolean); // one cell can hold several permits
  const finishedPermits = new Map(records.map((r) => [digits(r.permit), r]));
  state = YEARS.filter((y) => y < LAST).map((y) => {
    const rows = apr.filter((x) => x.YEAR === y && String(x.CO_ISSUE_DT1 || "").slice(0, 4) === String(y));
    const s = { year: y, single_family: 0, adu: 0, two_to_four: 0, five_plus: 0 };
    for (const x of rows) s[STATE_CAT[x.UNIT_CAT] || "five_plus"] += int(x.NO_OTHER_FORMS_OF_READINESS);
    s.state_total = s.single_family + s.adu + s.two_to_four + s.five_plus;
    const found = rows.filter((x) => ids(x).some((i) => finishedPermits.has(i)));
    s.state_records = rows.length;
    s.state_records_found_here = found.length;
    s.found_here_same_year = found.filter((x) => ids(x).some((i) => finishedPermits.get(i)?.date.startsWith(`${y}-`))).length;
    s.this_report_full_year = tally(records.filter((r) => r.date.startsWith(`${y}-`))).homes_total;
    return s;
  });
}

// ---- write ----------------------------------------------------------------------------------------------
const csv = (rows) => {
  const cols = Object.keys(rows[0]);
  const esc = (v) => (v === null || v === undefined ? "" : /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
  return [cols.join(","), ...rows.map((r) => cols.map((c) => esc(r[c])).join(","))].join("\n") + "\n";
};
mkdirSync(OUT, { recursive: true });
writeFileSync(`${OUT}/completions-by-year.csv`, csv(byYear));
writeFileSync(`${OUT}/completions-by-community-plan-area.csv`, csv(byArea));
writeFileSync(`${OUT}/new-building-mix-2015-${LAST}.csv`, csv(mix));
if (state) writeFileSync(`${OUT}/state-apr-reference.csv`, csv(state));
const extract = new Date().toISOString().slice(0, 10);
writeFileSync(`${OUT}/new-home-completions.json`, JSON.stringify({
  report: SLUG,
  sources: {
    permits: "City of Los Angeles open data, pi9x-tg5x (Building Permits Issued 2020-present): cofo_date, use, units, ADU fields",
    certificates: "City of Los Angeles open data, 3f9m-afei (Building and Safety Certificate of Occupancy): permits issued before 2020",
    state_reference: "California HCD Housing Element Annual Progress Report, Table A2, City of Los Angeles (data.ca.gov)",
  },
  extracted: extract,
  latest_certificate_in_permits: meta[0].p?.slice(0, 10), latest_certificate_in_certificate_dataset: meta[1].c?.slice(0, 10),
  window: `${winLabel} of each year`,
  measure: "Homes in buildings that received a Certificate of Occupancy in the window, by kind. Houses 1, duplexes 2, apartment and mixed-use buildings their dwelling units, ADUs and junior ADUs from the permit's ADU fields.",
  caveats: [
    "A Certificate of Occupancy is the end of construction and sign-off; people may move in earlier on a temporary certificate, and that is not measured.",
    "The City's certificate dataset (3f9m-afei) holds only about 72% of certificates; counts come from the permit record, which is complete for permits issued 2020 onward.",
    "Permits issued before 2020 are added from the certificate dataset only, so each year is a floor; from_pre2020_permits shows how much of each year comes from them.",
    "Emergency homeless shelters are excluded. Homes created in existing buildings count only when the permit records a new dwelling unit or ADU.",
    "One large building can move a year's unit total by hundreds, so building counts are given beside unit counts.",
    "The State APR figures are the City's own report for full calendar years and use different categories; they are a reference, not a check of every number.",
  ],
  by_year: byYear, by_community_plan_area: byArea, palisades_wildfire_permits: palisades,
  new_building_mix_certificate_dataset: mix, state_apr_reference: state,
  counts: { finished_permit_records: records.length, supplemental_duplicates_skipped: records.reduce((s, r) => s + (r.dup || 0), 0),
            certificate_only_records: pre2020, not_matched_to_area: records.filter((r) => r.area.startsWith("Not matched") && +r.date.slice(0, 4) === LAST && inWin(r.date)).length },
}, null, 1) + "\n");

if (DUMP) writeFileSync(DUMP, JSON.stringify(records.map(({ text, ...r }) => ({ ...r, text: (text || "").slice(0, 160) }))));
console.log(`\n  ${winLabel} · extract ${extract} · permits cofo through ${meta[0].p?.slice(0, 10)} · certificates through ${meta[1].c?.slice(0, 10)} → ${OUT}`);
for (const t of byYear) console.log(`   ${t.year}  homes ${t.homes_total}  houses ${t.houses}  duplex ${t.duplex_units}  apt ${t.apartment_units} (${t.apartment_buildings} bldgs)  ADUs ${t.adus_all} (${t.adu_share_pct}%)  existing-bldg units ${t.units_in_existing_buildings}  pre-2020 ${t.from_pre2020_permits}`);
if (state) for (const s of state) console.log(`   state ${s.year}: ${s.state_total} (SF ${s.single_family}, ADU ${s.adu}, 2-4 ${s.two_to_four}, 5+ ${s.five_plus}) · this report full year ${s.this_report_full_year} · state records found here ${s.state_records_found_here}/${s.state_records}`);
console.log(`   Palisades wildfire permits finished: ${palisades.map((p) => `${p.year} ${p.wildfire_permits_finished}`).join(", ")}`);

if (AUDIT) {
  let seed = int(process.env.SEED || 7);
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  const sample = (rs, n) => [...rs].sort(() => rnd() - 0.5).slice(0, n);
  const cur = records.filter((r) => r.date.startsWith(`${LAST}-`));
  for (const [label, rs] of [["house", cur.filter((r) => r.kind === "house")], ["adu new building", cur.filter((r) => r.kind === "adu")],
    ["existing-building homes", cur.filter((r) => r.route === "existing")], ["units in existing buildings", cur.filter((r) => r.units > 0 && r.route === "existing")],
    ["apartment", cur.filter((r) => r.kind === "apartment")], ["none", cur.filter((r) => r.kind === "none")], ["certificate only", records.filter((r) => r.source === "certificate_only" && r.date >= `${LAST - 1}`)]]) {
    console.log(`\n--- ${label} (${rs.length})`);
    for (const r of sample(rs, 40)) console.log(`  ${r.permit} ${r.date} ${r.kind} u${r.units} a${r.adus} j${r.jadu} | ${r.use || ""} | ${(r.text || "").slice(0, 110)}`);
  }
}
