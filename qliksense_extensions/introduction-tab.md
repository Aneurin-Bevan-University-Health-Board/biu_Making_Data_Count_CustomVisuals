# Introduction tab: how to read the SPC charts

Text for the Introduction sheet of the Making Data Count (MDC) apps. It is
written to paste into a Qlik *Text & image* object.

---

## What these charts show

Every measure changes from one week or month to the next. Most of that change
is normal "noise". These charts, called statistical process control (SPC)
charts, help you tell the difference between that everyday noise and a real
change that is worth looking into.

Use **Sheet**, **Measure** and **Scale** at the top of the page to pick the
service area, the measure and whether to look at days, weeks or months. A
period that has not finished yet is not shown, because a part-finished week or
month would look unusually low.

## The lines

* **Solid blue line**: the average, which is the centre line.
* **Dashed blue lines**: the upper and lower process limits. They show the
  range we would expect the measure to stay within if nothing has changed.
  They are worked out from how much the value usually moves from one period to
  the next, not from a fixed percentage, so a measure that normally jumps
  around has wider limits.
* **Dashed yellow line**: the target, when the measure has one.

## The dots

* **Grey**: normal variation. Nothing unusual is happening.
* **Blue**: an unusual change in the **better** direction (improvement).
* **Orange**: an unusual change in the **worse** direction (concern).

The colour depends only on whether higher or lower is better. Meeting or
missing the target does not change it.

Hover over any dot to see its date, value, average and limits, and which rule
it triggered.

## When is a change "unusual"?

A dot turns blue or orange when any one of these rules is met:

1. **Outside the limits**: a single point above the upper limit or below the
   lower limit.
2. **Shift**: 8 or more points in a row all above, or all below, the average.
3. **Trend**: 8 or more points in a row each higher than the last, or each
   lower than the last.
4. **Two out of three far from the average**: 2 out of 3 points in a row are
   in the outer third of the gap between the average and a limit, or beyond
   the limit, with all 3 on the same side of the average.

The shift and the trend always use the same number of points. When the limits
are reset (see Rebasing), the counting starts again.

If a dot breaks more than one rule, the trend decides its colour. For example,
a high point that is part of a falling run is blue when lower is better.

## The icons under the chart

* **Arrow in a grey circle**: whether higher or lower is better for this
  measure.
* **Variation icon**: this describes the **latest** point only. A grey wavy
  line means the latest point shows normal variation. A blue arrow means it is
  an unusual change for the better; an orange arrow means it is a concern. The
  arrow points up for a high value and down for a low value.
* **Assurance icon** (only when there is a target):
  * **Blue tick**: the target sits outside the limits on the good side, so the
    measure will consistently meet it if nothing changes.
  * **Orange cross**: the target sits outside the limits on the bad side, so
    the measure will consistently miss it unless something changes.
  * **Yellow question mark**: the target sits between the limits, so the
    measure will sometimes meet it and sometimes not, purely by chance.
* **Green tick**: the chart follows the Making Data Count method. It turns grey
  if, for example, there are fewer than 15 points.

## Rebasing

When a measure moves to a new level and stays there, the old average and limits
no longer describe it, so they are reset (rebased):

* The first average and limits come from the first **15 points** (the
  baseline).
* A reset is considered when **8 points in a row** sit on one side of the
  average.
* The reset only happens once the new level has lasted a full set of
  **21 points** without going back. The new average and limits come from
  those 21 points.
* Earlier limits never change when new data arrives.

A dashed vertical line marks each reset. The last calculated limits are
carried forward at the same strength.

## Selecting dates

Click a date on the horizontal axis, or drag across the axis to select a range
of displayed periods. You can also click a dot or draw around dots in the chart.

## Rare events (t-charts)

For rare events, such as serious incidents, a t-chart plots the **number of
days between one event and the next** instead of a count per day. A higher dot
means a longer gap between events.

## Things to keep in mind

* At least 15 points are needed for reliable limits. The chart warns you when
  there are fewer.
* An unusual dot tells you something has changed. It does not tell you why.
  Talk to the service before drawing conclusions.
* Missing a target on a single day or week is not a signal on its own. Look
  at the icons and the pattern over time.
