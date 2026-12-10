"""Local device conversation record splitter.

Takes a day long capture stream that interleaves several probes (open/close,
measurements) with clock notices and free text notes, and turns it into one
record per capture line with its original byte offset and a wall clock time
aligned to the active calibration.
"""

__all__ = ["format", "stream", "align", "cli"]
