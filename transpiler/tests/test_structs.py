from physpy.formatter import format_physpy_code
from physpy.notebook import NotebookSession


def test_struct_defaults_and_unit_conversion():
    session = NotebookSession()
    r1 = session.run_cell(
        "export struct WynikiPret:\n"
        "    name: str\n"
        "    a: [mm]\n"
        "    \\u_a: [mm]\n"
        "    E: [GPa]\n"
        "    note\n",
        filename="nb.ppy#cell-1",
    )
    assert r1.code == 0, r1.stderr

    r2 = session.run_cell(
        "p = WynikiPret(name='brązowy', a=0.01 [m], E=110)\n"
        "print(p.name, '|', f'{p.a:.1f}', '|', f'{p.E:.0f}', '|', p.u_a, '|', p.note)\n",
        filename="nb.ppy#cell-2",
    )
    assert r2.code == 0, r2.stderr
    assert r2.stdout.strip() == "brązowy | 10.0 mm | 110 GPa | None | None"


def test_pomiar_arithmetic_and_unit_conversion():
    session = NotebookSession()
    res = session.run_cell(
        "a = Pomiar(9.885 [mm], 0.033 [mm])\n"
        "a_cm = a -> [cm]\n"
        "b = Pomiar(2.0 [mm], 0.04 [mm])\n"
        "s = a + b\n"
        "print(a, '|', f'{a:.2}', '|', f'{a:+-}', '|', a_cm, '|', f'{a.rel:.2f}%', '|', s)\n"
    )
    assert res.code == 0, res.stderr
    assert "9.89(3) mm" in res.stdout
    assert "9.885(33) mm" in res.stdout
    assert "9.89 ± 0.03 mm" in res.stdout
    assert "0.989(3) cm" in res.stdout
    assert "0.33%" in res.stdout
    assert "11.89(5) mm" in res.stdout


def test_pomiar_concise_input_syntax_and_correlated_propagation():
    session = NotebookSession()
    res = session.run_cell(
        "import numpy as np\n"
        "d = 9.885(33) [mm]\n"
        "l = 120.4(2) [mm]\n"
        "V_mul = (np.pi * (d / 2) * (d / 2) * l) -> [cm^3]\n"
        "V_pow = (np.pi * (d / 2)^2 * l) -> [cm^3]\n"
        "z = d - d\n"
        "one = d / d\n"
        "dbl = d + d\n"
        "plain = 9.312(12)\n"
        "int_u = 120(5) [mm]\n"
        "dec_u = 120(0.5)\n"
        "sci = 1.23(4)e-5 [m]\n"
        "neg = -9.312(12)\n"
        "sq = np.sqrt(4.00(4) [m^2])\n"
        "ang = np.sin(30.0(5) [deg])\n"
        "shifted = 10 [m] + 200(5) [cm]\n"
        "print('V_mul:', V_mul, '|', f'{V_mul:.2}', '|', f'{V_mul:+-}', '|', f'{V_mul:.2+-}', '|', f'{V_mul:max}', '|', f'{V_mul.rel:.2f}%')\n"
        "print('V_pow:', V_pow, '|', f'{V_pow.rel:.2f}%')\n"
        "print('z:', z, '| one:', one, '| dbl:', f'{dbl:.2}')\n"
        "print('plain:', plain, '| int_u:', int_u, '| dec_u:', dec_u, '| sci:', sci, '| neg:', neg)\n"
        "print('sq:', sq, '| ang:', ang, '| shifted:', shifted)\n"
    )
    assert res.code == 0, res.stderr
    assert "V_mul: 9.24(6) cm³ | 9.240(64) cm³ | 9.24 ± 0.06 cm³ | 9.240 ± 0.064 cm³ | 9.24(8) cm³ | 0.69%" in res.stdout
    assert "V_pow: 9.24(6) cm³ | 0.69%" in res.stdout
    assert "z: 0 mm | one: 1 | dbl: 19.770(66) mm" in res.stdout
    assert "plain: 9.312(12) | int_u: 120(5) mm | dec_u: 120.0(5) | sci: 1.23(4) × 10⁻⁵ m | neg: -9.312(12)" in res.stdout
    assert "sq: 2.000(10) m" in res.stdout
    assert "ang: 0.500(8)" in res.stdout
    assert "shifted: 12.00(5) m" in res.stdout


def test_pomiar_formatting_edge_cases():
    from physpy.structs import Pomiar

    # GUM 1-2 rule: leading 1 or 2 -> 2 sig figs; leading 3-9 -> 1 sig fig
    assert str(Pomiar(9.312, 0.012)) == "9.312(12)"
    assert format(Pomiar(9.312, 0.012), "+-") == "9.312 ± 0.012"
    assert format(Pomiar(9.312, 0.012), "pm") == "9.312 ± 0.012"
    assert str(Pomiar(1.234, 0.025)) == "1.234(25)"
    assert str(Pomiar(1.234, 0.035)) == "1.23(4)"
    assert str(Pomiar(1.0, 0.098)) == "1.00(10)"  # carry-over into 1x -> 2 sig figs
    assert str(Pomiar(12345, 230)) == "12350(230)"
    assert format(Pomiar(12345, 230), "+-") == "12350 ± 230"
    assert format(Pomiar(9.23995, 0.06357), ".3f") == "9.240(64)"
    assert format(Pomiar(9.23995, 0.06357), ".3f+-") == "9.240 ± 0.064"
    assert Pomiar(9.312, 0.012).pm == "9.312 ± 0.012"
    assert Pomiar(9.312, 0.012).short == "9.312(12)"


def test_table_from_list_of_structs_and_pomiar():
    session = NotebookSession()
    res = session.run_cell(
        "struct Pret:\n"
        "    material: str\n"
        "    a: [mm]\n"
        "    E\n"
        "\n"
        "wyniki = [\n"
        "    Pret(material='brązowy', a=Pomiar(9.885 [mm], 0.033 [mm]), E=Pomiar(110 [GPa], 2 [GPa])),\n"
        "    Pret(material='szary', a=Pomiar(0.00995 [m], 0.00003 [m]), E=Pomiar(205 [GPa], 4 [GPa])),\n"
        "]\n"
        "table wyniki\n"
    )
    assert res.code == 0, res.stderr
    assert len(res.tables) == 1
    tbl = res.tables[0]
    cols = {c["name"]: c for c in tbl["columns"]}
    assert cols["a"]["unit"] == "mm"
    assert cols["E"]["unit"] == "GPa"
    assert tbl["rows"][0]["cells"] == ["brązowy", "9.885 ± 0.033", "110 ± 2"]
    assert tbl["rows"][1]["cells"] == ["szary", "9.95 ± 0.03", "205 ± 4"]


def test_format_struct_with_units():
    src = "export struct WynikiPret:\n    a:[mm]\n    \\u_a:[mm]\n"
    formatted = format_physpy_code(src)
    assert "export struct WynikiPret:" in formatted
    assert "a: [mm]" in formatted
    assert "\\u_a: [mm]" in formatted
