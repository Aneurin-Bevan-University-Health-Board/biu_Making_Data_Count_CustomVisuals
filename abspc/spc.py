"""
spc.py
======
Core Statistical Process Control calculations following the NHS Making Data
Count (MDC) methodology.  Rules are aligned with the NHSRplotthedots R
package (https://github.com/nhs-r-community/NHSRplotthedots).

Supported chart types
---------------------
* ``"XmR"``  – Individuals / moving-range chart
* ``"p"``    – Proportion chart  (requires ``subgroup_sizes`` column)
* ``"u"``    – Counts-per-unit chart (requires ``subgroup_sizes`` column)
* ``"c"``    – Counts in a fixed population
* ``"t"``    – Time-between rare events (Nelson Y^(1/3.6) transformation)
* ``"g"``    – Opportunities-between rare events (geometric distribution)
* ``"run"``  – Basic run chart (median centre line, no control limits)

NHS MDC Special-Cause rules implemented (SPC charts)
------------------------------------------------------
1. **Rule 1 – Astronomical point**: a single value outside the 3-sigma
   process control limits (UCL / LCL).
2. **Rule 2 – Shift**: **eight** or more consecutive points all above *or*
   all below the centre line (mean).
3. **Rule 3 – Trend**: **eight** or more consecutive points all going up *or*
   all going down.
4. **Rule 4 – Two-in-three**: two out of three consecutive points beyond the
    2-sigma warning limits, with all three on the same side of the centre line.

The shift and trend rules share one run length (``shift_points``, default 8).

Run-chart signals (run chart only)
-----------------------------------
* **Shift**: eight or more consecutive points on the same side of the median.
* **Trend**: eight or more consecutive points all increasing *or* all
  decreasing.

NHS Colour scheme
-----------------
* NHS Blue        ``#005EB8``  – mean line, improvement points
* NHS Dark Blue   ``#003087``  – control-limit lines
* NHS Orange      ``#ED8B00``  – concern points
* Grey            ``#768692``  – common-cause points
* NHS Warm Yellow ``#FFB81C``  – optional target line
* Light Blue      ``#41B6E6``  – optional shading (tolerance band)
* Pale Grey       ``#E8EDEE``  – optional shading (tolerance band)
"""

from __future__ import annotations

import numpy as np
import pandas as pd

from .utils import validate_data

# ---------------------------------------------------------------------------
# NHS colour constants
# ---------------------------------------------------------------------------
NHS_BLUE = "#005EB8"
NHS_DARK_BLUE = "#003087"
NHS_ORANGE = "#ED8B00"
NHS_GREY = "#768692"
NHS_WARM_YELLOW = "#FFB81C"
NHS_LIGHT_BLUE = "#41B6E6"
NHS_PALE_GREY = "#E8EDEE"
NHS_PURPLE = "#6424E2"
NHS_LIGHT_GREY = "#A2ADB5"

# Colour assigned to each point category
COLOUR_COMMON_CAUSE = NHS_GREY
COLOUR_IMPROVEMENT = NHS_BLUE
COLOUR_CONCERN = NHS_ORANGE

# Minimum number of data points recommended for reliable SPC analysis
SPC_MIN_DATA_POINTS = 15

# Run length for both the shift rule and the trend rule
DEFAULT_SHIFT_POINTS = 8

# ---------------------------------------------------------------------------
# Public API
# ---------------------------------------------------------------------------


def _normalise_chart_type(chart_type: str) -> str:
    key = chart_type.strip().lower()
    if key.endswith("chart"):
        key = key[:-5].strip().rstrip("-_").strip()
    aliases = {"i": "xmr", "p'": "pprime", "p-prime": "pprime", "p_prime": "pprime",
               "u'": "uprime", "u-prime": "uprime", "u_prime": "uprime"}
    return aliases.get(key, key)


def _assume_denominator(data: pd.DataFrame, chart_type: str, subgroup_col: str | None,
                        numerator_col: str | None = None):
    if (not isinstance(data, pd.DataFrame) or chart_type not in {"p", "pprime", "u", "uprime"} or numerator_col is not None
            or (subgroup_col is not None and subgroup_col in data.columns)):
        return data, subgroup_col, None
    name = "__abspc_assumed_denominator"
    while name in data.columns:
        name += "_"
    assumed = 100 if chart_type in {"p", "pprime"} else 1
    result = data.copy()
    result[name] = assumed
    return result, name, assumed


def event_counts_to_intervals(
    data: pd.DataFrame,
    value_col: str = "value",
    period_col: str | None = None,
) -> pd.DataFrame:
    """Convert event counts per period to time-between-event observations.

    Date and numeric periods produce intervals in days; other labels use row
    positions. The returned rows correspond to the later event in each pair.
    """
    counts = pd.to_numeric(data[value_col], errors="coerce").to_numpy(dtype=float)
    invalid = ~np.isfinite(counts) | (counts < 0) | (counts != np.floor(counts))
    if invalid.any():
        pos = int(np.flatnonzero(invalid)[0])
        label = data[period_col].iloc[pos] if period_col else data.index[pos]
        raise ValueError(f"A t-chart needs whole non-negative event counts; {label} has {data[value_col].iloc[pos]}.")
    if period_col is not None:
        if period_col == value_col:
            raise ValueError("period_col and value_col must be different")
        periods = data[period_col]
    elif isinstance(data.index, pd.DatetimeIndex):
        periods = pd.Series(data.index, index=data.index)
    else:
        periods = None

    if periods is None:
        positions = np.arange(len(data), dtype=float)
        unit = "periods"
    elif pd.api.types.is_numeric_dtype(periods):
        positions = periods.to_numpy(dtype=float)
        unit = "days"
    else:
        dates = (pd.to_datetime(periods, errors="coerce")
             if pd.api.types.is_datetime64_any_dtype(periods)
             else pd.to_datetime(periods, format="%Y-%m-%d", errors="coerce"))
        if dates.notna().all():
            positions = dates.to_numpy().astype("datetime64[ns]").astype("int64") / 86400e9
            unit = "days"
        else:
            positions = np.arange(len(data), dtype=float)
            unit = "periods"

    if not np.isfinite(positions).all() or np.any(np.diff(positions) < 0):
        raise ValueError("t-chart periods must be finite and in ascending order")
    event_rows = np.repeat(np.arange(len(data)), counts.astype(int))
    if len(event_rows) < 2:
        raise ValueError("A t-chart needs at least two events.")
    result = data.iloc[event_rows[1:]].copy()
    result[value_col] = np.diff(positions[event_rows])
    result.attrs["interval_unit"] = unit
    return result


def calculate_control_limits(
    data: pd.DataFrame,
    chart_type: str,
    value_col: str = "value",
    subgroup_col: str | None = "subgroup_size",
    numerator_col: str | None = None,
) -> pd.DataFrame:
    """Calculate mean and 3-sigma process control limits.

    Parameters
    ----------
    data : pd.DataFrame
        Input data.  Must contain at least the column specified by
        *value_col*.  For ``"p"`` and ``"u"`` charts it must also contain
        the column specified by *subgroup_col* (default ``"subgroup_size"``).
        Alternatively, supply *numerator_col* together with *subgroup_col* for
        ``"p"`` charts where ``value`` is the raw numerator count rather than
        the pre-computed proportion.
    chart_type : str
        One of ``"XmR"``, ``"p"``, ``"u"``, ``"c"``, ``"t"``, ``"g"``, ``"run"``.
        ``"i"`` / ``"I"`` are accepted as aliases of ``"XmR"`` (an Individuals
        chart is mathematically identical to an XmR chart) and are normalised
        to ``"xmr"`` internally.
    value_col : str, optional
        Name of the column containing the measured values (default
        ``"value"``).
    subgroup_col : str or None, optional
        Name of the column containing subgroup / denominator sizes.  Required
        for ``"p"`` and ``"u"`` charts.  Defaults to ``"subgroup_size"``
        (ignored for ``"XmR"``, ``"c"``, and ``"run"``).
    numerator_col : str or None, optional
        When provided for ``"p"`` charts, *value_col* is treated as the
        denominator and *numerator_col* as the count of events.  The
        proportion is then computed as ``numerator / value``.

    Returns
    -------
    pd.DataFrame
        A copy of *data* with additional columns:

        * ``mean``  – centre line (constant or per-point where varying
          subgroup sizes are used); for ``"run"`` charts this is the median.
        * ``ucl``   – upper control limit (absent for ``"run"`` charts)
        * ``lcl``   – lower control limit (absent for ``"run"`` charts)
        * ``uwl``   – upper warning limit at 2-sigma (absent for ``"run"``)
        * ``lwl``   – lower warning limit at 2-sigma (absent for ``"run"``)

    Raises
    ------
    ValueError
        If *chart_type* is not one of the supported types.
    """
    chart_type = _normalise_chart_type(chart_type) if chart_type else chart_type
    _SUPPORTED = {"xmr", "p", "pprime", "u", "uprime", "c", "t", "g", "run"}
    if chart_type not in _SUPPORTED:
        raise ValueError(
            f"Unsupported chart_type '{chart_type}'. "
            f"Must be one of: {sorted(_SUPPORTED)}"
        )

    # When numerator_col is provided for a p-chart, value_col is the denominator
    # (subgroup size), so validate it as the subgroup column.
    if chart_type == "run":
        validate_data(data, "xmr", value_col=value_col, subgroup_col=None)
    elif chart_type in {"p", "pprime"} and numerator_col is not None:
        validate_data(
            data,
            "p",
            value_col=numerator_col,
            subgroup_col=value_col,
        )
    else:
        validation_type = {"pprime": "p", "uprime": "u"}.get(chart_type, chart_type)
        validate_data(data, validation_type, value_col=value_col, subgroup_col=subgroup_col)

    result = data.copy()

    if chart_type == "xmr":
        result = _calc_xmr(result, value_col)
    elif chart_type in {"p", "pprime"}:
        result = _calc_p(result, value_col, subgroup_col, numerator_col, laney=chart_type == "pprime")
    elif chart_type in {"u", "uprime"}:
        result = _calc_u(result, value_col, subgroup_col, laney=chart_type == "uprime")
    elif chart_type == "c":
        result = _calc_c(result, value_col)
    elif chart_type == "t":
        result = _calc_t(result, value_col)
    elif chart_type == "g":
        result = _calc_g(result, value_col)
    elif chart_type == "run":
        result = _calc_run(result, value_col)

    if chart_type != "run" and "uzc" not in result.columns:
        result["uzc"] = result["mean"] + (result["ucl"] - result["mean"]) / 3
        result["lzc"] = result["mean"] - (result["mean"] - result["lcl"]) / 3

    # Ensure LCL is non-negative for count / proportion charts
    if chart_type in {"p", "pprime", "u", "uprime", "c", "t", "g"}:
        result["lcl"] = result["lcl"].clip(lower=0)
        result["lwl"] = result["lwl"].clip(lower=0)
        result["lzc"] = result["lzc"].clip(lower=0)

    return result


def detect_special_causes(
    result: pd.DataFrame,
    value_col: str = "value",
    mean_col: str = "mean",
    ucl_col: str = "ucl",
    lcl_col: str = "lcl",
    uwl_col: str = "uwl",
    lwl_col: str = "lwl",
    shift_points: int = DEFAULT_SHIFT_POINTS,
) -> pd.DataFrame:
    """Detect special-cause variation using NHS MDC rules.

    Four rules are applied (aligned with NHSRplotthedots / NHS MDC):

    * **Rule 1** – astronomical point: value outside 3-sigma control limits.
    * **Rule 2** – shift: ≥ *shift_points* consecutive points on the same
      side of the mean.
    * **Rule 3** – trend: ≥ *shift_points* consecutive points all increasing
      *or* all decreasing.
        * **Rule 4** – two-in-three: two out of three consecutive points beyond
            the warning limits, with all three on the same side of the mean.
      Only applied when *uwl_col* / *lwl_col* are present in *result*.

    Parameters
    ----------
    result : pd.DataFrame
        Output from :func:`calculate_control_limits` containing at least the
        columns *value_col*, *mean_col*, *ucl_col*, *lcl_col*.
    value_col : str, optional
        Name of the values column (default ``"value"``).
    mean_col : str, optional
        Name of the mean / centre-line column (default ``"mean"``).
    ucl_col : str, optional
        Name of the UCL column (default ``"ucl"``).
    lcl_col : str, optional
        Name of the LCL column (default ``"lcl"``).
    uwl_col : str, optional
        Name of the upper warning-limit column (default ``"uwl"``).  Rule 4
        is skipped when this column is absent.
    lwl_col : str, optional
        Name of the lower warning-limit column (default ``"lwl"``).  Rule 4
        is skipped when this column is absent.
    shift_points : int, optional
        Run length for both the shift and the trend rule (default 8).

    Returns
    -------
    pd.DataFrame
        A copy of *result* with additional boolean columns:

        * ``rule1`` – point is outside control limits
        * ``rule2`` – point is part of a run on one side of the mean
        * ``rule3`` – point is part of a run trend (up or down)
        * ``rule4`` – point is part of a 2-in-3 warning-zone cluster
          (only set when warning limits are present)
        * ``special_cause`` – True if **any** rule is triggered
    """
    _check_count("shift_points", shift_points, 2)
    df = result.copy()
    values = df[value_col].to_numpy(dtype=float)
    mean = df[mean_col].to_numpy(dtype=float)
    ucl = df[ucl_col].to_numpy(dtype=float)
    lcl = df[lcl_col].to_numpy(dtype=float)

    rule1 = _rule1_astronomical(values, ucl, lcl)
    phases = df["rebase_phase"].to_numpy() if "rebase_phase" in df.columns else None
    rule2 = _rule2_shift(values, mean, run_length=shift_points, phases=phases)
    trend_up, trend_down = _trend_directions(values, shift_points, phases)
    rule3 = trend_up | trend_down

    df["rule1"] = rule1
    df["rule2"] = rule2
    df["rule3"] = rule3
    df["trend_up"] = trend_up
    df["trend_down"] = trend_down

    has_warning_limits = uwl_col in df.columns and lwl_col in df.columns
    if has_warning_limits:
        uwl = df[uwl_col].to_numpy(dtype=float)
        lwl = df[lwl_col].to_numpy(dtype=float)
        rule4 = _rule4_two_in_three(values, mean, ucl, lcl, uwl, lwl)
        df["rule4"] = rule4
        df["special_cause"] = rule1 | rule2 | rule3 | rule4
    else:
        df["special_cause"] = rule1 | rule2 | rule3

    return df


def determine_point_colours(
    result: pd.DataFrame,
    value_col: str = "value",
    mean_col: str = "mean",
    ucl_col: str = "ucl",
    lcl_col: str = "lcl",
    improvement_direction: str | None = "high",
    target: float | None = None,
) -> list[str]:
    """Determine the NHS MDC colour for every data point.

    Parameters
    ----------
    result : pd.DataFrame
        Output from :func:`detect_special_causes` which must contain the
        boolean flag columns ``rule1``, ``rule2``, ``rule3``,
        ``special_cause``.
    value_col : str, optional
        Column containing measured values (default ``"value"``).
    mean_col : str, optional
        Column containing the centre line (default ``"mean"``).
    ucl_col : str, optional
        Column containing the UCL (default ``"ucl"``).
    lcl_col : str, optional
        Column containing the LCL (default ``"lcl"``).
    improvement_direction : str, optional
        ``"high"`` if higher values are better, ``"low"`` if lower values are
        better, or ``None`` for neutral plain SPC colours.
        Defaults to ``"high"``.
    target : float or None, optional
        Retained for compatibility. Targets do not affect point colours.

    Returns
    -------
    list of str
        A list of hex colour strings, one per row in *result*.

    Raises
    ------
    ValueError
        If *improvement_direction* is not ``"high"`` or ``"low"``.
    """
    if improvement_direction not in {"high", "low", None}:
        raise ValueError(
            "improvement_direction must be 'high' or 'low', "
            f"got '{improvement_direction}'"
        )

    required_cols = {"rule1", "rule2", "rule3", "special_cause"}
    missing = required_cols - set(result.columns)
    if missing:
        raise ValueError(
            f"result is missing columns: {missing}.  "
            "Run detect_special_causes() first."
        )

    values = result[value_col].to_numpy(dtype=float)
    mean = result[mean_col].to_numpy(dtype=float)
    special_cause = result["special_cause"].to_numpy(dtype=bool)

    colours = []
    for i in range(len(values)):
        if not special_cause[i]:
            colours.append(NHS_LIGHT_GREY if improvement_direction is None else COLOUR_COMMON_CAUSE)
            continue
        if improvement_direction is None:
            colours.append(NHS_PURPLE)
            continue
        side = _signal_side(result, values, mean, i)
        is_improvement = side == "both" or side == improvement_direction
        colours.append(COLOUR_IMPROVEMENT if is_improvement else COLOUR_CONCERN)

    return colours


def detect_run_chart_signals(
    result: pd.DataFrame,
    value_col: str = "value",
    median_col: str = "mean",
    shift_points: int = DEFAULT_SHIFT_POINTS,
) -> pd.DataFrame:
    """Detect signals in a run chart using NHS MDC run-chart rules.

    Two rules are applied against the **median** centre line:

    * **Run shift**: ≥ *shift_points* consecutive points on the same side of
      the median.
    * **Run trend**: ≥ *shift_points* consecutive points all increasing *or*
      all decreasing.

    Parameters
    ----------
    result : pd.DataFrame
        Output from :func:`calculate_control_limits` with ``chart_type="run"``.
        Must contain *value_col* and *median_col* (default ``"mean"``).
    value_col : str, optional
        Name of the values column (default ``"value"``).
    median_col : str, optional
        Name of the median / centre-line column (default ``"mean"``).
    shift_points : int, optional
        Run length for both the shift and the trend rule (default 8).

    Returns
    -------
    pd.DataFrame
        A copy of *result* with additional boolean columns:

        * ``run_shift``  – point is part of a *shift_points*+ run on one side of the median
        * ``run_trend``  – point is part of a *shift_points*+ consecutive up/down trend
        * ``run_signal`` – True if **either** rule is triggered
    """
    _check_count("shift_points", shift_points, 2)
    df = result.copy()
    values = df[value_col].to_numpy(dtype=float)
    median = df[median_col].to_numpy(dtype=float)

    phases = df["rebase_phase"].to_numpy() if "rebase_phase" in df.columns else None
    run_shift = _rule2_shift(values, median, run_length=shift_points, phases=phases)
    trend_up, trend_down = _trend_directions(values, shift_points, phases)
    run_trend = trend_up | trend_down

    df["run_shift"] = run_shift
    df["run_trend"] = run_trend
    df["trend_up"] = trend_up
    df["trend_down"] = trend_down
    df["run_signal"] = run_shift | run_trend
    df["rule1"] = False
    df["rule2"] = run_shift
    df["rule3"] = run_trend
    df["special_cause"] = df["run_signal"]

    return df


def rebase_control_limits(
    data: pd.DataFrame,
    chart_type: str,
    improvement_direction: str | None = "high",
    value_col: str = "value",
    subgroup_col: str | None = "subgroup_size",
    numerator_col: str | None = None,
    min_phase_length: int = 8,
    rebase_on: str = "improvement",
    baseline: int = 15,
    method: str = "stable_shift",
    period_min: int = 21,
    baseline_length: int | None = None,
    shift_rule_threshold: int = 8,
) -> pd.DataFrame:
    """Calculate control limits, re-establishing them when the process shifts.

    Two methods are available:

    ``"stable_shift"`` (default) – the Stable Shift Algorithm of Woodcock,
    O'Connor & Bell (BMJ Qual Saf 2025, doi:10.1136/bmjqs-2025-019263), as
    implemented in the R package *autospc*:

    1. The first limits are calculated from the first *baseline_length*
    points (default *baseline*, 15) and extended over later data.
    2. A run of *shift_rule_threshold* or more points on one side of the
       prevailing centre line, starting after the current calculation period,
       triggers *candidate* limits calculated from the first *period_min*
       points of that run.
    3. The candidate is **rejected** if a run of *shift_rule_threshold* or
       more in the opposite direction (against the candidate centre line)
       starts within the candidate period — even if it only reaches the
       threshold afterwards.  The search moves on to the next shift.
    4. The algorithm **stops and waits for more data** if the candidate
       period ends in an unfinished opposite-side run that could still become
       such a reversion.
    5. Otherwise the candidate is accepted: its limits are fixed to its own
       *period_min* points and extended forwards, so adding data never
       changes earlier limits ("no regrets").

    A shift in either direction can re-establish limits, so *rebase_on* and
    *min_phase_length* are ignored.  Series shorter than
    *period_min* get a single set of limits from all their points.

    ``"legacy"`` – the earlier abspc behaviour: limits are recalculated from
    the start of each *min_phase_length*-point shift (in the *rebase_on*
    direction, at least *baseline* points into the first phase and
    *min_phase_length* points into later ones) to the end of the data.

    Parameters
    ----------
    data : pd.DataFrame
        Input data — same requirements as :func:`calculate_control_limits`.
    chart_type : str
        One of ``"XmR"``, ``"p"``, ``"u"``, ``"c"``, ``"t"``, ``"g"``
        (case-insensitive).  ``"i"`` / ``"I"`` are accepted as aliases of
        ``"XmR"`` and normalised to ``"xmr"`` internally.  ``"run"`` is not
        supported.
    improvement_direction : str, optional
        ``"high"`` (default) or ``"low"`` — direction in which improvement
        lies.
    value_col : str, optional
        Column containing measured values (default ``"value"``).
    subgroup_col : str or None, optional
        Column containing subgroup sizes (required for ``"p"`` and ``"u"``).
    numerator_col : str or None, optional
        For ``"p"`` charts: column with event counts when *value_col* is the
        denominator.
    min_phase_length : int, optional
        Legacy only.  Consecutive points on one side of the mean required to
        trigger a rebase (default ``8``).
    rebase_on : str, optional
        Legacy only.  ``"improvement"`` (default), ``"worsening"`` or
        ``"any"`` — which direction of shift triggers a rebase.
    baseline : int, optional
        First calculation period for stable shift, or the minimum points
        before the first legacy rebase (default ``15``).
    method : str, optional
        ``"stable_shift"`` (default) or ``"legacy"``.
    period_min : int, optional
        Stable shift only.  Minimum points used to calculate a set of limits
        (default ``21``; ``24`` is recommended for monthly data).
    baseline_length : int or None, optional
        Stable shift only.  Overrides *baseline* for the first period.
    shift_rule_threshold : int, optional
        Stable shift only.  Run length that counts as a shift (default ``8``).

    Returns
    -------
    pd.DataFrame
        A copy of *data* with the usual ``mean``, ``ucl``, ``lcl``,
        ``uwl``, ``lwl`` columns (per phase) plus:

        * ``rebase_phase`` – integer phase index (0 = first set of limits).
        * ``in_calculation_period`` – True where the point was used to
          calculate its phase's limits, False where the limits are extended
          over it.

        For ``"stable_shift"`` the decisions taken are listed in
        ``result.attrs["rebase_log"]``.

    Raises
    ------
    ValueError
        If *chart_type* is ``"run"``, *improvement_direction*, *rebase_on*
        or *method* is invalid, or a count argument is out of range.
    """
    chart_type_key = _normalise_chart_type(chart_type) if chart_type else chart_type
    chart_type = chart_type_key
    if chart_type_key == "run":
        raise ValueError(
            "Auto-rebasing is not supported for run charts.  "
            "Use chart_type one of 'xmr', 'p', 'u', 'c', 't', 'g'."
        )
    if improvement_direction not in {"high", "low", None}:
        raise ValueError(
            "improvement_direction must be 'high' or 'low', "
            f"got '{improvement_direction}'"
        )
    if rebase_on not in {"improvement", "worsening", "any"}:
        raise ValueError(
            "rebase_on must be one of 'improvement', 'worsening', 'any', "
            f"got '{rebase_on}'"
        )
    if isinstance(baseline, bool) or not isinstance(baseline, (int, np.integer)) or baseline < 0:
        raise ValueError(
            f"baseline must be a non-negative integer, got '{baseline}'"
        )
    if method not in REBASE_METHODS:
        raise ValueError(
            f"method must be one of {REBASE_METHODS}, got '{method}'"
        )
    if method == "legacy" and improvement_direction is None and rebase_on != "any":
        raise ValueError("legacy directional rebasing requires an improvement_direction")
    _check_count("period_min", period_min, 2)
    _check_count("shift_rule_threshold", shift_rule_threshold, 2)
    if baseline_length is not None:
        _check_count("baseline_length", baseline_length, 2)
    elif method == "stable_shift" and baseline == 1:
        raise ValueError("baseline must be 0 or an integer >= 2 for stable shift")

    limit_kwargs = dict(
        chart_type=chart_type,
        value_col=value_col,
        subgroup_col=subgroup_col,
        numerator_col=numerator_col,
    )

    if method == "legacy":
        return _rebase_legacy(
            data, limit_kwargs, improvement_direction or "high",
            min_phase_length, rebase_on, baseline,
        )
    return _rebase_stable_shift(
        data, limit_kwargs, chart_type_key,
        period_min, baseline_length if baseline_length is not None else (baseline or period_min),
        shift_rule_threshold,
    )


REBASE_METHODS = ("stable_shift", "legacy")


def _check_count(name: str, value, minimum: int) -> None:
    if isinstance(value, bool) or not isinstance(value, (int, np.integer)) or value < minimum:
        raise ValueError(f"{name} must be an integer >= {minimum}, got '{value}'")


def _rebase_stable_shift(
    data: pd.DataFrame,
    limit_kwargs: dict,
    chart_type: str,
    period_min: int,
    baseline_length: int,
    shift_rule_threshold: int,
) -> pd.DataFrame:
    """Stable Shift Algorithm — see :func:`rebase_control_limits`."""
    value_col = limit_kwargs["value_col"]
    numerator_col = limit_kwargs["numerator_col"]

    # Full-series pass converts counts to proportions / rates exactly once,
    # so every period works on the plotted scale.
    result = calculate_control_limits(data, **limit_kwargs)
    values = result[value_col].to_numpy(dtype=float)

    is_denominator_chart = chart_type in {"p", "pprime", "u", "uprime"}
    # Re-detecting counts on a short slice could misread them, so slices of
    # the already-converted series are used (except numerator_col p charts,
    # whose raw columns are unambiguous).
    source = data if (numerator_col is not None or not is_denominator_chart) else result

    cache: dict[tuple[int, int], pd.DataFrame] = {}

    def limits_for(start: int, stop: int) -> pd.DataFrame:
        key = (start, stop)
        if key not in cache:
            subset = source.iloc[start:stop].reset_index(drop=True)
            if chart_type in {"u", "uprime"} and numerator_col is None:
                cache[key] = _calc_u(subset.copy(), value_col, limit_kwargs["subgroup_col"],
                                     laney=chart_type == "uprime", already_scaled=True)
            else:
                cache[key] = calculate_control_limits(subset, **limit_kwargs)
        return cache[key]

    periods, log = _stable_shift_periods(
        values,
        lambda start, stop: float(limits_for(start, stop)["mean"].iloc[0]),
        period_min, baseline_length, shift_rule_threshold,
    )

    n = len(result)
    phase_col = np.zeros(n, dtype=int)
    in_calc = np.zeros(n, dtype=bool)
    starts = [start for start, _ in periods] + [n]
    if is_denominator_chart:
        size_col = value_col if numerator_col is not None else limit_kwargs["subgroup_col"]
        sizes = data[size_col].to_numpy(dtype=float)

    for phase, (calc_start, calc_stop) in enumerate(periods):
        rows = slice(starts[phase], starts[phase + 1])
        phase_col[rows] = phase
        in_calc[calc_start:calc_stop] = True
        calc = limits_for(calc_start, calc_stop)

        if is_denominator_chart:
            # Per-point limits from the period's centre line and each point's own size
            centre = float(calc["mean"].iloc[0])
            spread = centre * (1 - centre) if chart_type in {"p", "pprime"} else centre
            sigma = np.sqrt(spread / sizes[rows]) * calc.attrs.get("sigma_z", 1.0)
            result.iloc[rows, result.columns.get_loc("mean")] = centre
            for col, k in (("ucl", 3), ("lcl", -3), ("uwl", 2), ("lwl", -2), ("uzc", 1), ("lzc", -1)):
                limit = centre + k * sigma
                if k < 0:
                    limit = np.clip(limit, 0, None)
                result.iloc[rows, result.columns.get_loc(col)] = limit
        else:
            for col in ("mean", "ucl", "lcl", "uwl", "lwl", "uzc", "lzc"):
                result.iloc[rows, result.columns.get_loc(col)] = calc[col].iloc[0]

    result["rebase_phase"] = phase_col
    result["in_calculation_period"] = in_calc
    result.attrs["rebase_log"] = log
    return result


def _stable_shift_periods(
    values: np.ndarray,
    centre_of,
    period_min: int,
    baseline_length: int,
    threshold: int,
) -> tuple[list[tuple[int, int]], list[str]]:
    """Return the calculation periods ``[(start, stop), ...]`` and a decision log.

    *centre_of(start, stop)* gives the centre line of limits calculated from
    ``values[start:stop]``.
    """
    n = len(values)
    if n < period_min:
        return [(0, n)], [
            f"Fewer than {period_min} points: one set of limits from all {n} points."
        ]

    base = min(baseline_length, n)
    periods = [(0, base)]
    log = [f"Limits established from points 1-{base}."]
    centre = centre_of(0, base)
    counter = base

    while True:
        if n - counter < period_min:
            log.append("Insufficient remaining data to re-establish limits.")
            break

        sides = _run_sides(values, centre)
        runs = _forward_run_lengths(sides)
        hits = np.nonzero(runs[counter:] >= threshold)[0]
        if not hits.size:
            log.append("No further shift rule breaks.")
            break

        start = counter + int(hits[0])
        if n - start < period_min:
            log.append(
                f"Shift at point {start + 1}, but fewer than {period_min} points "
                "remain to form new limits."
            )
            break

        direction = sides[start]
        stop = start + period_min
        candidate_centre = centre_of(start, stop)
        cand_sides = _run_sides(values, candidate_centre)
        cand_runs = _forward_run_lengths(cand_sides)
        window = slice(start, stop)
        # Runs are measured into later data, so overhanging reversions count
        opposing = (cand_sides[window] == -direction) & (cand_runs[window] >= threshold)
        if opposing.any():
            log.append(
                f"Shift at point {start + 1} rejected: it reverts within the "
                "candidate period."
            )
            counter = start + 1
            continue

        last = stop - 1
        if cand_sides[last] == -direction:
            run_start = last
            while run_start > start and cand_sides[run_start - 1] == cand_sides[last]:
                run_start -= 1
            if run_start + cand_runs[run_start] >= n:
                log.append(
                    f"Shift at point {start + 1} not yet confirmed: the final run of "
                    "the candidate period could still become a reversion. "
                    "Waiting for more data."
                )
                break

        periods.append((start, stop))
        log.append(
            f"Shift at point {start + 1} accepted: limits re-established from "
            f"points {start + 1}-{stop}."
        )
        centre = candidate_centre
        counter = stop

    return periods, log


def _run_sides(values: np.ndarray, centre: float) -> np.ndarray:
    """+1 above, -1 below, 0 on the centre line or missing (which ends a run)."""
    sides = np.sign(values - centre)
    sides[np.isnan(sides)] = 0
    return sides.astype(int)


def _forward_run_lengths(sides: np.ndarray) -> np.ndarray:
    """Length of the same-side run starting at each point and running forwards."""
    n = len(sides)
    out = np.zeros(n, dtype=int)
    for i in range(n - 1, -1, -1):
        if sides[i] == 0:
            continue
        out[i] = out[i + 1] + 1 if i + 1 < n and sides[i + 1] == sides[i] else 1
    return out


def _rebase_legacy(
    data: pd.DataFrame,
    limit_kwargs: dict,
    improvement_direction: str,
    min_phase_length: int,
    rebase_on: str,
    baseline: int,
) -> pd.DataFrame:
    """Earlier abspc rebasing — see :func:`rebase_control_limits`."""
    value_col = limit_kwargs["value_col"]

    # Baseline limits over the full dataset
    result = calculate_control_limits(data, **limit_kwargs)
    result["rebase_phase"] = 0

    phase = 0
    phase_start = 0  # absolute row index where the current phase begins

    while True:
        phase_slice = result.iloc[phase_start:]
        values = phase_slice[value_col].to_numpy(dtype=float)
        mean_arr = phase_slice["mean"].to_numpy(dtype=float)

        rel_idx = _find_improvement_shift_start(
            values, mean_arr, improvement_direction, min_phase_length,
            # The baseline guards only the first set of limits; later phases
            # need just a full shift run of their own.
            rebase_on=rebase_on,
            min_start=baseline if phase == 0 else min_phase_length,
        )
        if rel_idx is None:
            break  # No further improvement detected in this phase
        if rel_idx == 0:
            break  # Shift starts at current phase boundary — no forward progress

        abs_rebase = phase_start + rel_idx
        remaining = len(data) - abs_rebase
        if remaining < min_phase_length:
            break  # Not enough data for a meaningful new phase

        # Recalculate the previous (now-closed) phase's limits using only its
        # own data.  Without this, baseline points retain the original
        # full-dataset mean and may be wrongly flagged as special-cause
        # against a centre line that was contaminated by the later shift.
        prev_phase_raw = data.iloc[phase_start:abs_rebase].reset_index(drop=True)
        if len(prev_phase_raw) >= 2:
            prev_phase_result = calculate_control_limits(prev_phase_raw, **limit_kwargs)
            for col in ("mean", "ucl", "lcl", "uwl", "lwl", "uzc", "lzc"):
                if col in prev_phase_result.columns:
                    result.iloc[
                        phase_start:abs_rebase, result.columns.get_loc(col)
                    ] = prev_phase_result[col].to_numpy()

        # Recalculate limits for the new phase using the original raw data
        new_phase_raw = data.iloc[abs_rebase:].reset_index(drop=True)
        new_phase_result = calculate_control_limits(new_phase_raw, **limit_kwargs)

        phase += 1
        # Write the new phase's limits back into the full result DataFrame
        for col in ("mean", "ucl", "lcl", "uwl", "lwl", "uzc", "lzc"):
            if col in new_phase_result.columns:
                result.iloc[
                    abs_rebase:, result.columns.get_loc(col)
                ] = new_phase_result[col].to_numpy()
        result.iloc[
            abs_rebase:, result.columns.get_loc("rebase_phase")
        ] = phase

        phase_start = abs_rebase

    # Every legacy phase is calculated from all of its own points
    result["in_calculation_period"] = True
    return result


def determine_variation_type(
    result: pd.DataFrame,
    value_col: str = "value",
    mean_col: str = "mean",
    improvement_direction: str | None = "high",
) -> str:
    """Determine the overall variation icon type for an SPC chart.

    Examines the latest point to classify the process into one of:

    * ``"improvement_high"`` – special cause improving, values significantly higher
    * ``"improvement_low"``  – special cause improving, values significantly lower
    * ``"concern_high"``     – special cause concerning, values significantly higher
    * ``"concern_low"``      – special cause concerning, values significantly lower
    * ``"common_cause"``     – no special-cause variation detected

    Parameters
    ----------
    result : pd.DataFrame
        Output from :func:`detect_special_causes`.
    value_col : str
        Column containing measured values.
    mean_col : str
        Column containing the centre line.
    improvement_direction : str
        ``"high"`` or ``"low"``.

    Returns
    -------
    str
        One of the variation type strings listed above.
    """
    if improvement_direction not in {"high", "low", None}:
        raise ValueError(
            "improvement_direction must be 'high' or 'low', "
            f"got '{improvement_direction}'"
        )

    if "special_cause" not in result.columns:
        return "common_cause"

    sc = result["special_cause"].to_numpy(dtype=bool)
    if not len(sc) or not sc[-1]:
        return "common_cause"

    values = result[value_col].to_numpy(dtype=float)
    mean = result[mean_col].to_numpy(dtype=float)

    last_sc_idx = len(sc) - 1
    side = _signal_side(result, values, mean, last_sc_idx)
    if improvement_direction is None:
        return "neither_low" if side == "low" else "neither_high"
    if side == "both" or side == improvement_direction:
        return "improvement_" + improvement_direction
    return "concern_" + side


def determine_assurance_type(
    result: pd.DataFrame,
    target: float | list[float] | np.ndarray | pd.Series | None,
    improvement_direction: str | None = "high",
    ucl_col: str = "ucl",
    lcl_col: str = "lcl",
) -> str:
    """Determine the assurance icon type for an SPC chart.

    Compares the target value against the control limits to classify whether
    the process will consistently meet the target:

    * ``"pass"``        – target is within the process capability on the
      favourable side; the process will consistently PASS the target.
    * ``"hit_or_miss"`` – target falls between UCL and LCL; the process
      may or may not meet the target.
    * ``"fail"``        – target is outside the process capability on the
      unfavourable side; the process will consistently FAIL the target.
    * ``"no_target"``   – no target is set; assurance cannot be determined.

    Parameters
    ----------
    result : pd.DataFrame
        Output from :func:`calculate_control_limits` (must contain UCL/LCL).
    target : float or None
        The target value. Returns ``"no_target"`` when ``None``.
    improvement_direction : str
        ``"high"`` or ``"low"``.
    ucl_col, lcl_col : str
        Column names for the upper and lower control limits.

    Returns
    -------
    str
        One of ``"pass"``, ``"hit_or_miss"``, ``"fail"``, or ``"no_target"``.
    """
    if isinstance(target, (list, tuple, np.ndarray, pd.Series)):
        target = target[-1] if len(target) and not isinstance(target, pd.Series) else (
            target.iloc[-1] if len(target) else None
        )
    if target is None or improvement_direction is None or not np.isfinite(target):
        return "no_target"

    if ucl_col not in result.columns or lcl_col not in result.columns:
        return "no_target"

    # Use the most recent phase's limits (last row)
    ucl = float(result[ucl_col].iloc[-1])
    lcl = float(result[lcl_col].iloc[-1])

    if improvement_direction == "high":
        # Higher is better: pass if target < LCL (all above target)
        if target <= lcl:
            return "pass"
        elif target >= ucl:
            return "fail"
        else:
            return "hit_or_miss"
    else:
        # Lower is better: pass if target > UCL (all below target)
        if target >= ucl:
            return "pass"
        elif target <= lcl:
            return "fail"
        else:
            return "hit_or_miss"


# ---------------------------------------------------------------------------
# Chart-specific helpers
# ---------------------------------------------------------------------------


def _calc_xmr(df: pd.DataFrame, value_col: str) -> pd.DataFrame:
    """XmR (individuals / moving-range) chart calculations.

    Uses the debiasing constant ``d2 = 1.128`` for subgroup size of 2.
    ``UCL = mean + 3 / d2 * mean_mr``  which simplifies to
    ``mean ± 2.66 * mean_mr``.

    Warning limits (2-sigma) use ``limitclose = 2/3 * 2.66 ≈ 1.77``,
    consistent with NHSRplotthedots.
    """
    values = df[value_col].to_numpy(dtype=float)
    mean_val = np.nanmean(values)
    moving_range = np.abs(np.diff(values))
    finite_ranges = moving_range[np.isfinite(moving_range)]
    mean_mr = float(finite_ranges.mean()) if len(finite_ranges) else 0.0

    # 3 / d2 ≈ 2.659, rounded to 2.66 in NHS MDC guidance
    d2 = 1.128
    sigma_multiplier = 3.0 / d2          # ≈ 2.66
    warn_multiplier = 2.0 * sigma_multiplier / 3.0  # ≈ 1.77

    df["mean"] = mean_val
    df["ucl"] = mean_val + sigma_multiplier * mean_mr
    df["lcl"] = mean_val - sigma_multiplier * mean_mr
    df["uwl"] = mean_val + warn_multiplier * mean_mr
    df["lwl"] = mean_val - warn_multiplier * mean_mr
    return df


def _calc_p(
    df: pd.DataFrame,
    value_col: str,
    subgroup_col: str | None,
    numerator_col: str | None,
    laney: bool = False,
) -> pd.DataFrame:
    """p-chart (proportion) calculations with varying subgroup sizes.

    *value_col* may contain either pre-computed proportions (values in
    ``[0, 1]``) or raw numerator counts (any value > 1, or integer dtype).
    Raw counts above 1 are auto-detected and converted to proportions using
    *subgroup_col* as the denominator so that points and limits are both
    plotted on the proportion scale.
    """
    if numerator_col is not None:
        # value_col is the denominator; numerator_col holds event counts
        n = df[value_col].to_numpy(dtype=float)
        numerator = df[numerator_col].to_numpy(dtype=float)
        p_i = numerator / n
        p_bar = np.nansum(numerator) / np.nansum(n)
        df[value_col] = p_i
    else:
        n = df[subgroup_col].to_numpy(dtype=float)
        raw = df[value_col].to_numpy(dtype=float)
        # Auto-detect raw counts: integer dtype or any value > 1 (proportions
        # cannot exceed 1). Convert to proportions using subgroup sizes.
        is_count = np.any(raw[~np.isnan(raw)] > 1.0)
        if is_count:
            p_i = raw / n
            p_bar = np.nansum(raw) / np.nansum(n)
            df[value_col] = p_i
        else:
            p_i = raw
            # Back-calculate totals from proportions and subgroup sizes
            p_bar = np.nansum(p_i * n) / np.nansum(n)

    sigma_i = np.sqrt(p_bar * (1 - p_bar) / n)
    sigma_z = _laney_sigma_z(p_i, p_bar, sigma_i) if laney else 1.0
    sigma_i = sigma_i * sigma_z
    df.attrs["sigma_z"] = sigma_z

    df["mean"] = p_bar
    df["ucl"] = p_bar + 3 * sigma_i
    df["lcl"] = p_bar - 3 * sigma_i
    df["uwl"] = p_bar + 2 * sigma_i
    df["lwl"] = p_bar - 2 * sigma_i

    return df


def _calc_u(
    df: pd.DataFrame,
    value_col: str,
    subgroup_col: str | None,
    laney: bool = False,
    already_scaled: bool = False,
) -> pd.DataFrame:
    """u-chart (counts per unit) calculations with varying subgroup sizes.

    *value_col* may contain either pre-computed rates (per-unit counts as
    floats) or raw event counts (integer dtype).  Raw counts are
    auto-detected and divided by *subgroup_col* so that points and limits
    are both plotted on the per-unit-rate scale.
    """
    n = df[subgroup_col].to_numpy(dtype=float)
    raw = df[value_col].to_numpy(dtype=float)

    # Auto-detect raw counts: integer dtype implies counts (rates are
    # generally fractional). Convert to per-unit rates.
    finite = raw[np.isfinite(raw)]
    is_count = not already_scaled and np.all(finite == np.floor(finite))
    if is_count:
        u_i = raw / n
        u_bar = np.nansum(raw) / np.nansum(n)
        df[value_col] = u_i
    else:
        u_i = raw
        u_bar = np.nansum(u_i * n) / np.nansum(n)

    sigma_i = np.sqrt(u_bar / n)
    sigma_z = _laney_sigma_z(u_i, u_bar, sigma_i) if laney else 1.0
    sigma_i = sigma_i * sigma_z
    df.attrs["sigma_z"] = sigma_z

    df["mean"] = u_bar
    df["ucl"] = u_bar + 3 * sigma_i
    df["lcl"] = u_bar - 3 * sigma_i
    df["uwl"] = u_bar + 2 * sigma_i
    df["lwl"] = u_bar - 2 * sigma_i
    return df


def _laney_sigma_z(values: np.ndarray, centre: float, sigma: np.ndarray) -> float:
    z = np.full(len(values), np.nan)
    np.divide(values - centre, sigma, out=z, where=sigma > 0)
    moving_ranges = np.abs(np.diff(z))
    moving_ranges = moving_ranges[np.isfinite(moving_ranges)]
    return max(float(moving_ranges.mean()) / 1.128, 1.0) if len(moving_ranges) else 1.0


def _calc_c(df: pd.DataFrame, value_col: str) -> pd.DataFrame:
    """c-chart (counts in fixed population) calculations."""
    values = df[value_col].to_numpy(dtype=float)
    c_bar = np.nanmean(values)
    sigma = np.sqrt(c_bar)

    df["mean"] = c_bar
    df["ucl"] = c_bar + 3 * sigma
    df["lcl"] = c_bar - 3 * sigma
    df["uwl"] = c_bar + 2 * sigma
    df["lwl"] = c_bar - 2 * sigma
    return df


def _calc_run(df: pd.DataFrame, value_col: str) -> pd.DataFrame:
    """Run chart calculations – median centre line only, no control limits."""
    values = df[value_col].to_numpy(dtype=float)
    median_val = float(np.nanmedian(values))
    df["mean"] = median_val
    return df


def _calc_t(df: pd.DataFrame, value_col: str) -> pd.DataFrame:
    """t-chart (time between rare events) calculations.

    Uses Nelson's transformation ``Y' = Y ** (1 / 3.6)`` to symmetrise the
    skewed distribution of times between rare events.  Standard XmR control
    limits are computed on the transformed scale and then back-transformed
    (raised to the power ``3.6``) so that limits and points are plotted on
    the original time scale.

    Reference: R. Lloyd, *Quality Health Care: A Guide to Developing and
    Using Indicators*, Chapter 9 (Shewhart charts for rare events) and
    L.S. Nelson (1994).
    """
    POW = 3.6
    values = df[value_col].to_numpy(dtype=float)
    if (values < 0).any():
        raise ValueError(
            "t-chart values represent times between events and must be >= 0"
        )

    transformed = np.power(values, 1.0 / POW)
    mean_t = np.nanmean(transformed)
    moving_range = np.abs(np.diff(transformed))
    mean_mr = np.nanmean(moving_range) if len(moving_range) else 0.0

    d2 = 1.128
    sigma_multiplier = 3.0 / d2          # ≈ 2.66
    warn_multiplier = 2.0 * sigma_multiplier / 3.0  # ≈ 1.77

    ucl_t = mean_t + sigma_multiplier * mean_mr
    lcl_t = mean_t - sigma_multiplier * mean_mr
    uwl_t = mean_t + warn_multiplier * mean_mr
    lwl_t = mean_t - warn_multiplier * mean_mr

    # Back-transform to the original time scale.  Negative transformed
    # limits map to 0 (times cannot be negative).
    def _back(x: float) -> float:
        if np.isnan(x):
            return float("nan")
        return float(np.power(x, POW)) if x > 0 else 0.0

    df["mean"] = _back(mean_t)
    df["ucl"] = _back(ucl_t)
    df["lcl"] = _back(lcl_t)
    df["uwl"] = _back(uwl_t)
    df["lwl"] = _back(lwl_t)
    df["uzc"] = _back(mean_t + sigma_multiplier / 3 * mean_mr)
    df["lzc"] = _back(mean_t - sigma_multiplier / 3 * mean_mr)
    return df


def _calc_g(df: pd.DataFrame, value_col: str) -> pd.DataFrame:
    """g-chart (opportunities between rare events) calculations.

    Treats the count between consecutive rare events as following a
    geometric distribution.  Standard formulas (Provost & Murray,
    *The Health Care Data Guide*; R. Lloyd, *QHC* Chapter 9):

    * centre line  ``CL = g_bar`` (mean opportunities between events)
    * standard deviation ``σ = sqrt(g_bar * (g_bar + 1))``
    * ``UCL = g_bar + 3σ`` ; ``LCL = max(0, g_bar - 3σ)`` (typically 0)

    Warning limits at 2σ are also returned (clipped to ≥ 0) to support
    NHS MDC Rule 4.
    """
    values = df[value_col].to_numpy(dtype=float)
    if (values < 0).any():
        raise ValueError(
            "g-chart values are non-negative counts of opportunities "
            "between rare events"
        )

    g_bar = np.nanmean(values)
    # Geometric-distribution standard deviation
    sigma = np.sqrt(g_bar * (g_bar + 1.0))

    lcl = max(g_bar - 3 * sigma, 0.0)
    lwl = max(g_bar - 2 * sigma, 0.0)

    df["mean"] = g_bar
    df["ucl"] = g_bar + 3 * sigma
    df["lcl"] = lcl
    df["uwl"] = g_bar + 2 * sigma
    df["lwl"] = lwl
    return df


# ---------------------------------------------------------------------------
# Special-cause rule helpers
# ---------------------------------------------------------------------------


def _rule1_astronomical(
    values: np.ndarray,
    ucl: np.ndarray,
    lcl: np.ndarray,
) -> np.ndarray:
    """Rule 1 – single point outside 3-sigma control limits."""
    return (values > ucl) | (values < lcl)


def _rule2_shift(
    values: np.ndarray,
    mean: np.ndarray,
    run_length: int = 8,
    phases: np.ndarray | None = None,
) -> np.ndarray:
    """Rule 2 – run of *run_length* consecutive points on the same side of mean."""
    n = len(values)
    flags = np.zeros(n, dtype=bool)
    above = values > mean
    below = values < mean

    for start in range(n - run_length + 1):
        end = start + run_length
        if phases is not None and not np.all(phases[start:end] == phases[start]):
            continue
        segment_above = above[start:end]
        segment_below = below[start:end]
        if segment_above.all() or segment_below.all():
            flags[start:end] = True

    return flags


def _trend_directions(
    values: np.ndarray,
    run_length: int,
    phases: np.ndarray | None = None,
) -> tuple[np.ndarray, np.ndarray]:
    n = len(values)
    up = np.zeros(n, dtype=bool)
    down = np.zeros(n, dtype=bool)
    diffs = np.diff(values)

    for start in range(n - run_length + 1):
        end = start + run_length
        if phases is not None and not np.all(phases[start:end] == phases[start]):
            continue
        seg = diffs[start : start + run_length - 1]
        if (seg > 0).all():
            up[start:end] = True
        elif (seg < 0).all():
            down[start:end] = True

    return up, down


def _rule3_trend(values: np.ndarray, run_length: int = 8) -> np.ndarray:
    """Rule 3 – run of *run_length* consecutive points increasing/decreasing."""
    up, down = _trend_directions(values, run_length)
    return up | down


def _rule4_two_in_three(
    values: np.ndarray,
    mean: np.ndarray,
    ucl: np.ndarray,
    lcl: np.ndarray,
    uwl: np.ndarray,
    lwl: np.ndarray,
) -> np.ndarray:
    """Rule 4 – two of three beyond warning limits, all on the same side."""
    n = len(values)
    flags = np.zeros(n, dtype=bool)

    close = (values > uwl) | (values < lwl)

    rtm = np.where(values > mean, 1, -1)

    # Slide a window of 3 and check if ≥2 are close AND all 3 on same side
    for i in range(n):
        for window_start in (i - 2, i - 1, i):
            ws = window_start
            we = window_start + 3
            if ws < 0 or we > n:
                continue
            seg_close = close[ws:we]
            seg_rtm = rtm[ws:we]
            if seg_close.sum() >= 2 and abs(seg_rtm.sum()) == 3:
                # Point i is only flagged if it is itself close to limits
                if close[i]:
                    flags[i] = True
                    break

    return flags


# ---------------------------------------------------------------------------
# Colour-decision helpers
# ---------------------------------------------------------------------------


def _signal_side(result: pd.DataFrame, values: np.ndarray, mean: np.ndarray, idx: int) -> str:
    if {"trend_up", "trend_down"}.issubset(result.columns):
        up = bool(result["trend_up"].iloc[idx])
        down = bool(result["trend_down"].iloc[idx])
        if up and down:
            return "both"
        if up or down:
            return "high" if up else "low"
    return "high" if values[idx] > mean[idx] else "low"


def _find_improvement_shift_start(
    values: np.ndarray,
    mean: np.ndarray,
    improvement_direction: str,
    run_length: int = 8,
    rebase_on: str = "improvement",
    min_start: int = 0,
) -> int | None:
    """Return the index of the first point in a sustained shift, or ``None``.

    A shift is *run_length* or more consecutive points on one side of *mean*.
    Which side qualifies depends on *rebase_on*:

    * ``"improvement"`` – a run in *improvement_direction* relative to *mean*.
    * ``"worsening"``   – a run away from *improvement_direction*.
    * ``"any"``         – a run on *either* side of *mean*; the earliest
      qualifying start (across both sides) is returned.

    Parameters
    ----------
    values : np.ndarray
        Measured values.
    mean : np.ndarray
        Per-point centre line.
    improvement_direction : str
        ``"high"`` if higher values are better, ``"low"`` otherwise.
    run_length : int, optional
        Number of consecutive points required to constitute a shift
        (default ``8``).
    rebase_on : str, optional
        One of ``"improvement"`` (default), ``"worsening"``, or ``"any"``.
    min_start : int, optional
        Minimum start index for the search; runs that begin before this
        offset are ignored (default ``0``).  Used to enforce a *baseline*
        number of points within a phase before a rebase is permitted.

    Returns
    -------
    int or None
        Index of the first point of the earliest qualifying shift, or
        ``None`` if no shift is found.
    """
    n = len(values)
    high_side = values > mean
    low_side = values < mean
    if improvement_direction == "high":
        improvement_side = high_side
        worsening_side = low_side
    else:
        improvement_side = low_side
        worsening_side = high_side

    if rebase_on == "improvement":
        masks = (improvement_side,)
    elif rebase_on == "worsening":
        masks = (worsening_side,)
    else:  # "any"
        masks = (improvement_side, worsening_side)

    for start in range(max(min_start, 0), n - run_length + 1):
        for mask in masks:
            if mask[start : start + run_length].all():
                return start
    return None


def show_summary(
    data: pd.DataFrame,
    chart_type: str = "XmR",
    value_col: str = "value",
    improvement_direction: str | None = "high",
    target: float | None = None,
    subgroup_col: str | None = "subgroup_size",
    x_col: str | None = None,
    shift_points: int = DEFAULT_SHIFT_POINTS,
    t_input: str = "intervals",
    auto_rebase: bool = False,
    baseline: int = 15,
    period_min: int = 21,
    rebase_method: str = "stable_shift",
    rebase_on: str = "improvement",
    numerator_col: str | None = None,
) -> dict:
    """Generate an analysis summary for SPC charts.

    Returns a structured dictionary with variation classification, assurance
    status, statistics, triggered rules, and signal points — similar to the
    NHS Making Data Count dashboard summary view.

    Parameters
    ----------
    data : pd.DataFrame
        The input data containing measurements.
    chart_type : str, optional
        The chart type (``"XmR"``, ``"p"``, ``"u"``, ``"c"``, ``"run"``),
        default ``"XmR"``.  ``"i"`` / ``"I"`` are accepted as aliases of
        ``"XmR"``.
    value_col : str, optional
        Column name for the measured values (default ``"value"``).
    improvement_direction : str, optional
        Whether higher (``"high"``) or lower (``"low"``) values are better
        (default ``"high"``).
    target : float or None, optional
        Optional target value for assurance classification (default ``None``).
    subgroup_col : str or None, optional
        Subgroup size column for p and u charts (default ``"subgroup_size"``).
    x_col : str or None, optional
        Column name for x-axis values (dates or indices, default ``None``).

    Returns
    -------
    dict
        Summary dictionary with keys:
        
        - ``"variation"``: Variation classification string
        - ``"assurance"``: Assurance classification string
        - ``"data_points"``: Number of data points
        - ``"mean"``: Process mean
        - ``"ucl"``: Upper control limit (or ``None`` for run charts)
        - ``"lcl"``: Lower control limit (or ``None`` for run charts)
        - ``"rules_triggered"``: Dict of rule names to trigger counts
        - ``"signal_points"``: List of dicts with signal point details

    Examples
    --------
    >>> import pandas as pd
    >>> from abspc import show_summary
    >>> df = pd.DataFrame({"value": [50, 52, 48, 72, 51, 49, 50, 53]})
    >>> summary = show_summary(df, chart_type="XmR")
    >>> summary["variation"]
    'Special-cause variation — Concern (high)'
    >>> summary["rules_triggered"]
    {'R1': 1}
    """
    if t_input not in {"intervals", "counts"}:
        raise ValueError("t_input must be 'intervals' or 'counts'")
    chart_type_key = _normalise_chart_type(chart_type)
    if chart_type_key == "t" and t_input == "counts":
        data = event_counts_to_intervals(data, value_col=value_col, period_col=x_col)
    data, subgroup_col, assumed_denominator = _assume_denominator(
        data, chart_type_key, subgroup_col, numerator_col
    )
    
    is_run = chart_type_key == "run"
    
    # Calculate control limits and detect signals
    if is_run:
        if auto_rebase:
            raise ValueError("Auto-rebasing is not supported for run charts.")
        result = calculate_control_limits(data, chart_type="run", value_col=value_col)
        result = detect_run_chart_signals(result, value_col=value_col, shift_points=shift_points)
    else:
        limit_options = dict(chart_type=chart_type, value_col=value_col,
                             subgroup_col=subgroup_col, numerator_col=numerator_col)
        if auto_rebase:
            result = rebase_control_limits(
                data, **limit_options, improvement_direction=improvement_direction,
                baseline=baseline, period_min=period_min, method=rebase_method,
                rebase_on=rebase_on, shift_rule_threshold=shift_points,
            )
        else:
            result = calculate_control_limits(data, **limit_options)
        result = detect_special_causes(result, value_col=value_col, shift_points=shift_points)
    
    # Gather statistics
    n_points = len(result)
    mean_val = float(result["mean"].iloc[-1])
    ucl_val = float(result["ucl"].iloc[-1]) if "ucl" in result.columns else None
    lcl_val = float(result["lcl"].iloc[-1]) if "lcl" in result.columns else None
    
    # Determine variation
    variation_type = determine_variation_type(
        result, value_col=value_col, improvement_direction=improvement_direction
    )
    variation_labels = {
        "common_cause": "Common-cause variation",
        "improvement_low": "Special-cause variation — Improvement (low)",
        "improvement_high": "Special-cause variation — Improvement (high)",
        "concern_low": "Special-cause variation — Concern (low)",
        "concern_high": "Special-cause variation — Concern (high)",
        "neither_low": "Special-cause variation — Low (no improvement direction)",
        "neither_high": "Special-cause variation — High (no improvement direction)",
    }
    variation = variation_labels.get(variation_type, variation_type)
    
    # Determine assurance
    if is_run or target is None:
        assurance = "No target set"
    else:
        assurance_type = determine_assurance_type(
            result, target=target, improvement_direction=improvement_direction
        )
        assurance_labels = {
            "pass": "Consistently achieving target",
            "fail": "Consistently failing target",
            "hit_or_miss": "Hit or miss — may or may not meet target",
            "no_target": "No target set",
        }
        assurance = assurance_labels.get(assurance_type, assurance_type)
    
    # Count rules triggered
    rules_triggered = {}
    signal_points = []
    
    if is_run:
        # Run chart signals
        run_shift_count = int(result["run_shift"].sum())
        run_trend_count = int(result["run_trend"].sum())
        if run_shift_count > 0:
            rules_triggered["Shift"] = run_shift_count
        if run_trend_count > 0:
            rules_triggered["Trend"] = run_trend_count
        
        # Collect signal points
        signal_mask = result["run_signal"].to_numpy(dtype=bool)
        for idx in np.where(signal_mask)[0]:
            point_info = {"index": int(idx)}
            if x_col and x_col in result.columns:
                point_info["x"] = result[x_col].iloc[idx]
            point_info["value"] = float(result[value_col].iloc[idx])
            rules = []
            if result["run_shift"].iloc[idx]:
                rules.append("Shift")
            if result["run_trend"].iloc[idx]:
                rules.append("Trend")
            point_info["rules"] = rules
            signal_points.append(point_info)
    else:
        # SPC chart rules
        for rule_num in range(1, 5):
            rule_col = f"rule{rule_num}"
            if rule_col in result.columns:
                count = int(result[rule_col].sum())
                if count > 0:
                    rules_triggered[f"R{rule_num}"] = count
        
        # Collect signal points
        if "special_cause" in result.columns:
            signal_mask = result["special_cause"].to_numpy(dtype=bool)
            for idx in np.where(signal_mask)[0]:
                point_info = {"index": int(idx)}
                if x_col and x_col in result.columns:
                    point_info["x"] = result[x_col].iloc[idx]
                point_info["value"] = float(result[value_col].iloc[idx])
                rules = []
                for rule_num in range(1, 5):
                    rule_col = f"rule{rule_num}"
                    if rule_col in result.columns and result[rule_col].iloc[idx]:
                        rules.append(f"R{rule_num}")
                point_info["rules"] = rules
                signal_points.append(point_info)
    
    return {
        "variation": variation,
        "assurance": assurance,
        "data_points": n_points,
        "mean": mean_val,
        "ucl": ucl_val,
        "lcl": lcl_val,
        "rules_triggered": rules_triggered,
        "signal_points": signal_points,
        "total_signals": len(signal_points),
        "assumed_denominator": assumed_denominator,
    }
