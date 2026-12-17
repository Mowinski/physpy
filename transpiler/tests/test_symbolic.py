"""Tests for AP-33: symbolic math (`sym"..."`, `|>` helpers, and SymPy KaTeX rendering)."""

from __future__ import annotations

import pytest
import sympy

from physpy import TranspileError, transpile
from physpy.complete import get_completions, get_signature
from physpy.debugger import debug_cell
from physpy.formatter import format_physpy_code
from physpy.notebook import NotebookSession
from physpy.pipeline import to_ast
from physpy.symbolic import parse_symbolic_latex, rewrite_symbolic


class TestSymbolicTranspilation:
    def test_sym_literal_rewrites_before_symbols_and_units(self):
        src = r'E = sym"\frac{1}{2} m v^2 + \rho_0 [kg/m^3] + \const{g}"'
        py = transpile(src)
        assert "__physpy_sym__" in py
        assert "__physpy_unit__" not in py
        assert "__physpy_const__" not in py
        assert r"\\frac{1}{2} m v^2 + \\rho_0 [kg/m^3] + \\const{g}" in py

    def test_sym_literal_quote_variants_and_line_preservation(self):
        src = (
            "a = sym'x^2'\n"
            'b = sym"""\n'
            r"\frac{1}{2} m v^2"
            '\n"""\n'
            "c = 42\n"
        )
        rewritten = rewrite_symbolic(src)
        assert rewritten.count("\n") == src.count("\n")
        tree = to_ast(src)
        assert tree.body[2].lineno == 5
        py = transpile(src)
        assert "__physpy_sym__('x^2')" in py

    def test_sym_literal_ignored_in_comments_and_regular_strings(self):
        src = '# sym"x^2"\ns = \'sym"x^2"\'\nmy_sym = "hello"\n'
        py = transpile(src)
        assert "__physpy_sym__" not in py

    def test_unterminated_sym_literal_raises_transpile_error(self):
        with pytest.raises(TranspileError, match="unterminated sym string literal"):
            transpile('x = sym"\\frac{1}{2}')

    def test_pipe_with_call_args_and_bare_var_wrapping(self):
        py = transpile(r'sym"\frac{1}{2} m v^2" |> diff(v)')
        assert "diff(__physpy_sym__(" in py
        assert "__physpy_sym_arg__(diff, 'v', lambda: v)" in py


class TestLatexParsingAndSymbolMapping:
    def test_kinetic_energy_and_strip_dollar_delimiters(self):
        expr1 = parse_symbolic_latex(r"\frac{1}{2} m v^2")
        expr2 = parse_symbolic_latex(r"$\frac{1}{2} m v^2$")
        expr3 = parse_symbolic_latex(r"$$\frac{1}{2} m v^2$$")
        m, v = sympy.symbols("m v")
        expected = sympy.Rational(1, 2) * m * v**2
        assert sympy.simplify(expr1 - expected) == 0
        assert sympy.simplify(expr2 - expected) == 0
        assert sympy.simplify(expr3 - expected) == 0

    def test_physpy_symbols_rho0_omega0_delta_x(self):
        expr = parse_symbolic_latex(r"\rho_0 \omega_0^2 \Delta x")
        names = {s.name for s in expr.free_symbols}
        assert {"rho_0", "omega_0", r"\Delta x"} == names

    def test_hooke_potential_energy_disambiguates_product(self):
        expr = parse_symbolic_latex(r"\frac{1}{2} k (\Delta x)^2")
        dx = sympy.Symbol(r"\Delta x")
        k = sympy.Symbol("k")
        assert sympy.simplify(expr - sympy.Rational(1, 2) * k * dx**2) == 0

    def test_trig_identity_disambiguation(self):
        expr = parse_symbolic_latex(r"\sin^2(x) + \cos^2(x)")
        assert sympy.simplify(expr) == 1

        expr2 = parse_symbolic_latex(r"\sin^2 x + \cos^2 x")
        assert sympy.simplify(expr2) == 1

    def test_parenthesized_and_power_implicit_mul(self):
        x, a, b = sympy.symbols("x a b")
        e1 = parse_symbolic_latex(r"(a + b) x^2")
        assert sympy.simplify(e1 - (a + b) * x**2) == 0

        e2 = parse_symbolic_latex(r"(x + 1)^2 (x - 1)")
        assert sympy.expand(e2) == sympy.expand((x + 1) ** 2 * (x - 1))

    def test_accented_vectors_and_pi(self):
        expr = parse_symbolic_latex(r"\vec{v}_0 \cdot t + 2 \pi r")
        names = {s.name for s in expr.free_symbols}
        assert r"\vec{v}_{0}" in names
        assert "t" in names
        assert "r" in names
        assert expr.has(sympy.pi)


class TestSymbolicRuntimeAndNotebook:
    def test_dod_example_diff_and_katex_latex(self):
        sess = NotebookSession()
        res = sess.run_cell(r'sym"\frac{1}{2} m v^2" |> diff(v)')
        assert res.code == 0
        assert res.stderr == ""
        assert res.latex == "m v"

    def test_no_collision_with_constants_units_or_prior_expressions(self):
        sess = NotebookSession()
        res = sess.run_cell(
            "m = 10 [kg]\n"
            "v = 5 [m/s]\n"
            r"g = \const{g}"
            "\n"
            'x = sym"t^2"\n'
            r'sym"\frac{1}{2} m v^2 + m g h + x^2" |> diff(v)'
            "\n"
        )
        assert res.code == 0
        assert res.latex == "m v"

        res2 = sess.run_cell(r'sym"x^2 + 1" |> diff(x)')
        assert res2.code == 0
        assert res2.latex == "2 x"

    def test_all_pipe_helpers(self):
        sess = NotebookSession()

        r_diff = sess.run_cell(r'sym"\rho_0 \omega_0^2 \Delta x" |> diff(\omega_0)')
        assert r_diff.code == 0
        assert r_diff.latex == r"2 \Delta x \omega_{0} \rho_{0}"

        r_diff_dx = sess.run_cell(r'sym"\frac{1}{2} k (\Delta x)^2" |> diff(\Delta_x)')
        assert r_diff_dx.code == 0
        assert r_diff_dx.latex == r"\Delta x k"

        r_int_indef = sess.run_cell(r'sym"x^2" |> integrate(x)')
        assert r_int_indef.code == 0
        assert r_int_indef.latex == r"\frac{x^{3}}{3}"

        r_int_def = sess.run_cell(r'sym"x^2" |> integrate((x, 0, 1))')
        assert r_int_def.code == 0
        assert r_int_def.latex == r"\frac{1}{3}"

        r_int_short = sess.run_cell(r'sym"x^2" |> integrate(x, 0, 1)')
        assert r_int_short.code == 0
        assert r_int_short.latex == r"\frac{1}{3}"

        r_int_gauss = sess.run_cell(r'sym"\exp(-x^2)" |> integrate((x, -oo, oo))')
        assert r_int_gauss.code == 0
        assert r_int_gauss.latex == r"\sqrt{\pi}"

        r_solve = sess.run_cell(r'sym"x^2 - 4 = 0" |> solve(x)')
        assert r_solve.code == 0
        assert r_solve.latex == r"\left[ -2, \  2\right]"

        r_simplify = sess.run_cell(r'sym"\sin^2(x) + \cos^2(x)" |> simplify')
        assert r_simplify.code == 0
        assert r_simplify.latex == "1"

        r_series = sess.run_cell(r'sym"\sin(x)" |> series(x, 0, 5)')
        assert r_series.code == 0
        assert r_series.latex == r"x - \frac{x^{3}}{6} + O\left(x^{5}\right)"

        r_expand = sess.run_cell(r'sym"(x + 1)^3" |> expand')
        assert r_expand.code == 0
        assert r_expand.latex == r"x^{3} + 3 x^{2} + 3 x + 1"

        r_factor = sess.run_cell(r'sym"x^2 - 1" |> factor')
        assert r_factor.code == 0
        assert r_factor.latex == r"\left(x - 1\right) \left(x + 1\right)"

    def test_eq_and_export_across_cells(self):
        sess = NotebookSession()
        r1 = sess.run_cell(r'export E = sym"\frac{1}{2} m v^2"')
        assert r1.code == 0
        assert "E" in r1.exported

        r2 = sess.run_cell("E |> diff(v)")
        assert r2.code == 0
        assert r2.latex == "m v"

        r3 = sess.run_cell('import sympy\nsympy.Eq(sympy.Symbol("F"), sympy.Symbol("m") * sympy.Symbol("a"))')
        assert r3.code == 0
        assert r3.latex == "F = a m"

    def test_display_helper_renders_sympy_latex(self):
        sess = NotebookSession()
        res = sess.run_cell('display(sym"a^2 + b^2")')
        assert res.code == 0
        assert res.latex == r"a^{2} + b^{2}"


class TestSymbolicToolingIntegration:
    def test_formatter_preserves_sym_and_pipe(self):
        formatted = format_physpy_code(r'sym"\frac{1}{2} m v^2"|>diff(v)|>simplify')
        assert formatted.strip() == r'sym"\frac{1}{2} m v^2" |> diff(v) |> simplify'

    def test_completions_include_symbolic_helpers(self):
        items = get_completions("di", cell_source="di")
        labels = {item["label"] for item in items}
        assert "diff" in labels

        items_s = get_completions("s", cell_source="s")
        labels_s = {item["label"] for item in items_s}
        assert {"solve", "simplify", "series"}.issubset(labels_s)

        sig = get_signature("diff", cell_source="diff(")
        assert sig is not None
        assert sig["name"] == "diff"

    def test_debugger_renders_symbolic_latex_and_hides_helpers(self):
        sess = NotebookSession()
        events: list[dict] = []
        actions = iter(["step_over", "continue"])

        res = debug_cell(
            session=sess,
            source=r'res = sym"\frac{1}{2} m v^2" |> diff(v)' + "\nres\n",
            filename="symbolic.ppy#cell-1",
            cell_index=1,
            send_fn=events.append,
            read_cmd_fn=lambda: {"action": next(actions, "continue")},
        )
        assert res.code == 0
        assert res.latex == "m v"
        paused = [ev for ev in events if ev.get("event") == "paused"]
        assert len(paused) >= 1
        for ev in paused:
            assert "diff" not in ev.get("locals", {})
            assert "__physpy_sym__" not in ev.get("locals", {})


class TestNoLarkFallback:
    def test_parse_and_pipe_work_without_lark_installed(self, monkeypatch):
        import sympy.parsing.latex as spl

        def _missing_lark(*_args, **_kwargs):
            raise ImportError("Lark is probably not installed")

        monkeypatch.setattr(spl, "parse_latex", _missing_lark)

        sess = NotebookSession()
        cases = [
            (r'sym"\frac{1}{2} m v^2" |> diff(v)', "m v"),
            (r'sym"\rho_0 \omega_0^2 \Delta x" |> diff(\omega_0)', r"2 \Delta x \omega_{0} \rho_{0}"),
            (r'sym"\frac{1}{2} k (\Delta x)^2" |> diff(\Delta_x)', r"\Delta x k"),
            (r'sym"x^2 - 4 = 0" |> solve(x)', r"\left[ -2, \  2\right]"),
            (r'sym"\sin^2(x) + \cos^2(x)" |> simplify', "1"),
            (r'sym"\sin(x)" |> series(x, 0, 5)', r"x - \frac{x^{3}}{6} + O\left(x^{5}\right)"),
            (r'sym"\exp(-x^2)" |> integrate((x, -oo, oo))', r"\sqrt{\pi}"),
            (r'sym"\sqrt{a^2 + b^2}" |> diff(a)', r"\frac{a}{\sqrt{a^{2} + b^{2}}}"),
            (r'sym"\int_0^1 x^2 dx"', r"\int\limits_{0}^{1} x^{2}\, dx"),
        ]
        for code, expected in cases:
            res = sess.run_cell(code)
            assert res.code == 0, f"{code} failed: {res.stderr}"
            assert res.latex == expected

