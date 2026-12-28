# Playbook: public-data research reports

The method behind the engine. The aim is to become a source that people **and AI agents** cite:
easy-to-read text, with the data published beside it. Each rule below exists because breaking it
produced a wrong number at least once.

## 1. What a report is

**Format:** Dataset → Findings → Possible readings → Opportunity spotlight → Method → Download the
data → FAQ → Recommended (links to related live articles).

- **Never claim causation.** Report the measurement, then list the competing explanations and leave
  them open. If the data genuinely can't tell them apart, say so, but check first that it can't.
- **State the caveats up front:** what each field actually means, and what the source excludes.
- **Pick topics from data you can get free and verify.** Prefer official open-data portals. Paid
  aggregators cost money per pull and you can't audit their cleaning.
- **Dedupe every topic against live titles before drafting** (`engine/export-published.mjs`
  writes `index.json`).

## 2. Data rules

- **Match the comparison window.** A partial current year is compared like-for-like (every year cut
  to Jan 1 – the extract date), never against full prior years.
- **Verify what a filter really contains.** A category called "new 1–2 family dwelling" turned out
  to include ADUs, garages, patio covers and sheds, overstating "new houses" about 3x. Sample the
  rows behind every filter.
- **Check what a numeric field measures before publishing it.** A `square_footage` field matched the
  stated addition size only 38% of the time: it recorded the area of all the work. A declared
  valuation is a fee figure, not a cost.
- **Search the free-text fields before declaring something unmeasurable.** "The record doesn't say
  which permits are fire rebuilds" was wrong for two reports: the description field opened with
  "WILDFIRE REBUILD" on 1,200 of them.
- **Check field coverage.** If only a third of a category carries a date, measuring the rest
  selects for a biased minority. Leave the category out and say why.
- **Remove revisions and duplicates.** Supplemental permits revise earlier ones and can be a quarter
  of a category. Find the rule (often in the permit number), then catch misspelled wording too.
- **Classify from free text, then hand-audit.** Read 25–40 random rows per rule and fix what's wrong.
  Phrases describing the existing building ("(E) 2-story house") are not new work.
- **Clean label fields.** Truncated duplicates of the same area name split its count.
- **⚠️ Survivorship in any duration measure.** Averaging "time to finish" over records that HAVE
  finished drops everything still in progress, and recent cohorts have had less time, so the newest
  years look fastest because they are least complete. Report a **fixed-horizon share of a whole
  cohort** (of everything started in year Y, the share finished within N months), publish a horizon
  only once every record has had the full N months, and quote medians only for mature cohorts.
- **Cohort by the event that guarantees membership.** If the source only holds records that reached
  a stage, cohort by that stage's date. An earlier-stage cohort is missing its slowest members and
  invents a downward trend.
- **Watch batch effects.** Group releases (a tract finaled on one day) distort medians; publish the
  figure without them alongside.
- **A program label is not an event.** A disaster-recovery tag ("2025 WILDFIRE ... PROJECT") went on
  any permit at an eligible property, including bathroom remodels and voluntary upgrades, and most of
  that wording sat on revisions. Only explicit damage or repair wording counted as damage. The first
  rough count said "four times" the usual level; the clean figure was 1.3–1.6 times.
- **Template text states a rule, not a fact about the record.** Express-permit boilerplate printed
  "Class A roof covering is required within [fire zone]" on every re-roof, wherever the house was.
- **Regex traps in free text.** `\b` drops run-on text ("INCLUDEDRe-roof", "SB91 OF 2"), so end a
  number with `(?!\d)` instead. Short phrases hide inside other words ("RE ROOF" in "ENTIRE ROOF").
  Broad words catch unrelated work ("EARTHQUAKE" covered chimney repairs and gas valves). Search for
  typos too, and re-run a recall search for records the rules missed after every rule change.
  Combined permits list several jobs in one text: classify the whole text, multi-label.
- **Numeric fields can hold the wrong unit.** A unit-count field had square footage typed in ("1,178
  units" on one garage). Cap implausible values and require the text to agree.
- **Codes carry prefixes.** Zone codes like `(T)(Q)RE20-1` or `[Q]R1-1` failed a naive zone test and
  dropped 77 new houses. Strip the prefix runs first.
- **Secondary sources re-report.** A state progress report's yearly totals included earlier permits
  (12,334 vs 7,450). Quote only figures restricted to the year being measured.
- **Merge same-place repeats.** Several permits on one parcel within a few months are usually one
  job. Merge within a stated window (180 days) and say so in the method.
- **Break label ties by frequency.** A stray all-caps spelling tied with the usual one and moved an
  area's count. Pick the most common spelling.
- **Test every superlative against other definitions.** A "lowest in seven years" held under one
  definition of the category and failed under another, because the source's wording changed (one
  phrase fell from ~300 uses a year to ~70). If it depends on the definition, drop the claim.
- **Check a drop against every record type** before calling it a drop. The work may have moved to
  another category.
- **Joining two agencies' records needs its own checks.** Matching damage-inspection points to permits
  by parcel number missed rebuilds where the agencies gave one lot different parcel numbers; an address
  fallback (number + street name, direction and type dropped, one unique hit only) recovered them. Read
  every fallback match.
- **The obvious category is not the whole population.** Most rebuilds were "new single-family house"
  permits, but some were duplexes, a house filed with an ADU under the ADU category, or additions that
  kept part of the old structure. List every permit on the affected parcels by type before fixing the
  definition.
- **Compare durations only within the same eligibility window.** Rebuild applications could not predate
  the disaster, while the comparison group included applications years older, which made rebuilds look
  twice as fast. Limit both sides to applications filed after the start date. Both medians then drift
  up over time (older applications become possible), so do not report a trend from them.
- **Count by the event date when a program relabels old records.** The first finished rebuild was on an
  application filed before the disaster and relabelled afterwards.
- **Do not compare across sources whose definitions differ.** A damage team's one-story/multi-story label
  disagreed with the city's own earlier records on about one parcel in four, so a striking "one-story
  houses come back two-story" figure was dropped.
- **A yes/no flag is not the event it names.** A "solar" flag sat on panel-upgrade permits that only
  energized panels installed under another permit, and was missing from some standard-plan installs.
  Define the event from flag OR wording, then remove companions, reinstalls and revisions. Once further
  rule changes move the total by under half a percent, stop tuning and hand-audit instead.
- **A new matching rule needs its own audit.** An address fallback for lot splits first dropped the
  street direction, and a 40-row audit found four false matches (816 W vs 816 E of the same street).
  Keep the direction and require the parcel's map book to agree, then audit the matches again.
- **Test a merge window both ways.** If repeats are merged within 180 days, also count how many jobs
  follow an earlier one by 6–12 months and rerun the headline figures with a 365-day window. Publish
  the sensitivity in the data and say which findings it leaves unchanged.
- **Check what each count needs a permit for before comparing two counts.** Digging a new pool needed a grading permit
  mainly on hillside lots, while filling in a pool needed one anywhere, so a citywide "new pools per pool filled in" ratio
  compared different scopes. Read the agency's own rule, then compare only within the same scope (hillside with hillside).
- **A match within N days either side is a floor for the latest records.** They have not had N days for a later event to
  appear. Publish a backward-only version beside it and assert that the finding holds in both.
- **Pull broadly, then filter, when the key word is often misspelled.** A server-side `like '%RETAINING%'` missed dozens of
  spellings ("REATINING", "RATAINING", "RT WALL"). Pull every record that mentions the noun and apply the same rule locally.
- **Ground totals against the agencies' own published figures** (incident totals, officials' counts) and
  say why any gap exists.

- **Abbreviations can mean two things.** In mechanical permits "HP" is both heat pump and horsepower (fee wording such
  as "AC <= 25 HP compressor", motor sizes "1/2 HP"). Read samples of every abbreviation a rule relies on.
- **When a text names several things, decide one primary type in a fixed order** and publish the order. A named item
  may be the one being removed ("replace furnace with heat pump") or kept beside the new one, so never label a
  mention as a switch without a hand-audited share.
- **Identical one-line texts in bulk** (hundreds of the same description in a few areas) are worth counting and
  reporting as their own figure, with the trend recomputed without them. If the data has no applicant field, never
  say who filed them.
- **Geographic label fields can disagree within one area** (a few permits in one plan area carrying another region).
  Take each area's most common value, never the first one seen.
- **Test a dataset for completeness before counting from it.** A city's certificate dataset held only 70-74% of the
  certificates recorded on the permits themselves. Look up records from a second source in it, by year, area and type.
  If the gap is even, shares can still be published, but not counts.
- **Query endpoints can cut results without an error.** A state portal's SQL endpoint stopped at 32,000 rows, which made
  its totals look about 40% low. Page by a unique id and compare the row count with a server-side `count(*)`.
- **Prefix-matching labels can join two different places.** Folding every label into a longer one that starts with it put
  "Central City" (downtown) into "Central City North". Keep a list of renamed areas, and read every label's final
  assignment once. Show the most common spelling, since the longest one can be a typo.
- **When a data bug turns up in one report, test every report for it.** Run each script twice on the same cached download, once
  with its own rule and once with the fixed one, and diff the outputs. To correct a published report without drift, replay the
  download as of its original extract date and change only the rows whose old value reproduces exactly.

## 3. Verification

- **Independent re-implementation.** Rewrite the pipeline separately (a different language helps)
  and require **0 mismatches** on every published figure.
- **Recount on the server.** Re-run the headline counts as queries against the portal's own API
  (e.g. SoQL `count(*)` with the same filters). A gap is either a bug or an exclusion you have to
  explain in the text.
- **Generate the article from the data** (`report-kit/`). No figure is typed by hand, and `claim()`
  guards every sentence that states a pattern.
- **Assertions catch false sentences, not only wrong numbers.** On one report they stopped the build on
  two drafted claims that read naturally and were untrue (a share "rose every year" when one year
  dipped, a month called the busiest on record when an earlier one was higher). Assert every pattern a
  sentence states, and compute the comparison points from the data instead of typing them.
- **Assert the hand-audit results.** Keep audit counts (e.g. 39 of 40 correct) as constants in the
  article generator and assert them against the data, so a refresh that changes the population stops
  the build until someone re-reads the samples.
- **Finding titles are measurements** ("Re-roofs are 54% of remodel permits"), never interpretations.
  Lint the prose for causal words before publishing.
- **Final double check.** Before publishing, re-read every claim against the JSON one more time. The
  last pass on one report removed a superlative, a false match and a reading the data contradicted.
- **Preview** at desktop and 390px phone width: no horizontal page scroll, charts readable, one H1.
- **Build the site locally** before publishing.

## 4. The article

- **No H1 in `content_html`.** The template renders the title.
- **Charts are HTML first, inline SVG for time series, and never `<script>`.** Article HTML is
  injected without a sanitizer, and a script would run on the prerendered page only. Print every
  value as text beside its mark: that is what scrapers read.
- **Excerpt = meta description.** Primary keyword near the start, the place name if local,
  **≤160 characters**, and only what the article covers. Set `meta_description` to the same text.
- **Structured data:** `json_ld` as an `@graph` holding the `Article` and a schema.org **`Dataset`**
  (name, description, `isBasedOn`, `temporalCoverage`, `spatialCoverage`, `variableMeasured`, a
  `distribution` per file). That makes the report eligible for Google Dataset Search. Add `license`
  only after reading the source portal's terms. FAQ goes in `faq_json_ld` as `FAQPage`.
- **Publish the data:** CSV + JSON at `/data/<slug>/`, linked from "Download the Data", and list them
  in `llms.txt` under an Open Data section, which points AI agents at the files.
- **Links:** internal links only to live pages. Outbound links go to authoritative public primary
  sources (government, official releases, standards bodies, established news) and are **dofollow**.
  Never link to competitors, and never join a link exchange.

## 5. Cover image

- **Every article needs one**, or the index card and social preview fall back to a placeholder.
- Generate editorial-style photography at 3:2. In the prompt, state: no logos, no brand marks, no
  lettering, no text, no people. Some video models reject real-estate scenes as IP and still charge.
- **Look at it at full size before using it.** Image models draw real trademarks (a heat-pump maker's
  logo, an excavator brand) and garbled text. Check it in quarters at full resolution: small
  lettering on packaging or a house number is easy to miss. Regenerate anything with a mark, text
  or digits.
- Downscale (`tools/cover.py`) and **host it on your own storage** (`engine/upload-image.mjs`).
  Never point at a vendor's CDN: their URLs keep working until the day they delete the bucket, and
  then every article breaks at once. When migrating, download the bytes, upload, confirm the new
  URL serves, then repoint, in that order. Check in-body images and the Markdown twin too.

## 6. Publishing

- **A human approves every article. Never auto-publish.**
- **An insert is not a publish.** After `engine/publish-article.mjs`, the article is HALF-LIVE: the
  direct URL works through the edge fallback, but it is missing from the blog index and the
  sitemap, and the page ships without the app bundle, so nothing on it is interactive. The page
  looks right at rest, which is what makes this easy to miss.
- The build reads the database at build time, so rebuilding the same commit after a publish changes
  the output: "nothing changed in git" does not mean "nothing to deploy".
- **Verify after the deploy:** `publish-article.mjs --verify <slug>` (index, sitemap, bundle), then
  open each data file and check its content type. A 200 on `/data/…` before the deploy is the SPA
  fallback page, not the file.
- After an article is prerendered, later edits need a redeploy to appear.
- Snapshot published rows to a private repo (`engine/export-published.mjs`) after each publish.

## 7. What not to do (from a vendor that was dropped)

- **No scaled, templated content.** Dozens of near-identical articles on a timer, or one page per
  town ("doorway pages"), match search engines' scaled-content-abuse pattern. Removed pages return
  HTTP 410.
- **No off-topic "Top 5 alternatives to X" listicles.** They were the vendor's link-exchange
  mechanism, and reciprocal links disappear when the subscription ends. A backlink is only worth
  having if it would exist without a subscription.
- **No hotlinked images** (see section 5).

## 8. Research tooling

- Try plain `curl` with a browser User-Agent first. It clears most 403s at no cost.
- A scraping API (e.g. Firecrawl) handles JS-rendered pages, PDFs and hard bot protection. It may
  fail on CSV files; a reader proxy (`https://r.jina.ai/<url>` with `X-Return-Format: text`)
  fetches those for a remote check.
- Cite primary sources and attribute every figure in the text.
- If your own network can't load the live site (an ISP filter, a security product), check it through
  the scraping API with caching off (`maxAge: 0`) rather than trusting a cached copy.
- Python's `round()` rounds halves to the even number (22.5 → 22) and JavaScript's `Math.round` rounds
  them up. A cross-check in one language against the other must round half up.
- Files under a cloud-synced folder can be offloaded ("dataless" in `ls -lO`). A build then hangs with no
  error while it waits for them. Find them with `find . -flags +dataless` and read them one at a time.
- Node: never spread a large array into `Math.max(...rows)`. Past ~100k items it overflows the call
  stack. Use `reduce`.
