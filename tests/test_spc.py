"""
tests/test_spc.py
=================
Unit tests for the abspc.spc module.
"""

import pytest
import numpy as np
import pandas as pd

from abspc.spc import (
    event_counts_to_intervals,
    calculate_control_limits,
    detect_special_causes,
    detect_run_chart_signals,
    rebase_control_limits,
    determine_point_colours,
    determine_variation_type,
    determine_assurance_type,
    show_summary,
    _find_improvement_shift_start,
    COLOUR_COMMON_CAUSE,
    COLOUR_IMPROVEMENT,
    COLOUR_CONCERN,
)


# ---------------------------------------------------------------------------
# Fixtures
# ---------------------------------------------------------------------------


def test_event_counts_to_intervals_matches_qlik():
    data = pd.DataFrame({"date": pd.to_datetime(["2024-01-01", "2024-01-04", "2024-01-10"]),
                         "value": [1, 2, 1]})
    result = event_counts_to_intervals(data, period_col="date")
    assert result["value"].tolist() == [3.0, 0.0, 6.0]
    assert result["date"].tolist() == [data["date"].iloc[1], data["date"].iloc[1], data["date"].iloc[2]]
    assert result.attrs["interval_unit"] == "days"


def test_event_counts_to_intervals_uses_periods_for_text_and_validates():
    data = pd.DataFrame({"period": ["A", "B", "C"], "value": [1, 0, 2]})
    assert event_counts_to_intervals(data, period_col="period")["value"].tolist() == [2.0, 0.0]
    with pytest.raises(ValueError, match="whole non-negative"):
        event_counts_to_intervals(data.assign(value=[1, 0.5, 1]), period_col="period")
    with pytest.raises(ValueError, match="at least two events"):
        event_counts_to_intervals(data.assign(value=[1, 0, 0]), period_col="period")


def test_zone_c_uses_transformed_t_chart_scale():
    values = np.array([1.0, 8.0, 27.0, 64.0])
    result = calculate_control_limits(pd.DataFrame({"value": values}), "t")
    transformed = values ** (1 / 3.6)
    mean = transformed.mean()
    sigma = np.abs(np.diff(transformed)).mean() / 1.128
    assert result["uzc"].iloc[0] == pytest.approx((mean + sigma) ** 3.6)
    assert result["lzc"].iloc[0] == pytest.approx(max(mean - sigma, 0) ** 3.6)


@pytest.mark.parametrize("chart_type,counts,size", [
    ("p'", [120, 180, 130, 200, 140, 190, 125, 205], 1000),
    ("u-prime", [20, 60, 25, 70, 30, 65, 22, 75], 500),
])
def test_laney_limits_match_qlik(chart_type, counts, size):
    data = pd.DataFrame({"value": counts, "subgroup_size": [size] * len(counts)})
    prime = calculate_control_limits(data, chart_type)
    plain = calculate_control_limits(data, chart_type[0])
    centre = plain["mean"].iloc[0]
    sigma = (plain["ucl"].iloc[0] - centre) / 3
    z_values = (prime["value"].to_numpy() - centre) / sigma
    sigma_z = max(np.abs(np.diff(z_values)).mean() / 1.128, 1)
    assert prime["ucl"].iloc[0] == pytest.approx(centre + 3 * sigma * sigma_z)
    assert prime["ucl"].iloc[0] > plain["ucl"].iloc[0]
    assert (prime["lcl"] >= 0).all()


def test_p_chart_zero_one_integers_are_proportions():
    data = pd.DataFrame({"value": [0, 1, 0, 1], "subgroup_size": [10] * 4})
    result = calculate_control_limits(data, "p")
    assert result["value"].tolist() == [0, 1, 0, 1]
    assert result["mean"].iloc[0] == 0.5


def test_single_point_i_chart_has_zero_moving_range():
    result = calculate_control_limits(pd.DataFrame({"value": [5]}), "i")
    assert result["ucl"].iloc[0] == result["lcl"].iloc[0] == 5


def test_python_rules_match_qlik_reference_series():
    values = [10, 12] * 8 + [22, 21, 20, 19, 18, 17, 16, 15]
    flags = detect_special_causes(calculate_control_limits(pd.DataFrame({"value": values}), "i"))
    assert flags["mean"].iloc[0] == pytest.approx(13.5)
    assert flags["ucl"].iloc[0] == pytest.approx(18.934782608695652)
    assert np.flatnonzero(flags["rule1"]).tolist() == [16, 17, 18, 19]
    assert np.flatnonzero(flags["rule2"]).tolist() == list(range(24))
    assert np.flatnonzero(flags["rule3"]).tolist() == list(range(16, 24))
    assert np.flatnonzero(flags["rule4"]).tolist() == list(range(16, 21))
    assert determine_point_colours(flags, target=20) == [COLOUR_CONCERN] * 24
    assert determine_variation_type(flags) == "concern_low"
    assert determine_assurance_type(flags, 20) == "fail"


def test_rebased_laney_limits_keep_calculation_period_sigma():
    data = pd.DataFrame({"value": [120, 180, 130, 200, 140, 190, 125, 205] * 5,
                         "subgroup_size": [1000] * 40})
    rebased = rebase_control_limits(data, "pprime", baseline_length=8, period_min=10)
    baseline = calculate_control_limits(data.iloc[:8], "pprime")
    assert rebased["ucl"].iloc[8] == pytest.approx(baseline["ucl"].iloc[0])


def test_assurance_uses_latest_target_and_no_direction():
    result = pd.DataFrame({"ucl": [10, 10], "lcl": [2, 2]})
    assert determine_assurance_type(result, [20, 1], "high") == "pass"
    assert determine_assurance_type(result, pd.Series([1, 20], index=[10, 20]), "high") == "fail"
    assert determine_assurance_type(result, [20, 1], None) == "no_target"


def test_run_summary_uses_latest_signal_and_trend_direction():
    data = pd.DataFrame({"value": [10, 11, 12, 13, 14, 15, 16, 17, 10]})
    summary = show_summary(data, chart_type="run")
    assert summary["variation"] == "Common-cause variation"


def test_t_chart_counts_summary_uses_intervals():
    data = pd.DataFrame({"date": pd.to_datetime(["2024-01-01", "2024-01-04", "2024-01-10"]),
                         "value": [1, 2, 1]})
    summary = show_summary(data, chart_type="t", x_col="date", t_input="counts")
    assert summary["data_points"] == 3


def test_summary_reports_assumed_denominator():
    summary = show_summary(pd.DataFrame({"value": [10, 12, 8, 11]}), chart_type="p")
    assert summary["assumed_denominator"] == 100


def test_summary_uses_latest_rebased_limits():
    values = [10.0, 12.0] * 8 + [30.0, 32.0] * 15
    data = pd.DataFrame({"value": values})
    result = rebase_control_limits(data, "i")
    summary = show_summary(data, "i", auto_rebase=True)
    assert summary["mean"] == pytest.approx(result["mean"].iloc[-1])
    assert summary["ucl"] == pytest.approx(result["ucl"].iloc[-1])


@pytest.fixture
def xmr_data():
    """Simple XmR dataset with 10 observations."""
    return pd.DataFrame({"value": [10, 12, 11, 15, 9, 13, 11, 14, 10, 12]})


@pytest.fixture
def p_data():
    """p-chart dataset: 10 rows with subgroup sizes and proportions."""
    return pd.DataFrame(
        {
            "value": [0.10, 0.12, 0.08, 0.15, 0.09, 0.11, 0.10, 0.13, 0.07, 0.12],
            "subgroup_size": [100] * 10,
        }
    )


@pytest.fixture
def u_data():
    """u-chart dataset: 10 rows with subgroup sizes."""
    return pd.DataFrame(
        {
            "value": [2.1, 1.8, 2.3, 2.0, 1.9, 2.5, 2.1, 1.7, 2.2, 2.0],
            "subgroup_size": [50] * 10,
        }
    )


@pytest.fixture
def c_data():
    """c-chart dataset: 10 rows of counts."""
    return pd.DataFrame({"value": [3, 5, 2, 6, 4, 3, 7, 5, 4, 6]})


@pytest.fixture
def t_data():
    """t-chart dataset: days between rare adverse events."""
    return pd.DataFrame(
        {"value": [35, 42, 18, 55, 77, 90, 21, 33, 40, 28, 60, 73, 15, 48, 55]}
    )


@pytest.fixture
def g_data():
    """g-chart dataset: opportunities between rare events."""
    return pd.DataFrame(
        {"value": [12, 8, 20, 15, 3, 25, 18, 7, 11, 30, 14, 22, 9, 17, 13]}
    )


# ---------------------------------------------------------------------------
# calculate_control_limits – SPC charts
# ---------------------------------------------------------------------------


class TestCalculateControlLimitsXmR:
    def test_returns_dataframe(self, xmr_data):
        result = calculate_control_limits(xmr_data, chart_type="XmR")
        assert isinstance(result, pd.DataFrame)

    def test_adds_required_columns(self, xmr_data):
        result = calculate_control_limits(xmr_data, chart_type="XmR")
        for col in ("mean", "ucl", "lcl", "uwl", "lwl"):
            assert col in result.columns, f"Missing column '{col}'"

    def test_mean_is_average(self, xmr_data):
        result = calculate_control_limits(xmr_data, chart_type="XmR")
        expected_mean = xmr_data["value"].mean()
        assert result["mean"].iloc[0] == pytest.approx(expected_mean)

    def test_ucl_gt_mean(self, xmr_data):
        result = calculate_control_limits(xmr_data, chart_type="XmR")
        assert (result["ucl"] > result["mean"]).all()

    def test_lcl_lt_mean(self, xmr_data):
        result = calculate_control_limits(xmr_data, chart_type="XmR")
        assert (result["lcl"] < result["mean"]).all()

    def test_uwl_between_mean_and_ucl(self, xmr_data):
        result = calculate_control_limits(xmr_data, chart_type="XmR")
        assert (result["uwl"] > result["mean"]).all()
        assert (result["uwl"] < result["ucl"]).all()

    def test_lwl_between_mean_and_lcl(self, xmr_data):
        result = calculate_control_limits(xmr_data, chart_type="XmR")
        assert (result["lwl"] < result["mean"]).all()
        assert (result["lwl"] > result["lcl"]).all()

    def test_does_not_mutate_input(self, xmr_data):
        original_cols = list(xmr_data.columns)
        calculate_control_limits(xmr_data, chart_type="XmR")
        assert list(xmr_data.columns) == original_cols

    def test_case_insensitive_chart_type(self, xmr_data):
        result_lower = calculate_control_limits(xmr_data, chart_type="xmr")
        result_upper = calculate_control_limits(xmr_data, chart_type="XmR")
        pd.testing.assert_frame_equal(result_lower, result_upper)


class TestCalculateControlLimitsP:
    def test_returns_dataframe(self, p_data):
        result = calculate_control_limits(p_data, chart_type="p")
        assert isinstance(result, pd.DataFrame)

    def test_lcl_non_negative(self, p_data):
        result = calculate_control_limits(p_data, chart_type="p")
        assert (result["lcl"] >= 0).all()

    def test_lwl_non_negative(self, p_data):
        result = calculate_control_limits(p_data, chart_type="p")
        assert (result["lwl"] >= 0).all()

    def test_ucl_between_0_and_1(self, p_data):
        result = calculate_control_limits(p_data, chart_type="p")
        assert (result["ucl"] <= 1.0).all()

    def test_mean_constant_equal_subgroups(self, p_data):
        """With equal subgroup sizes mean should be constant."""
        result = calculate_control_limits(p_data, chart_type="p")
        assert result["mean"].nunique() == 1

    def test_numerator_col(self):
        """Test p-chart when numerator and denominator are separate columns."""
        df = pd.DataFrame(
            {
                "numerator": [10, 12, 8, 15, 9],
                "value": [100, 100, 100, 100, 100],
            }
        )
        result = calculate_control_limits(
            df, chart_type="p", value_col="value", numerator_col="numerator"
        )
        assert (result["value"] <= 1.0).all()


class TestCalculateControlLimitsU:
    def test_returns_dataframe(self, u_data):
        result = calculate_control_limits(u_data, chart_type="u")
        assert isinstance(result, pd.DataFrame)

    def test_lcl_non_negative(self, u_data):
        result = calculate_control_limits(u_data, chart_type="u")
        assert (result["lcl"] >= 0).all()

    def test_adds_warning_limits(self, u_data):
        result = calculate_control_limits(u_data, chart_type="u")
        assert "uwl" in result.columns
        assert "lwl" in result.columns


class TestCalculateControlLimitsC:
    def test_returns_dataframe(self, c_data):
        result = calculate_control_limits(c_data, chart_type="c")
        assert isinstance(result, pd.DataFrame)

    def test_mean_equals_average_of_counts(self, c_data):
        result = calculate_control_limits(c_data, chart_type="c")
        expected_mean = c_data["value"].mean()
        assert result["mean"].iloc[0] == pytest.approx(expected_mean)

    def test_lcl_non_negative(self, c_data):
        result = calculate_control_limits(c_data, chart_type="c")
        assert (result["lcl"] >= 0).all()

    def test_adds_warning_limits(self, c_data):
        result = calculate_control_limits(c_data, chart_type="c")
        assert "uwl" in result.columns


class TestCalculateControlLimitsT:
    def test_returns_dataframe(self, t_data):
        result = calculate_control_limits(t_data, chart_type="t")
        assert isinstance(result, pd.DataFrame)

    def test_adds_required_columns(self, t_data):
        result = calculate_control_limits(t_data, chart_type="t")
        for col in ("mean", "ucl", "lcl", "uwl", "lwl"):
            assert col in result.columns

    def test_lcl_non_negative(self, t_data):
        result = calculate_control_limits(t_data, chart_type="t")
        assert (result["lcl"] >= 0).all()
        assert (result["lwl"] >= 0).all()

    def test_ucl_gt_mean(self, t_data):
        result = calculate_control_limits(t_data, chart_type="t")
        assert (result["ucl"] > result["mean"]).all()

    def test_uwl_between_mean_and_ucl(self, t_data):
        result = calculate_control_limits(t_data, chart_type="t")
        assert (result["uwl"] > result["mean"]).all()
        assert (result["uwl"] < result["ucl"]).all()

    def test_back_transform_matches_known_values(self):
        """For Y' = Y^(1/3.6), back-transformed mean equals (mean Y')^3.6."""
        df = pd.DataFrame({"value": [10.0, 20.0, 30.0, 40.0, 50.0]})
        result = calculate_control_limits(df, chart_type="t")
        transformed = df["value"].to_numpy() ** (1 / 3.6)
        expected_mean = transformed.mean() ** 3.6
        assert result["mean"].iloc[0] == pytest.approx(expected_mean)

    def test_negative_values_raise(self):
        df = pd.DataFrame({"value": [10, 20, -5, 40, 50]})
        with pytest.raises(ValueError, match=">= 0"):
            calculate_control_limits(df, chart_type="t")

    def test_case_insensitive(self, t_data):
        result_lower = calculate_control_limits(t_data, chart_type="t")
        result_upper = calculate_control_limits(t_data, chart_type="T")
        pd.testing.assert_frame_equal(result_lower, result_upper)


class TestCalculateControlLimitsG:
    def test_returns_dataframe(self, g_data):
        result = calculate_control_limits(g_data, chart_type="g")
        assert isinstance(result, pd.DataFrame)

    def test_mean_equals_average(self, g_data):
        result = calculate_control_limits(g_data, chart_type="g")
        assert result["mean"].iloc[0] == pytest.approx(g_data["value"].mean())

    def test_lcl_non_negative(self, g_data):
        result = calculate_control_limits(g_data, chart_type="g")
        assert (result["lcl"] >= 0).all()
        assert (result["lwl"] >= 0).all()

    def test_ucl_uses_geometric_sigma(self, g_data):
        result = calculate_control_limits(g_data, chart_type="g")
        g_bar = g_data["value"].mean()
        expected_sigma = np.sqrt(g_bar * (g_bar + 1.0))
        expected_ucl = g_bar + 3 * expected_sigma
        assert result["ucl"].iloc[0] == pytest.approx(expected_ucl)

    def test_negative_values_raise(self):
        df = pd.DataFrame({"value": [1, 5, 10, -2, 8]})
        with pytest.raises(ValueError, match="non-negative"):
            calculate_control_limits(df, chart_type="g")

    def test_case_insensitive(self, g_data):
        result_lower = calculate_control_limits(g_data, chart_type="g")
        result_upper = calculate_control_limits(g_data, chart_type="G")
        pd.testing.assert_frame_equal(result_lower, result_upper)


class TestCalculateControlLimitsRun:
    def test_returns_dataframe(self, xmr_data):
        result = calculate_control_limits(xmr_data, chart_type="run")
        assert isinstance(result, pd.DataFrame)

    def test_mean_is_median(self, xmr_data):
        result = calculate_control_limits(xmr_data, chart_type="run")
        expected_median = xmr_data["value"].median()
        assert result["mean"].iloc[0] == pytest.approx(expected_median)

    def test_no_control_limit_columns(self, xmr_data):
        result = calculate_control_limits(xmr_data, chart_type="run")
        assert "ucl" not in result.columns
        assert "lcl" not in result.columns

    def test_case_insensitive(self, xmr_data):
        result = calculate_control_limits(xmr_data, chart_type="RUN")
        assert "mean" in result.columns


class TestCalculateControlLimitsErrors:
    def test_invalid_chart_type(self, xmr_data):
        with pytest.raises(ValueError, match="Unsupported chart_type"):
            calculate_control_limits(xmr_data, chart_type="invalid")

    def test_not_dataframe(self):
        with pytest.raises(TypeError):
            calculate_control_limits([1, 2, 3], chart_type="XmR")

    def test_empty_dataframe(self):
        with pytest.raises(ValueError, match="empty"):
            calculate_control_limits(pd.DataFrame(), chart_type="XmR")

    def test_missing_value_column(self):
        df = pd.DataFrame({"x": [1, 2, 3]})
        with pytest.raises(ValueError, match="not found"):
            calculate_control_limits(df, chart_type="XmR")

    def test_missing_subgroup_column_for_p_chart(self):
        df = pd.DataFrame({"value": [0.1, 0.2, 0.3]})
        with pytest.raises(ValueError, match="subgroup"):
            calculate_control_limits(df, chart_type="p", subgroup_col=None)


# ---------------------------------------------------------------------------
# detect_special_causes
# ---------------------------------------------------------------------------


class TestDetectSpecialCauses:
    def test_runs_restart_at_rebase(self):
        values = list(range(1, 9))
        result = pd.DataFrame({"value": values, "mean": [0] * 8,
                               "ucl": [20] * 8, "lcl": [-20] * 8,
                               "rebase_phase": [0] * 4 + [1] * 4})
        flags = detect_special_causes(result)
        assert not flags["rule2"].any()
        assert not flags["rule3"].any()

    def test_rule4_includes_outside_limits_and_centre_counts_below(self):
        result = pd.DataFrame({"value": [-4, 0, -3], "mean": [0] * 3,
                               "ucl": [3] * 3, "lcl": [-3] * 3,
                               "uwl": [2] * 3, "lwl": [-2] * 3})
        flags = detect_special_causes(result)
        assert flags["rule4"].tolist() == [True, False, True]

    def test_variation_uses_latest_point_only(self):
        result = pd.DataFrame({"value": [5, 0], "mean": [0, 0],
                               "special_cause": [True, False]})
        assert determine_variation_type(result) == "common_cause"

    def test_adds_rule_columns(self, xmr_data):
        result = calculate_control_limits(xmr_data, chart_type="XmR")
        flags = detect_special_causes(result)
        for col in ("rule1", "rule2", "rule3", "special_cause"):
            assert col in flags.columns

    def test_adds_rule4_when_warning_limits_present(self, xmr_data):
        result = calculate_control_limits(xmr_data, chart_type="XmR")
        flags = detect_special_causes(result)
        assert "rule4" in flags.columns

    def test_rule1_flags_outside_limits(self):
        """A point far outside control limits should trigger Rule 1."""
        values = [10] * 9 + [100]
        df = pd.DataFrame({"value": values})
        result = calculate_control_limits(df, chart_type="XmR")
        flags = detect_special_causes(result)
        assert flags["rule1"].iloc[-1]

    def test_rule2_detects_shift_eight_points(self):
        """Eight consecutive points all above the mean should trigger Rule 2."""
        # 3 low baseline points + 8 high points well above
        values = [5, 5, 5, 20, 20, 20, 20, 20, 20, 20, 20]
        df = pd.DataFrame({"value": values})
        result = calculate_control_limits(df, chart_type="XmR")
        flags = detect_special_causes(result)
        assert flags["rule2"].iloc[3:].all()

    def test_rule2_not_triggered_with_seven_points(self):
        """Only 7 consecutive above mean — should NOT trigger Rule 2 (uses 8)."""
        values = [5, 5, 5, 5, 20, 20, 20, 20, 20, 20, 20]
        df = pd.DataFrame({"value": values})
        result = calculate_control_limits(df, chart_type="XmR")
        flags = detect_special_causes(result)
        assert not flags["rule2"].any()

    def test_rule3_detects_trend_eight_points(self):
        """Eight consecutive strictly increasing points should trigger Rule 3."""
        values = [1, 2, 3, 4, 5, 6, 7, 8, 5, 5, 5, 5]
        df = pd.DataFrame({"value": values})
        result = calculate_control_limits(df, chart_type="XmR")
        flags = detect_special_causes(result)
        assert flags["rule3"].iloc[:8].all()

    def test_rule3_not_triggered_with_seven_points(self):
        """Only 7 increasing points — should NOT trigger Rule 3 (uses 8)."""
        values = [1, 2, 3, 4, 5, 6, 7, 3, 3, 3, 3, 3]
        df = pd.DataFrame({"value": values})
        result = calculate_control_limits(df, chart_type="XmR")
        flags = detect_special_causes(result)
        assert not flags["rule3"].any()

    def test_shift_points_drives_shift_and_trend(self):
        """One shift_points value sets the run length of both rules."""
        trend = pd.DataFrame({"value": [1, 2, 3, 4, 5, 6, 3, 3, 3, 3]})
        shift = pd.DataFrame({"value": [5, 5, 5, 5, 20, 20, 20, 20, 20, 20]})
        trend_flags = detect_special_causes(
            calculate_control_limits(trend, chart_type="XmR"), shift_points=6
        )
        shift_flags = detect_special_causes(
            calculate_control_limits(shift, chart_type="XmR"), shift_points=6
        )
        assert trend_flags["rule3"].iloc[:6].all()
        assert shift_flags["rule2"].iloc[4:].all()

    def test_rule4_two_in_three(self):
        """2 of 3 consecutive points in warning zone on same side trigger Rule 4."""
        from abspc.spc import _rule4_two_in_three
        n = 10
        # 7 stable values at mean, then 2 in the warning zone with 1 in-between
        values = np.array([10.0] * 7 + [14.0, 10.5, 14.0])
        mean = np.full(n, 10.0)
        ucl = np.full(n, 15.0)
        lcl = np.full(n, 5.0)
        uwl = np.full(n, 13.0)
        lwl = np.full(n, 7.0)
        flags = _rule4_two_in_three(values, mean, ucl, lcl, uwl, lwl)
        # Indices 7 and 9 are in the warning zone in window [7,8,9]
        assert flags[7]
        assert flags[9]

    def test_no_special_cause_stable_process(self):
        """Stable process should have no special causes."""
        np.random.seed(42)
        values = list(np.random.normal(50, 1, 20))
        df = pd.DataFrame({"value": values})
        result = calculate_control_limits(df, chart_type="XmR")
        flags = detect_special_causes(result)
        assert not flags["special_cause"].any()

    def test_special_cause_is_union_of_rules(self, xmr_data):
        result = calculate_control_limits(xmr_data, chart_type="XmR")
        flags = detect_special_causes(result)
        has_rule4 = "rule4" in flags.columns
        if has_rule4:
            expected = flags["rule1"] | flags["rule2"] | flags["rule3"] | flags["rule4"]
        else:
            expected = flags["rule1"] | flags["rule2"] | flags["rule3"]
        pd.testing.assert_series_equal(
            flags["special_cause"], expected, check_names=False
        )


# ---------------------------------------------------------------------------
# detect_run_chart_signals
# ---------------------------------------------------------------------------


class TestDetectRunChartSignals:
    def test_adds_run_signal_columns(self, xmr_data):
        result = calculate_control_limits(xmr_data, chart_type="run")
        flags = detect_run_chart_signals(result)
        for col in ("run_shift", "run_trend", "run_signal"):
            assert col in flags.columns

    def test_run_shift_eight_points(self):
        """Eight consecutive points strictly above median trigger run_shift."""
        # 16 values: first 8 keep median=14, last 8 are all > 14
        values = [1, 2, 3, 4, 5, 6, 7, 14, 15, 16, 17, 18, 19, 20, 21, 22]
        df = pd.DataFrame({"value": values})
        result = calculate_control_limits(df, chart_type="run")
        flags = detect_run_chart_signals(result)
        # Indices 8–15 are all > median; they form an 8-point shift
        assert flags["run_shift"].iloc[8:].all()

    def test_run_trend_eight_points(self):
        """Eight consecutive increasing points should trigger run_trend."""
        values = [1, 2, 3, 4, 5, 6, 7, 8, 5, 5, 5, 5]
        df = pd.DataFrame({"value": values})
        result = calculate_control_limits(df, chart_type="run")
        flags = detect_run_chart_signals(result)
        assert flags["run_trend"].iloc[:8].all()

    def test_run_signal_is_union(self, xmr_data):
        result = calculate_control_limits(xmr_data, chart_type="run")
        flags = detect_run_chart_signals(result)
        expected = flags["run_shift"] | flags["run_trend"]
        pd.testing.assert_series_equal(
            flags["run_signal"], expected, check_names=False
        )


# ---------------------------------------------------------------------------
# rebase_control_limits
# ---------------------------------------------------------------------------


class TestRebaseControlLimits:
    def test_returns_dataframe(self, xmr_data):
        result = rebase_control_limits(xmr_data, chart_type="XmR")
        assert isinstance(result, pd.DataFrame)

    def test_adds_rebase_phase_column(self, xmr_data):
        result = rebase_control_limits(xmr_data, chart_type="XmR")
        assert "rebase_phase" in result.columns

    def test_baseline_phase_is_zero(self, xmr_data):
        """Stable process with no improvement shift should stay on phase 0."""
        result = rebase_control_limits(xmr_data, chart_type="XmR")
        assert (result["rebase_phase"] == 0).all()

    def test_detects_improvement_shift_high(self):
        """Eight consecutive high points trigger a phase boundary."""
        # Low baseline (phase 0) then 10 clearly higher points (phase 1)
        values = [5.0] * 10 + [30.0] * 10
        df = pd.DataFrame({"value": values})
        result = rebase_control_limits(
            df, chart_type="XmR", improvement_direction="high", baseline=0,
            method="legacy",
        )
        assert result["rebase_phase"].max() >= 1
        assert result["rebase_phase"].iloc[10] == 1

    def test_detects_improvement_shift_low(self):
        """Eight consecutive low points trigger a phase boundary (improvement_direction='low')."""
        values = [30.0] * 10 + [5.0] * 10
        df = pd.DataFrame({"value": values})
        result = rebase_control_limits(
            df, chart_type="XmR", improvement_direction="low", baseline=0,
            method="legacy",
        )
        assert result["rebase_phase"].max() >= 1

    def test_new_phase_has_different_mean(self):
        """After a rebase, the mean in the new phase should reflect the new data."""
        values = [5.0] * 10 + [30.0] * 10
        df = pd.DataFrame({"value": values})
        result = rebase_control_limits(
            df, chart_type="XmR", improvement_direction="high", baseline=0,
            method="legacy",
        )
        mean_phase0 = result.loc[result["rebase_phase"] == 0, "mean"].iloc[0]
        mean_phase1 = result.loc[result["rebase_phase"] == 1, "mean"].iloc[0]
        assert mean_phase1 > mean_phase0

    def test_run_chart_raises(self, xmr_data):
        with pytest.raises(ValueError, match="run"):
            rebase_control_limits(xmr_data, chart_type="run")

    def test_invalid_improvement_direction(self, xmr_data):
        with pytest.raises(ValueError, match="improvement_direction"):
            rebase_control_limits(
                xmr_data, chart_type="XmR", improvement_direction="sideways"
            )

    def test_no_infinite_loop_low_direction(self):
        """Regression: auto_rebase with improvement_direction='low' must not hang.

        Data with a low cluster followed by high values can cause rel_idx == 0
        in _find_improvement_shift_start, leading to no forward progress in the
        while loop.  The fix ensures the loop terminates immediately when
        rel_idx == 0.
        """
        values = [50.0] * 10 + [10.0] * 7 + [100.0] * 3
        df = pd.DataFrame({"value": values})
        # Must complete in well under a second (previously hung forever)
        result = rebase_control_limits(
            df, chart_type="XmR", improvement_direction="low"
        )
        assert isinstance(result, pd.DataFrame)
        assert len(result) == len(df)

    def test_no_infinite_loop_high_direction(self):
        """Same regression guard for improvement_direction='high'."""
        values = [50.0] * 10 + [90.0] * 7 + [1.0] * 3
        df = pd.DataFrame({"value": values})
        result = rebase_control_limits(
            df, chart_type="XmR", improvement_direction="high"
        )
        assert isinstance(result, pd.DataFrame)
        assert len(result) == len(df)


# ---------------------------------------------------------------------------
# determine_point_colours
# ---------------------------------------------------------------------------


class TestDeterminePointColours:
    def test_trend_outranks_limits_and_target(self):
        result = pd.DataFrame({"value": [12, 11, 10], "mean": [5] * 3,
                               "ucl": [9] * 3, "lcl": [0] * 3})
        flags = detect_special_causes(result, shift_points=3)
        assert determine_point_colours(flags, target=8) == [COLOUR_CONCERN] * 3
        assert determine_variation_type(flags) == "concern_low"

    def test_turning_point_is_improvement_in_both_directions(self):
        result = pd.DataFrame({"value": [1, 2, 3, 2, 1], "mean": [0] * 5,
                               "ucl": [10] * 5, "lcl": [-10] * 5})
        flags = detect_special_causes(result, shift_points=3)
        for direction in ("high", "low"):
            assert determine_point_colours(flags, improvement_direction=direction)[2] == COLOUR_IMPROVEMENT
            latest = flags.iloc[:3].copy()
            assert determine_variation_type(latest, improvement_direction=direction) == "improvement_" + direction

    def test_plain_chart_uses_neutral_colours(self):
        result = pd.DataFrame({"value": [0, 5], "mean": [0, 0],
                               "ucl": [3, 3], "lcl": [-3, -3]})
        flags = detect_special_causes(result)
        assert determine_point_colours(flags, improvement_direction=None) == ["#A2ADB5", "#6424E2"]
        assert determine_variation_type(flags, improvement_direction=None) == "neither_high"

    def test_returns_list_of_correct_length(self, xmr_data):
        result = calculate_control_limits(xmr_data, chart_type="XmR")
        flags = detect_special_causes(result)
        colours = determine_point_colours(flags)
        assert len(colours) == len(xmr_data)

    def test_common_cause_colour(self, xmr_data):
        result = calculate_control_limits(xmr_data, chart_type="XmR")
        flags = detect_special_causes(result)
        flags["rule1"] = False
        flags["rule2"] = False
        flags["rule3"] = False
        if "rule4" in flags.columns:
            flags["rule4"] = False
        flags["special_cause"] = False
        colours = determine_point_colours(flags)
        assert all(c == COLOUR_COMMON_CAUSE for c in colours)

    def test_improvement_direction_high(self):
        values = [10] * 9 + [100]
        df = pd.DataFrame({"value": values})
        result = calculate_control_limits(df, chart_type="XmR")
        flags = detect_special_causes(result)
        colours = determine_point_colours(flags, improvement_direction="high")
        assert colours[-1] == COLOUR_IMPROVEMENT

    def test_improvement_direction_low(self):
        values = [10] * 9 + [100]
        df = pd.DataFrame({"value": values})
        result = calculate_control_limits(df, chart_type="XmR")
        flags = detect_special_causes(result)
        colours = determine_point_colours(flags, improvement_direction="low")
        assert colours[-1] == COLOUR_CONCERN

    def test_invalid_improvement_direction(self, xmr_data):
        result = calculate_control_limits(xmr_data, chart_type="XmR")
        flags = detect_special_causes(result)
        with pytest.raises(ValueError, match="improvement_direction"):
            determine_point_colours(flags, improvement_direction="sideways")

    def test_missing_flag_columns_raises(self, xmr_data):
        result = calculate_control_limits(xmr_data, chart_type="XmR")
        with pytest.raises(ValueError, match="missing columns"):
            determine_point_colours(result)

    def test_trend_up_high_direction_all_improvement(self):
        """All rule3-only points in an upward trend should be IMPROVEMENT when
        improvement_direction='high'."""
        values = [1, 2, 3, 4, 5, 6, 7, 5, 5, 5]
        df = pd.DataFrame({"value": values})
        result = calculate_control_limits(df, chart_type="XmR")
        flags = detect_special_causes(result)
        colours = determine_point_colours(flags, improvement_direction="high")
        # Check rule3-only points (exclude any that also have rule1)
        for i in range(len(values)):
            if flags["rule3"].iloc[i] and not flags["rule1"].iloc[i]:
                assert colours[i] == COLOUR_IMPROVEMENT, (
                    f"Point {i} (value={values[i]}) should be IMPROVEMENT"
                )

    def test_trend_up_low_direction_all_concern(self):
        """All rule3-only points in an upward trend should be CONCERN when
        improvement_direction='low'."""
        values = [1, 2, 3, 4, 5, 6, 7, 5, 5, 5]
        df = pd.DataFrame({"value": values})
        result = calculate_control_limits(df, chart_type="XmR")
        flags = detect_special_causes(result)
        colours = determine_point_colours(flags, improvement_direction="low")
        for i in range(len(values)):
            if flags["rule3"].iloc[i] and not flags["rule1"].iloc[i]:
                assert colours[i] == COLOUR_CONCERN, (
                    f"Point {i} (value={values[i]}) should be CONCERN"
                )

    def test_trend_down_high_direction_all_concern(self):
        """All rule3-only points in a downward trend should be CONCERN when
        improvement_direction='high'."""
        values = [7, 6, 5, 4, 3, 2, 1, 5, 5, 5]
        df = pd.DataFrame({"value": values})
        result = calculate_control_limits(df, chart_type="XmR")
        flags = detect_special_causes(result)
        colours = determine_point_colours(flags, improvement_direction="high")
        for i in range(len(values)):
            if flags["rule3"].iloc[i] and not flags["rule1"].iloc[i]:
                assert colours[i] == COLOUR_CONCERN, (
                    f"Point {i} (value={values[i]}) should be CONCERN"
                )

    def test_trend_down_low_direction_all_improvement(self):
        """All rule3-only points in a downward trend should be IMPROVEMENT when
        improvement_direction='low'."""
        values = [7, 6, 5, 4, 3, 2, 1, 5, 5, 5]
        df = pd.DataFrame({"value": values})
        result = calculate_control_limits(df, chart_type="XmR")
        flags = detect_special_causes(result)
        colours = determine_point_colours(flags, improvement_direction="low")
        for i in range(len(values)):
            if flags["rule3"].iloc[i] and not flags["rule1"].iloc[i]:
                assert colours[i] == COLOUR_IMPROVEMENT, (
                    f"Point {i} (value={values[i]}) should be IMPROVEMENT"
                )

    def test_falling_trend_inside_high_shift_is_concern(self):
        """A fall from a peak that is still above the mean is a concern when
        higher is better: the trend's slope outranks the shift's side."""
        values = [50, 51, 49, 50, 52, 48, 50, 51, 49, 50,
                  60, 66, 65, 64, 63, 62, 61, 60.5, 60.2, 50]
        df = pd.DataFrame({"value": values})
        result = calculate_control_limits(df, chart_type="XmR")
        flags = detect_special_causes(result)
        colours = determine_point_colours(flags, improvement_direction="high")
        for i in range(12, 19):
            assert flags["rule2"].iloc[i] and flags["rule3"].iloc[i]
            if not flags["rule1"].iloc[i]:
                assert colours[i] == COLOUR_CONCERN, (
                    f"Point {i} (value={values[i]}) should be CONCERN"
                )

    def test_variation_matches_falling_trend_colour(self):
        """The variation icon must agree with the colour of the latest signal,
        here a falling trend that is still above the mean."""
        values = [50, 51, 49, 50, 52, 48, 50, 51, 49, 50,
                  60, 66, 65, 64, 63, 62, 61, 60.5, 60.2]
        df = pd.DataFrame({"value": values})
        result = calculate_control_limits(df, chart_type="XmR")
        flags = detect_special_causes(result)
        last = len(values) - 1
        assert flags["rule3"].iloc[last] and not flags["rule1"].iloc[last]
        assert determine_point_colours(flags, improvement_direction="high")[last] == COLOUR_CONCERN
        assert determine_variation_type(flags, improvement_direction="high") == "concern_low"
        assert determine_variation_type(flags, improvement_direction="low") == "improvement_low"

    def test_target_based_colouring(self):
        values = [10] * 9 + [100]
        df = pd.DataFrame({"value": values})
        result = calculate_control_limits(df, chart_type="XmR")
        flags = detect_special_causes(result)
        colours = determine_point_colours(flags, target=110, improvement_direction="high")
        assert colours[-1] == COLOUR_IMPROVEMENT


# ---------------------------------------------------------------------------
# Feature 1 – "I" chart as an alias of XmR
# ---------------------------------------------------------------------------


class TestIChartAlias:
    def test_i_lower_equals_xmr(self, xmr_data):
        """chart_type='i' produces output identical to chart_type='XmR'."""
        result_i = calculate_control_limits(xmr_data, chart_type="i")
        result_xmr = calculate_control_limits(xmr_data, chart_type="XmR")
        pd.testing.assert_frame_equal(result_i, result_xmr)

    def test_i_upper_equals_xmr(self, xmr_data):
        """chart_type='I' produces output identical to chart_type='XmR'."""
        result_i = calculate_control_limits(xmr_data, chart_type="I")
        result_xmr = calculate_control_limits(xmr_data, chart_type="XmR")
        pd.testing.assert_frame_equal(result_i, result_xmr)

    def test_i_with_surrounding_whitespace(self, xmr_data):
        result_i = calculate_control_limits(xmr_data, chart_type="  I  ")
        result_xmr = calculate_control_limits(xmr_data, chart_type="XmR")
        pd.testing.assert_frame_equal(result_i, result_xmr)

    def test_rebase_accepts_i(self):
        """rebase_control_limits accepts 'i' and matches 'XmR' output."""
        values = [5.0] * 10 + [30.0] * 10
        df = pd.DataFrame({"value": values})
        result_i = rebase_control_limits(
            df, chart_type="i", improvement_direction="high", baseline=0
        )
        result_xmr = rebase_control_limits(
            df, chart_type="XmR", improvement_direction="high", baseline=0
        )
        pd.testing.assert_frame_equal(result_i, result_xmr)

    def test_show_summary_accepts_i(self, xmr_data):
        """show_summary accepts chart_type='i' and matches 'XmR' output."""
        summary_i = show_summary(xmr_data, chart_type="i")
        summary_xmr = show_summary(xmr_data, chart_type="XmR")
        assert summary_i == summary_xmr


# ---------------------------------------------------------------------------
# Feature 2 – rebase_on ("improvement" | "worsening" | "any")
# ---------------------------------------------------------------------------


class TestRebaseOn:
    """Legacy method: rebase_on only applies to method='legacy'."""

    def test_invalid_rebase_on_raises(self, xmr_data):
        with pytest.raises(ValueError, match="rebase_on"):
            rebase_control_limits(
                xmr_data, chart_type="XmR", rebase_on="sideways"
            )

    @pytest.fixture
    def two_shift_series(self):
        """20 points: short neutral baseline, an upward shift, then a downward shift.

        Full-dataset mean ≈ 22, so points split as:
        * idx 0-1   – just below mean (short worsening, < run length)
        * idx 2-9   – well above mean (sustained improvement shift)
        * idx 10-11 – just below mean
        * idx 12-19 – well below mean (sustained worsening shift)
        """
        return pd.DataFrame({"value": [20, 20] + [40] * 8 + [20, 20] + [5] * 8})

    def test_improvement_only_rebases_on_upward_shift(self, two_shift_series):
        result = rebase_control_limits(
            two_shift_series, chart_type="XmR",
            improvement_direction="high", rebase_on="improvement", baseline=0,
            method="legacy",
        )
        phases = result["rebase_phase"].to_numpy()
        # Boundary at the upward shift (index 2); nothing before it.
        assert (phases[:2] == 0).all()
        assert phases[2] == 1
        # The downward shift does not create a further phase.
        assert phases.max() == 1

    def test_worsening_only_rebases_on_downward_shift(self, two_shift_series):
        result = rebase_control_limits(
            two_shift_series, chart_type="XmR",
            improvement_direction="high", rebase_on="worsening", baseline=0,
            method="legacy",
        )
        phases = result["rebase_phase"].to_numpy()
        # No rebase at the upward shift; first boundary at the downward shift.
        assert (phases[:10] == 0).all()
        assert phases[10] >= 1

    def test_any_rebases_on_earliest_shift(self, two_shift_series):
        result = rebase_control_limits(
            two_shift_series, chart_type="XmR",
            improvement_direction="high", rebase_on="any", baseline=0,
            method="legacy",
        )
        phases = result["rebase_phase"].to_numpy()
        # Earliest sustained shift is the upward one at index 2.
        assert (phases[:2] == 0).all()
        assert phases[2] == 1

    def test_any_picks_worsening_when_it_comes_first(self):
        """When a worsening shift precedes the improvement shift, 'any' picks it."""
        v = np.array([20.0, 20] + [5] * 8 + [20, 20] + [40] * 8)
        mean = np.full(len(v), 20.0)
        # 'improvement' would pick the later upward run (index 12)…
        assert _find_improvement_shift_start(
            v, mean, "high", 8, rebase_on="improvement", min_start=0
        ) == 12
        # …whereas 'any' picks the earlier downward run (index 2).
        assert _find_improvement_shift_start(
            v, mean, "high", 8, rebase_on="any", min_start=0
        ) == 2
        # 'worsening' also picks the downward run.
        assert _find_improvement_shift_start(
            v, mean, "high", 8, rebase_on="worsening", min_start=0
        ) == 2


# ---------------------------------------------------------------------------
# Feature 3 – baseline (minimum points before a rebase is permitted)
# ---------------------------------------------------------------------------


class TestBaseline:
    def test_invalid_baseline_negative_raises(self, xmr_data):
        with pytest.raises(ValueError, match="baseline"):
            rebase_control_limits(xmr_data, chart_type="XmR", baseline=-1)

    def test_invalid_baseline_type_raises(self, xmr_data):
        with pytest.raises(ValueError, match="baseline"):
            rebase_control_limits(xmr_data, chart_type="XmR", baseline=3.5)

    def test_baseline_absorbs_early_shift(self):
        """A large baseline absorbs an early shift so no rebase occurs."""
        values = [5.0] * 10 + [30.0] * 10  # shift at index 10
        df = pd.DataFrame({"value": values})
        result = rebase_control_limits(
            df, chart_type="XmR", improvement_direction="high", baseline=15,
            method="legacy",
        )
        # The shift (index 10) falls within the 15-point baseline → no rebase.
        assert (result["rebase_phase"] == 0).all()

    def test_baseline_zero_allows_early_shift(self):
        """baseline=0 permits the earliest possible rebase (edge case)."""
        values = [5.0] * 10 + [30.0] * 10
        df = pd.DataFrame({"value": values})
        result = rebase_control_limits(
            df, chart_type="XmR", improvement_direction="high", baseline=0,
            method="legacy",
        )
        assert result["rebase_phase"].max() >= 1
        assert result["rebase_phase"].iloc[10] == 1

    def test_larger_baseline_delays_first_rebase(self):
        """A shift starting after the baseline is still detected."""
        # Neutral baseline of 16 points, then a sustained upward shift.
        values = [10.0, 12.0] * 8 + [40.0] * 10
        df = pd.DataFrame({"value": values})
        result_small = rebase_control_limits(
            df, chart_type="XmR", improvement_direction="high", baseline=0,
            method="legacy",
        )
        result_large = rebase_control_limits(
            df, chart_type="XmR", improvement_direction="high", baseline=15,
            method="legacy",
        )
        # The shift at/after index 16 lies beyond a baseline of 15, so it is
        # still detected.
        assert result_large["rebase_phase"].max() >= 1
        assert result_small["rebase_phase"].max() >= 1

    def test_find_shift_min_start_offset(self):
        """min_start skips runs that begin before the offset."""
        v = np.array([20.0, 20] + [40] * 8 + [5] * 8 + [20, 20])
        mean = np.full(len(v), 20.0)
        # Improvement run begins at index 2.
        assert _find_improvement_shift_start(
            v, mean, "high", 8, rebase_on="improvement", min_start=0
        ) == 2
        # With min_start past the run, it is no longer detected.
        assert _find_improvement_shift_start(
            v, mean, "high", 8, rebase_on="improvement", min_start=5
        ) is None


# ---------------------------------------------------------------------------
# Stable Shift Algorithm (default rebasing method, as in autospc)
# ---------------------------------------------------------------------------


def _stable(n):
    """n points alternating 10 / 12 around a centre of 11 (no runs)."""
    return [10.0, 12.0] * (n // 2) + [10.0] * (n % 2)


class TestStableShift:
    def test_default_baseline_matches_qlik(self):
        values = _stable(15) + [30.0, 32.0] * 15
        result = rebase_control_limits(pd.DataFrame({"value": values}), chart_type="XmR")
        assert result["mean"].iloc[0] == pytest.approx(np.mean(values[:15]))
        assert result["rebase_phase"].iloc[15] == 1

    def test_is_default_method(self):
        values = _stable(21) + [30.0, 32.0] * 15
        df = pd.DataFrame({"value": values})
        default = rebase_control_limits(df, chart_type="XmR")
        explicit = rebase_control_limits(df, chart_type="XmR", method="stable_shift")
        pd.testing.assert_frame_equal(default, explicit)

    def test_sustained_shift_is_accepted(self):
        values = _stable(21) + [30.0, 32.0] * 15
        result = rebase_control_limits(pd.DataFrame({"value": values}), chart_type="XmR", baseline_length=21)
        phases = result["rebase_phase"].to_numpy()
        assert (phases[:21] == 0).all()
        assert (phases[21:] == 1).all()
        assert result["mean"].iloc[0] == pytest.approx(np.mean(values[:21]))
        assert result["mean"].iloc[-1] == pytest.approx(np.mean(values[21:42]))

    def test_limits_fixed_to_calculation_period(self):
        values = _stable(21) + [30.0, 32.0] * 15
        result = rebase_control_limits(pd.DataFrame({"value": values}), chart_type="XmR", baseline_length=21)
        in_calc = result["in_calculation_period"].to_numpy()
        assert in_calc[:21].all()
        assert in_calc[21:42].all()
        assert not in_calc[42:].any()
        # Extended limits equal the candidate period's own limits
        assert result["ucl"].iloc[-1] == pytest.approx(result["ucl"].iloc[21])

    def test_no_regrets_when_data_is_added(self):
        values = _stable(21) + [30.0, 32.0] * 15
        before = rebase_control_limits(pd.DataFrame({"value": values}), chart_type="XmR")
        after = rebase_control_limits(
            pd.DataFrame({"value": values + [31.0, 33.0, 30.0]}), chart_type="XmR"
        )
        for col in ("mean", "ucl", "lcl"):
            np.testing.assert_allclose(
                after[col].to_numpy()[: len(values)], before[col].to_numpy()
            )

    def test_transient_shift_is_rejected(self):
        """A shift that reverts within the candidate period does not rebase."""
        values = _stable(21) + [30.0] * 10 + _stable(30)
        result = rebase_control_limits(pd.DataFrame({"value": values}), chart_type="XmR")
        assert (result["rebase_phase"] == 0).all()
        assert any("rejected" in entry for entry in result.attrs["rebase_log"])

    def test_waits_while_final_run_could_still_revert(self):
        values = _stable(21) + [30.0] * 14 + _stable(7)
        result = rebase_control_limits(pd.DataFrame({"value": values}), chart_type="XmR")
        assert (result["rebase_phase"] == 0).all()
        assert any("Waiting" in entry for entry in result.attrs["rebase_log"])

    def test_accepts_once_final_run_ends(self):
        values = _stable(21) + [30.0] * 14 + _stable(7) + [30.0]
        result = rebase_control_limits(pd.DataFrame({"value": values}), chart_type="XmR")
        assert result["rebase_phase"].iloc[21] == 1

    def test_worsening_shift_also_rebases(self):
        values = _stable(21) + [0.0, 2.0] * 15
        result = rebase_control_limits(
            pd.DataFrame({"value": values}), chart_type="XmR", improvement_direction="high"
        )
        assert result["rebase_phase"].iloc[21] == 1

    def test_short_series_uses_all_points(self, xmr_data):
        result = rebase_control_limits(xmr_data, chart_type="XmR")
        plain = calculate_control_limits(xmr_data, chart_type="XmR")
        assert (result["rebase_phase"] == 0).all()
        assert result["in_calculation_period"].all()
        np.testing.assert_allclose(result["ucl"], plain["ucl"])

    def test_period_min_controls_first_period(self):
        values = _stable(24) + [30.0, 32.0] * 15
        result = rebase_control_limits(
            pd.DataFrame({"value": values}), chart_type="XmR", period_min=24, baseline_length=24
        )
        assert result["in_calculation_period"].iloc[:24].all()
        assert result["rebase_phase"].iloc[24] == 1

    def test_p_chart_extends_limits_with_each_points_size(self):
        sizes = [100, 200] * 30
        counts = [10, 22] * 11 + [30, 64] * 19
        df = pd.DataFrame({"value": counts[:60], "subgroup_size": sizes})
        result = rebase_control_limits(df, chart_type="p", period_min=21)
        assert result["rebase_phase"].iloc[-1] >= 1
        last = result.iloc[-1]
        centre = last["mean"]
        expected = centre + 3 * np.sqrt(centre * (1 - centre) / last["subgroup_size"])
        assert last["ucl"] == pytest.approx(expected)
        assert result["value"].max() <= 1.0

    def test_invalid_method_raises(self, xmr_data):
        with pytest.raises(ValueError, match="method"):
            rebase_control_limits(xmr_data, chart_type="XmR", method="magic")

    def test_invalid_period_min_raises(self, xmr_data):
        with pytest.raises(ValueError, match="period_min"):
            rebase_control_limits(xmr_data, chart_type="XmR", period_min=1)
