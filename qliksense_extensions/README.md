# NHS Making Data Count — Qlik Sense extensions

Statistical Process Control (SPC) visualisation extensions for **Qlik Sense
Enterprise on Windows (client-managed / on-premise)**, implementing the NHS
[Making Data Count](https://www.england.nhs.uk/publication/making-data-count/)
methodology.

The SPC maths is a direct port of the Python [`abspc`](../abspc/) package
(`abspc/spc.py`), so a chart drawn in Qlik matches the same data plotted in
Python or Looker.

> **Installing on your Qlik Sense server?** Follow
> [`implementation.md`](implementation.md).

## Extensions

| Extension | Description |
|-----------|-------------|
| `abspc-spc-chart` | SPC chart supporting I (individuals), p, p′, u, u′, c, t, g and run charts, with auto chart-type detection, all four MDC special-cause rules, optional auto-rebasing, a target value or target expression, optional 2σ warning limits and 1σ zone C, and variation/assurance/compliance icons. |
| `abspc-summary-table` | MDC summary table: one row per measure with variation and assurance icons, target, latest period and latest value. Mirrors `abspc.plot.plot_mdc_summary_table`. |
| `abspc-variation-icon` | Compact KPI tile showing the latest value with the MDC variation and assurance icons. |

Every analysis setting can be entered as a **fixed value** or driven by a
**Qlik expression**, so chart type, improvement direction and target can come
from a variable or a configuration table instead of being set object by object.

## Repository layout

```text
qliksense_extensions/
├── implementation.md          <- installation guide (QMC import, Dev Hub, upgrades)
├── package.json               <- build + test scripts (no runtime dependencies)
├── shared/
│   ├── spc-engine.js          <- SPC calculations (port of abspc/spc.py)
│   ├── spc-render.js          <- dependency-free SVG rendering + MDC icons
│   ├── qlik-data.js           <- hypercube paging, series and number formatting
│   ├── props-ui.js            <- fixed/expression property panel helpers
│   ├── qlik-context.js        <- current user and app name for the generated stamp
│   └── build-info.js          <- version + build date (rewritten at build time)
├── src/
│   ├── abspc-spc-chart/
│   ├── abspc-summary-table/
│   └── abspc-variation-icon/
├── scripts/build.js           <- packages each extension into dist/<name>.zip
└── tests/test_spc_engine.js   <- unit tests for the SPC engine
```

The build copies all six shared modules into each extension's `lib/` folder,
so every package is self-contained — which also means a change under `shared/`
requires **all three** extensions to be rebuilt and re-imported.

## Build and test

```bash
npm run build   # writes dist/<extension>/ and dist/<extension>.zip
npm test        # runs the SPC engine unit tests
```

Both commands use only Node.js (14.14+) and its standard library — nothing is
downloaded, which keeps the packages usable inside restricted NHS networks.

Each visual prints its version and build date in the bottom corner (switch it
off with **Show extension build date**), so the build running in Qlik can be
checked against the `.zip` that was imported.

## Qlik releases

First merge the Qlik changes and release workflows into `main`. Create a GitHub
release targeting that commit with a tag matching the version in
`package.json`, for example `qlik-v1.0.5`. When published, the Qlik release
workflow runs the tests, builds all three extension ZIPs and attaches them and
the icon guide to the release. The release page is ready to use after the
workflow finishes.

Tags beginning `qlik-v` do not publish Python packages to PyPI or TestPyPI.
When creating a Qlik release, leave **Set as the latest release** unchecked so
the Python project's latest release is not displaced.

## Data model

| Extension | Dimensions | Measures |
|-----------|------------|----------|
| SPC Chart | 1: time period | 1: value · 2: denominator |
| Summary Table | 1: measure name · 2: time period · 3: description | 1: value · 2: denominator · 3: target |
| Variation Icon | 1: time period | 1: value · 2: denominator · 3: target |

Only the first dimension and first measure are required. **The Summary Table requires at least two dimensions** (measure name and time period).

* **Denominator** — the subgroup size for p and u charts.
* **Target** — on the SPC chart the target is **never a measure**: set a fixed
  **Target value**, or switch it to **Expression** to drive it from a variable
  or configuration table. Only one measure is charted, so a second measure is
  read as a denominator and a third is rejected with a message. On the summary
  table and variation icon a third measure still supplies a target per period.
* **Description** — optional third dimension on the summary table, shown as a
  column beside the measure name. It must be one-to-one with the measure name,
  otherwise Qlik splits the measure across several rows.

**Sort the time dimension ascending.** SPC rules are sequence-sensitive, so the
row order *is* the analysis. A text period such as `Aug-25` sorts
alphabetically and will silently produce the wrong answer — use a real date
field, or sort by load order.

Values are formatted with the measure's own Qlik number format (percentages and
durations included), falling back to the **Decimal places** property when no
format is available. Use a master measure to set the format once for every
visual.

## Summary table columns

| Column | Contents |
|--------|----------|
| Measure | Dimension 1 |
| Description | Dimension 3, when supplied |
| Variation | MDC icon and label |
| Assurance | MDC icon and label |
| Target | Target in the latest period, blank when no target is set |
| Latest period | Last value of dimension 2 — shows which period the row describes |
| Latest value | Measure 1 in that period |

## Chart types and rules

| Chart | Centre line | Limits |
|-------|-------------|--------|
| I chart (`i` or `xmr`) | Mean | `mean ± 2.66 · MRbar` (3σ), `± 1.77 · MRbar` (2σ) |
| p | Pooled proportion | `p̄ ± 3√(p̄(1−p̄)/n)` — varies with denominator |
| p′ (`pprime`) | Pooled proportion | as p, then each σ scaled by Laney's σ(z) |
| u | Pooled rate | `ū ± 3√(ū/n)` — varies with denominator |
| u′ (`uprime`) | Pooled rate | as u, then each σ scaled by Laney's σ(z) |
| c | Mean count | `c̄ ± 3√c̄` |
| t | Back-transformed mean | I chart limits on `Y^(1/3.6)`, back-transformed |
| g | Mean opportunities | `ḡ ± 3√(ḡ(ḡ+1))` |
| run | Median | none (shift and trend signals only) |

### When to use p′ and u′

With large denominators — bed days, contacts, whole-population activity — the
binomial or Poisson σ becomes tiny and ordinary p and u charts flag almost every
point as special cause. Laney's p′ and u′ charts measure the actual dispersion
between subgroups and widen the limits accordingly, so only genuine signals
remain. When the data is not overdispersed, σ(z) resolves to 1 and p′/u′ give
the same limits as p/u, so nothing is lost by choosing them.

Auto-detect never selects p′ or u′ — pick them explicitly. Alongside `pprime`
and `uprime`, the expression form also accepts `p'`, `p-prime`, `p_prime` and
the `u` equivalents.

Special-cause rules (checked point by point against the NHS England MDC Excel
tool, *SPC_SingleChartToolExcel* V6.0):

| Rule | Description |
|------|-------------|
| 1 | Astronomical point outside the 3σ limits |
| 2 | Shift — 8+ consecutive points on one side of the centre line |
| 3 | Trend — 8+ consecutive points all rising or all falling |
| 4 | Two-in-three — 2 of 3 consecutive points beyond 2σ, all 3 on the same side of the centre line (points beyond the limits count; a point on the centre line counts as below it) |

The shift and trend rules share one run length, **Points for a shift or
trend** (default 8, Fixed or Expression; the MDC tool offers 6 or 7), which
also sets the shift length used by auto-rebasing. Shift and trend runs restart
at each rebase.

Point colours: NHS Blue `#005EB8` (improvement), NHS Orange `#ED8B00`
(concern), Grey `#768692` (common cause). As in the MDC tool, a point flagged
by more than one rule takes the colour of the trend first, then the shift,
then two-in-three, then the point outside the limits, and a target never
changes a point's colour. The variation icon reflects the latest point only.

A **t chart** takes the number of events on each date as its measure and plots
the days between consecutive events (periods, if the dimension is not a date).
Several events on one date are 0 days apart.

SPC needs history: aim for 15–100 points. Below 15 the chart shows a warning,
because limits calculated from fewer points are unreliable.

### Warning limits and zone C

**Show warning limits (2 sigma)** and **Show zone C (1 sigma)** draw the inner
boundaries used by rules 2 and 4, so a process hugging the centre line — the
sign that the limits no longer describe the data — can be seen directly.

### Plain SPC charts (no improvement direction)

Setting **Improvement direction** to *Not set (plain SPC chart)*, or returning
`none` from its expression, means no improvement direction has been declared,
so the chart is not a Making Data Count chart:

* special-cause points take the neutral purple `#6424E2` instead of the
  improvement / concern colours, and the legend reads *Special cause*;
* common-cause points use a lighter grey `#A2ADB5`;
* only the variation icon is drawn: a purple arrow when the latest point is
  special cause, pointing up or down;
* the SPC logic is unchanged — the same control limits, rebasing and rules
  1–4 still apply.

### Auto-rebasing — Stable Shift Algorithm

The MDC-style special-cause rules identify signals; the Stable Shift Algorithm
decides when to re-establish control limits. A shift can therefore be flagged
without immediately rebasing. Auto-rebasing is off by default.

Switching on **Auto-rebase on sustained shift** re-establishes the control
limits using the **Stable Shift Algorithm** (Woodcock, O'Connor &
Bell, *BMJ Quality & Safety* 2025, doi:10.1136/bmjqs-2025-019263; the method
behind the R package [autospc](https://github.com/HorridTom/autospc)):

* the first limits come from the first **Baseline points** (default 15);
* a run of 8+ points on one side of the centre line, in either direction,
  proposes new limits from the first **Points per set of limits after a
  shift** (default 21; use 24 for monthly data) of that run;
* the proposal is rejected if the data shifts back within that period, and
  held until more data arrives if the period ends part-way through a possible
  shift back;
* accepted limits are fixed to the points they were calculated from and carried
  forward at full opacity, so new data never changes earlier limits.

The default 15-point baseline differs from the paper's simulation, which used
21 baseline points. The shift length is configurable and also applies to the
MDC-style shift and trend rules. The optional extreme-point exclusion and
moving-range screening in autospc are not implemented.

The earlier simple-shift method, with its **Rebase method** and **Rebase on**
settings, has been removed: it worked out each new centre line from all the
remaining data, so on real data it rebased every 15 points in places. Charts
that used it switch to the Stable Shift Algorithm. See the [main
README](../README.md#re-establishing-control-limits--the-stable-shift-algorithm)
for the full algorithm.

### Zoom, pan and lasso

In analysis mode the SPC chart behaves like Qlik's native line chart:

* mouse wheel over the plot zooms the time axis in / out around the cursor
  (the y axis refits to the points in view);
* Shift + wheel (or a horizontal trackpad swipe) pans;
* double-click or **Reset zoom** returns to the full series;
* drag along the horizontal axis to select a range of displayed periods, or
  click the axis to select the nearest period;
* drag within the plot to lasso points; a single point click still toggles one
  period. Selections require *Allow selections* to be on.

Zoom is kept across resizes and resets when the data or selections change.
Exports (PNG / PDF / snapshots) always show the full series.

For a shareable explanation of the chart symbols, see the [icon guide image](icon-guide.png)
or the [browser version](icon-guide.html).

### Making Data Count compliance badge

With the icons switched on, a tick badge follows the variation, assurance and
improvement-direction icons: NHS Green `#009639` when the chart follows the MDC
methodology and grey when it does not. Hovering gives the reasons. A chart is
compliant when an improvement direction is set, process control limits are
present (a run chart alone is not enough) and at least 15 points are plotted.

## Notes on parity with the Python package

* Qlik measures are always numeric, so counts are detected by value rather
  than by data type: for **p charts** any value greater than 1 is treated as a
  numerator count; for **u charts** whole numbers are treated as counts. Supply
  pre-calculated proportions/rates if you want to bypass the conversion.
* When a p or u chart is selected without a denominator measure, the engine
  falls back to the documented defaults (100 for p, 1 for u) instead of
  failing, matching the Looker visuals.
* Auto-rebasing uses the same Stable Shift Algorithm as
  `abspc.rebase_control_limits`, with **Baseline points** as its
  `baseline_length`.
* The Qlik engine follows the MDC Excel tool for point colours, the variation
  icon, rule 4 and restarting runs at a rebase; the Python package has not
  been changed to match.
* Numbers follow the Qlik measure format rather than the Python `%.4g`
  formatting, so a value shown in the visual matches the rest of the app.
* The summary table adds a **Latest period** column that the Python table does
  not have, so the data behind each row can be traced back.

## Licence

MIT — see [`LICENSE`](../LICENSE). Making Data Count is an NHS England
methodology; this is an independent open-source implementation.
