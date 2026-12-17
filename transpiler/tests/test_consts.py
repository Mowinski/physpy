import pytest

from physpy import TranspileError, transpile
from physpy.notebook import NotebookSession


def test_const_declaration_transpiles():
    out = transpile("const g = 9.81\nprint(g)\n")
    assert "g = 9.81" in out


def test_export_const_declaration():
    out = transpile("export const \\rho_0 = 1000\n")
    assert "ρ_0 = 1000" in out
    assert "__exports__.update({'ρ_0': ρ_0})" in out
    assert "__consts__.update({'ρ_0'})" in out


def test_reassign_const_raises():
    with pytest.raises(TranspileError) as exc:
        transpile("const g = 9.81\ng = 10.0\n")
    assert "cannot reassign constant 'g'" in exc.value.message
    assert exc.value.line == 2


def test_augassign_const_raises():
    with pytest.raises(TranspileError) as exc:
        transpile("const \\rho_0 = 1000\n\\rho_0 += 1\n")
    assert "cannot reassign constant 'ρ_0'" in exc.value.message


def test_redeclare_const_raises():
    with pytest.raises(TranspileError):
        transpile("const g = 9.81\nconst g = 10\n")


def test_const_without_value_raises():
    with pytest.raises(TranspileError):
        transpile("const g\n")


def test_export_const_protected_across_cells():
    session = NotebookSession()
    r1 = session.run_cell("export const g = 9.81\n")
    assert r1.code == 0

    r2 = session.run_cell("g = 10.0\n")
    assert r2.code == 2
    assert "cannot reassign constant 'g'" in r2.stderr


def test_rerun_cell_with_export_const_succeeds():
    session = NotebookSession()
    r1 = session.run_cell("const export u_m = 10\n", filename="nb.ppy#cell-3")
    assert r1.code == 0, r1.stderr

    # Re-running the exact same cell (e.g. after tweaking a value) must succeed
    r2 = session.run_cell("const export u_m = 20\n", filename="nb.ppy#cell-3")
    assert r2.code == 0, r2.stderr
    assert session.exports["u_m"] == 20

    # Other cells still cannot reassign it
    r3 = session.run_cell("u_m = 30\n", filename="nb.ppy#cell-4")
    assert r3.code == 2
    assert "cannot reassign constant 'u_m'" in r3.stderr


def test_transpile_multicell_isolates_local_consts():
    src = (
        "# %% Cell 1\n"
        "export const \\u_m = 1\n"
        "const \\u_B = \\u_m\n"
        "const t_student = 3.182\n"
        "\n"
        "# %% [markdown] Notes\n"
        "# $$x = 1$$\n"
        "\n"
        "# %% Cell 2\n"
        "const \\u_B = 2\n"
        "const t_student = 2.093\n"
        "print(\\u_B, t_student)\n"
    )
    out = transpile(src)
    assert "# %% Cell 1" in out
    assert "# %% Cell 2" in out
    assert "u_B_c1 = u_m" in out
    assert "u_B_c3 = 2" in out
    assert "t_student_c1 = 3.182" in out
    assert "t_student_c3 = 2.093" in out
    assert "print(u_B_c3, t_student_c3)" in out


def test_transpile_multicell_protects_export_const_across_cells_with_exact_line():
    src = (
        "# %% Cell 1\n"
        "export const g = 9.81\n"
        "\n"
        "# %% Cell 2\n"
        "g = 10.0\n"
    )
    with pytest.raises(TranspileError) as exc:
        transpile(src)
    assert "cannot reassign constant 'g'" in exc.value.message
    assert exc.value.line == 5


def test_transpile_multicell_forbids_reassigning_local_const_in_same_cell():
    src = (
        "# %% Cell 1\n"
        "const x = 1\n"
        "\n"
        "# %% Cell 2\n"
        "const x = 2\n"
        "x = 3\n"
    )
    with pytest.raises(TranspileError) as exc:
        transpile(src)
    assert "cannot reassign constant 'x'" in exc.value.message
    assert exc.value.line == 6
