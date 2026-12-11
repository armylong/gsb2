"""windowstats - local count / extremes / quantiles over a 2-D reading board."""

from .api import QUANTILE_METHODS, WindowStats, window_stats

__all__ = ["window_stats", "WindowStats", "QUANTILE_METHODS"]
__version__ = "0.1.0"
