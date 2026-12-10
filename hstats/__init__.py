"""Package entry point for the exact streaming statistics library."""

from .stats import Stats, mean, variance, stddev
from .weighted import WeightedStats
from .quantile import QuantileSketch

__all__ = [
    "Stats",
    "WeightedStats",
    "QuantileSketch",
    "mean",
    "variance",
    "stddev",
]

__version__ = "1.0.0"
