"""Conversion helpers shared by the native and reference implementations.

The public API accepts ordinary numbers (kWh, currency per kWh).  Everything is
converted to integer units exactly once, at the boundary, so the rest of the
engine never touches a float.
"""

from decimal import Decimal, ROUND_HALF_UP
import numbers

ENERGY_SCALE = 10_000        # 1 kWh = 10000 energy units (0.1 Wh)
PRICE_SCALE = 10_000         # 1 currency/kWh = 10000 price units
AMOUNT_SCALE = 100_000_000   # energy units * price units -> 1e-8 currency
CENT_SCALE = 1_000_000       # one cent is 1e6 amount units


def _to_decimal(value, what):
    if isinstance(value, Decimal):
        return value
    if isinstance(value, numbers.Rational):
        return Decimal(value.numerator) / Decimal(value.denominator)
    if isinstance(value, bool):  # bool is an int; reject it explicitly
        raise TypeError(f"{what} must be a number, not bool")
    if isinstance(value, numbers.Real):
        return Decimal(str(value))
    raise TypeError(f"{what} must be a number, got {type(value).__name__}")


def _scaled(value, scale, what):
    dec = _to_decimal(value, what)
    scaled = dec * scale
    if scaled != scaled.to_integral_value():
        raise ValueError(
            f"{what}={value!r} is finer than the supported resolution "
            f"(1/{scale})"
        )
    return int(scaled)


def units_from_kwh(value):
    """Convert kWh to integer energy units (1e-4 kWh)."""
    if value < 0:
        raise ValueError("energy must not be negative")
    return _scaled(value, ENERGY_SCALE, "energy")


def units_from_price(value):
    """Convert currency/kWh to integer price units (1e-4)."""
    if value < 0:
        raise ValueError("price must not be negative")
    return _scaled(value, PRICE_SCALE, "price")


def kwh_from_units(units):
    return Decimal(units) / ENERGY_SCALE


def price_from_units(units):
    return Decimal(units) / PRICE_SCALE


def amount_from_au(au):
    """Convert amount units (1e-8 currency) to currency."""
    return Decimal(au) / AMOUNT_SCALE


def cents(au):
    """Round an exact amount (1e-8 currency) to whole cents, half up."""
    if au >= 0:
        return (au + CENT_SCALE // 2) // CENT_SCALE
    return -((-au + CENT_SCALE // 2) // CENT_SCALE)


def amount_au(energy_units, price_units):
    return energy_units * price_units
