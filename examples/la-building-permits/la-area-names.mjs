// Community plan area names for the LA permit reports: one name per area.
//
// The City's cpa field carries names cut at 45 characters ("...Woodland Hill"), upper-case copies, reordered
// and retired names, and "A, B" pairs. Grouping on it unmerged undercounts Canoga Park, Sherman Oaks and
// Sunland-Tujunga. Audited 2026-12-28 on every label in pi9x-tg5x, 67is-svtd and ysqd-apz7.
//
//   const norm = areaNormalizer(rows.map((r) => r.cpa));   // or a Map(label -> permit count)
//   norm(row.cpa)                                          // the area's name, or null when blank

const key = (s) => (s || "").toLowerCase().replace(/[^a-z]/g, "");
// Reordered, retired or misspelled names that letter-matching cannot catch. "Central City" is the
// plan area now called Downtown and must never fold into "Central City North" (a different area).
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
// labels: every cpa label (repeats are the weights), or a Map(label -> permit count). Labels are compared on letters only (case, spaces and
// hyphens ignored), the first area of an "A, B" pair is kept, and a label of 8+ letters that a
// longer name starts with folds into it (the field is cut at 45 characters). Each area is shown
// under its most common spelling. Short labels never prefix-match ("WEST LA" is not "Westlake").
export function areaNormalizer(labels) {
  const weights = labels instanceof Map ? labels : labels.reduce((m, l) => m.set(l, (m.get(l) || 0) + 1), new Map());
  const firstKey = (l) => { const k = key(l.split(", ")[0]); return RENAMED.get(k) ?? k; };
  const keys = [...new Set([...weights.keys()].filter(Boolean).map(firstKey))].sort((a, b) => b.length - a.length);
  const target = new Map(keys.map((k) => [k, keys.find((c) => c === k || (k.length >= 8 && c.startsWith(k)))]));
  // display name: the most common spelling in the area, counting a renamed label under its new
  // name and never showing a spelling cut at the 45-character field width
  const votes = new Map(); // area key -> Map(name -> weight)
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
