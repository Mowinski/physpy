"""Tests for cell-local variable disambiguation in multi-cell transpile()."""

from __future__ import annotations

from physpy import transpile


def _exec_transpiled(src: str) -> dict:
    py = transpile(src)
    ns: dict = {"__exports__": {}, "__consts__": set()}
    exec(compile(py, "<transpiled>", "exec"), ns)
    return ns


def test_colliding_locals_get_cell_suffix_while_unique_locals_and_exports_stay_clean():
    src = (
        "# %% Cell 1\n"
        "export const base = 10\n"
        "unique_a = 3\n"
        "const k = base + unique_a\n"
        "export res1 = k * 2\n"
        "\n"
        "# %% Cell 2\n"
        "unique_b = 5\n"
        "const k = base + unique_b\n"
        "export res2 = k * 2\n"
    )
    py = transpile(src)
    assert "unique_a = 3" in py
    assert "unique_b = 5" in py
    assert "k_c1 = base + unique_a" in py
    assert "k_c2 = base + unique_b" in py
    assert "base = 10" in py

    ns = _exec_transpiled(src)
    assert ns["res1"] == 26
    assert ns["res2"] == 30
    assert ns["k_c1"] == 13
    assert ns["k_c2"] == 15


def test_exported_closure_captures_its_own_cells_local_variable():
    src = (
        "# %% Cell 1\n"
        "k = 10\n"
        "export def add_k(x):\n"
        "    return x + k\n"
        "\n"
        "# %% Cell 2\n"
        "k = 999\n"
        "export result = add_k(5)\n"
    )
    ns = _exec_transpiled(src)
    assert ns["result"] == 15
    assert ns["k_c1"] == 10
    assert ns["k_c2"] == 999


def test_local_shadowing_prior_export_preserves_rhs_and_does_not_clobber_export():
    src = (
        "# %% Cell 1\n"
        "export x = 10\n"
        "\n"
        "# %% Cell 2\n"
        "x = x + 5\n"
        "export cell2_seen = x\n"
        "\n"
        "# %% Cell 3\n"
        "export cell3_seen = x\n"
    )
    py = transpile(src)
    assert "x_c2 = x + 5" in py
    assert "cell2_seen = x_c2" in py
    assert "cell3_seen = x" in py

    ns = _exec_transpiled(src)
    assert ns["x"] == 10
    assert ns["cell2_seen"] == 15
    assert ns["cell3_seen"] == 10


def test_attributes_kwargs_and_inner_params_are_not_renamed():
    src = (
        "# %% Cell 1\n"
        "class Box:\n"
        "    def __init__(self, k=0):\n"
        "        self.k = k\n"
        "def helper(k):\n"
        "    return k + 1\n"
        "k = 7\n"
        "b = Box(k=k)\n"
        "export out1 = (b.k, helper(100), [k for k in [1, 2]])\n"
        "\n"
        "# %% Cell 2\n"
        "k = 42\n"
        "export out2 = k\n"
    )
    py = transpile(src)
    assert "self.k = k" in py
    assert "def helper(k):" in py
    assert "Box(k=k_c1)" in py
    assert "b.k" in py

    ns = _exec_transpiled(src)
    assert ns["out1"] == (7, 101, [1, 2])
    assert ns["out2"] == 42


def test_colliding_local_import_uses_alias_suffix():
    src = (
        "# %% Cell 1\n"
        "import math as m\n"
        "export root = m.sqrt(16)\n"
        "\n"
        "# %% Cell 2\n"
        "export const m = 5\n"
        "export doubled = m * 2\n"
    )
    py = transpile(src)
    assert "import math as m_c1" in py
    assert "root = m_c1.sqrt(16)" in py
    assert "m = 5" in py

    ns = _exec_transpiled(src)
    assert ns["root"] == 4.0
    assert ns["m"] == 5
    assert ns["doubled"] == 10


def test_avoids_collision_with_existing_suffixed_identifier():
    src = (
        "# %% Cell 1\n"
        "k_c1 = 100\n"
        "k = 1\n"
        "export v1 = k + k_c1\n"
        "\n"
        "# %% Cell 2\n"
        "k = 2\n"
        "export v2 = k\n"
    )
    py = transpile(src)
    assert "k_c1_2 = 1" in py
    ns = _exec_transpiled(src)
    assert ns["v1"] == 101
    assert ns["v2"] == 2
