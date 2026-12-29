"""
abspc
=====
A Python package for Statistical Process Control (SPC) charts following
the NHS Making Data Count (MDC) methodology.

Supported chart types
---------------------
* ``"XmR"``  – Individuals / moving-range chart
* ``"p"``    – Proportion chart
* ``"u"``    – Counts-per-unit chart
* ``"c"``    – Counts in a fixed population
* ``"t"``    – Time between rare events (Nelson transformation)
* ``"g"``    – Opportunities between rare events (geometric distribution)
* ``"run"``  – Basic run chart (median centre line, no control limits)

Quick start
-----------
>>> import pandas as pd
>>> from abspc import plot_spc_chart, plot_run_chart
>>> data = pd.DataFrame({"value": [10, 12, 11, 15, 9, 13, 11, 14, 10, 12]})
>>> plot_spc_chart(data, chart_type="XmR")
>>> plot_run_chart(data)
"""

from .spc import (
    event_counts_to_intervals,
    calculate_control_limits,
    detect_special_causes,
    detect_run_chart_signals,
    rebase_control_limits,
    determine_point_colours,
    determine_variation_type,
    determine_assurance_type,
    show_summary,
    SPC_MIN_DATA_POINTS,
)
from .plot import plot_spc_chart, plot_run_chart, plot_mdc_summary_table
from .utils import validate_data, add_logo, add_annotation

__all__ = [
    "event_counts_to_intervals",
    "calculate_control_limits",
    "detect_special_causes",
    "detect_run_chart_signals",
    "rebase_control_limits",
    "determine_point_colours",
    "determine_variation_type",
    "determine_assurance_type",
    "show_summary",
    "plot_spc_chart",
    "plot_run_chart",
    "plot_mdc_summary_table",
    "validate_data",
    "add_logo",
    "add_annotation",
    "SPC_MIN_DATA_POINTS",
]

__version__ = "2.0.0"
