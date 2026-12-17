"""Transpilation pipeline: source passes -> ast.parse -> AST passes."""

from __future__ import annotations

import ast
import re
from collections.abc import Callable
from types import CodeType

from .cell_scope import isolate_cell_locals
from .consts import ConstTransformer, rewrite_consts
from .exports import ExportTransformer, rewrite_exports
from .implicit_mul import rewrite_implicit_mul
from .matrix import rewrite_matrix_literals
from .numbers import rewrite_number_spaces
from .percentages import rewrite_percentages
from .pipe import PipeTransformer, rewrite_pipe_tokens
from .plotting import rewrite_plots
from .power import rewrite_powers
from .structs import rewrite_measurements, rewrite_structs
from .symbolic import SymbolicArgTransformer, rewrite_symbolic
from .symbols import rewrite_symbols
from .tables import rewrite_tables
from .units import rewrite_units

# Text -> text. Must preserve line numbers. Order matters:
# rewrite_symbolic runs first so LaTeX inside `sym"..."` becomes a normal Python
# string before symbols/units/consts passes see it; rewrite_symbols runs before
# token-based passes because tokenize cannot handle `\rho`.
SOURCE_PASSES: list[Callable[[str], str]] = [
    rewrite_symbolic,
    rewrite_symbols,
    rewrite_structs,
    rewrite_number_spaces,
    rewrite_consts,
    rewrite_exports,
    rewrite_plots,
    rewrite_tables,
    rewrite_measurements,
    rewrite_units,
    rewrite_matrix_literals,
    rewrite_percentages,
    rewrite_implicit_mul,
    rewrite_powers,
    rewrite_pipe_tokens,
]

# ast.NodeTransformer subclasses, applied in order.
AST_PASSES: list[type[ast.NodeTransformer]] = [
    ConstTransformer,
    ExportTransformer,
    PipeTransformer,
    SymbolicArgTransformer,
]


def to_source(src: str) -> str:
    """Apply only the source passes (keeps comments and formatting)."""
    for p in SOURCE_PASSES:
        src = p(src)
    return src


def to_ast(
    src: str,
    filename: str = "<input>",
    predeclared_consts: set[str] | None = None,
    redeclarable_consts: set[str] | None = None,
) -> ast.Module:
    tree = ast.parse(to_source(src), filename=filename)
    for transformer_cls in AST_PASSES:
        if transformer_cls is ConstTransformer:
            tree = ConstTransformer(predeclared_consts, redeclarable_consts).visit(tree)
        else:
            tree = transformer_cls().visit(tree)
    return ast.fix_missing_locations(tree)


_CELL_HEADER_RE = re.compile(r"^# %%[^\S\n]*(.*)$", re.MULTILINE)
_NON_CODE_CELL_RE = re.compile(
    r"^\[(?:markdown|md|media|pdf|image|deps|dependencies|packages|requirements)\](?:\s|$)",
    re.IGNORECASE,
)


def _transpile_notebook_cells(src: str, filename: str) -> str:
    """Transpile a multi-cell ``# %%`` notebook with per-cell local ``const`` isolation.

    Local ``const`` declarations stay scoped to their own cell, while ``export const``
    declarations propagate to subsequent cells (matching ``NotebookSession`` semantics).
    """
    matches = list(_CELL_HEADER_RE.finditer(src))
    segments: list[tuple[str | None, str, str, int]] = []

    if matches[0].start() > 0:
        pre = src[: matches[0].start()]
        if pre.strip():
            segments.append((None, "", pre, 1))

    for idx, m in enumerate(matches):
        header_line = m.group(0).rstrip()
        title = m.group(1).strip()
        body_start = m.end()
        if body_start < len(src) and src[body_start] == "\n":
            body_start += 1
        body_end = matches[idx + 1].start() if idx + 1 < len(matches) else len(src)
        body = src[body_start:body_end]
        start_line = src.count("\n", 0, body_start) + 1
        segments.append((header_line, title, body, start_line))

    exported_consts: set[str] = set()
    compiled_cells: list[tuple[int, str | None, ast.Module, set[str]]] = []

    for cell_num, (header_line, title, body, start_line) in enumerate(segments, start=1):
        if title and _NON_CODE_CELL_RE.match(title):
            continue
        if not body.strip():
            continue

        padded = ("\n" * (start_line - 1)) + body
        tree = ast.parse(to_source(padded), filename=filename)
        cell_exported_names: set[str] = set()
        for transformer_cls in AST_PASSES:
            if transformer_cls is ConstTransformer:
                tf = ConstTransformer(exported_consts)
                tree = tf.visit(tree)
                exported_consts.update(tf.exported_consts)
            elif transformer_cls is ExportTransformer:
                exp_tf = ExportTransformer()
                tree = exp_tf.visit(tree)
                cell_exported_names.update(exp_tf.exported_names)
            else:
                tree = transformer_cls().visit(tree)
        tree = ast.fix_missing_locations(tree)
        if tree.body:
            compiled_cells.append((cell_num, header_line, tree, cell_exported_names))

    isolate_cell_locals([(num, tree, exported) for num, _, tree, exported in compiled_cells])

    rendered: list[str] = []
    for _, header_line, tree, _ in compiled_cells:
        py_code = ast.unparse(tree)
        if py_code:
            rendered.append(f"{header_line}\n{py_code}" if header_line else py_code)

    return "\n\n".join(rendered)


def transpile(src: str, filename: str = "<input>") -> str:
    """Return plain Python code equivalent to the PhysPy ``src``."""
    if _CELL_HEADER_RE.search(src):
        return _transpile_notebook_cells(src, filename)
    return ast.unparse(to_ast(src, filename))


def compile_source(
    src: str,
    filename: str = "<input>",
    predeclared_consts: set[str] | None = None,
) -> CodeType:
    return compile(to_ast(src, filename, predeclared_consts), filename, "exec")
