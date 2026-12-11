"""touledger — split charging sessions into tariff segments and device classes.

The heavy lifting happens in a small C++ core (``src/touledger.cpp``) reached
through :mod:`ctypes`; :mod:`touledger.reference` is a plain-Python twin that
is deliberately slow but defines the semantics in one readable place.

All arithmetic is integer:

* energy is carried in units of ``1e-4`` kWh (0.1 Wh),
* prices in units of ``1e-4`` currency per kWh,
* money in units of ``1e-8`` currency, with a cents column for reporting.

That is what makes results independent of floating point and of how sessions
are split into batches.
"""

from touledger.core import (
    Amendment,
    Ledger,
    Report,
    ReportRow,
    SessionRecord,
    Tariff,
)
from touledger.reference import ReferenceLedger
from touledger.units import (
    amount_au,
    amount_from_au,
    cents,
    kwh_from_units,
    price_from_units,
    units_from_kwh,
    units_from_price,
)

__all__ = [
    "Amendment",
    "Ledger",
    "ReferenceLedger",
    "Report",
    "ReportRow",
    "SessionRecord",
    "Tariff",
    "amount_au",
    "amount_from_au",
    "cents",
    "kwh_from_units",
    "price_from_units",
    "units_from_kwh",
    "units_from_price",
]

__version__ = "1.0.0"
