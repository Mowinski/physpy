"""PhysPy ``struct`` syntax and ``Pomiar`` (value + uncertainty) type.

- ``struct WynikiPret:`` -> ``class WynikiPret(__physpy_struct__(...)):`` (auto ``@dataclass``,
  fields without defaults get ``= None``, and ``field: [unit]`` annotations auto-convert
  assigned values to that Pint unit).
- ``Pomiar(val, u)`` -> value + uncertainty object with unit conversion (``.to(...)`` / ``-> [unit]``),
  Gaussian error propagation, and clean formatting.
"""

from __future__ import annotations

import builtins
import dataclasses
from decimal import Decimal, ROUND_HALF_UP
import io
import itertools
import math
import re
import tokenize
from typing import Any

from .units import convert_quantity, make_quantity

STRUCT_FN = "__physpy_struct__"
POMIAR_NAME = "Pomiar"

_POMIAR_ID_GEN = itertools.count(1)
_SUP_MAP = str.maketrans("0123456789+-", "⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻")

_STRUCT_HEADER_RE = re.compile(
    r"^([ \t]*)(export[ \t]+)?struct[ \t]+([A-Za-z_]\w*)(?:\(([^)]*)\))?[ \t]*:[ \t]*(#.*)?$"
)
_FIELD_UNIT_RE = re.compile(
    r"^([ \t]*)([A-Za-z_]\w*)[ \t]*:[ \t]*\[([^[\]\n]+)\](?:[ \t]*=[ \t]*(.+?))?[ \t]*(#.*)?$"
)
_FIELD_TYPED_RE = re.compile(
    r"^([ \t]*)([A-Za-z_]\w*)[ \t]*:[ \t]*([^=\n#]+?)[ \t]*(#.*)?$"
)
_FIELD_BARE_RE = re.compile(
    r"^([ \t]*)([A-Za-z_]\w*)[ \t]*(#.*)?$"
)


def _is_quantity(val: Any) -> bool:
    return hasattr(val, "_REGISTRY") and hasattr(val, "magnitude") and hasattr(val, "units")


def _fmt_num(x: float) -> str:
    if not math.isfinite(x):
        return str(x)
    return f"{x:.6g}"


def _unit_scale(ureg: Any, from_units: Any, to_units: Any) -> float:
    if from_units == to_units:
        return 1.0
    try:
        return float(ureg.Quantity(1.0, from_units).to(to_units).magnitude)
    except Exception:
        # Handle offset units (e.g. degC -> K) via a 1-unit delta
        q1 = ureg.Quantity(1.0, from_units).to(to_units)
        q0 = ureg.Quantity(0.0, from_units).to(to_units)
        return float((q1 - q0).magnitude)


def _scale_comps(comps: dict[int, float], factor: float) -> dict[int, float]:
    if factor == 0.0 or not comps:
        return {}
    if factor == 1.0:
        return dict(comps)
    return {k: v * factor for k, v in comps.items()}


def _combine_comps(
    a: dict[int, float],
    scale_a: float,
    b: dict[int, float],
    scale_b: float,
) -> dict[int, float]:
    out: dict[int, float] = {}
    if scale_a != 0.0:
        for k, v in a.items():
            val = v * scale_a
            if val != 0.0:
                out[k] = val
    if scale_b != 0.0:
        for k, v in b.items():
            nv = out.get(k, 0.0) + v * scale_b
            if abs(nv) <= 1e-300:
                out.pop(k, None)
            else:
                out[k] = nv
    return out


def _mag(val: Any) -> float:
    return float(val.magnitude) if _is_quantity(val) else float(val)


def _is_dimensionless_qty(val: Any) -> bool:
    if not _is_quantity(val):
        return True
    try:
        return bool(val.dimensionless)
    except Exception:
        return False


def _to_radians_val_and_comps(p: Pomiar) -> tuple[float, dict[int, float]]:
    if _is_quantity(p.val):
        converted = p.to("rad")
        return float(converted.val.magnitude), converted._comps
    return float(p.val), p._comps


def _to_dimensionless_val_and_comps(p: Pomiar) -> tuple[float, dict[int, float]]:
    if _is_quantity(p.val):
        converted = p.to("dimensionless")
        return float(converted.val.magnitude), converted._comps
    return float(p.val), p._comps


def _format_pomiar_value(
    v: float,
    u: float,
    unit_s: str,
    *,
    style: str = "S",
    sig_figs: int | None = None,
    fixed_decimals: int | None = None,
) -> str:
    """Format a measurement according to GUM metrology rules.

    - ``style="S"``: concise parenthetical notation, e.g. ``9.312(12) mm`` or ``9.24(6) cm³``.
    - ``style="pm"``: plus-minus notation, e.g. ``9.312 ± 0.012 mm`` or ``9.24 ± 0.06 cm³``.
    - ``sig_figs=None``: GUM 1–2 rule (2 sig figs when leading digit of ``u`` is 1 or 2, else 1).
    """
    u = abs(float(u))
    v = float(v)
    suffix = f" {unit_s}" if unit_s else ""

    if not math.isfinite(v) or not math.isfinite(u):
        core = f"{_fmt_num(v)} ± {_fmt_num(u)}" if style == "pm" else f"{_fmt_num(v)}({_fmt_num(u)})"
        return f"{core}{suffix}"

    if u == 0.0:
        if fixed_decimals is not None:
            v_str = f"{v:.{fixed_decimals}f}"
            u_str = f"{0.0:.{fixed_decimals}f}"
            core = f"{v_str} ± {u_str}" if style == "pm" else f"{v_str}(0)"
        else:
            core = f"{_fmt_num(v)} ± 0" if style == "pm" else _fmt_num(v)
        return f"{core}{suffix}"

    v_dec = Decimal(f"{v:.12g}")
    u_dec = Decimal(f"{u:.12g}")

    if fixed_decimals is not None:
        prec_exp = -fixed_decimals
        q = Decimal(f"1e{prec_exp}")
        u_r = u_dec.quantize(q, rounding=ROUND_HALF_UP)
        v_r = v_dec.quantize(q, rounding=ROUND_HALF_UP)
        if v_r == 0:
            v_r = Decimal(0).quantize(q)
        v_str = f"{v_r:.{fixed_decimals}f}"
        if style == "pm":
            core = f"{v_str} ± {u_r:.{fixed_decimals}f}"
        else:
            u_digits = int((u_r / q).to_integral_value(rounding=ROUND_HALF_UP))
            core = f"{v_str}({u_digits})"
        return f"{core}{suffix}"

    exp_u = math.floor(math.log10(u))
    if sig_figs is None:
        # GUM rule: 2 significant digits when leading digit (after 2-sig rounding) is 1 or 2, else 1
        q2 = Decimal(f"1e{exp_u - 1}")
        u_r2 = u_dec.quantize(q2, rounding=ROUND_HALF_UP)
        if u_r2 >= Decimal(f"1e{exp_u + 1}"):
            exp_u += 1
            q2 = Decimal(f"1e{exp_u - 1}")
            u_r2 = u_dec.quantize(q2, rounding=ROUND_HALF_UP)
        two_digits = int((u_r2 / q2).to_integral_value(rounding=ROUND_HALF_UP))
        chosen_sig = 2 if two_digits < 30 else 1
    else:
        chosen_sig = max(1, sig_figs)

    prec_exp = exp_u - (chosen_sig - 1)
    q = Decimal(f"1e{prec_exp}")
    u_r = u_dec.quantize(q, rounding=ROUND_HALF_UP)
    if u_r >= Decimal(f"1e{exp_u + 1}"):
        exp_u += 1
        if sig_figs is None:
            # Carried over into leading digit 1 -> GUM 1-2 rule keeps 2 significant digits (e.g. 0.098 -> 0.10)
            chosen_sig = 2
        prec_exp = exp_u - (chosen_sig - 1)
        q = Decimal(f"1e{prec_exp}")
        u_r = u_dec.quantize(q, rounding=ROUND_HALF_UP)

    v_r = v_dec.quantize(q, rounding=ROUND_HALF_UP)
    if v_r == 0:
        v_r = Decimal(0).quantize(q)

    # Use scientific notation for very large or very small magnitudes
    v_abs = abs(float(v_r))
    use_sci = (
        v_abs >= 1e6
        or (v_abs > 0 and v_abs < 1e-3 and prec_exp < -4)
        or (v_abs == 0 and exp_u <= -4)
    )
    if use_sci:
        sci_exp = math.floor(math.log10(v_abs)) if v_abs > 0 else exp_u
        shift = Decimal(f"1e{-sci_exp}")
        v_s = v_r * shift
        u_s = u_r * shift
        shifted_prec = prec_exp - sci_exp
        decimals = max(0, -shifted_prec)
        q_s = Decimal(f"1e{-decimals}")
        v_s = v_s.quantize(q_s, rounding=ROUND_HALF_UP)
        u_s = u_s.quantize(q_s, rounding=ROUND_HALF_UP)
        exp_sup = str(sci_exp).translate(_SUP_MAP)
        v_str = f"{v_s:.{decimals}f}"
        if style == "pm":
            core = f"({v_str} ± {u_s:.{decimals}f}) × 10{exp_sup}"
        else:
            u_digits = int((u_s / q_s).to_integral_value(rounding=ROUND_HALF_UP))
            core = f"{v_str}({u_digits}) × 10{exp_sup}"
        return f"{core}{suffix}"

    if prec_exp <= 0:
        decimals = -prec_exp
        v_str = f"{v_r:.{decimals}f}"
        if style == "pm":
            core = f"{v_str} ± {u_r:.{decimals}f}"
        else:
            u_digits = int((u_r / q).to_integral_value(rounding=ROUND_HALF_UP))
            core = f"{v_str}({u_digits})"
    else:
        v_str = f"{v_r:.0f}"
        u_str = f"{u_r:.0f}"
        if style == "pm":
            core = f"{v_str} ± {u_str}"
        else:
            core = f"{v_str}({u_str})"

    return f"{core}{suffix}"


_FORMAT_SPEC_RE = re.compile(
    r"^(?:\.(\d+))?(f)?(pm|\+-|±|P|p|S|s)?(max)?$"
)


_PINT_REGISTERED = False


def _ensure_pint_upcast() -> None:
    global _PINT_REGISTERED
    if _PINT_REGISTERED:
        return
    try:
        import pint.compat

        pint.compat.upcast_type_map[f"{Pomiar.__module__}.{Pomiar.__qualname__}"] = Pomiar
        _PINT_REGISTERED = True
    except Exception:
        pass


class Pomiar:
    """Physical measurement combining a value, correlated uncertainty propagation, and optional Pint unit."""

    __array_priority__ = 1000

    def __init__(
        self,
        val: Any,
        u: Any = 0.0,
        unit: str | None = None,
        *,
        _comps: dict[int, float] | None = None,
    ) -> None:
        if unit is not None and not _is_quantity(val):
            val = make_quantity(val, unit)

        if _is_quantity(val) or _is_quantity(u):
            _ensure_pint_upcast()

        if _comps is not None:
            self.val = val
            self._comps: dict[int, float] = dict(_comps)
            u_mag = math.hypot(*self._comps.values()) if self._comps else 0.0
            if _is_quantity(val):
                self.u = val._REGISTRY.Quantity(u_mag, val.units)
            else:
                self.u = u_mag
            return

        if _is_quantity(val):
            if _is_quantity(u):
                u_qty = abs(u.to(val.units))
            else:
                u_qty = val._REGISTRY.Quantity(abs(float(u)), val.units)
            u_mag = abs(float(u_qty.magnitude))
            self.val = val
            self.u = u_qty
        elif _is_quantity(u):
            val_qty = u._REGISTRY.Quantity(float(val), u.units)
            u_qty = abs(u)
            u_mag = abs(float(u_qty.magnitude))
            self.val = val_qty
            self.u = u_qty
        else:
            self.val = float(val)
            u_mag = abs(float(u))
            self.u = u_mag

        self._comps = {next(_POMIAR_ID_GEN): u_mag} if u_mag > 0.0 else {}

    @classmethod
    def _from_comps(cls, val: Any, comps: dict[int, float]) -> Pomiar:
        return cls(val, _comps=comps)

    @property
    def value(self) -> Any:
        return self.val

    @property
    def uncertainty(self) -> Any:
        return self.u

    @property
    def max_u(self) -> Any:
        """Maximum error (total differential: sum of |∂f/∂x_i| · u_i)."""
        m = sum(abs(c) for c in self._comps.values()) if self._comps else 0.0
        if _is_quantity(self.val):
            return self.val._REGISTRY.Quantity(m, self.val.units)
        return m

    @property
    def units(self) -> Any:
        return self.val.units if _is_quantity(self.val) else None

    @property
    def rel(self) -> float:
        """Relative Gaussian uncertainty in percent (%)."""
        v_mag = _mag(self.val)
        u_mag = _mag(self.u)
        if v_mag == 0:
            return float("inf") if u_mag != 0 else 0.0
        return abs(u_mag / v_mag) * 100.0

    @property
    def max_rel(self) -> float:
        """Relative maximum-error uncertainty in percent (%)."""
        v_mag = _mag(self.val)
        u_mag = _mag(self.max_u)
        if v_mag == 0:
            return float("inf") if u_mag != 0 else 0.0
        return abs(u_mag / v_mag) * 100.0

    @property
    def pm(self) -> str:
        """Formatted string using `±` notation with GUM rounding."""
        return self.format(style="pm")

    @property
    def short(self) -> str:
        """Formatted string using concise parenthetical `9.312(12)` notation."""
        return self.format(style="S")

    def format(
        self,
        style: str = "S",
        sig_figs: int | None = None,
        mode: str = "gauss",
    ) -> str:
        """Format this measurement with explicit style (`'S'` or `'+-'`/`'pm'`), sig figs, and mode (`'gauss'` or `'max'`)."""
        v, u_g, unit_s = self._parts()
        u_val = _mag(self.max_u) if mode == "max" else u_g
        norm_style = "pm" if style in ("pm", "+-", "±", "P", "p") else "S"
        return _format_pomiar_value(v, u_val, unit_s, style=norm_style, sig_figs=sig_figs)

    def to(self, unit_str: str) -> Pomiar:
        """Convert value and all correlated uncertainty contributions to ``unit_str``."""
        if _is_quantity(self.val):
            new_val = self.val.to(unit_str)
            scale = _unit_scale(self.val._REGISTRY, self.val.units, new_val.units)
            return Pomiar._from_comps(new_val, _scale_comps(self._comps, scale))
        return Pomiar._from_comps(make_quantity(self.val, unit_str), dict(self._comps))

    def _parts(self) -> tuple[float, float, str]:
        if _is_quantity(self.val):
            v = float(self.val.magnitude)
            u = float(self.u.to(self.val.units).magnitude)
            unit_s = f"{self.val.units:~P}".strip()
            if unit_s == "dimensionless":
                unit_s = ""
            return v, u, unit_s
        return float(self.val), float(self.u), ""

    def __add__(self, other: Any) -> Pomiar:
        if isinstance(other, Pomiar):
            v = self.val + other.val
            if _is_quantity(v):
                s1 = _unit_scale(v._REGISTRY, self.val.units, v.units)
                s2 = _unit_scale(v._REGISTRY, other.val.units, v.units)
                return Pomiar._from_comps(v, _combine_comps(self._comps, s1, other._comps, s2))
            return Pomiar._from_comps(v, _combine_comps(self._comps, 1.0, other._comps, 1.0))
        v = self.val + other
        if _is_quantity(v) and _is_quantity(self.val):
            s1 = _unit_scale(v._REGISTRY, self.val.units, v.units)
            return Pomiar._from_comps(v, _scale_comps(self._comps, s1))
        return Pomiar._from_comps(v, dict(self._comps))

    def __radd__(self, other: Any) -> Pomiar:
        v = other + self.val
        if _is_quantity(v) and _is_quantity(self.val):
            s1 = _unit_scale(v._REGISTRY, self.val.units, v.units)
            return Pomiar._from_comps(v, _scale_comps(self._comps, s1))
        return Pomiar._from_comps(v, dict(self._comps))

    def __sub__(self, other: Any) -> Pomiar:
        if isinstance(other, Pomiar):
            v = self.val - other.val
            if _is_quantity(v):
                s1 = _unit_scale(v._REGISTRY, self.val.units, v.units)
                s2 = _unit_scale(v._REGISTRY, other.val.units, v.units)
                return Pomiar._from_comps(v, _combine_comps(self._comps, s1, other._comps, -s2))
            return Pomiar._from_comps(v, _combine_comps(self._comps, 1.0, other._comps, -1.0))
        v = self.val - other
        if _is_quantity(v) and _is_quantity(self.val):
            s1 = _unit_scale(v._REGISTRY, self.val.units, v.units)
            return Pomiar._from_comps(v, _scale_comps(self._comps, s1))
        return Pomiar._from_comps(v, dict(self._comps))

    def __rsub__(self, other: Any) -> Pomiar:
        v = other - self.val
        if _is_quantity(v) and _is_quantity(self.val):
            s1 = _unit_scale(v._REGISTRY, self.val.units, v.units)
            return Pomiar._from_comps(v, _scale_comps(self._comps, -s1))
        return Pomiar._from_comps(v, _scale_comps(self._comps, -1.0))

    def __mul__(self, other: Any) -> Pomiar:
        if isinstance(other, Pomiar):
            v = self.val * other.val
            v1 = _mag(self.val)
            v2 = _mag(other.val)
            return Pomiar._from_comps(v, _combine_comps(self._comps, v2, other._comps, v1))
        v = self.val * other
        other_mag = _mag(other)
        return Pomiar._from_comps(v, _scale_comps(self._comps, other_mag))

    def __rmul__(self, other: Any) -> Pomiar:
        v = other * self.val
        other_mag = _mag(other)
        return Pomiar._from_comps(v, _scale_comps(self._comps, other_mag))

    def __truediv__(self, other: Any) -> Pomiar:
        if isinstance(other, Pomiar):
            v = self.val / other.val
            v1 = _mag(self.val)
            v2 = _mag(other.val)
            return Pomiar._from_comps(
                v, _combine_comps(self._comps, 1.0 / v2, other._comps, -v1 / (v2 * v2))
            )
        v = self.val / other
        other_mag = _mag(other)
        return Pomiar._from_comps(v, _scale_comps(self._comps, 1.0 / other_mag))

    def __rtruediv__(self, other: Any) -> Pomiar:
        v = other / self.val
        other_mag = _mag(other)
        v1 = _mag(self.val)
        return Pomiar._from_comps(v, _scale_comps(self._comps, -other_mag / (v1 * v1)))

    def __pow__(self, exponent: Any) -> Pomiar:
        if isinstance(exponent, Pomiar):
            v1, c1 = _to_dimensionless_val_and_comps(self)
            v2, c2 = _to_dimensionless_val_and_comps(exponent)
            res = v1**v2
            df_dx = v2 * (v1 ** (v2 - 1.0)) if v2 != 0.0 else 0.0
            df_dy = res * math.log(v1) if v1 > 0.0 else 0.0
            return Pomiar._from_comps(res, _combine_comps(c1, df_dx, c2, df_dy))
        p = _mag(exponent)
        v = self.val**p
        v1 = _mag(self.val)
        if p == 0.0:
            deriv = 0.0
        elif p == 1.0:
            deriv = 1.0
        else:
            deriv = p * (v1 ** (p - 1.0))
        return Pomiar._from_comps(v, _scale_comps(self._comps, deriv))

    def __rpow__(self, base: Any) -> Pomiar:
        b = _mag(base)
        v2, c2 = _to_dimensionless_val_and_comps(self)
        res = b**v2
        deriv = res * math.log(b) if b > 0.0 else 0.0
        return Pomiar._from_comps(res, _scale_comps(c2, deriv))

    def __neg__(self) -> Pomiar:
        return Pomiar._from_comps(-self.val, _scale_comps(self._comps, -1.0))

    def __pos__(self) -> Pomiar:
        return Pomiar._from_comps(+self.val, dict(self._comps))

    def __abs__(self) -> Pomiar:
        if _mag(self.val) < 0.0:
            return -self
        return +self

    def __array_ufunc__(self, ufunc: Any, method: str, *inputs: Any, **kwargs: Any) -> Any:
        if method != "__call__" or kwargs:
            return NotImplemented
        name = getattr(ufunc, "__name__", "")

        if len(inputs) == 1 and isinstance(inputs[0], Pomiar):
            x = inputs[0]
            if name == "negative":
                return -x
            if name == "positive":
                return +x
            if name in ("absolute", "fabs"):
                return abs(x)
            if name == "square":
                return x**2
            if name == "sqrt":
                return x**0.5
            if name == "cbrt":
                v_m = _mag(x.val)
                val_out = x.val ** (1.0 / 3.0) if v_m >= 0 else -((-x.val) ** (1.0 / 3.0))
                deriv = (1.0 / 3.0) * (abs(v_m) ** (-2.0 / 3.0))
                return Pomiar._from_comps(val_out, _scale_comps(x._comps, deriv))
            if name == "sin":
                rad, comps = _to_radians_val_and_comps(x)
                return Pomiar._from_comps(math.sin(rad), _scale_comps(comps, math.cos(rad)))
            if name == "cos":
                rad, comps = _to_radians_val_and_comps(x)
                return Pomiar._from_comps(math.cos(rad), _scale_comps(comps, -math.sin(rad)))
            if name == "tan":
                rad, comps = _to_radians_val_and_comps(x)
                c = math.cos(rad)
                return Pomiar._from_comps(math.tan(rad), _scale_comps(comps, 1.0 / (c * c)))
            if name == "arcsin":
                vx, comps = _to_dimensionless_val_and_comps(x)
                return Pomiar._from_comps(
                    math.asin(vx), _scale_comps(comps, 1.0 / math.sqrt(1.0 - vx * vx))
                )
            if name == "arccos":
                vx, comps = _to_dimensionless_val_and_comps(x)
                return Pomiar._from_comps(
                    math.acos(vx), _scale_comps(comps, -1.0 / math.sqrt(1.0 - vx * vx))
                )
            if name == "arctan":
                vx, comps = _to_dimensionless_val_and_comps(x)
                return Pomiar._from_comps(
                    math.atan(vx), _scale_comps(comps, 1.0 / (1.0 + vx * vx))
                )
            if name == "exp":
                vx, comps = _to_dimensionless_val_and_comps(x)
                ev = math.exp(vx)
                return Pomiar._from_comps(ev, _scale_comps(comps, ev))
            if name == "log":
                vx, comps = _to_dimensionless_val_and_comps(x)
                return Pomiar._from_comps(math.log(vx), _scale_comps(comps, 1.0 / vx))
            if name == "log10":
                vx, comps = _to_dimensionless_val_and_comps(x)
                return Pomiar._from_comps(
                    math.log10(vx), _scale_comps(comps, 1.0 / (vx * math.log(10.0)))
                )
            if name == "log2":
                vx, comps = _to_dimensionless_val_and_comps(x)
                return Pomiar._from_comps(
                    math.log2(vx), _scale_comps(comps, 1.0 / (vx * math.log(2.0)))
                )
            if name == "sinh":
                vx, comps = _to_dimensionless_val_and_comps(x)
                return Pomiar._from_comps(math.sinh(vx), _scale_comps(comps, math.cosh(vx)))
            if name == "cosh":
                vx, comps = _to_dimensionless_val_and_comps(x)
                return Pomiar._from_comps(math.cosh(vx), _scale_comps(comps, math.sinh(vx)))
            if name == "tanh":
                vx, comps = _to_dimensionless_val_and_comps(x)
                ch = math.cosh(vx)
                return Pomiar._from_comps(math.tanh(vx), _scale_comps(comps, 1.0 / (ch * ch)))
            if name == "deg2rad":
                return x * (math.pi / 180.0)
            if name == "rad2deg":
                return x * (180.0 / math.pi)
            return NotImplemented

        if len(inputs) == 2:
            a, b = inputs
            if name == "add":
                return a + b
            if name == "subtract":
                return a - b
            if name == "multiply":
                return a * b
            if name in ("true_divide", "divide"):
                return a / b
            if name == "power":
                return a**b
            if name == "arctan2":
                if isinstance(a, Pomiar) and isinstance(b, Pomiar):
                    if _is_quantity(a.val) and _is_quantity(b.val):
                        b = b.to(a.val.units)
                    vy, cy = _mag(a.val), a._comps
                    vx, cx = _mag(b.val), b._comps
                    denom = vx * vx + vy * vy
                    return Pomiar._from_comps(
                        math.atan2(vy, vx), _combine_comps(cy, vx / denom, cx, -vy / denom)
                    )
                if isinstance(a, Pomiar):
                    vy, cy = _mag(a.val), a._comps
                    vx = _mag(b.to(a.val.units)) if (_is_quantity(a.val) and _is_quantity(b)) else _mag(b)
                    denom = vx * vx + vy * vy
                    return Pomiar._from_comps(math.atan2(vy, vx), _scale_comps(cy, vx / denom))
                if isinstance(b, Pomiar):
                    vx, cx = _mag(b.val), b._comps
                    vy = _mag(a.to(b.val.units)) if (_is_quantity(b.val) and _is_quantity(a)) else _mag(a)
                    denom = vx * vx + vy * vy
                    return Pomiar._from_comps(math.atan2(vy, vx), _scale_comps(cx, -vy / denom))

        return NotImplemented

    def __eq__(self, other: Any) -> bool:
        if not isinstance(other, Pomiar):
            return False
        return bool(self.val == other.val and self.u == other.u)

    def __format__(self, spec: str) -> str:
        s = spec.strip()
        if not s:
            return str(self)
        m = _FORMAT_SPEC_RE.match(s)
        if not m:
            raise ValueError(f"Unsupported format specification '{spec}' for Pomiar")
        prec_str, fixed_flag, style_tok, max_flag = m.groups()
        v, u_g, unit_s = self._parts()
        u_val = _mag(self.max_u) if max_flag else u_g
        style = "pm" if style_tok in ("pm", "+-", "±", "P", "p") else "S"
        if fixed_flag:
            decimals = int(prec_str) if prec_str is not None else 2
            return _format_pomiar_value(v, u_val, unit_s, style=style, fixed_decimals=decimals)
        sig_figs = int(prec_str) if prec_str is not None else None
        return _format_pomiar_value(v, u_val, unit_s, style=style, sig_figs=sig_figs)

    def __str__(self) -> str:
        v, u, unit_s = self._parts()
        return _format_pomiar_value(v, u, unit_s, style="S")

    def __repr__(self) -> str:
        return str(self)


class _StructBase:
    __physpy_units__: dict[str, str] = {}

    def __init_subclass__(cls, **kwargs: Any) -> None:
        super().__init_subclass__(**kwargs)
        dataclasses.dataclass(cls)

    def __post_init__(self) -> None:
        units_map = getattr(type(self), "__physpy_units__", {})
        for fname, unit_str in units_map.items():
            val = getattr(self, fname, None)
            if val is not None:
                object.__setattr__(self, fname, convert_quantity(val, unit_str))

    def __setattr__(self, name: str, value: Any) -> None:
        units_map = getattr(type(self), "__physpy_units__", {})
        if value is not None and name in units_map:
            value = convert_quantity(value, units_map[name])
        super().__setattr__(name, value)


def make_struct_base(units_map: dict[str, str] | None = None) -> type[_StructBase]:
    if not units_map:
        return _StructBase
    return type("_PhysPyStructBase", (_StructBase,), {"__physpy_units__": dict(units_map)})


setattr(builtins, STRUCT_FN, make_struct_base)
setattr(builtins, POMIAR_NAME, Pomiar)


def _split_comment_outside_strings(line: str) -> tuple[str, str]:
    quote: str | None = None
    i = 0
    while i < len(line):
        ch = line[i]
        if quote:
            if ch == "\\":
                i += 2
                continue
            if ch == quote:
                quote = None
        else:
            if ch in ("'", '"'):
                quote = ch
            elif ch == "#":
                return line[:i], line[i:]
        i += 1
    return line, ""


def rewrite_structs(src: str) -> str:
    """Rewrite ``struct Name:`` blocks into ``@dataclass`` classes with ``None`` defaults."""
    if "struct" not in src:
        return src

    lines = src.splitlines(keepends=True)
    n = len(lines)
    i = 0
    out: list[str] = []

    while i < n:
        line = lines[i]
        raw_no_nl = line.rstrip("\r\n")
        nl = line[len(raw_no_nl) :]
        m_hdr = _STRUCT_HEADER_RE.match(raw_no_nl)
        if not m_hdr:
            out.append(line)
            i += 1
            continue

        indent, export_kw, struct_name, orig_bases, hdr_comment = m_hdr.groups()
        export_kw = export_kw or ""
        hdr_comment = f"  {hdr_comment}" if hdr_comment else ""
        base_indent_len = len(indent)
        header_out_idx = len(out)
        out.append("")  # placeholder for rewritten class header
        i += 1

        unit_fields: dict[str, str] = {}
        body_indent_len: int | None = None

        while i < n:
            bline = lines[i]
            b_no_nl = bline.rstrip("\r\n")
            b_nl = bline[len(b_no_nl) :]
            stripped = b_no_nl.strip()

            if not stripped or stripped.startswith("#"):
                out.append(bline)
                i += 1
                continue

            cur_indent_len = len(b_no_nl) - len(b_no_nl.lstrip(" \t"))
            if cur_indent_len <= base_indent_len:
                break

            if body_indent_len is None:
                body_indent_len = cur_indent_len

            # Only rewrite top-level fields of the struct body (skip nested defs/methods)
            if cur_indent_len == body_indent_len and not stripped.startswith(
                ("def ", "async def ", "class ", "@", "pass", '"""', "'''")
            ):
                code_part, comment_part = _split_comment_outside_strings(b_no_nl)
                comment_suffix = f"  {comment_part.strip()}" if comment_part else ""

                m_unit = _FIELD_UNIT_RE.match(code_part)
                if m_unit:
                    f_ind, fname, unit_str, default_val, _ = m_unit.groups()
                    unit_fields[fname] = unit_str.strip()
                    default_expr = default_val.strip() if default_val else "None"
                    out.append(f"{f_ind}{fname}: object = {default_expr}{comment_suffix}{b_nl}")
                    i += 1
                    continue

                if "=" not in code_part:
                    m_typed = _FIELD_TYPED_RE.match(code_part)
                    if m_typed:
                        f_ind, fname, ftype, _ = m_typed.groups()
                        ftype_s = ftype.strip()
                        if "| None" not in ftype_s and "Optional" not in ftype_s:
                            ftype_s = f"{ftype_s} | None"
                        out.append(f"{f_ind}{fname}: {ftype_s} = None{comment_suffix}{b_nl}")
                        i += 1
                        continue

                    m_bare = _FIELD_BARE_RE.match(code_part)
                    if m_bare:
                        f_ind, fname, _ = m_bare.groups()
                        out.append(f"{f_ind}{fname}: object = None{comment_suffix}{b_nl}")
                        i += 1
                        continue

            out.append(bline)
            i += 1

        struct_call = f"{STRUCT_FN}({unit_fields!r})" if unit_fields else f"{STRUCT_FN}()"
        bases = f"{orig_bases.strip()}, {struct_call}" if orig_bases and orig_bases.strip() else struct_call
        out[header_out_idx] = f"{indent}{export_kw}class {struct_name}({bases}):{hdr_comment}{nl}"

    return "".join(out)


_DEC_NUM_RE = re.compile(r"^(?:\d[\d_]*(?:\.[\d_]*)?|\.\d[\d_]*)$")
_SCI_EXP_NAME_RE = re.compile(r"^[eE](\d+)$")


def _format_decimal_literal(d: Decimal) -> str:
    if d == 0:
        return "0"
    norm = d.normalize()
    adj = norm.adjusted()
    if -4 <= adj <= 6:
        s = format(norm, "f")
        return s.rstrip("0").rstrip(".") if "." in s else s
    return format(norm, "g").lower()


def rewrite_measurements(src: str) -> str:
    """Rewrite concise measurement literals into ``Pomiar(...)`` calls.

    Supported forms (no whitespace between the number and ``(``):
    - ``9.312(12)`` -> ``Pomiar(9.312, 0.012)``
    - ``9.885(33) [mm]`` -> ``Pomiar(9.885 [mm], 0.033 [mm])``
    - ``120(5) [mm]`` -> ``Pomiar(120 [mm], 5 [mm])``
    - ``120(0.5)`` -> ``Pomiar(120, 0.5)``
    - ``1.23(4)e-5 [m]`` -> ``Pomiar(1.23e-5 [m], 4e-7 [m])``

    Plain integer implicit multiplication without units (like ``2(3)`` or ``2(a + b)``) is left untouched.
    """
    if "(" not in src:
        return src

    toks = list(tokenize.generate_tokens(io.StringIO(src).readline))
    lines = src.splitlines(keepends=True)
    edits: list[tuple[int, int, int, str]] = []

    i = 0
    n = len(toks)
    while i < n:
        tok = toks[i]
        if (
            tok.type == tokenize.NUMBER
            and _DEC_NUM_RE.match(tok.string)
            and i + 3 < n
            and toks[i + 1].type == tokenize.OP
            and toks[i + 1].string == "("
            and toks[i + 1].start == tok.end
            and toks[i + 2].type == tokenize.NUMBER
            and _DEC_NUM_RE.match(toks[i + 2].string)
            and toks[i + 3].type == tokenize.OP
            and toks[i + 3].string == ")"
            and toks[i + 3].start[0] == tok.start[0]
        ):
            row = tok.start[0]
            unc_tok = toks[i + 2]
            rparen = toks[i + 3]

            # Optional scientific notation suffix directly after `)`: `e-5`, `E+3`, `e5`
            exp_val = 0
            exp_suffix = ""
            end_idx = i + 3
            if end_idx + 1 < n and toks[end_idx + 1].type == tokenize.NAME and toks[end_idx + 1].start == rparen.end:
                nxt_name = toks[end_idx + 1]
                m_exp_inline = _SCI_EXP_NAME_RE.match(nxt_name.string)
                if m_exp_inline:
                    exp_val = int(m_exp_inline.group(1))
                    exp_suffix = nxt_name.string
                    end_idx = end_idx + 1
                elif (
                    nxt_name.string in ("e", "E")
                    and end_idx + 3 < n
                    and toks[end_idx + 2].type == tokenize.OP
                    and toks[end_idx + 2].string in ("+", "-")
                    and toks[end_idx + 2].start == nxt_name.end
                    and toks[end_idx + 3].type == tokenize.NUMBER
                    and toks[end_idx + 3].string.isdigit()
                    and toks[end_idx + 3].start == toks[end_idx + 2].end
                ):
                    sign_tok = toks[end_idx + 2]
                    exp_num_tok = toks[end_idx + 3]
                    exp_val = int(sign_tok.string + exp_num_tok.string)
                    exp_suffix = f"{nxt_name.string}{sign_tok.string}{exp_num_tok.string}"
                    end_idx = end_idx + 3

            # Optional `[unit]` on the same line right after the measurement
            has_unit = False
            unit_raw = ""
            final_end_col = toks[end_idx].end[1]
            next_i = end_idx + 1
            if (
                end_idx + 1 < n
                and toks[end_idx + 1].type == tokenize.OP
                and toks[end_idx + 1].string == "["
                and toks[end_idx + 1].start[0] == row
            ):
                lbracket = toks[end_idx + 1]
                j = end_idx + 2
                depth = 1
                rbracket: tokenize.TokenInfo | None = None
                while j < n:
                    t = toks[j]
                    if t.start[0] != row or t.type in (
                        tokenize.NEWLINE,
                        tokenize.NL,
                        tokenize.COMMENT,
                        tokenize.ENDMARKER,
                    ):
                        break
                    if t.type == tokenize.OP and t.string == "[":
                        depth += 1
                    elif t.type == tokenize.OP and t.string == "]":
                        depth -= 1
                        if depth == 0:
                            rbracket = t
                            break
                    j += 1

                if rbracket is not None:
                    line_str = lines[row - 1]
                    cand_unit = line_str[lbracket.end[1] : rbracket.start[1]].strip()
                    if cand_unit:
                        has_unit = True
                        unit_raw = cand_unit
                        final_end_col = rbracket.end[1]
                        next_i = j + 1

            # Disambiguate from integer implicit multiplication like `2(3)`
            if "." in tok.string or "." in unc_tok.string or exp_suffix or has_unit:
                num_clean = tok.string.replace("_", "")
                unc_clean = unc_tok.string.replace("_", "")
                if "." in unc_clean:
                    u_dec = Decimal(unc_clean) * (Decimal(10) ** exp_val)
                else:
                    dec_places = len(num_clean.split(".", 1)[1]) if "." in num_clean else 0
                    u_dec = Decimal(unc_clean) * (Decimal(10) ** (exp_val - dec_places))

                u_str = _format_decimal_literal(u_dec)
                val_expr = f"{tok.string}{exp_suffix}"
                if has_unit:
                    replacement = f"{POMIAR_NAME}({val_expr} [{unit_raw}], {u_str} [{unit_raw}])"
                else:
                    replacement = f"{POMIAR_NAME}({val_expr}, {u_str})"
                edits.append((row, tok.start[1], final_end_col, replacement))
                i = next_i
                continue

        i += 1

    if not edits:
        return src

    for row, c1, c2, replacement in reversed(edits):
        lines[row - 1] = lines[row - 1][:c1] + replacement + lines[row - 1][c2:]
    return "".join(lines)
