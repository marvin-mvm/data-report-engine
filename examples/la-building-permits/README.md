# Example adapters: City of Los Angeles building permits

Twelve complete dataset scripts, each behind a published report. They show the method at full depth:
each one documents its traps in its header comment, and every rule in it was hand-audited on
random samples and reproduced by an independent re-implementation before publishing.

**Source:** LA open data, dataset `pi9x-tg5x` ("Building and Safety - Building Permits Issued from
2020 to Present"). Public, no key, updated daily. The portal is `data.lacity.org`; the `.gov` host
no longer resolves. `valuation` is text (cast it), and it is a fee figure, not a cost.
The solar script also reads the electrical permits dataset `ysqd-apz7` ("Building and Safety -
Electrical Permits Issued from 2020 to Present"), and the new-building permits from `pi9x-tg5x` plus
the earlier `dyxf-7hc4` so it can look back four years.

**Run from the site root.** Output defaults to `./public/data/<slug>/`. Use `--out <dir>` for a dry
run, because regenerating in place without regenerating the article desyncs the page from its data.

| Script | Measures | Traps it handles |
|---|---|---|
| `la-permit-data.mjs` | New single-family houses, ADUs and alterations by year and area | Matched window; "Bldg-New / 1 or 2 Family Dwelling" includes ADUs, garages and sheds (use `use_desc`). ⚠️ Known gap: it does not yet merge the truncated area names (see the pool script's merge) |
| `la-build-timeline-data.mjs` | Permit issue → certificate of occupancy | Survivorship: completion as a fixed-horizon share of a whole cohort; completion is a floor; tract batches pull the median down |
| `la-approval-timeline-data.mjs` | Application → permit issue | Only issued permits exist in the source; cohort by issue year, never application year; batch releases distort area medians; field coverage decides which categories are measurable |
| `la-teardown-data.mjs` | Demolished houses and what replaced them | The unit is the parcel, not the permit; demolition is often not the first step; a label changed mid-2025; lot merges change the parcel number |
| `la-pool-permit-data.mjs` | New pools at houses | A quarter are revisions (permit-number rule); the type doesn't say what was built (classify from `work_desc`); truncated area names; data starts in 2020 so the "with a new house" share needs a two-year lead |
| `la-home-addition-data.mjs` | Living-space additions, upper floors, near-rebuilds | Revisions; outdoor "additions"; `square_footage` is not the area added; "2-story" usually describes the existing house; near-rebuilds keep a stated length of wall |
| `la-adu-permit-data.mjs` | Every way an ADU is permitted (new building, garage or other conversion, addition, built with a new house) | A unit-count field holds square footage typed in as units (cap it, require a plural description); ADU type read from free text, where a simple rule beat a clause parser; state progress-report totals re-report earlier permits, so only issue-year figures are quoted |
| `la-sb9-data.mjs` | Permits under a state lot-split / two-unit law | No field for the law: found from about ten spellings in the description, including run-on text (end the bill number with `(?!\d)`, never `\b`) and typos, so counts are a floor; zone codes carry prefixes like `(T)(Q)RE20-1`; an existing unit re-designated counts zero; lot splits are planning maps, not building permits |
| `la-remodel-permit-data.mjs` | Remodel permits on houses, sorted into six overlapping kinds of work | A disaster-program label marks eligibility, not damage; express-permit boilerplate states rules, not the house's location; combined permits list several jobs; substrings hide in other words (`RE ROOF` in `ENTIRE ROOF`) yet run-on text must still match; same-parcel repeats merged within 180 days; area-name ties broken by frequency |
| `la-palisades-rebuild-data.mjs` | Wildfire rebuild progress: lots where a house burned (state damage-inspection points) matched to new permits | Joins three sources (state damage points with parcel numbers, the city boundary, permits). The unit is the parcel, not the city's rebuild label; some rebuilds are filed as duplexes, house + ADU permits or additions; the two agencies sometimes give one lot different parcel numbers (address fallback); count by issue date when old applications were relabelled; compare approval times only between applications filed after the disaster; never compare a rebuild's stories with the damage team's story label |
| `la-solar-battery-data.mjs` | Rooftop solar installs and home batteries, split by existing home, new house and ADU | First example on electrical permits. The solar yes/no flag is not a new system: it sits on panel-upgrade companions and is missing from some standard-plan installs, so installs are flag OR install wording, minus companions, remove-and-reinstall jobs (re-roofs) and revisions; one system is often several permits (expired express permits re-pulled), merged on parcel + address within 180 days, never parcel alone; masked parcel numbers matched by address; express solar templates never mention a battery, so battery permits on the same parcel are linked within 180 days, and "no battery" or "existing" wording is not a battery; new construction is a parcel match plus a street-address match for lot splits, where the address key keeps the direction (W vs E) and the parcel's map book must agree; renamed and retired area names merged; the headline "lowest year" is asserted under 2-, 4- and 6-year lookbacks and a 365-day merge |
| `la-grading-permit-data.mjs` | Grading permits at houses by kind of work (new pool, pool filled in, pool remodel, retaining wall, basement, slope repair, septic backfill), plus structural retaining-wall permits and median days by plan-check route | The two kinds of pool work fall under different permit rules (a new pool needs grading mainly on hillside lots, a filled-in pool needs it anywhere), so they are compared only within hillside or flat lots; "backfill" also describes the soil around a NEW pool; run-on text (`POOLCUT`, `POOL2 OF 2`) rules out a word boundary; retaining walls carry two permits (structural + grading) and dozens of misspellings, so the structural pull takes every wall mention and filters it; a new-house match within a year either side is a floor for the latest year, so a backward-only share is published beside it; volumes are stated too rarely to publish |

`--audit` (pool, addition, ADU, SB 9, remodel, rebuild, solar and grading scripts) prints random classification samples. Read them after any
change to a rule.

To adapt one to another city: swap the API URL, then redo the field checks from scratch. Field
names, coverage and labels differ by portal, and every trap above was found by looking, not assumed.
