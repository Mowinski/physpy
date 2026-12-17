"""Symbolic math via SymPy: ``sym"..."`` LaTeX literals and pipe-friendly helpers.

Features:
- Source pass ``rewrite_symbolic``: turns ``sym"\\frac{1}{2} m v^2"`` (and single/triple
  quoted variants) into ``__physpy_sym__('\\\\frac{1}{2} m v^2')`` *before* all other
  source passes so symbols, constants, and units inside ``sym"..."`` are never altered.
- AST pass ``SymbolicArgTransformer``: wraps bare variable names in symbolic helper
  calls (``diff``, ``integrate``, ``solve``, ``series``) so expressions like
  ``sym"\\frac{1}{2} m v^2" |> diff(v)`` work without pre-declaring ``v = Symbol('v')``
  and without colliding with numeric/unit variables of the same name.
- Runtime parser ``parse_symbolic_latex``: uses SymPy's pure-Python Lark LaTeX backend
  (no ANTLR / Java dependencies) with PhysPy symbol mapping (``\\rho_0``, ``\\omega_0``,
  ``\\Delta x``, uppercase Greek, ``\\hbar``, ``\\nabla``, ``\\pi``, accented symbols).
- Runtime pipe-friendly helpers: ``diff``, ``integrate``, ``solve``, ``simplify``,
  ``series``, ``expand``, ``factor``.
- Automatic LaTeX formatting for ``sympy.Basic`` / ``Eq`` / ``MatrixBase`` / ``solve`` outputs.
"""

from __future__ import annotations

import ast
import builtins
import re
import sys
import unicodedata
from collections.abc import Callable
from typing import Any

from .errors import TranspileError, position
from .symbols import ACCENTS, IDENTIFIERS, SYMBOLS

SYM_FN = "__physpy_sym__"
SYM_ARG_FN = "__physpy_sym_arg__"

_SYMBOLIC_VAR_ARG_FUNCS = frozenset({"diff", "integrate", "solve", "series"})

# Match regular Python string literals so rewrite_symbolic never rewrites inside them.
_REGULAR_STRING_START_RE = re.compile(r"(?i)([rbuft]{0,2})('''|\"\"\"|'|\")")
_SYM_LITERAL_START_RE = re.compile(r"sym('''|\"\"\"|'|\")")

# Reverse map from PhysPy Unicode identifier glyph -> LaTeX command name (e.g. 'ρ' -> 'rho').
_UNICODE_TO_LATEX: dict[str, str] = {ident: name for name, ident in IDENTIFIERS.items() if len(ident) == 1}
# Also map non-NFKC glyphs from SYMBOLS (e.g. '∇' -> 'nabla')
for _name, _glyph in SYMBOLS.items():
    _UNICODE_TO_LATEX.setdefault(_glyph, _name)

# Combining accent character -> LaTeX accent command
_COMBINING_TO_ACCENT: dict[str, str] = {
    "\u0304": "bar",
    "\u0302": "hat",
    "\u20d7": "vec",
    "\u0307": "dot",
    "\u0308": "ddot",
    "\u0303": "tilde",
}

# All known Greek / physics LaTeX command names (including variants)
_EXTRA_GREEK_VARIANTS = ("varepsilon", "vartheta", "varphi", "varrho", "varsigma")
_ALL_PHYS_LATEX_NAMES = sorted(
    set(SYMBOLS.keys()) | set(_EXTRA_GREEK_VARIANTS),
    key=len,
    reverse=True,
)
_ALL_PHYS_LATEX_ALT = "|".join(_ALL_PHYS_LATEX_NAMES)

# Greek commands already handled natively (without subscript) by SymPy's Lark grammar
_LARK_NATIVE_BARE_GREEK = frozenset(
    {
        "alpha",
        "beta",
        "gamma",
        "delta",
        "epsilon",
        "varepsilon",
        "zeta",
        "eta",
        "theta",
        "vartheta",
        "kappa",
        "lambda",
        "mu",
        "nu",
        "xi",
        "rho",
        "varrho",
        "tau",
        "upsilon",
        "phi",
        "varphi",
        "chi",
        "psi",
        "omega",
    }
)

# Combined regex for preprocessing PhysPy symbols inside LaTeX before Lark parsing.
# Note: `\overline` is deliberately excluded so SymPy's Lark conjugate rule still works.
_PREPROCESS_ACCENT_NAMES = "vec|hat|bar|dot|ddot|tilde"
_SUBSCRIPT_OPT = r"(?:_(?:\{([^{}]+)\}|([A-Za-z0-9])))?"

_LATEX_SYMBOL_RE = re.compile(
    rf"\\({_PREPROCESS_ACCENT_NAMES})\{{([^{{}}]+)\}}{_SUBSCRIPT_OPT}"
    rf"|\\Delta[ \t]+(\\(?:{_ALL_PHYS_LATEX_ALT})(?![A-Za-z])|[A-Za-z]){_SUBSCRIPT_OPT}(?![A-Za-z])"
    rf"|\\({_ALL_PHYS_LATEX_ALT})(?![A-Za-z]){_SUBSCRIPT_OPT}"
)

# Fix Lark's `rho_{0}` -> `rho_0` if any slipped through untouched
_LARK_BRACED_GREEK_SUB_RE = re.compile(rf"^({_ALL_PHYS_LATEX_ALT})_\{{([^{{}}]+)\}}$")


def _encode_alpha_index(idx: int) -> str:
    """Encode non-negative int as lowercase ASCII letters only (valid inside Lark subscript)."""
    chars: list[str] = []
    n = idx
    while True:
        chars.append(chr(ord("a") + (n % 26)))
        n = n // 26 - 1
        if n < 0:
            break
    return "".join(reversed(chars))


def _scan_regular_string_end(src: str, i: int, quote: str) -> int:
    """Return index immediately past the closing ``quote`` starting from body index ``i``."""
    n = len(src)
    while i < n:
        if src.startswith(quote, i):
            return i + len(quote)
        if len(quote) == 1 and src[i] == "\n":
            return i
        if src[i] == "\\":
            i += 2
            continue
        i += 1
    return n


def _scan_raw_sym_string(src: str, start_idx: int, body_start: int, quote: str) -> tuple[str, int]:
    """Scan a ``sym"..."`` literal body as raw text, returning ``(body, end_idx)``.

    An odd number of backslashes immediately before ``quote`` escapes the quote
    (standard Python raw-string rule); an even number closes the literal.
    """
    n = len(src)
    i = body_start
    while i < n:
        if len(quote) == 1 and src[i] == "\n":
            raise TranspileError("unterminated sym string literal", *position(src, start_idx))
        if src.startswith(quote, i):
            # Count consecutive backslashes immediately before i
            bs = 0
            k = i - 1
            while k >= body_start and src[k] == "\\":
                bs += 1
                k -= 1
            if bs % 2 == 0:
                return src[body_start:i], i + len(quote)
            i += 1
            continue
        i += 1
    raise TranspileError("unterminated sym string literal", *position(src, start_idx))


def rewrite_symbolic(src: str) -> str:
    """Source pass: ``sym"\\frac{1}{2} m v^2"`` -> ``__physpy_sym__('\\\\frac{1}{2} m v^2')``.

    Runs first in ``SOURCE_PASSES`` so LaTeX contents inside ``sym"..."`` are opaque
    standard Python string literals and never collide with symbols, constants, or units.
    Preserves line numbers even for multi-line triple-quoted ``sym\"\"\"...\"\"\"`` literals.
    """
    if "sym" not in src:
        return src

    out: list[str] = []
    i, n = 0, len(src)
    while i < n:
        c = src[i]

        # Skip comments
        if c == "#":
            end = src.find("\n", i)
            end = n if end == -1 else end
            out.append(src[i:end])
            i = end
            continue

        # Check for sym"..." / sym'...' / sym"""...""" / sym'''...'''
        prev_is_ident = i > 0 and (src[i - 1].isalnum() or src[i - 1] == "_")
        if c == "s" and not prev_is_ident:
            m_sym = _SYM_LITERAL_START_RE.match(src, i)
            if m_sym:
                quote = m_sym.group(1)
                body, end_idx = _scan_raw_sym_string(src, i, m_sym.end(), quote)
                nl_count = body.count("\n")
                if nl_count:
                    out.append(f"({SYM_FN}({body!r})" + ("\n" * nl_count) + ")")
                else:
                    out.append(f"{SYM_FN}({body!r})")
                i = end_idx
                continue

        # Skip regular Python strings untouched
        if c in "'\"" or (c.isalpha() and not prev_is_ident):
            m_str = None if prev_is_ident else _REGULAR_STRING_START_RE.match(src, i)
            if m_str:
                quote = m_str.group(2)
                end_idx = _scan_regular_string_end(src, m_str.end(), quote)
                out.append(src[i:end_idx])
                i = end_idx
                continue

        out.append(c)
        i += 1

    return "".join(out)


class _SymArg:
    """Wrapper produced by ``__physpy_sym_arg__`` for bare identifier arguments in symbolic calls."""

    __slots__ = ("name", "has_value", "value")

    def __init__(self, name: str, has_value: bool, value: Any = None) -> None:
        self.name = name
        self.has_value = has_value
        self.value = value

    def __repr__(self) -> str:
        return f"_SymArg({self.name!r}, has_value={self.has_value!r}, value={self.value!r})"


def resolve_sym_arg(fn: Any, name: str, getter: Callable[[], Any]) -> Any:
    """Runtime helper for bare variable args in ``diff``, ``integrate``, ``solve``, ``series``.

    If ``fn`` is a PhysPy symbolic helper, catches ``NameError`` and returns a ``_SymArg``
    carrying both the identifier name and (if defined) its runtime value.
    If the user shadowed ``diff``/``solve``/etc. with another function (e.g. ``numpy.diff``),
    behaves identically to normal Python evaluation.
    """
    if not getattr(fn, "__physpy_symbolic__", False):
        return getter()
    try:
        val = getter()
        return _SymArg(name, True, val)
    except NameError:
        return _SymArg(name, False, None)


def _wrap_sym_arg_expr(func_name: str, node: ast.expr) -> ast.expr:
    """Wrap bare ``ast.Name`` nodes inside symbolic variable/limit arguments."""
    if isinstance(node, ast.Name):
        call = ast.Call(
            func=ast.Name(id=SYM_ARG_FN, ctx=ast.Load()),
            args=[
                ast.Name(id=func_name, ctx=ast.Load()),
                ast.Constant(value=node.id),
                ast.Lambda(
                    args=ast.arguments(
                        posonlyargs=[],
                        args=[],
                        vararg=None,
                        kwonlyargs=[],
                        kw_defaults=[],
                        kwarg=None,
                        defaults=[],
                    ),
                    body=ast.Name(id=node.id, ctx=ast.Load()),
                ),
            ],
            keywords=[],
        )
        return ast.copy_location(call, node)
    if isinstance(node, ast.Tuple):
        new_elts = [_wrap_sym_arg_expr(func_name, e) for e in node.elts]
        return ast.copy_location(ast.Tuple(elts=new_elts, ctx=node.ctx), node)
    if isinstance(node, ast.List):
        new_elts = [_wrap_sym_arg_expr(func_name, e) for e in node.elts]
        return ast.copy_location(ast.List(elts=new_elts, ctx=node.ctx), node)
    if isinstance(node, ast.UnaryOp) and isinstance(node.op, (ast.USub, ast.UAdd)) and isinstance(node.operand, ast.Name):
        # Handles e.g. `integrate((x, -oo, oo))` or `integrate((x, -\pi, \pi))`
        # Wrap only the sign + name via a tiny runtime expression if needed:
        # Wait: `-_SymArg(...)` would fail TypeError unless `_SymArg` supports `__neg__`/`__pos__`!
        # Let's support `__neg__` and `__pos__` on `_SymArg`? Even better: wrap the operand!
        wrapped = _wrap_sym_arg_expr(func_name, node.operand)
        return ast.copy_location(ast.UnaryOp(op=node.op, operand=wrapped), node)
    return node


class _NegatedSymArg:
    """Represents unary ``-arg`` or ``+arg`` applied to a ``_SymArg`` (e.g. ``-oo``, ``-\\pi``)."""

    __slots__ = ("inner", "neg")

    def __init__(self, inner: _SymArg, neg: bool) -> None:
        self.inner = inner
        self.neg = neg


def _symarg_neg(self: _SymArg) -> _NegatedSymArg:
    return _NegatedSymArg(self, neg=True)


def _symarg_pos(self: _SymArg) -> _NegatedSymArg:
    return _NegatedSymArg(self, neg=False)


_SymArg.__neg__ = _symarg_neg  # type: ignore[method-assign]
_SymArg.__pos__ = _symarg_pos  # type: ignore[method-assign]


class SymbolicArgTransformer(ast.NodeTransformer):
    """AST pass (after ``PipeTransformer``) wrapping bare variable args in symbolic calls."""

    def visit_Call(self, node: ast.Call) -> ast.AST:
        self.generic_visit(node)
        if isinstance(node.func, ast.Name) and node.func.id in _SYMBOLIC_VAR_ARG_FUNCS:
            fname = node.func.id
            if len(node.args) >= 2:
                node.args = [node.args[0]] + [_wrap_sym_arg_expr(fname, a) for a in node.args[1:]]
            if node.keywords:
                for kw in node.keywords:
                    if kw.arg in ("x", "x0", "symbols"):
                        kw.value = _wrap_sym_arg_expr(fname, kw.value)
        return node


def _clean_subscript(sub: str) -> str:
    """Normalize a LaTeX subscript like `\\text{max}` or `0` for SymPy Symbol names."""
    s = sub.strip()
    m_txt = re.fullmatch(r"\\(?:text|mathrm|mathit)\{([^{}]+)\}", s)
    if m_txt:
        s = m_txt.group(1).strip()
    if s.startswith("\\") and s[1:] in SYMBOLS:
        s = s[1:]
    return s


def _preprocess_physpy_latex(latex_str: str) -> tuple[str, dict[str, Any]]:
    """Replace PhysPy-specific LaTeX symbols with Lark-safe placeholders.

    Returns ``(preprocessed_latex, placeholder_to_sympy_obj)``.
    """
    import sympy

    replacements: dict[str, Any] = {}
    cache: dict[tuple[str, str], str] = {}

    def _alloc(key: tuple[str, str], sym_obj: Any) -> str:
        existing = cache.get(key)
        if existing is not None:
            return existing
        code = _encode_alpha_index(len(cache))
        placeholder = f"P_{{physpysym{code}}}"
        cache[key] = placeholder
        replacements[placeholder] = sym_obj
        return placeholder

    def _sub(m: re.Match[str]) -> str:
        (
            acc_cmd,
            acc_inner,
            acc_sub_b,
            acc_sub_s,
            delta_var,
            delta_sub_b,
            delta_sub_s,
            sym_name,
            sym_sub_b,
            sym_sub_s,
        ) = m.groups()

        # 1. Accented symbol: \vec{v}, \vec{v}_0, \bar{u}_a, \hat{\theta}
        if acc_cmd is not None and acc_inner is not None:
            sub = acc_sub_b if acc_sub_b is not None else acc_sub_s
            base_latex = f"\\{acc_cmd}{{{acc_inner.strip()}}}"
            if sub is not None:
                full_name = f"{base_latex}_{{{sub.strip()}}}"
            else:
                full_name = base_latex
            return _alloc(("acc", full_name), sympy.Symbol(full_name))

        # 2. \Delta x / \Delta t / \Delta x_0 / \Delta \theta
        if delta_var is not None:
            sub = delta_sub_b if delta_sub_b is not None else delta_sub_s
            if sub is not None:
                full_name = f"\\Delta {delta_var}_{{{sub.strip()}}}"
            else:
                full_name = f"\\Delta {delta_var}"
            return _alloc(("delta", full_name), sympy.Symbol(full_name))

        # 3. Greek / special symbol from symbols.json (with optional subscript)
        if sym_name is not None:
            sub = sym_sub_b if sym_sub_b is not None else sym_sub_s
            if sym_name == "pi" and sub is None:
                return _alloc(("const", "pi"), sympy.pi)
            if sym_name == "nabla":
                full_name = f"\\nabla_{{{sub.strip()}}}" if sub is not None else "\\nabla"
                return _alloc(("nabla", full_name), sympy.Symbol(full_name))
            if sub is not None:
                clean_sub = _clean_subscript(sub)
                # Use `rho_0` / `omega_0` naming so sympy.latex renders `\rho_{0}`, `\omega_{0}`
                full_name = f"{sym_name}_{clean_sub}"
                return _alloc(("sym", full_name), sympy.Symbol(full_name))
            if sym_name not in _LARK_NATIVE_BARE_GREEK:
                return _alloc(("sym", sym_name), sympy.Symbol(sym_name))
            # Bare native Greek letter (e.g. \alpha, \rho, \omega) handled directly by Lark
            return m.group(0)

        return m.group(0)

    processed = _LATEX_SYMBOL_RE.sub(_sub, latex_str)
    return processed, replacements


def _normalize_parsed_symbols(expr: Any) -> Any:
    """Fix any remaining Lark-generated ``Symbol('rho_{0}')`` -> ``Symbol('rho_0')``."""
    import sympy

    if not isinstance(expr, sympy.Basic):
        return expr
    fixes: dict[Any, Any] = {}
    for sym in expr.free_symbols:
        m = _LARK_BRACED_GREEK_SUB_RE.match(sym.name)
        if m:
            fixes[sym] = sympy.Symbol(f"{m.group(1)}_{m.group(2)}")
    return expr.xreplace(fixes) if fixes else expr


_NO_MUL_AFTER_POW_CMDS = frozenset(
    {
        "sin",
        "cos",
        "tan",
        "cot",
        "sec",
        "csc",
        "sinh",
        "cosh",
        "tanh",
        "arcsin",
        "arccos",
        "arctan",
        "arccsc",
        "arcsec",
        "arccot",
        "arsinh",
        "arcosh",
        "artanh",
        "log",
        "ln",
        "lg",
        "exp",
        "int",
        "intop",
        "sum",
        "prod",
        "lim",
    }
)

_NON_FACTOR_CMDS = frozenset(
    {
        "cdot",
        "times",
        "div",
        "pm",
        "mp",
        "le",
        "leq",
        "leqslant",
        "ge",
        "geq",
        "geqslant",
        "ne",
        "neq",
        "to",
        "rightarrow",
        "Rightarrow",
        "longrightarrow",
        "Longrightarrow",
        "right",
        "end",
        "limits",
        "nolimits",
        "quad",
        "qquad",
        "thinspace",
        "medspace",
        "thickspace",
        "negthinspace",
        "negmedspace",
        "negthickspace",
        "ast",
        "prime",
    }
)


def _skip_braced_group(s: str, i: int) -> int:
    """Given ``s[i] == '{'``, return index immediately after matching ``'}'``."""
    depth = 0
    n = len(s)
    while i < n:
        ch = s[i]
        if ch == "\\" and i + 1 < n:
            i += 2
            continue
        if ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
            if depth == 0:
                return i + 1
        i += 1
    return n


def _starts_multiplicand(s: str, j: int, has_integral: bool) -> bool:
    """Return True if ``s[j:]`` starts a factor that can follow ``^exp`` or ``)`` via implicit multiplication."""
    if j >= len(s):
        return False
    ch = s[j]
    if ch == "(" or ch.isdigit():
        return True
    if ch == "\\":
        m = re.match(r"\\([A-Za-z]+)", s[j:])
        if not m:
            return False
        cmd = m.group(1)
        if cmd in _NON_FACTOR_CMDS:
            return False
        if has_integral and cmd in ("mathrm", "text") and re.match(r"\\(?:mathrm|text)\{d\}", s[j:]):
            return False
        return True
    if ch.isalpha():
        # Preserve integral differentials like `\int_0^1 x^2 dx`
        if has_integral and ch == "d" and re.match(
            r"d(?:[A-Za-z](?![A-Za-z])|\\[A-Za-z]+|P_\{physpysym[a-z]+\})(?=\s*(?:$|[)\]},+\-=<>&]))",
            s[j:],
        ):
            return False
        return True
    return False


def _insert_implicit_mul(latex_str: str) -> str:
    """Insert explicit ``\\cdot`` after superscripts and ``)`` where SymPy's Lark grammar lacks implicit mul.

    SymPy's Lark LaTeX grammar does not allow adjacent expressions after superscripts
    (e.g. ``a b^2 c``, ``\\rho_0 \\omega_0^2 \\Delta x``) or after parenthesized groups
    followed by powers/fractions (e.g. ``(a + b) x^2``, ``(a + b) \\frac{1}{2}``).
    """
    n = len(latex_str)
    has_integral = "\\int" in latex_str
    out: list[str] = []
    i = 0
    last_cmd = ""
    after_limit_base = False

    while i < n:
        ch = latex_str[i]

        if ch == "\\":
            m = re.match(r"\\([A-Za-z]+)", latex_str[i:])
            if m:
                cmd = m.group(1)
                out.append(m.group(0))
                i += len(m.group(0))
                if cmd in _NO_MUL_AFTER_POW_CMDS:
                    last_cmd = cmd
                    after_limit_base = True
                elif cmd not in ("limits", "nolimits"):
                    last_cmd = cmd
                    after_limit_base = False
                continue
            out.append(latex_str[i : i + 2])
            i += 2
            last_cmd = ""
            after_limit_base = False
            continue

        if ch == "_" and after_limit_base:
            # Keep `\int_0^1` / `\sum_{i=1}^n` marked as operator-limit base
            out.append(ch)
            i += 1
            if i < n and latex_str[i] == "{":
                end = _skip_braced_group(latex_str, i)
                out.append(latex_str[i:end])
                i = end
            elif i < n:
                out.append(latex_str[i])
                i += 1
            continue

        if ch == "^":
            is_op_pow = last_cmd in _NO_MUL_AFTER_POW_CMDS or after_limit_base
            out.append(ch)
            i += 1
            if i < n and latex_str[i] == "{":
                end = _skip_braced_group(latex_str, i)
                out.append(latex_str[i:end])
                i = end
            elif i < n and latex_str[i] == "\\":
                m = re.match(r"\\[A-Za-z]+", latex_str[i:])
                if m:
                    out.append(m.group(0))
                    i += len(m.group(0))
                else:
                    out.append(latex_str[i])
                    i += 1
            elif i < n:
                out.append(latex_str[i])
                i += 1

            # Check if a subscript follows `\int^1_0` before deciding on operator base
            if not is_op_pow:
                j = i
                while j < n and latex_str[j] in " \t\n\r":
                    j += 1
                if _starts_multiplicand(latex_str, j, has_integral):
                    out.append(" \\cdot ")
                    i = j
            last_cmd = ""
            continue

        if ch == ")":
            out.append(ch)
            i += 1
            last_cmd = ""
            after_limit_base = False
            j = i
            while j < n and latex_str[j] in " \t\n\r":
                j += 1
            if _starts_multiplicand(latex_str, j, has_integral):
                out.append(" \\cdot ")
                i = j
            continue

        if ch not in " \t\n\r":
            last_cmd = ""
            after_limit_base = False
        out.append(ch)
        i += 1

    return "".join(out)


def _ambig_score(expr: Any) -> tuple[int, int]:
    """Score ambiguous Lark parse candidates (lower is preferred).

    1. Prefer algebraic multiplication over unknown function calls (fewest ``AppliedUndef``),
       so physics formulas like ``\\frac{1}{2} k (\\Delta x)^2`` parse as products.
    2. Prefer separating additive terms outside trig/log/exp calls, so expressions like
       ``\\sin^2(x) + \\cos^2(x)`` parse as ``sin(x)**2 + cos(x)**2`` rather than
       ``sin(x + cos(x)**2)**2``.
    """
    from sympy import Add, Function
    from sympy.core.function import AppliedUndef

    undef_count = len(expr.atoms(AppliedUndef))
    adds_in_funcs = sum(
        len(add.args)
        for fn in expr.atoms(Function)
        for arg in fn.args
        for add in arg.atoms(Add)
    )
    return (undef_count, adds_in_funcs)


def _disambiguate_lark_tree(node: Any) -> Any:
    """Resolve ``lark.Tree('_ambig', [...])`` ambiguity returned by SymPy's Lark backend."""
    import sympy

    if hasattr(node, "data") and hasattr(node, "children"):
        candidates: list[Any] = []
        for ch in node.children:
            resolved = _disambiguate_lark_tree(ch)
            if isinstance(resolved, sympy.Basic):
                candidates.append(resolved)
        if candidates:
            candidates.sort(key=_ambig_score)
            return candidates[0]
        if node.children:
            return _disambiguate_lark_tree(node.children[0])
    return node


def _parse_latex_builtin(latex_str: str) -> Any:
    """Zero-dependency pure-Python LaTeX -> SymPy parser used when ``lark`` is not installed.

    Supports fractions, powers, roots, trig/log/exp functions (including ``\\sin^2(x)``),
    relations (``=``, ``\\neq``, ``<``, ``<=``, ``>``, ``>=``), integrals, factorials,
    parentheses, absolute values, Greek/subscripted symbols, and PhysPy placeholders.
    """
    import sympy

    _FUNC_MAP: dict[str, Any] = {
        "sin": sympy.sin,
        "cos": sympy.cos,
        "tan": sympy.tan,
        "cot": sympy.cot,
        "sec": sympy.sec,
        "csc": sympy.csc,
        "arcsin": sympy.asin,
        "arccos": sympy.acos,
        "arctan": sympy.atan,
        "sinh": sympy.sinh,
        "cosh": sympy.cosh,
        "tanh": sympy.tanh,
        "exp": sympy.exp,
        "ln": sympy.log,
        "log": sympy.log,
    }
    _SKIP_CMDS = frozenset(
        {
            "left",
            "right",
            "limits",
            "nolimits",
            "displaystyle",
            "quad",
            "qquad",
            "thinspace",
            "medspace",
            "thickspace",
            "negthinspace",
            "negmedspace",
            "negthickspace",
        }
    )

    tokens: list[tuple[str, str]] = []
    i, n = 0, len(latex_str)
    while i < n:
        ch = latex_str[i]
        if ch in " \t\n\r":
            i += 1
            continue

        # Placeholder from _preprocess_physpy_latex: P_{physpysym...}
        m_ph = re.match(r"P_\{physpysym[a-z]+\}", latex_str[i:])
        if m_ph:
            tokens.append(("SYM", m_ph.group(0)))
            i += len(m_ph.group(0))
            continue

        # Numbers
        m_num = re.match(r"(?:\d+\.\d*|\.\d+|\d+)", latex_str[i:])
        if m_num:
            tokens.append(("NUM", m_num.group(0)))
            i += len(m_num.group(0))
            continue

        # LaTeX commands
        if ch == "\\":
            if i + 1 < n and latex_str[i + 1] in ",:;! /":
                i += 2
                continue
            m_cmd = re.match(r"\\([A-Za-z]+)", latex_str[i:])
            if m_cmd:
                cmd = m_cmd.group(1)
                i += len(m_cmd.group(0))
                if cmd in _SKIP_CMDS:
                    continue
                if cmd in ("cdot", "times"):
                    tokens.append(("OP", "*"))
                elif cmd == "div":
                    tokens.append(("OP", "/"))
                elif cmd in ("ne", "neq"):
                    tokens.append(("REL", "!="))
                elif cmd in ("le", "leq", "leqslant"):
                    tokens.append(("REL", "<="))
                elif cmd in ("ge", "geq", "geqslant"):
                    tokens.append(("REL", ">="))
                elif cmd in ("frac", "dfrac", "tfrac"):
                    tokens.append(("FRAC", cmd))
                elif cmd == "sqrt":
                    tokens.append(("SQRT", cmd))
                elif cmd in ("int", "intop"):
                    tokens.append(("INT", cmd))
                elif cmd == "infty":
                    tokens.append(("INFTY", cmd))
                elif cmd in _FUNC_MAP:
                    tokens.append(("FUNC", cmd))
                elif cmd in ("mathrm", "text", "mathit"):
                    tokens.append(("TEXTCMD", cmd))
                else:
                    tokens.append(("GREEK", cmd))
                continue
            i += 2
            continue

        # Two-char relations
        if latex_str[i : i + 2] in ("<=", ">=", "!="):
            tokens.append(("REL", latex_str[i : i + 2]))
            i += 2
            continue

        if ch in "=<>":
            tokens.append(("REL", ch))
            i += 1
            continue
        if ch in "+-*/^_(){}[]|,!":
            tokens.append(("OP", ch))
            i += 1
            continue
        if ch.isalpha():
            # Single Latin variable (with optional trailing primes)
            j = i + 1
            while j < n and latex_str[j] == "'":
                j += 1
            tokens.append(("IDENT", latex_str[i:j]))
            i = j
            continue

        raise ValueError(f"Unsupported LaTeX token {ch!r} in {latex_str!r}")

    pos = 0

    def peek(offset: int = 0) -> tuple[str, str] | None:
        idx = pos + offset
        return tokens[idx] if idx < len(tokens) else None

    def consume(expected_kind: str | None = None, expected_val: str | None = None) -> tuple[str, str]:
        nonlocal pos
        if pos >= len(tokens):
            raise ValueError(f"Unexpected end of LaTeX expression: {latex_str!r}")
        tok = tokens[pos]
        if expected_kind is not None and tok[0] != expected_kind:
            raise ValueError(f"Expected {expected_kind}, got {tok} in {latex_str!r}")
        if expected_val is not None and tok[1] != expected_val:
            raise ValueError(f"Expected {expected_val!r}, got {tok} in {latex_str!r}")
        pos += 1
        return tok

    def _starts_factor(tok: tuple[str, str] | None) -> bool:
        if tok is None:
            return False
        kind, val = tok
        if kind in ("NUM", "SYM", "IDENT", "GREEK", "FRAC", "SQRT", "FUNC", "INT", "INFTY", "TEXTCMD"):
            return True
        return kind == "OP" and val in ("(", "{")

    def _is_differential_ahead() -> bool:
        t0 = peek(0)
        t1 = peek(1)
        if t0 is None:
            return False
        if t0 == ("IDENT", "d") and t1 is not None and t1[0] in ("IDENT", "GREEK", "SYM"):
            return True
        if t0[0] == "TEXTCMD" and t1 == ("OP", "{") and peek(2) == ("IDENT", "d") and peek(3) == ("OP", "}"):
            return True
        return False

    def parse_subscript_text() -> str:
        t = peek()
        if t == ("OP", "{"):
            consume("OP", "{")
            parts: list[str] = []
            depth = 1
            while pos < len(tokens) and depth > 0:
                tk = consume()
                if tk == ("OP", "{"):
                    depth += 1
                    parts.append("{")
                elif tk == ("OP", "}"):
                    depth -= 1
                    if depth > 0:
                        parts.append("}")
                elif tk[0] == "TEXTCMD":
                    continue
                else:
                    parts.append(tk[1])
            return "".join(parts)
        return consume()[1]

    def parse_atom_arg() -> Any:
        t = peek()
        if t == ("OP", "{"):
            consume("OP", "{")
            val = parse_expr()
            consume("OP", "}")
            return val
        return parse_primary()

    def parse_relation() -> Any:
        lhs = parse_expr()
        t = peek()
        if t is not None and t[0] == "REL":
            rel = consume("REL")[1]
            rhs = parse_expr()
            rel_map = {
                "=": sympy.Eq,
                "!=": sympy.Ne,
                "<": sympy.Lt,
                "<=": sympy.Le,
                ">": sympy.Gt,
                ">=": sympy.Ge,
            }
            return rel_map[rel](lhs, rhs)
        return lhs

    def parse_expr(stop_at_diff: bool = False) -> Any:
        val = parse_term(stop_at_diff=stop_at_diff)
        while True:
            t = peek()
            if t == ("OP", "+"):
                consume()
                val = val + parse_term(stop_at_diff=stop_at_diff)
            elif t == ("OP", "-"):
                consume()
                val = val - parse_term(stop_at_diff=stop_at_diff)
            else:
                break
        return val

    def parse_term(stop_at_diff: bool = False) -> Any:
        val = parse_unary()
        while True:
            t = peek()
            if stop_at_diff and _is_differential_ahead():
                break
            if t == ("OP", "*"):
                consume()
                val = val * parse_unary()
            elif t == ("OP", "/"):
                consume()
                val = val / parse_unary()
            elif _starts_factor(t):
                val = val * parse_power()
            else:
                break
        return val

    def parse_unary() -> Any:
        t = peek()
        if t == ("OP", "+"):
            consume()
            return parse_unary()
        if t == ("OP", "-"):
            consume()
            return -parse_unary()
        return parse_power()

    def parse_power() -> Any:
        base = parse_postfix()
        if peek() == ("OP", "^"):
            consume("OP", "^")
            exp = parse_atom_arg()
            if peek() == ("OP", "^"):
                # Right-associative chained powers
                consume("OP", "^")
                exp = exp ** parse_atom_arg()
            return base**exp
        return base

    def parse_postfix() -> Any:
        val = parse_primary()
        while peek() == ("OP", "!"):
            consume("OP", "!")
            val = sympy.factorial(val)
        return val

    def parse_primary() -> Any:
        t = peek()
        if t is None:
            raise ValueError(f"Unexpected end of LaTeX expression: {latex_str!r}")
        kind, val = t

        if kind == "NUM":
            consume()
            return sympy.Float(val) if "." in val else sympy.Integer(int(val))

        if kind == "INFTY":
            consume()
            return sympy.oo

        if kind == "SYM":
            consume()
            return sympy.Symbol(val)

        if kind in ("IDENT", "GREEK"):
            consume()
            name = val
            if peek() == ("OP", "_"):
                consume("OP", "_")
                sub = parse_subscript_text()
                name = f"{name}_{sub}"
            return sympy.Symbol(name)

        if kind == "TEXTCMD":
            consume()
            txt = parse_subscript_text()
            return sympy.Symbol(txt)

        if kind == "FRAC":
            consume()
            num = parse_atom_arg()
            den = parse_atom_arg()
            return num / den

        if kind == "SQRT":
            consume()
            root_n = None
            if peek() == ("OP", "["):
                consume("OP", "[")
                root_n = parse_expr()
                consume("OP", "]")
            radicand = parse_atom_arg()
            if root_n is not None:
                return radicand ** (sympy.Integer(1) / root_n)
            return sympy.sqrt(radicand)

        if kind == "FUNC":
            consume()
            fn = _FUNC_MAP[val]
            log_base = None
            fn_pow = None
            while peek() in (("OP", "_"), ("OP", "^")):
                op_tok = consume()[1]
                if op_tok == "_":
                    log_base = parse_atom_arg()
                else:
                    fn_pow = parse_atom_arg()
            if peek() == ("OP", "("):
                consume("OP", "(")
                arg = parse_expr()
                consume("OP", ")")
            elif peek() == ("OP", "{"):
                consume("OP", "{")
                arg = parse_expr()
                consume("OP", "}")
            else:
                arg = parse_term()
            res = sympy.log(arg, log_base) if (val == "log" and log_base is not None) else fn(arg)
            if fn_pow is not None:
                res = res**fn_pow
            return res

        if kind == "INT":
            consume()
            lower = None
            upper = None
            while peek() in (("OP", "_"), ("OP", "^")):
                op_tok = consume()[1]
                if op_tok == "_":
                    lower = parse_atom_arg()
                else:
                    upper = parse_atom_arg()
            integrand = sympy.Integer(1) if _is_differential_ahead() else parse_expr(stop_at_diff=True)
            if not _is_differential_ahead():
                raise ValueError(f"Missing differential (e.g. dx) in integral: {latex_str!r}")
            if peek()[0] == "TEXTCMD":
                consume("TEXTCMD")
                parse_subscript_text()
            else:
                consume("IDENT", "d")
            var = parse_primary()
            if lower is not None and upper is not None:
                return sympy.Integral(integrand, (var, lower, upper))
            return sympy.Integral(integrand, var)

        if kind == "OP" and val == "(":
            consume("OP", "(")
            inner = parse_expr()
            consume("OP", ")")
            return inner

        if kind == "OP" and val == "{":
            consume("OP", "{")
            inner = parse_expr()
            consume("OP", "}")
            return inner

        if kind == "OP" and val == "|":
            consume("OP", "|")
            inner = parse_expr()
            consume("OP", "|")
            return sympy.Abs(inner)

        raise ValueError(f"Unexpected LaTeX token {t} in {latex_str!r}")

    result = parse_relation()
    if pos != len(tokens):
        raise ValueError(f"Unexpected trailing LaTeX tokens {tokens[pos:]} in {latex_str!r}")
    return result


def parse_symbolic_latex(latex_str: str) -> Any:
    """Parse a LaTeX string into a SymPy expression.

    Uses SymPy's pure-Python Lark backend when ``lark`` is available, and automatically
    falls back to PhysPy's built-in pure-Python LaTeX parser if ``lark`` is not installed
    in the active Python environment.
    """
    try:
        import sympy
    except ImportError as exc:
        raise ImportError(
            'Symbolic math (`sym"..."`) requires `sympy`. '
            "Install it in your active environment (`pip install sympy lark`) "
            "or add `sympy` and `lark` to a Dependencies cell."
        ) from exc

    from sympy.parsing.latex import parse_latex

    cleaned = latex_str.strip()
    # Strip optional outer $...$ or $$...$$ pasted from .tex documents
    if cleaned.startswith("$$") and cleaned.endswith("$$") and len(cleaned) > 4:
        cleaned = cleaned[2:-2].strip()
    elif cleaned.startswith("$") and cleaned.endswith("$") and len(cleaned) > 2:
        cleaned = cleaned[1:-1].strip()
    if not cleaned:
        raise ValueError("Empty symbolic LaTeX expression")

    preprocessed, placeholder_map = _preprocess_physpy_latex(cleaned)
    try:
        try:
            parsed = parse_latex(preprocessed, backend="lark")
        except ImportError:
            parsed = _parse_latex_builtin(preprocessed)
        except Exception:
            patched = _insert_implicit_mul(preprocessed)
            if patched != preprocessed:
                parsed = parse_latex(patched, backend="lark")
            else:
                raise
    except ImportError:
        parsed = _parse_latex_builtin(preprocessed)
    expr = _disambiguate_lark_tree(parsed)

    if placeholder_map:
        sub_dict = {sympy.Symbol(k): v for k, v in placeholder_map.items()}
        expr = expr.xreplace(sub_dict)

    return _normalize_parsed_symbols(expr)


# --- Runtime symbol matching & pipe-friendly symbolic helpers ----------------


def _physpy_ident_to_latex_name(ident: str) -> str:
    """Convert a PhysPy Python identifier (e.g. ``'ρ_0'``, ``'ω_0'``, ``'ū_a'``) to canonical LaTeX/SymPy name."""
    if not ident:
        return ident

    # Handle combining accents (e.g. 'u\u0304_a' -> '\bar{u}_{a}', 'v\u20d7' -> '\vec{v}')
    decomposed = unicodedata.normalize("NFD", ident)
    for comb, acc_cmd in _COMBINING_TO_ACCENT.items():
        if comb in decomposed:
            idx = decomposed.index(comb)
            base_char = decomposed[:idx]
            rest = decomposed[idx + 1 :]
            base_latex = f"\\{_UNICODE_TO_LATEX[base_char]}" if base_char in _UNICODE_TO_LATEX else base_char
            if rest.startswith("_") and len(rest) > 1:
                return f"\\{acc_cmd}{{{base_latex}}}_{{{rest[1:]}}}"
            return f"\\{acc_cmd}{{{base_latex}}}"

    # Leading single-character Greek/physics glyph (e.g. 'ρ_0' -> 'rho_0', 'Δ_x' -> 'Delta_x', 'π' -> 'pi')
    first = ident[0]
    if first in _UNICODE_TO_LATEX:
        base = _UNICODE_TO_LATEX[first]
        rest = ident[1:]
        if not rest:
            return "\\nabla" if base == "nabla" else base
        if rest.startswith("_"):
            sub = rest[1:]
            if sub in _UNICODE_TO_LATEX:
                sub = _UNICODE_TO_LATEX[sub]
            return f"\\nabla_{{{sub}}}" if base == "nabla" else f"{base}_{sub}"
        # e.g. 'Δx' -> '\Delta x'
        if base == "Delta":
            return f"\\Delta {rest}"
        return f"{base}{rest}"

    return ident


def _canonical_symbol_key(name: str) -> str:
    """Produce a loose canonical key for matching user arguments against ``expr.free_symbols``."""
    s = name.strip()
    if s.startswith("$") and s.endswith("$"):
        s = s[1:-1].strip()
    # Convert PhysPy Unicode glyphs inside strings too
    out_chars: list[str] = []
    for ch in s:
        if ch in _UNICODE_TO_LATEX:
            out_chars.append(_UNICODE_TO_LATEX[ch])
        else:
            out_chars.append(ch)
    s = "".join(out_chars)
    s = s.replace("\\", "").replace("{", "").replace("}", "")
    s = re.sub(r"\s+", "_", s)
    return s


def _collect_free_symbols(expr: Any) -> set[Any]:
    import sympy

    if isinstance(expr, sympy.Basic):
        return set(expr.free_symbols)
    if isinstance(expr, (list, tuple)):
        syms: set[Any] = set()
        for item in expr:
            if isinstance(item, sympy.Basic):
                syms.update(item.free_symbols)
        return syms
    return set()


def _match_symbol_by_name(name: str, free_syms: set[Any]) -> Any:
    """Resolve a variable name (ASCII, Unicode PhysPy, or LaTeX) to a SymPy Symbol."""
    import sympy

    raw = name.strip()
    latex_name = _physpy_ident_to_latex_name(raw)

    # 1. Exact match on raw or latex_name
    for sym in free_syms:
        if sym.name == raw or sym.name == latex_name:
            return sym

    # 2. Canonicalized match (e.g. 'ρ_0' <-> 'rho_0' <-> 'rho_{0}', 'Δ_x' <-> '\Delta x')
    target_key = _canonical_symbol_key(latex_name)
    for sym in free_syms:
        if _canonical_symbol_key(sym.name) == target_key:
            return sym

    # 3. Fallback: create a clean Symbol with the mapped LaTeX name
    if raw.startswith("\\"):
        # Parse LaTeX string like r"\rho_0" or r"\Delta x"
        try:
            parsed = parse_symbolic_latex(raw)
            if isinstance(parsed, sympy.Symbol):
                return parsed
        except Exception:
            pass
    return sympy.Symbol(latex_name)


def _resolve_var_arg(arg: Any, free_syms: set[Any], *, allow_int_order: bool = False) -> Any:
    """Resolve a differentiation/integration/solve variable argument."""
    import sympy

    if isinstance(arg, _SymArg):
        if arg.has_value:
            val = arg.value
            if isinstance(val, sympy.Symbol):
                if val in free_syms:
                    return val
                matched = _match_symbol_by_name(arg.name, free_syms)
                return matched if matched in free_syms else val
            if allow_int_order and isinstance(val, int) and not isinstance(val, bool):
                return val
            if isinstance(val, str):
                return _match_symbol_by_name(val, free_syms)
            # Numeric/unit/constant/compound-expression value in notebook scope should NOT shadow a symbolic variable!
            return _match_symbol_by_name(arg.name, free_syms)
        return _match_symbol_by_name(arg.name, free_syms)

    if isinstance(arg, str):
        return _match_symbol_by_name(arg, free_syms)

    return arg


def _resolve_bound_arg(arg: Any, free_syms: set[Any]) -> Any:
    """Resolve a numeric or symbolic bound (e.g. integration limit or series expansion point)."""
    import sympy

    if isinstance(arg, _NegatedSymArg):
        inner_val = _resolve_bound_arg(arg.inner, free_syms)
        return -inner_val if arg.neg else +inner_val

    if isinstance(arg, _SymArg):
        if arg.has_value:
            return arg.value
        # Special mathematical constants when undefined in cell scope
        if arg.name in ("pi", "π"):
            return sympy.pi
        if arg.name in ("oo", "inf", "∞", "infty"):
            return sympy.oo
        if arg.name == "E":
            return sympy.E
        if arg.name == "I":
            return sympy.I
        return _match_symbol_by_name(arg.name, free_syms)

    if isinstance(arg, str):
        if arg in ("pi", "\\pi", "π"):
            return sympy.pi
        if arg in ("oo", "inf", "\\infty", "∞"):
            return sympy.oo
        if arg in ("-oo", "-inf", "-\\infty", "-∞"):
            return -sympy.oo
        return _match_symbol_by_name(arg, free_syms)

    return arg


def _mark_symbolic(fn: Any) -> Any:
    fn.__physpy_symbolic__ = True
    return fn


@_mark_symbolic
def diff(expr: Any, *args: Any, **kwargs: Any) -> Any:
    """Differentiate a symbolic expression. Works directly or with ``|>``: ``expr |> diff(v)``."""
    import sympy

    free_syms = _collect_free_symbols(expr)
    resolved: list[Any] = []
    for idx, arg in enumerate(args):
        # An integer following a variable specifies derivative order: `diff(v, 2)` or `diff(v, n)`
        resolved.append(_resolve_var_arg(arg, free_syms, allow_int_order=(idx > 0)))
    return sympy.diff(expr, *resolved, **kwargs)


@_mark_symbolic
def integrate(expr: Any, *args: Any, **kwargs: Any) -> Any:
    """Integrate a symbolic expression. Works directly or with ``|>``: ``expr |> integrate(x)``."""
    import sympy

    free_syms = _collect_free_symbols(expr)

    # Convenience shorthand: `integrate(x, 0, 1)` when bounds are clearly limits (numeric / pi / oo)
    if (
        len(args) == 3
        and not isinstance(args[0], (tuple, list))
        and not isinstance(args[1], (tuple, list))
        and not isinstance(args[2], (tuple, list))
    ):
        b1 = _resolve_bound_arg(args[1], free_syms)
        b2 = _resolve_bound_arg(args[2], free_syms)
        is_bound = lambda v: isinstance(v, (int, float, complex, sympy.Number)) or v in (
            sympy.pi,
            -sympy.pi,
            sympy.oo,
            -sympy.oo,
        ) or (isinstance(v, sympy.Basic) and not isinstance(v, sympy.Symbol))
        if is_bound(b1) or is_bound(b2):
            var = _resolve_var_arg(args[0], free_syms)
            return sympy.integrate(expr, (var, b1, b2), **kwargs)

    resolved: list[Any] = []
    for arg in args:
        if isinstance(arg, (tuple, list)) and len(arg) >= 1:
            var = _resolve_var_arg(arg[0], free_syms)
            bounds = [_resolve_bound_arg(b, free_syms) for b in arg[1:]]
            resolved.append((var, *bounds))
        else:
            resolved.append(_resolve_var_arg(arg, free_syms))
    return sympy.integrate(expr, *resolved, **kwargs)


@_mark_symbolic
def solve(expr: Any, *args: Any, **kwargs: Any) -> Any:
    """Solve a symbolic equation or system. Works directly or with ``|>``: ``eq |> solve(x)``."""
    import sympy

    free_syms = _collect_free_symbols(expr)
    resolved: list[Any] = []
    for arg in args:
        if isinstance(arg, (tuple, list)):
            resolved.append([_resolve_var_arg(item, free_syms) for item in arg])
        else:
            resolved.append(_resolve_var_arg(arg, free_syms))
    return sympy.solve(expr, *resolved, **kwargs)


@_mark_symbolic
def simplify(expr: Any, *args: Any, **kwargs: Any) -> Any:
    """Simplify a symbolic expression. Works directly or with ``|>``: ``expr |> simplify``."""
    import sympy

    return sympy.simplify(expr, *args, **kwargs)


@_mark_symbolic
def series(expr: Any, *args: Any, **kwargs: Any) -> Any:
    """Compute Taylor/Laurent series expansion. Works directly or with ``|>``: ``expr |> series(x, 0, 5)``."""
    import sympy

    free_syms = _collect_free_symbols(expr)
    resolved_args: list[Any] = []
    for idx, arg in enumerate(args):
        if idx == 0:
            resolved_args.append(_resolve_var_arg(arg, free_syms))
        else:
            resolved_args.append(_resolve_bound_arg(arg, free_syms))

    resolved_kwargs = dict(kwargs)
    if "x" in resolved_kwargs:
        resolved_kwargs["x"] = _resolve_var_arg(resolved_kwargs["x"], free_syms)
    if "x0" in resolved_kwargs:
        resolved_kwargs["x0"] = _resolve_bound_arg(resolved_kwargs["x0"], free_syms)
    return sympy.series(expr, *resolved_args, **resolved_kwargs)


@_mark_symbolic
def expand(expr: Any, *args: Any, **kwargs: Any) -> Any:
    """Expand a symbolic expression. Works directly or with ``|>``: ``expr |> expand``."""
    import sympy

    return sympy.expand(expr, *args, **kwargs)


@_mark_symbolic
def factor(expr: Any, *args: Any, **kwargs: Any) -> Any:
    """Factor a symbolic expression. Works directly or with ``|>``: ``expr |> factor``."""
    import sympy

    return sympy.factor(expr, *args, **kwargs)


SYMBOLIC_HELPERS: dict[str, Any] = {
    "diff": diff,
    "integrate": integrate,
    "solve": solve,
    "simplify": simplify,
    "series": series,
    "expand": expand,
    "factor": factor,
}


def to_symbolic_latex(target: Any) -> str | None:
    """Return a clean KaTeX-compatible LaTeX string for SymPy objects (or ``None``)."""
    if target is None:
        return None
    sympy = sys.modules.get("sympy")
    if sympy is None:
        return None

    basic_types = (sympy.Basic, sympy.MatrixBase)
    if isinstance(target, basic_types):
        return sympy.latex(target)

    # Render `solve(...)` results (non-empty list/tuple/dict containing SymPy objects)
    if (
        isinstance(target, (list, tuple))
        and len(target) > 0
        and any(isinstance(x, basic_types) for x in target)
        and all(isinstance(x, (*basic_types, int, float, complex)) for x in target)
    ):
        return sympy.latex(target)

    if (
        isinstance(target, dict)
        and len(target) > 0
        and any(isinstance(k, basic_types) or isinstance(v, basic_types) for k, v in target.items())
        and all(
            isinstance(k, (*basic_types, str, int, float))
            and isinstance(v, (*basic_types, int, float, complex))
            for k, v in target.items()
        )
    ):
        return sympy.latex(target)

    return None


# Make `__physpy_sym__` and `__physpy_sym_arg__` available in builtins like units/consts.
setattr(builtins, SYM_FN, parse_symbolic_latex)
setattr(builtins, SYM_ARG_FN, resolve_sym_arg)
