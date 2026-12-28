#!/usr/bin/env node
// Rebuild the Pacific Palisades fire rebuild dataset behind
// /blog/pacific-palisades-fire-rebuild-permit-report-2026.
//
// Sources (all public, no key):
//   1. City of Los Angeles open data, dataset pi9x-tg5x ("Building and Safety - Building Permits
//      Issued from 2020 to Present"), data.lacity.org. Updated daily.
//   2. CAL FIRE Damage Inspection (DINS) data, the POSTFIRE_MASTER_DATA_SHARE layer listed on
//      data.ca.gov as "CAL FIRE Damage Inspection (DINS) Data". One point per inspected structure,
//      with damage level, structure type and parcel number (APN).
//   3. City of Los Angeles boundary (maps.lacity.org, LA Hub Boundaries layer 7), used to keep only
//      the structures inside the City. Malibu, Topanga and the rest of the burn area are permitted
//      by other agencies and are not in the City's permit record.
//
// Usage:
//   node examples/la-building-permits/la-palisades-rebuild-data.mjs                  # rewrite the published dataset
//   node examples/la-building-permits/la-palisades-rebuild-data.mjs --out /tmp/x     # dry run
//   node examples/la-building-permits/la-palisades-rebuild-data.mjs --cutoff 2026-12-31   # last day counted (default 2026-10-31)
//   node examples/la-building-permits/la-palisades-rebuild-data.mjs --audit          # print classification samples
//   node examples/la-building-permits/la-palisades-rebuild-data.mjs --dump f.json    # also write every rebuild permit (number, CAL FIRE parcel, kind, cofo_date)
//
// WHAT IS MEASURED. The unit is the PARCEL. A destroyed-house parcel is one where CAL FIRE recorded a
// single-family residence (one-story or multi-story) as "Destroyed (>50%)" in the 2025 Palisades Fire, at a
// point inside the City. A rebuild permit is an original permit issued on or after 2025-01-07 that builds
// the main house on one of those parcels: a new single-family house (Bldg-New, "Dwelling - Single Family"),
// a new duplex, a new house filed together with an ADU under the ADU category, or an addition/alteration
// that rebuilds the house on part of the old structure (TRAP 8). Approval times, the path, what is built
// and the citywide share use the new single-family-house permits only, so they compare like with like.
//
// ⚠️ TRAP 1 — THE CITY'S "2025 WILDFIRE REBUILD" LABEL IS NOT THE DEFINITION. It is a good guide (all
// but 2 parcel-matched rebuild permits carry fire or rebuild wording), but it is spelled many ways
// ("WILD FIRE", "FIRE REBULD", "EO1 ELIGIBLE", "(NOT ELIGIBLE PROJECT PER MAYOR R.O.)") and also sits on
// a dozen new houses on parcels CAL FIRE did not record as a destroyed house (major damage, a burned
// garage, apartments). Matching parcels to CAL FIRE's record is the definition; the label count is
// published as a cross-check.
//
// ⚠️ TRAP 2 — SOME REBUILD PERMITS WERE FILED BEFORE THE FIRE. The Mayor's first rebuild certificate of
// occupancy (915 N Kagawa St, 2025-11-21) is on an application submitted 2024-11-08 and relabelled as a
// rebuild after the fire. A "submitted after the fire" filter drops it. Rebuilds are defined by ISSUE
// date; only the approval-time measure is restricted to applications submitted after the fire, so its
// clock never includes time before the fire.
//
// ⚠️ TRAP 3 — COMPARE APPROVAL TIMES ONLY BETWEEN APPLICATIONS FILED AFTER THE FIRE. A rebuild application
// cannot be older than the fire, while "other new houses" issued in 2026 include applications filed in
// 2019-2023 (82 of 194 in 2026 Q1, a 15.8-month median). Unrestricted, rebuilds looked "under half" the
// City's time (4.0 vs 8.8 months); like-for-like it is 4.0 vs 6.0. Both groups are limited to applications
// filed on or after 2025-01-07, which also makes every 2025 quarter comparable. The source holds only
// ISSUED permits, and the clock includes applicant time.
//
// ⚠️ TRAP 4 — COMPLETION IS YOUNG AND IS A FLOOR. A finished house shows as a certificate of occupancy
// date. Completion is reported as a fixed-horizon share (of permits issued at least 12 months before the
// cutoff, the share with a certificate within 12 months) next to the same measure for earlier new houses.
//
// ⚠️ TRAP 5 — STORIES AND THE RULE PATH COME FROM FREE TEXT. Story counts ("2-STORY", "(2)-STORY",
// "TWO STORY") and the executive-order path ("EO1 ELIGIBLE", "EO8", "INELIGIBLE") are read from
// work_desc. When a text names more than one, "not eligible" wins over EO8, and EO8 over EO1. Permits
// that state neither are published as "not stated". Hand-audit after any change (--audit).
//
// ⚠️ TRAP 7 — DO NOT COMPARE A REBUILD'S STORIES WITH CAL FIRE'S STORY LABEL. CAL FIRE records each
// burned house as single- or multi-story, judged on site after the fire. A spot check against the City's
// earlier permits that describe the existing house (2026-11-30) agreed on 48 of 63 parcels, and the check is
// itself biased: "2-story addition to (e) single story SFD" means the house had two stories by the fire.
// Some disagreements are plain label errors ("(E) 2-STORY SFD" recorded as single-story). A house that reads
// as one story from a downhill street can also measure 25+ ft from its lowest grade, which is why EO1
// (110% of height) rebuilds on "single-story" lots are often two stories. A per-lot "one-story became
// two-story" figure (about 7 in 10) looked striking and was dropped. Stories are compared permit to permit.
//
// ⚠️ TRAP 8 — NOT EVERY REBUILD IS A "NEW SINGLE-FAMILY HOUSE" PERMIT. Found at the double check
// (2026-11-30): on 20 destroyed-house parcels with no such permit, the house is being rebuilt as a duplex
// ("2025 WILDFIRE REBUILD, TWO-FAMILY DWELLING"), as a house + ADU permit filed under the ADU category
// ("REBUILD, SINGLE-FAMILY DWELLING WITH AN ATTACHED ... ADU"), or as an addition/alteration that keeps part
// of the old structure ("EXISTING FOUNDATION TO REMAIN", "MAINTAIN PORTION OF EXISTING BUILDING"). ADU-only
// permits ("NEW DETACHED ADU") and work like decks are not house rebuilds. --audit prints every one.
//
// ⚠️ TRAP 9 — THE CITY AND CAL FIRE SOMETIMES GIVE THE SAME LOT DIFFERENT PARCEL NUMBERS. 1263 N Monument St
// is 4422017001 on its permit and 4422016008 in CAL FIRE's record. A permit whose APN is not a destroyed-house
// parcel is matched by street address (number + street name, direction and street type dropped) when that
// address points to exactly one destroyed-house parcel. --audit prints every address match.
//
// ⚠️ TRAP 6 — PERMIT FLOOR AREA IS NOT THE COUNTY'S LIVING AREA. square_footage is undefined in the
// portal's metadata, and like-for-like (EO1) rebuilds come out a median 16% above the County Assessor's
// living area for the house that burned, which points to the two figures counting different things
// (garages, for example). Floor area is only ever compared with other permits' floor area.

import { writeFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = process.cwd(); // run from the site root: output defaults to ./public/data/<slug>
const SLUG = "pacific-palisades-fire-rebuild-permit-report-2026";
const API = "https://data.lacity.org/resource/pi9x-tg5x.json";
const DATASET_URL = "https://data.lacity.org/City-Infrastructure-Service-Requests/Building-and-Safety-Building-Permits-Issued-from-2/pi9x-tg5x";
const DINS = "https://services1.arcgis.com/jUJYIo9tSA7EHvfZ/arcgis/rest/services/POSTFIRE_MASTER_DATA_SHARE/FeatureServer/0/query";
const DINS_URL = "https://data.ca.gov/dataset/cal-fire-damage-inspection-dins-data";
const CITY = "https://maps.lacity.org/lahub/rest/services/Boundaries/MapServer/7/query";
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0 Safari/537.36";

const arg = (f, d) => { const i = process.argv.indexOf(f); return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : d; };
const OUT = resolve(ROOT, arg("--out", `public/data/${SLUG}`));
const CUTOFF = arg("--cutoff", "2026-10-31");
const AUDIT = process.argv.includes("--audit");
const DUMP = process.argv.includes("--dump") ? process.argv[process.argv.indexOf("--dump") + 1] : null; // reconcile with other reports
const FIRE = "2025-01-07";
const HOUSE = new Set(["Single Family Residence Single Story", "Single Family Residence Multi Story"]);

// ---- text rules ---------------------------------------------------------------------------------
export const STORY = [[3, /\b(3|THREE)\)?[\s-]*STOR/i], [2, /\b(2|TWO)\)?[\s-]*STOR/i], [1, /\b(1|ONE|SINGLE)\)?[\s-]*STOR/i]];
export const stories = (w) => (STORY.find(([, re]) => re.test(w || "")) || [null])[0];
// Spellings found by recall search: "INELIGBLE", "IELIGIBLE", "Not an Eligible Project", "NON- ELIGIBLE";
// "E0-1" (zero), "E-01", "E01"; run-on "THROUGHOUTEO1" (so no word boundary before EO); "like for like"
// without the order's number (the City's own name for the EO1 path). "\bE-?08\b" keeps "DATE08/21" out.
const NOT_ELIGIBLE = /IN?ELIGI?BLE|NOT\s+(AN\s+)?ELIGIBLE|NON[\s-]*ELIGIBLE/i;
const EO8 = /EO[\s-]?8(?!\d)|E0-8(?!\d)|\bE-?08\b|EXECUTIVE\s+ORDER\s+(NO\.?\s*)?8(?!\d)/i;
const EO1 = /EO[\s-]?1(?!\d)|E0-1(?!\d)|\bE-?01\b|EXECUTIVE\s+ORDER\s+(NO\.?\s*)?1(?!\d)|LIKE[\s-]+FOR[\s-]+LIKE/i;
export const path = (w) => (NOT_ELIGIBLE.test(w || "") ? "not_eligible" : EO8.test(w || "") ? "eo8" : EO1.test(w || "") ? "eo1" : "not_stated");
const BASEMENT = /BASEMENT/i;
const ADU_TEXT = /\bADU\b|\bJADU\b|ACCESSORY\s+DWELLING/i;
const FIRE_WORDS = /WILD\s?FIRE|FIRE\s+REBU?I?LD|REBUILD/i;
const original = (nbr) => /^\d{5}-\d0000-\d+$/.test(nbr || "");
const HOUSE_WORDS = /SINGLE[\s-]*FAMILY\s+(DWELLING|RESIDENCE|HOME|HOUSE)|\bSFD\b|(?<!GUEST\s)(?<!POOL\s)(?<!COACH\s)\bHOUSE\b/i;
const REBUILD_HOUSE = /RE-?\s?BUILD[^.]{0,40}?(SINGLE[\s-]*FAMILY\s+DWELLING|\bSFD\b|\bHOUSE\b|PORTION\s+OF\s+(THE\s+)?BUILDING)/i;
export function rebuildKind(p) {
  if (!original(p.permit_nbr)) return null;
  const w = p.work_desc || "";
  if (p.permit_type === "Bldg-New" && p.use_desc === "Dwelling - Single Family") return "new_house";
  if (p.permit_type === "Bldg-New" && p.use_desc === "Duplex") return "duplex";
  if (p.permit_type === "Bldg-New" && p.use_desc === "Accessory Dwelling Unit" && HOUSE_WORDS.test(w)) return "house_with_adu";
  if ((p.permit_type === "Bldg-Addition" || p.permit_type === "Bldg-Alter/Repair") && p.use_desc === "Dwelling - Single Family" && REBUILD_HOUSE.test(w)) return "partial_rebuild";
  return null;
}
const DIRS = new Set(["N", "S", "E", "W", "NORTH", "SOUTH", "EAST", "WEST"]);
const TYPES = new Set(["ST", "STREET", "AVE", "AVENUE", "DR", "DRIVE", "BLVD", "BOULEVARD", "PL", "PLACE", "LN", "LANE", "RD", "ROAD", "WAY", "CT", "COURT", "TER", "TERRACE", "CIR", "CIRCLE", "TRL", "TRAIL", "PKWY", "PARKWAY", "HWY", "HIGHWAY", "PATH", "WALK", "CYN", "CANYON"]);
const street = (s) => { const w = (s || "").toUpperCase().replace(/[^A-Z0-9 ]/g, " ").split(/\s+/).filter(Boolean); while (w.length > 1 && DIRS.has(w[0])) w.shift(); while (w.length > 1 && TYPES.has(w[w.length - 1])) w.pop(); return w.join(" "); };
const permitAddrKeys = (a) => { const m = /^\s*(\d+)(?:-(\d+))?(?:\s+1\/2)?\s+(.*)$/.exec(a || ""); return m ? [m[1], m[2]].filter(Boolean).map((n) => `${+n}|${street(m[3])}`) : []; };

// ---- helpers ------------------------------------------------------------------------------------
async function getJSON(url, body) {
  for (let k = 0; ; k++) {
    try {
      const r = await fetch(url, body ? { method: "POST", body, headers: { "User-Agent": UA, "Content-Type": "application/x-www-form-urlencoded" } } : { headers: { "User-Agent": UA } });
      if (!r.ok) throw new Error(`${r.status}: ${(await r.text()).slice(0, 200)}`);
      const j = await r.json();
      if (j && j.error) throw new Error(JSON.stringify(j.error).slice(0, 200));
      return j;
    } catch (e) { if (k >= 3) throw e; await new Promise((s) => setTimeout(s, 4000)); }
  }
}
async function soqlAll(where) {
  const out = [];
  for (let off = 0; ; off += 50000) {
    const page = await getJSON(`${API}?$query=${encodeURIComponent(`SELECT * WHERE ${where} ORDER BY permit_nbr LIMIT 50000 OFFSET ${off}`)}`);
    if (!Array.isArray(page)) throw new Error(`Socrata: ${JSON.stringify(page).slice(0, 200)}`);
    out.push(...page);
    if (page.length < 50000) break;
  }
  return out;
}
async function dinsAll() {
  const out = [];
  for (let off = 0; ; ) {
    const p = new URLSearchParams({ where: "INCIDENTNAME='Palisades'", outFields: "OBJECTID,DAMAGE,STRUCTURETYPE,APN,STREETNUMBER,STREETNAME,STREETTYPE,CITY,ZIPCODE,YEARBUILT,INCIDENTSTARTDATE,LATITUDE,LONGITUDE",
      returnGeometry: "false", orderByFields: "OBJECTID", resultOffset: String(off), resultRecordCount: "2000", f: "json" });
    const j = await getJSON(`${DINS}?${p}`);
    const f = j.features.map((x) => x.attributes);
    out.push(...f); off += f.length;
    if (!f.length || (!j.exceededTransferLimit && f.length < 2000)) break;
  }
  return out;
}
const day = (s) => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10)) / 86400000;
const months = (a, b) => Math.round(((day(b) - day(a)) / 30.4375) * 10) / 10;
const pct = (a, b) => (b ? Math.round((1000 * a) / b) / 10 : null);
const median = (xs) => { const s = [...xs].sort((a, b) => a - b), n = s.length; return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : null; };
const r1 = (x) => (x == null ? null : Math.round(x * 10) / 10);
const quarter = (s) => `${s.slice(0, 4)}-Q${Math.floor((+s.slice(5, 7) - 1) / 3) + 1}`;
function pointInRings(x, y, rings) { // even-odd across all rings, so holes work
  let c = false;
  for (const ring of rings) for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
}
function sample(xs, n, seed = 7) { // deterministic sample for audits
  const a = [...xs]; let s = seed;
  for (let i = a.length - 1; i > 0; i--) { s = (s * 1103515245 + 12345) % 2147483648; const j = s % (i + 1); [a[i], a[j]] = [a[j], a[i]]; }
  return a.slice(0, n);
}

// ---- main ---------------------------------------------------------------------------------------
const main = async () => {
  const CUT = CUTOFF; // inclusive, ISO date
  const lt = (iso) => iso.slice(0, 10) <= CUT;

  // 1. CAL FIRE: structures inside the City, destroyed houses by parcel
  const rings = (await getJSON(`${CITY}?${new URLSearchParams({ where: "1=1", outFields: "OBJECTID", outSR: "4326", f: "json" })}`)).features[0].geometry.rings;
  const dins = (await dinsAll()).filter((r) => r.INCIDENTSTARTDATE && new Date(r.INCIDENTSTARTDATE).getUTCFullYear() === 2025);
  for (const r of dins) r.in_city = r.LATITUDE != null && pointInRings(r.LONGITUDE, r.LATITUDE, rings);
  const inCity = dins.filter((r) => r.in_city);
  const destroyedHouses = inCity.filter((r) => r.DAMAGE === "Destroyed (>50%)" && HOUSE.has(r.STRUCTURETYPE) && /^\d{10}$/.test(String(r.APN || "")));
  const parcel = new Map(); // apn -> { types:Set, year_built:[] }
  for (const r of destroyedHouses) {
    const a = String(r.APN), p = parcel.get(a) || { types: new Set(), yb: [], n: 0 };
    p.n++; p.types.add(r.STRUCTURETYPE.endsWith("Single Story") ? "one" : "multi"); if (+r.YEARBUILT > 1800) p.yb.push(+r.YEARBUILT); parcel.set(a, p);
  }
  const apns = [...parcel.keys()].sort();

  // 2. City permits: everything issued since the fire on those parcels, everything since the fire in the
  //    Palisades area (for the address match), and all new single-family houses citywide since 2020
  const fetched = new Map();
  for (let i = 0; i < apns.length; i += 250)
    for (const p of await soqlAll(`apn in (${apns.slice(i, i + 250).map((a) => `'${a}'`).join(",")}) AND issue_date >= '${FIRE}'`)) fetched.set(p.permit_nbr, p);
  for (const p of await soqlAll(`issue_date >= '${FIRE}' AND (zip_code in ('90272','90049','90402') OR cpa='Brentwood - Pacific Palisades')`)) fetched.set(p.permit_nbr, p);
  const newHouses = await soqlAll(`permit_type='Bldg-New' AND use_desc='Dwelling - Single Family' AND issue_date >= '2020-01-01'`);
  const labelled = await soqlAll(`permit_type='Bldg-New' AND use_desc='Dwelling - Single Family' AND issue_date >= '${FIRE}' AND (upper(work_desc) like '%WILDFIRE%' OR upper(work_desc) like '%WILD FIRE%' OR upper(work_desc) like '%FIRE REBU%')`);
  const extract = new Date(newHouses.reduce((m, x) => Math.max(m, day(x.issue_date)), 0) * 86400000).toISOString().slice(0, 10);

  // Effective parcel: the permit's own APN if it is a destroyed-house parcel, else a unique address match
  const addrIndex = new Map();
  for (const r of destroyedHouses) { const k = `${+r.STREETNUMBER}|${street(r.STREETNAME)}`; if (!addrIndex.has(k)) addrIndex.set(k, new Set()); addrIndex.get(k).add(String(r.APN)); }
  const addressMatched = [];
  const effApn = (p) => {
    if (parcel.has(p.apn)) return p.apn;
    const hits = new Set(permitAddrKeys(p.primary_address).flatMap((k) => [...(addrIndex.get(k) || [])]));
    if (hits.size !== 1) return null;
    return [...hits][0];
  };
  const since = [...fetched.values()].filter((p) => original(p.permit_nbr) && p.issue_date >= FIRE && lt(p.issue_date));
  for (const p of since) { p.eff = effApn(p); if (p.eff && p.eff !== p.apn) addressMatched.push(p); }
  const onLots = since.filter((p) => p.eff);
  const rebAll = onLots.filter((p) => rebuildKind(p));                       // every rebuild permit
  if (DUMP) writeFileSync(DUMP, JSON.stringify(rebAll.map((p) => ({ permit: p.permit_nbr, parcel: p.eff, kind: rebuildKind(p), cofo_date: p.cofo_date || null }))));
  const reb = rebAll.filter((p) => rebuildKind(p) === "new_house");          // new single-family-house rebuild permits
  const rebIds = new Set(reb.map((p) => p.permit_nbr));
  const rebParcels = new Set(rebAll.map((p) => p.eff));
  const coreParcels = new Set(reb.map((p) => p.eff));
  const house = newHouses.filter((p) => original(p.permit_nbr) && lt(p.issue_date));
  const others = house.filter((p) => !rebIds.has(p.permit_nbr));
  const kindCount = (k) => rebAll.filter((p) => rebuildKind(p) === k).length;
  const altParcels = new Set(rebAll.filter((p) => !coreParcels.has(p.eff)).map((p) => p.eff));

  // 3. Monthly progress (parcels reaching their first rebuild permit, and first certificate)
  const firstCofo = new Map(), firstPermit = new Map();
  for (const p of rebAll) {
    const d = p.issue_date.slice(0, 10); if (!firstPermit.has(p.eff) || d < firstPermit.get(p.eff)) firstPermit.set(p.eff, d);
    if (p.cofo_date && lt(p.cofo_date)) { const c = p.cofo_date.slice(0, 10); if (!firstCofo.has(p.eff) || c < firstCofo.get(p.eff)) firstCofo.set(p.eff, c); }
  }
  const monthsList = []; for (let y = 2025, m = 1; `${y}-${String(m).padStart(2, "0")}` <= CUT.slice(0, 7); m === 12 ? (y++, (m = 1)) : m++) monthsList.push(`${y}-${String(m).padStart(2, "0")}`);
  const byMonth = monthsList.map((mo) => {
    const parcelsCum = [...firstPermit.values()].filter((d) => d.slice(0, 7) <= mo).length, cofoCum = [...firstCofo.values()].filter((d) => d.slice(0, 7) <= mo).length;
    return { month: mo, parcels_first_rebuild_permit: [...firstPermit.values()].filter((d) => d.slice(0, 7) === mo).length, rebuild_permits_issued: rebAll.filter((p) => p.issue_date.slice(0, 7) === mo).length,
      parcels_with_rebuild_permit_cumulative: parcelsCum, share_of_destroyed_parcels_pct: pct(parcelsCum, apns.length), certificates_of_occupancy: [...firstCofo.values()].filter((d) => d.slice(0, 7) === mo).length,
      parcels_with_certificate_cumulative: cofoCum, certificate_share_of_destroyed_parcels_pct: pct(cofoCum, apns.length) };
  });

  // 4. Approval time: applications filed after the fire, on both sides (TRAP 3)
  const apprReb = reb.filter((p) => p.submitted_date && p.submitted_date >= FIRE);
  const apprOth = others.filter((p) => p.submitted_date && p.submitted_date >= FIRE && p.zip_code !== "90272");
  const quarters = [...new Set(apprReb.map((p) => quarter(p.issue_date)))].sort();
  const approvalByQuarter = quarters.map((q) => { const a = apprReb.filter((p) => quarter(p.issue_date) === q), b = apprOth.filter((p) => quarter(p.issue_date) === q);
    return { issue_quarter: q, rebuild_permits: a.length, rebuild_median_months: r1(median(a.map((p) => months(p.submitted_date, p.issue_date)))),
      other_new_houses_filed_since_fire: b.length, other_median_months: r1(median(b.map((p) => months(p.submitted_date, p.issue_date)))), partial_quarter: q === quarter(CUT) && !/-(03-31|06-30|09-30|12-31)$/.test(CUT) }; });
  const yr = CUT.slice(0, 4);
  const appr2026 = { year: yr, applications_filed_from: FIRE, rebuild_n: apprReb.filter((p) => p.issue_date.startsWith(yr)).length, rebuild_median_months: r1(median(apprReb.filter((p) => p.issue_date.startsWith(yr)).map((p) => months(p.submitted_date, p.issue_date)))),
    other_n: apprOth.filter((p) => p.issue_date.startsWith(yr)).length, other_median_months: r1(median(apprOth.filter((p) => p.issue_date.startsWith(yr)).map((p) => months(p.submitted_date, p.issue_date)))) };

  // 5. Rule path (new-house rebuild permits)
  const pathKeys = ["eo1", "eo8", "not_eligible", "not_stated"];
  const pathByQuarter = [...new Set(reb.map((p) => quarter(p.issue_date)))].sort().map((q) => { const xs = reb.filter((p) => quarter(p.issue_date) === q), c = Object.fromEntries(pathKeys.map((k) => [k, xs.filter((p) => path(p.work_desc) === k).length]));
    return { issue_quarter: q, rebuild_permits: xs.length, ...c, stated_share_pct: pct(xs.length - c.not_stated, xs.length), eo1_share_of_stated_pct: pct(c.eo1, xs.length - c.not_stated) }; });
  const yrReb = reb.filter((p) => p.issue_date.startsWith(yr));
  const pathYear = Object.fromEntries(pathKeys.map((k) => [k, yrReb.filter((p) => path(p.work_desc) === k).length]));
  const statedYear = yrReb.length - pathYear.not_stated;

  // 7. What is being built (permit vs permit)
  const desc = (xs, label) => { const sf = xs.map((p) => +p.square_footage).filter((v) => v > 0), st = xs.map((p) => stories(p.work_desc)).filter(Boolean);
    return { group: label, permits: xs.length, median_floor_area_sqft: median(sf), basement_pct: pct(xs.filter((p) => BASEMENT.test(p.work_desc || "")).length, xs.length),
      hillside_area_pct: pct(xs.filter((p) => p.hl === "YES").length, xs.length), two_or_more_stories_pct_of_stated: pct(st.filter((s) => s >= 2).length, st.length),
      type_v_b_wood_frame_pct: pct(xs.filter((p) => /V-B/.test(p.construction || "")).length, xs.length), type_v_any_wood_frame_pct: pct(xs.filter((p) => /Type V-/.test(p.construction || "")).length, xs.length) }; };
  const built = [desc(reb, "Palisades fire rebuilds, new-house permits (since 2025-01-07)"), desc(house.filter((p) => p.zip_code === "90272" && p.issue_date < "2025-01-01"), "Pacific Palisades new houses, 2020-2024 (before the fire)"),
    desc(others.filter((p) => p.issue_date >= "2025-01-01" && p.zip_code !== "90272"), "All other new houses in the City, 2025-2026")];
  const lots = (pred) => new Set(onLots.filter((p) => rebParcels.has(p.eff) && pred(p)).map((p) => p.eff)).size;
  const aduParcels = new Set([...rebAll.filter((p) => ADU_TEXT.test(p.work_desc || "")).map((p) => p.eff), ...onLots.filter((p) => rebParcels.has(p.eff) && p.use_desc === "Accessory Dwelling Unit").map((p) => p.eff)]);
  const onRebuildLots = { rebuild_parcels: rebParcels.size, with_adu_or_junior_adu: aduParcels.size, with_adu_or_junior_adu_pct: pct(aduParcels.size, rebParcels.size),
    with_pool_permit: lots((p) => p.permit_type === "Swimming-Pool/Spa"), with_grading_permit: lots((p) => p.permit_type === "Grading"),
    with_retaining_wall_permit: lots((p) => p.use_desc === "Retaining Wall"), with_shoring_permit: lots((p) => /Shoring/.test(p.use_desc || "")) };
  onRebuildLots.with_pool_pct = pct(onRebuildLots.with_pool_permit, rebParcels.size); onRebuildLots.with_grading_pct = pct(onRebuildLots.with_grading_permit, rebParcels.size);
  onRebuildLots.with_retaining_wall_pct = pct(onRebuildLots.with_retaining_wall_permit, rebParcels.size);
  const anyPermitParcels = new Set(onLots.map((p) => p.eff)).size;

  // 8. Completion: certificates on every rebuild permit; the 12-month horizon on new-house permits
  const horizon = (xs) => { const el = xs.filter((p) => day(CUT) - day(p.issue_date) >= 365), done = el.filter((p) => p.cofo_date && day(p.cofo_date) - day(p.issue_date) <= 365 && lt(p.cofo_date));
    return { permits_with_12_months_elapsed: el.length, finished_within_12_months: done.length, pct: pct(done.length, el.length) }; };
  const finished = rebAll.filter((p) => p.cofo_date && lt(p.cofo_date));
  const completion = { certificates: firstCofo.size, certificate_share_of_destroyed_parcels_pct: pct(firstCofo.size, apns.length),
    first_certificate: finished.map((p) => p.cofo_date.slice(0, 10)).sort()[0] ?? null,
    median_months_issue_to_certificate_finished_only: r1(median(finished.map((p) => months(p.issue_date, p.cofo_date)))),
    rebuild_new_house_12_month: horizon(reb),
    palisades_new_houses_2020_2023_12_month: horizon(house.filter((p) => p.zip_code === "90272" && p.issue_date < "2024-01-01")),
    other_new_houses_citywide_2020_2023_12_month: horizon(house.filter((p) => p.zip_code !== "90272" && p.issue_date < "2024-01-01")),
    certificate_in_progress_status: rebAll.filter((p) => /CofO in Progress/i.test(p.status_desc || "")).length };

  // 9. Share of the City's new houses, matched Jan 1 - cutoff window each year
  const mmdd = CUT.slice(5);
  const citywide = [2020, 2021, 2022, 2023, 2024, 2025, 2026].filter((y) => `${y}` <= yr).map((y) => { const xs = house.filter((p) => p.issue_date.startsWith(`${y}`) && p.issue_date.slice(5, 10) <= mmdd), rb = xs.filter((p) => rebIds.has(p.permit_nbr)).length;
    return { year: y, window: `Jan 1 - ${mmdd}`, new_house_permits_citywide: xs.length, palisades_fire_rebuilds: rb, all_other_new_houses: xs.length - rb, rebuild_share_pct: pct(rb, xs.length),
      new_houses_outside_zip_90272: xs.filter((p) => p.zip_code !== "90272").length }; });

  const labIn = labelled.filter((p) => original(p.permit_nbr) && lt(p.issue_date));
  const counts = { destroyed_house_structures: destroyedHouses.length, destroyed_house_parcels: apns.length,
    parcels_with_more_than_one_destroyed_residence: [...parcel.values()].filter((v) => v.n > 1).length,
    median_year_built_burned: median(apns.map((a) => median(parcel.get(a).yb)).filter(Boolean)),
    palisades_fire_structures_all_agencies: dins.length, structures_inside_city: inCity.length,
    rebuild_permits: rebAll.length, rebuild_parcels: rebParcels.size, rebuild_parcel_share_pct: pct(rebParcels.size, apns.length),
    rebuild_permits_by_kind: { new_house: kindCount("new_house"), duplex: kindCount("duplex"), house_with_adu: kindCount("house_with_adu"), partial_rebuild: kindCount("partial_rebuild") },
    parcels_with_new_house_permit: coreParcels.size, parcels_rebuilt_under_other_permit_types_only: altParcels.size,
    permits_matched_by_address: addressMatched.length, rebuild_permits_matched_by_address: addressMatched.filter((p) => rebuildKind(p)).length,
    parcels_with_any_permit_since_fire: anyPermitParcels, parcels_with_any_permit_share_pct: pct(anyPermitParcels, apns.length),
    new_house_rebuild_permits_without_fire_or_rebuild_wording: reb.filter((p) => !FIRE_WORDS.test(p.work_desc || "") && !EO1.test(p.work_desc || "") && !EO8.test(p.work_desc || "")).length,
    label_crosscheck: { new_house_permits_with_wildfire_wording: labIn.length,
      of_which_on_destroyed_house_parcels: labIn.filter((p) => rebIds.has(p.permit_nbr)).length } };
  const monthly12 = byMonth.filter((m) => m.month > `${+yr - 1}-${CUT.slice(5, 7)}`).map((m) => m.parcels_first_rebuild_permit);
  const pace = { measure: "parcels reaching their first rebuild permit", last_12_months: monthly12.length, average_per_month: r1(monthly12.reduce((a, b) => a + b, 0) / (monthly12.length || 1)), min: Math.min(...monthly12), max: Math.max(...monthly12) };

  mkdirSync(OUT, { recursive: true });
  const csv = (rows_) => { const cols = Object.keys(rows_[0]); return [cols.join(","), ...rows_.map((r) => cols.map((c) => { const v = r[c] ?? ""; return typeof v === "string" && /[",]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v; }).join(","))].join("\n") + "\n"; };
  writeFileSync(`${OUT}/rebuild-progress-by-month.csv`, csv(byMonth));
  writeFileSync(`${OUT}/rebuild-approval-time-by-quarter.csv`, csv(approvalByQuarter));
  writeFileSync(`${OUT}/rebuild-path-by-quarter.csv`, csv(pathByQuarter));
  writeFileSync(`${OUT}/new-house-permits-citywide-share.csv`, csv(citywide));
  writeFileSync(`${OUT}/palisades-rebuild.json`, JSON.stringify({
    report: "2026 Pacific Palisades Fire Rebuild Permit Report",
    sources: { permits: { portal: "data.lacity.org", dataset: "pi9x-tg5x", dataset_url: DATASET_URL, extract_date: extract },
      damage: { publisher: "CAL FIRE", dataset: "CAL FIRE Damage Inspection (DINS) Data", dataset_url: DINS_URL, layer: DINS.replace(/\/query$/, ""), incident: "Palisades, started 2025-01-07" },
      city_boundary: CITY.replace(/\/query$/, "") },
    cutoff: CUT, fire_date: FIRE,
    definitions: {
      destroyed_house_parcel: "A parcel (APN) where CAL FIRE recorded a single-family residence, one-story or multi-story, as Destroyed (>50%) in the 2025 Palisades Fire, at a point inside the City of Los Angeles.",
      rebuild_permit: "An original permit (revisions removed) issued on or after 2025-01-07 that builds the main house on a destroyed-house parcel: a new single-family house, a new duplex, a new house filed with an ADU under the ADU category, or an addition or alteration that rebuilds the house on part of the old structure. Matched by parcel number, or by street address when the permit and CAL FIRE give the lot different parcel numbers.",
      new_house_rebuild_permit: "A rebuild permit filed as a new single-family house (Bldg-New, Dwelling - Single Family). Approval times, the executive-order path, what is being built and the citywide share use these only.",
      certificate: "A certificate of occupancy date on a rebuild permit: the City's sign-off that the house can be lived in.",
      eo1: "Permit text names Mayor's Emergency Executive Order 1, the like-for-like path: within 110% of the pre-fire footprint and height, in substantially the same location.",
      eo8: "Permit text names Emergency Executive Order 8: a zoning-compliant single-family rebuild beyond like-for-like, exempt from local coastal and CEQA review.",
      not_eligible: "Permit text marks the project ineligible or not eligible. The City says projects eligible for neither EO1 nor EO8 need the usual coastal review and planning clearances.",
      not_stated: "Permit text names no path. Most are from 2025, before the City's permit wording added one." },
    caveats: [
      "Permits, not finished houses: a certificate of occupancy is the only completion signal, and it is young (the first rebuild certificate was 2025-11-21).",
      "The permit record holds only issued permits. Applications still in plan check, and owners who have not applied, are not visible.",
      "Only the City of Los Angeles part of the burn area is covered. Malibu, Topanga and other areas are permitted by other agencies.",
      "Mobile homes and apartment buildings are not covered: mobile home parks are permitted by the State, and apartments are a separate category.",
      "Approval months run from application to issue and include time the applicant spent revising plans. They are not City processing time. Both rebuilds and other new houses are limited to applications filed on or after 2025-01-07, so neither side includes older applications.",
      "Stories and the executive-order path are read from the permit's description and were hand-audited on random samples.",
      "Stories are compared only between permits. CAL FIRE's single-story or multi-story label for the burned house did not hold up well enough against the City's earlier permits for a lot-by-lot comparison, so none is published.",
      "Permit floor area is compared only with other permits. It is not the County's living area for the house that burned.",
      "A parcel can carry more than one destroyed residence (a main house and a second house), so residences exceed parcels.",
    ],
    counts, pace_last_12_months: pace, completion, approval_months_by_quarter: approvalByQuarter, approval_months_year: appr2026,
    path_by_quarter: pathByQuarter, path_year: { year: yr, permits: yrReb.length, ...pathYear, stated: statedYear, eo1_pct_of_stated: pct(pathYear.eo1, statedYear), eo8_pct_of_stated: pct(pathYear.eo8, statedYear), not_eligible_pct_of_stated: pct(pathYear.not_eligible, statedYear) },
    what_is_being_built: built, on_rebuild_lots: onRebuildLots, citywide_new_house_share: citywide, progress_by_month: byMonth,
  }, null, 2) + "\n");

  console.log(`permits extract ${extract} | cutoff ${CUT} | wrote 5 files to ${OUT}`);
  console.log("counts:", JSON.stringify(counts));
  console.log("pace:", JSON.stringify(pace));
  console.log("completion:", JSON.stringify(completion));
  console.table(approvalByQuarter); console.log("approval year:", JSON.stringify(appr2026));
  console.table(pathByQuarter); console.table(built); console.log("lots:", JSON.stringify(onRebuildLots)); console.table(citywide);

  if (AUDIT) {
    const show = (title, xs, f) => { console.log(`\n=== AUDIT ${title} (${xs.length})`); for (const p of xs) console.log(`${f(p)} | ${p.permit_nbr} | ${(p.work_desc || "").replace(/\s+/g, " ").slice(0, 230)}`); };
    show("stories", sample(reb, 40, 11), (p) => `stories=${stories(p.work_desc)} h=${p.height}`);
    show("path", sample(reb, 40, 23), (p) => `path=${path(p.work_desc)}`);
    show("path, more than one tag", reb.filter((p) => [NOT_ELIGIBLE, EO8, EO1].filter((re) => re.test(p.work_desc || "")).length > 1), (p) => `path=${path(p.work_desc)}`);
    show("basement yes", sample(reb.filter((p) => BASEMENT.test(p.work_desc || "")), 40, 5), () => "basement");
    show("adu in text", sample(reb.filter((p) => ADU_TEXT.test(p.work_desc || "")), 40, 9), () => "adu");
    show("rebuilds under other permit types", rebAll.filter((p) => rebuildKind(p) !== "new_house"), (p) => `${rebuildKind(p)} ${p.permit_type}/${p.use_desc} core_parcel=${coreParcels.has(p.eff)}`);
    show("ADU / addition / alteration permits on destroyed-house parcels NOT counted as rebuilds", onLots.filter((p) => !rebuildKind(p) && ["Bldg-New", "Bldg-Addition", "Bldg-Alter/Repair"].includes(p.permit_type) && ["Accessory Dwelling Unit", "Dwelling - Single Family", "Duplex"].includes(p.use_desc) && /RE-?\s?BUILD|SINGLE[\s-]*FAMILY|\bSFD\b|HOUSE/i.test(p.work_desc || "") && !rebParcels.has(p.eff)), (p) => `${p.permit_type}/${p.use_desc}`);
    show("address matches", addressMatched, (p) => `permit apn ${p.apn} -> calfire apn ${p.eff} @ ${p.primary_address} kind=${rebuildKind(p)}`);
    show("no fire wording", reb.filter((p) => !FIRE_WORDS.test(p.work_desc || "") && !EO1.test(p.work_desc || "") && !EO8.test(p.work_desc || "")), (p) => `submitted=${(p.submitted_date || "").slice(0, 10)}`);
  }
};
main().catch((e) => { console.error(e.message); process.exit(1); });
