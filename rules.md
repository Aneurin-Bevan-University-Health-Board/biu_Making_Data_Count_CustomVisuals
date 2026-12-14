# SPC rules

These are the rules every version of the Making Data Count (MDC) visuals should
follow: the Qlik extensions, the Looker visuals and the Python package.

The reference is the Qlik engine,
[qliksense_extensions/shared/spc-engine.js](qliksense_extensions/shared/spc-engine.js)
(version 1.0.4). It has been checked point by point against the NHS MDC Excel
tool. If the code and this file disagree, one of them is wrong: fix it, and
update the other.

For the plain-English version written for users, see
[qliksense_extensions/introduction-tab.md](qliksense_extensions/introduction-tab.md).

## 1. Settings

| Setting | Default | Rule |
|---|---|---|
| Chart type | Auto-detect | See [section 2](#2-chart-types-and-limits). |
| Improvement direction | Higher is better | Higher is better, lower is better, or not set. Not set gives a plain SPC chart ([section 7](#7-plain-spc-charts)). |
| Target | None | Drawn as a line and used for the assurance icon. It never changes a point's colour. |
| Points for a shift or trend | 8 | One setting for the shift rule, the trend rule and rebasing. A whole number of at least 2. |
| Auto-rebase | Off | Stable Shift Algorithm ([section 8](#8-rebasing-stable-shift-algorithm)). |
| Baseline points | 15 | Points used for the first limits. Only applies when auto-rebase is on. |
| Points per set of limits after a shift | 21 | Only applies when auto-rebase is on. |
| Minimum points | 15 | Below this the chart is still drawn, with a warning. |

With auto-rebase off, the limits come from all the points.

## 2. Chart types and limits

Call the individuals chart **I chart** anywhere a user can see it. Don't call it
XmR. Code can keep `xmr` as its internal name.

When the chart type comes from a field, variable or expression, accept any of
these spellings:

* Case, surrounding spaces and a trailing "chart" are ignored, so `I Chart`,
  `i-chart` and `T chart` all work.
* `i` and `xmr` both mean the I chart.
* `p'`, `p-prime`, `p_prime` and `pprime` mean p′. The same goes for u′.

Anything else falls back to auto-detect.

Every chart except the run chart has a centre line, control limits at ±3σ,
warning limits at ±2σ and zone C lines at ±1σ.

| Chart | Plots | Centre line | σ |
|---|---|---|---|
| I chart | the value | mean | mean moving range ÷ 1.128 |
| p | numerator ÷ denominator | total numerator ÷ total denominator (p̄) | √(p̄(1 − p̄) ÷ nᵢ), for each point |
| p′ (Laney) | as p | as p | p chart σ × σz |
| u | count ÷ exposure | total count ÷ total exposure (ū) | √(ū ÷ nᵢ), for each point |
| u′ (Laney) | as u | as u | u chart σ × σz |
| c | the count | mean (c̄) | √c̄ |
| t | days between events ([section 3](#3-t-chart-rare-events)) | see below | see below |
| g | opportunities between events | mean (ḡ) | √(ḡ(ḡ + 1)) |
| Run | the value | median | none: a run chart has no limits |

Details:

* **I chart**: a moving range is the gap between a point and the one before.
  All of them are used, including large ones. That makes the control limits
  mean ± 2.66 × mean moving range (exactly 3 ÷ 1.128), and the warning limits
  mean ± 1.77 × mean moving range.
* **p and u** take either counts or values that are already divided. For p,
  any value above 1 means counts. For u, all whole numbers means counts.
* **σz (Laney)**: zᵢ = (valueᵢ − centre) ÷ σᵢ, and σz = mean moving range of
  z ÷ 1.128, but never less than 1. So p′ and u′ fall back to p and u when the
  data is no more spread out than expected.
* **t**: change each value y to y^(1/3.6), work out the I chart lines on those
  values, then raise each line to the power 3.6. A line below 0 on the changed
  scale becomes 0. Zone C is also worked out on the changed scale.
* The lower lines (control, warning and zone C) never go below 0 for p, p′, u,
  u′, c, t and g.
* Negative values are an error for t and g.
* **Missing denominator**: a p or u chart with no denominator assumes 100 per
  period for p and 1 for u. It shows the warning "no denominator measure —
  limits assume … per period. Add the denominator as a second measure, or use
  an I chart."

Auto-detect picks the first match:

1. Denominator given, all values from 0 to 1 with some decimals: p.
2. Denominator given, all whole numbers of 0 or more: u.
3. All values from 0 to 1 with some decimals: p.
4. All whole numbers of 0 or more: c.
5. Anything else: I chart.

Auto-detect picks a c chart for any whole-number data, including large counts
such as attendances. MDC recommends the I chart for most measures, so set the
chart type rather than relying on auto-detect.

## 3. t chart (rare events)

The measure counts events per date, for example incidents per day. The visual
turns that into the gaps between events before working out any limits:

1. Go through the dates in order. Each event becomes one point, whose value is
   the number of days since the previous event.
2. When several events share a date, the second and later ones are 0 days.
3. The first event has nothing before it, so it doesn't become a point. At
   least two events are needed; with fewer, show "A t-chart needs at least two
   events."
4. Each point is placed at the date of the later event.
5. If the x-axis isn't a date or a number, count rows instead of days and call
   the unit "periods".
6. Each count must be a whole number of 0 or more. If not, show an error that
   names the date.

Example: 1 event on 1 Jan, 2 events on 4 Jan and 1 event on 10 Jan gives three
points: 4 Jan = 3, 4 Jan = 0 and 10 Jan = 6.

The default title is "<measure> — days between events (t chart)", and the
tooltip shows the value as "<n> (days since the previous event)". For harmful
events, set higher is better, because a longer gap is good.

## 4. Special-cause rules

N is the "points for a shift or trend" setting (default 8). A point is special
cause if it breaks any of these rules:

| Rule | Name | Broken when |
|---|---|---|
| R1 | Outside the limits | the value is above the upper control limit or below the lower one |
| R2 | Shift | N or more points in a row are all above, or all below, the centre line |
| R3 | Trend | N or more points in a row each go up from the one before, or each go down |
| R4 | Two out of three | of 3 points in a row, at least 2 are beyond a warning limit and all 3 are on the same side of the centre line |

How to apply them:

* Compare each point with its own lines. p and u charts have different limits
  for each point, and each set of limits after a rebase has its own.
* All comparisons are strict. A point exactly on a limit isn't outside it. A
  point exactly on the centre line ends a shift. Two equal values in a row end
  a trend. A missing value ends both.
* Flag every point in a shift or trend, including the first. A run can start
  at point 1.
* A trend of N points has N − 1 rises or falls.
* For R4, "beyond a warning limit" includes points beyond the control limits,
  and a point exactly on the centre line counts as below it. Only the points
  that are themselves beyond a warning limit are flagged.
* Shift and trend always use the same N. There is no separate trend setting.
* A shift or trend can't cross a rebase. When a new set of limits starts, the
  count starts again.
* Run charts use R2 and R3 only, around the median.

## 5. Point colours

For an MDC chart, which is one with an improvement direction:

| Point | Colour |
|---|---|
| Common cause | Grey `#768692` |
| Special cause, improvement | Blue `#005EB8` |
| Special cause, concern | Orange `#ED8B00` |

To choose between improvement and concern, work out which side the point
signals:

1. A point in a rising trend signals high, and a point in a falling trend
   signals low. This holds even if the point also breaks R1, R2 or R4: the
   trend wins.
2. A point in both a rising and a falling trend (the turning point between
   them) counts as an improvement.
3. Any other point signals high if it is above the centre line, and low if it
   isn't.

It is an improvement when the side matches the direction (high when higher is
better, low when lower is better). Otherwise it is a concern.

The target never changes a point's colour.

## 6. Icons

The icons sit under the chart in this order: improvement direction, variation,
assurance, MDC compliance. The summary table and the icon tile use the same
rules as the chart.

**Improvement direction**: a grey circle with an arrow pointing up (higher is
better) or down (lower is better).

**Variation**: based on the **latest point only**.

* If the latest point is common cause, the icon is grey ("Common-cause
  variation").
* If it is special cause, the icon follows that point's colour: blue for an
  improvement or orange for a concern. The arrow points up for a high signal
  and down for a low one. A turning point counts as an improvement in the
  better direction.

**Assurance**: compares the target with the latest control limits, which are
the last point's limits. If the target changes over time, use the last value.

| Higher is better | Lower is better | Icon |
|---|---|---|
| target ≤ LCL | target ≥ UCL | Pass: blue tick, "Consistently passing the target" |
| target ≥ UCL | target ≤ LCL | Fail: orange cross, "Consistently failing the target" |
| between the limits | between the limits | Hit or miss: yellow `#FFB81C` question mark |

With no target, no improvement direction, or on a run chart, the assurance is
"No target set" (grey).

**MDC compliance**: a green `#009639` tick when an improvement direction is
set, the chart has control limits (so not a run chart) and there are at least
15 points. Otherwise it is grey, and its tooltip gives the reasons.

## 7. Plain SPC charts

When no improvement direction is set, the MDC colours and icons don't apply:

* Common-cause points are light grey `#A2ADB5` and special-cause points are
  purple `#6424E2`. The legend reads "Common cause" and "Special cause".
* Only the variation icon is shown. It is grey for common cause, or purple
  with an up or down arrow for special cause. The side is worked out as in
  [section 5](#5-point-colours): trend first, then which side of the centre
  line the point is on.
* There is no assurance, even with a target, and the chart is not MDC
  compliant.

## 8. Rebasing (Stable Shift Algorithm)

Rebasing is off by default and isn't available for run charts. The method
comes from Woodcock, O'Connor and Bell (BMJ Quality & Safety, 2025), as in the
R package autospc.

The settings are B = baseline points (15), P = points per set of limits after
a shift (21) and N = points for a shift or trend (8).

1. With fewer than P points in total, use one set of limits from all the
   points, and stop.
2. Otherwise, the first limits come from the first B points.
3. Look for a run of N or more points in a row on the same side of the current
   centre line, starting after the points the current limits came from. If
   there isn't one, stop.
4. The candidate period is the P points from the start of that run. If fewer
   than P points are left, stop and wait for more data.
5. Work out a candidate centre line from the candidate period. If a run of N
   or more points on the other side of it starts anywhere in the candidate
   period, the shift has gone back. Reject it, and go back to step 3, looking
   from the point after the start of the run. Runs carry on counting past the
   end of the candidate period.
6. If the last point of the candidate period is on the other side, and its run
   reaches the end of the data, it could still turn into a reversal. Stop and
   wait for more data.
7. Otherwise, accept the shift: new limits come from the candidate period and
   start at the start of the run. Go back to step 3, looking after the
   candidate period.

How it works on the chart:

* Each set of limits applies from where it starts to where the next one
  starts.
* Limits drawn beyond the points they were calculated from are lighter (40%
  opacity).
* A dashed grey vertical line marks the start of each new set of limits.
* For p and u charts, each set of limits has its own centre line (weighted by
  the denominators), its own σ for each point and, for p′ and u′, its own σz.
* Earlier limits don't change when new data arrives, because a shift is only
  accepted once nothing later can undo it.
* The engine also returns a log of its decisions (shifts accepted, rejected or
  waiting), which is useful for checking.

## 9. Display

* **Lines**:
  * centre line: solid blue `#005EB8`, 2 px.
  * control limits: dashed dark blue `#003087`.
  * warning limits (off by default): dotted dark blue.
  * zone C (off by default): dotted light blue `#41B6E6`.
  * target: dashed warm yellow `#FFB81C`.
* **Points**: special-cause points have a radius of 5 and the others 4, all
  with a white outline.
* **Tooltip**: the date, the value, the centre line, UCL, LCL and the rules
  broken ("R1 astronomical", "R2 shift", "R3 trend", "R4 two-in-three").
  Values use the measure's own number format, and dates use the format the
  data source gives them.
* **Title**: shown by default, with a switch to hide it on both the chart and
  the icon tile. The default text is "<measure> — <chart type>", for example
  "ED attendances — I chart". A custom title replaces it.
* **Chart type names**: I chart, p chart, p′ chart, u chart, u′ chart, c chart,
  t chart, g chart, Run chart.
* **Footer**: the icon row comes first, then the legend. A stamp at the bottom
  right of the legend row reads "Generated <date and time> • <user> • <app>",
  leaving out any part that isn't known.
* **Warnings**: shown in orange at the top left, for fewer than 15 points
  ("Warning: SPC needs at least 15 data points (n supplied) — results may be
  unreliable.") and for a missing denominator.

## 10. Differences from the MDC Excel tool

These differences are deliberate.

| | MDC Excel tool | These visuals |
|---|---|---|
| Limit constant | 2.66 | 3 ÷ 1.128 = 2.6596. The difference in the limits is negligible. |
| Points for a shift or trend | 6 or 7 | 8 by default. Set the same number as the tool to match it. |
| A run starting at point 1 | Point 1, and the first point after the limits are recalculated, can't start a shift, so such a run can be missed | These points count |
| Short series | Limits only from 12 points | Limits are always drawn, with a warning below 15 points |

## 11. Where each version stands

As of 9 December 2026:

| Rule | Qlik 1.0.4 | Looker visuals | Python `abspc` |
|---|---|---|---|
| One setting for shift and trend (default 8) | Yes | No: fixed at 8 and 6 | Yes |
| R4 counts points beyond the control limits | Yes | No | No |
| Shift and trend restart at a rebase | Yes | No | No |
| The trend decides a point's colour | Yes | No | Partly: R1 points go by their side first |
| The target never changes colours | Yes | No | No |
| Variation icon from the latest point | Yes | No: uses the last special-cause point | No: uses the last special-cause point |
| Plain chart when no direction is set | Yes | No | No |
| Stable Shift rebasing with a baseline | Yes | Summary table only | Yes, plus an older method |
| t chart built from counts per date | Yes | No: takes the gaps directly | No: takes the gaps directly |
| Named "I chart", with a title that can be hidden | Yes | No | Not applicable |
