"""Cell-local identifier disambiguation for multi-cell ``transpile()`` output.

When transpiling a multi-cell ``.ppy`` notebook into a single flat Python script,
non-exported (local) variables that share a name across cells (or shadow an exported
name from another cell) would overwrite each other at module top level.

This pass renames colliding local bindings to ``<name>_c<cell_num>`` using proper
Python AST scoping rules, while keeping:
- all ``export``ed names untouched,
- unique non-colliding local names untouched (clean, readable production Python),
- attributes (``obj.x``), keyword arguments (``fn(x=...)``), and inner function/class
  parameters/locals untouched.
"""

from __future__ import annotations

import ast
from collections import Counter


def _extract_target_names(target: ast.AST) -> list[str]:
    out: list[str] = []
    if isinstance(target, ast.Name):
        out.append(target.id)
    elif isinstance(target, (ast.Tuple, ast.List)):
        for elt in target.elts:
            out.extend(_extract_target_names(elt))
    elif isinstance(target, ast.Starred):
        out.extend(_extract_target_names(target.value))
    return out


def _extract_pattern_names(pattern: ast.pattern) -> list[str]:
    out: list[str] = []
    if isinstance(pattern, ast.MatchAs):
        if pattern.name:
            out.append(pattern.name)
        if pattern.pattern is not None:
            out.extend(_extract_pattern_names(pattern.pattern))
    elif isinstance(pattern, ast.MatchStar):
        if pattern.name:
            out.append(pattern.name)
    elif isinstance(pattern, ast.MatchMapping):
        if pattern.rest:
            out.append(pattern.rest)
        for p in pattern.patterns:
            out.extend(_extract_pattern_names(p))
    elif isinstance(pattern, (ast.MatchSequence, ast.MatchOr)):
        for p in pattern.patterns:
            out.extend(_extract_pattern_names(p))
    elif isinstance(pattern, ast.MatchClass):
        for p in pattern.patterns:
            out.extend(_extract_pattern_names(p))
        for p in pattern.kwd_patterns:
            out.extend(_extract_pattern_names(p))
    return out


def _collect_walrus_names(node: ast.AST) -> set[str]:
    """Collect ``:=`` targets in ``node`` without descending into inner scopes."""
    names: set[str] = set()
    stack: list[ast.AST] = [node]
    while stack:
        cur = stack.pop()
        if isinstance(cur, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef, ast.Lambda)):
            continue
        if isinstance(cur, ast.NamedExpr) and isinstance(cur.target, ast.Name):
            names.add(cur.target.id)
        stack.extend(ast.iter_child_nodes(cur))
    return names


def collect_scope_bindings(stmts: list[ast.stmt]) -> set[str]:
    """Collect all variable/function/class/import names bound in the current scope."""
    bound: set[str] = set()
    for stmt in stmts:
        if isinstance(stmt, ast.Assign):
            for t in stmt.targets:
                bound.update(_extract_target_names(t))
            bound.update(_collect_walrus_names(stmt.value))
        elif isinstance(stmt, ast.AugAssign):
            bound.update(_extract_target_names(stmt.target))
            bound.update(_collect_walrus_names(stmt.value))
        elif isinstance(stmt, ast.AnnAssign):
            if stmt.value is not None:
                bound.update(_extract_target_names(stmt.target))
                bound.update(_collect_walrus_names(stmt.value))
        elif isinstance(stmt, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            bound.add(stmt.name)
        elif isinstance(stmt, (ast.Import, ast.ImportFrom)):
            for alias in stmt.names:
                if alias.name != "*":
                    bound.add(alias.asname or alias.name.split(".")[0])
        elif isinstance(stmt, (ast.For, ast.AsyncFor)):
            bound.update(_extract_target_names(stmt.target))
            bound.update(_collect_walrus_names(stmt.iter))
            bound.update(collect_scope_bindings(stmt.body))
            bound.update(collect_scope_bindings(stmt.orelse))
        elif isinstance(stmt, ast.While):
            bound.update(_collect_walrus_names(stmt.test))
            bound.update(collect_scope_bindings(stmt.body))
            bound.update(collect_scope_bindings(stmt.orelse))
        elif isinstance(stmt, ast.If):
            bound.update(_collect_walrus_names(stmt.test))
            bound.update(collect_scope_bindings(stmt.body))
            bound.update(collect_scope_bindings(stmt.orelse))
        elif isinstance(stmt, (ast.With, ast.AsyncWith)):
            for item in stmt.items:
                bound.update(_collect_walrus_names(item.context_expr))
                if item.optional_vars is not None:
                    bound.update(_extract_target_names(item.optional_vars))
            bound.update(collect_scope_bindings(stmt.body))
        elif isinstance(stmt, ast.Try):
            bound.update(collect_scope_bindings(stmt.body))
            for handler in stmt.handlers:
                if handler.name:
                    bound.add(handler.name)
                bound.update(collect_scope_bindings(handler.body))
            bound.update(collect_scope_bindings(stmt.orelse))
            bound.update(collect_scope_bindings(stmt.finalbody))
        elif hasattr(ast, "TryStar") and isinstance(stmt, ast.TryStar):
            bound.update(collect_scope_bindings(stmt.body))
            for handler in stmt.handlers:
                if handler.name:
                    bound.add(handler.name)
                bound.update(collect_scope_bindings(handler.body))
            bound.update(collect_scope_bindings(stmt.orelse))
            bound.update(collect_scope_bindings(stmt.finalbody))
        elif hasattr(ast, "Match") and isinstance(stmt, ast.Match):
            bound.update(_collect_walrus_names(stmt.subject))
            for case in stmt.cases:
                bound.update(_extract_pattern_names(case.pattern))
                if case.guard is not None:
                    bound.update(_collect_walrus_names(case.guard))
                bound.update(collect_scope_bindings(case.body))
        elif isinstance(stmt, ast.Expr):
            bound.update(_collect_walrus_names(stmt.value))
        elif isinstance(stmt, (ast.Return, ast.Assert, ast.Raise)):
            bound.update(_collect_walrus_names(stmt))
    return bound


def _collect_all_identifiers(tree: ast.AST) -> set[str]:
    names: set[str] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Name):
            names.add(node.id)
        elif isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            names.add(node.name)
        elif isinstance(node, ast.arg):
            names.add(node.arg)
        elif isinstance(node, ast.alias):
            names.add(node.asname or node.name.split(".")[0])
        elif isinstance(node, ast.ExceptHandler) and node.name:
            names.add(node.name)
    return names


def _collect_function_param_names(args: ast.arguments) -> set[str]:
    names: set[str] = set()
    for a in (*args.posonlyargs, *args.args, *args.kwonlyargs):
        names.add(a.arg)
    if args.vararg:
        names.add(args.vararg.arg)
    if args.kwarg:
        names.add(args.kwarg.arg)
    return names


def _collect_global_decls(stmts: list[ast.stmt]) -> set[str]:
    globals_set: set[str] = set()
    for stmt in stmts:
        if isinstance(stmt, ast.Global):
            globals_set.update(stmt.names)
        elif isinstance(stmt, (ast.If, ast.For, ast.AsyncFor, ast.While, ast.With, ast.AsyncWith)):
            globals_set.update(_collect_global_decls(stmt.body))
            globals_set.update(_collect_global_decls(getattr(stmt, "orelse", [])))
        elif isinstance(stmt, ast.Try):
            globals_set.update(_collect_global_decls(stmt.body))
            for h in stmt.handlers:
                globals_set.update(_collect_global_decls(h.body))
            globals_set.update(_collect_global_decls(stmt.orelse))
            globals_set.update(_collect_global_decls(stmt.finalbody))
    return globals_set


class _InnerScopeRenamer(ast.NodeTransformer):
    """Rename free cell-local references inside nested functions/classes/lambdas/comprehensions."""

    def __init__(self, active_map: dict[str, str]) -> None:
        super().__init__()
        self.active_map = active_map

    def visit_Name(self, node: ast.Name) -> ast.AST:
        if node.id in self.active_map:
            node.id = self.active_map[node.id]
        return node

    def visit_Global(self, node: ast.Global) -> ast.AST:
        node.names = [self.active_map.get(n, n) for n in node.names]
        return node

    def visit_Lambda(self, node: ast.Lambda) -> ast.AST:
        node.args.defaults = [self.visit(d) for d in node.args.defaults]
        node.args.kw_defaults = [self.visit(d) if d is not None else None for d in node.args.kw_defaults]
        shadowed = _collect_function_param_names(node.args)
        inner_map = {k: v for k, v in self.active_map.items() if k not in shadowed}
        if inner_map:
            node.body = _InnerScopeRenamer(inner_map).visit(node.body)
        return node

    def _visit_func(self, node: ast.FunctionDef | ast.AsyncFunctionDef) -> ast.AST:
        node.decorator_list = [self.visit(d) for d in node.decorator_list]
        node.args.defaults = [self.visit(d) for d in node.args.defaults]
        node.args.kw_defaults = [self.visit(d) if d is not None else None for d in node.args.kw_defaults]
        for a in (*node.args.posonlyargs, *node.args.args, *node.args.kwonlyargs):
            if a.annotation is not None:
                a.annotation = self.visit(a.annotation)
        if node.args.vararg and node.args.vararg.annotation is not None:
            node.args.vararg.annotation = self.visit(node.args.vararg.annotation)
        if node.args.kwarg and node.args.kwarg.annotation is not None:
            node.args.kwarg.annotation = self.visit(node.args.kwarg.annotation)
        if node.returns is not None:
            node.returns = self.visit(node.returns)

        params = _collect_function_param_names(node.args)
        local_bindings = collect_scope_bindings(node.body)
        explicit_globals = _collect_global_decls(node.body)
        shadowed = (params | local_bindings) - explicit_globals
        inner_map = {k: v for k, v in self.active_map.items() if k not in shadowed}
        if inner_map:
            renamer = _InnerScopeRenamer(inner_map)
            node.body = [renamer.visit(s) for s in node.body]
        return node

    def visit_FunctionDef(self, node: ast.FunctionDef) -> ast.AST:
        return self._visit_func(node)

    def visit_AsyncFunctionDef(self, node: ast.AsyncFunctionDef) -> ast.AST:
        return self._visit_func(node)

    def visit_ClassDef(self, node: ast.ClassDef) -> ast.AST:
        node.decorator_list = [self.visit(d) for d in node.decorator_list]
        node.bases = [self.visit(b) for b in node.bases]
        node.keywords = [self.visit(k) for k in node.keywords]
        # Inside a class body, attributes defined directly in the class are class attrs, not cell locals
        class_bindings = collect_scope_bindings(node.body)
        inner_map = {k: v for k, v in self.active_map.items() if k not in class_bindings}
        if inner_map:
            renamer = _InnerScopeRenamer(inner_map)
            new_body: list[ast.stmt] = []
            for stmt in node.body:
                if isinstance(stmt, (ast.FunctionDef, ast.AsyncFunctionDef)):
                    # Methods inside a class see the enclosing cell scope (not class attrs)
                    method_renamer = _InnerScopeRenamer(self.active_map)
                    new_body.append(method_renamer.visit(stmt))
                else:
                    new_body.append(renamer.visit(stmt))
            node.body = new_body
        return node

    def _visit_comp(self, node: ast.ListComp | ast.SetComp | ast.GeneratorExp | ast.DictComp) -> ast.AST:
        shadowed: set[str] = set()
        for idx, gen in enumerate(node.generators):
            # Outermost generator's iter is evaluated in enclosing scope
            cur_map = self.active_map if idx == 0 else {k: v for k, v in self.active_map.items() if k not in shadowed}
            if cur_map:
                gen.iter = _InnerScopeRenamer(cur_map).visit(gen.iter)
            shadowed.update(_extract_target_names(gen.target))
            post_map = {k: v for k, v in self.active_map.items() if k not in shadowed}
            if post_map:
                r = _InnerScopeRenamer(post_map)
                gen.ifs = [r.visit(cond) for cond in gen.ifs]
        body_map = {k: v for k, v in self.active_map.items() if k not in shadowed}
        if body_map:
            r = _InnerScopeRenamer(body_map)
            if isinstance(node, ast.DictComp):
                node.key = r.visit(node.key)
                node.value = r.visit(node.value)
            else:
                node.elt = r.visit(node.elt)
        return node

    def visit_ListComp(self, node: ast.ListComp) -> ast.AST:
        return self._visit_comp(node)

    def visit_SetComp(self, node: ast.SetComp) -> ast.AST:
        return self._visit_comp(node)

    def visit_GeneratorExp(self, node: ast.GeneratorExp) -> ast.AST:
        return self._visit_comp(node)

    def visit_DictComp(self, node: ast.DictComp) -> ast.AST:
        return self._visit_comp(node)


class _CellTopLevelRenamer:
    """Rename colliding cell-local bindings in execution order.

    Tracks ``bound_so_far`` so that if a cell locally shadows an already-exported name
    via ``x = x + 1``, the RHS ``x`` still reads the prior export while the LHS and
    subsequent references use ``x_cN``.
    """

    def __init__(self, rename_map: dict[str, str], prior_exports: set[str]) -> None:
        self.rename_map = rename_map
        self.prior_exports = prior_exports
        # Names that are NOT prior exports can be renamed everywhere in the cell
        # (including forward references like mutual recursion or `def` before var).
        # Names that ARE prior exports only get renamed once bound in this cell.
        self.active: set[str] = {k for k in rename_map if k not in prior_exports}

    def _current_map(self) -> dict[str, str]:
        return {k: self.rename_map[k] for k in self.active if k in self.rename_map}

    def _rename_expr(self, expr: ast.AST) -> ast.AST:
        cur = self._current_map()
        if not cur:
            return expr
        return _InnerScopeRenamer(cur).visit(expr)

    def _rename_target(self, target: ast.AST) -> ast.AST:
        if isinstance(target, ast.Name):
            if target.id in self.rename_map:
                self.active.add(target.id)
                target.id = self.rename_map[target.id]
            return target
        if isinstance(target, (ast.Tuple, ast.List)):
            target.elts = [self._rename_target(e) for e in target.elts]
            return target
        if isinstance(target, ast.Starred):
            target.value = self._rename_target(target.value)
            return target
        # Attribute/Subscript targets (e.g. arr[i] = v): rename base/index expressions
        return self._rename_expr(target)

    def _rename_pattern(self, pattern: ast.pattern) -> None:
        if isinstance(pattern, ast.MatchAs):
            if pattern.name and pattern.name in self.rename_map:
                self.active.add(pattern.name)
                pattern.name = self.rename_map[pattern.name]
            if pattern.pattern is not None:
                self._rename_pattern(pattern.pattern)
        elif isinstance(pattern, ast.MatchStar):
            if pattern.name and pattern.name in self.rename_map:
                self.active.add(pattern.name)
                pattern.name = self.rename_map[pattern.name]
        elif isinstance(pattern, ast.MatchMapping):
            if pattern.rest and pattern.rest in self.rename_map:
                self.active.add(pattern.rest)
                pattern.rest = self.rename_map[pattern.rest]
            for p in pattern.patterns:
                self._rename_pattern(p)
        elif isinstance(pattern, (ast.MatchSequence, ast.MatchOr)):
            for p in pattern.patterns:
                self._rename_pattern(p)
        elif isinstance(pattern, ast.MatchClass):
            for p in pattern.patterns:
                self._rename_pattern(p)
            for p in pattern.kwd_patterns:
                self._rename_pattern(p)

    def rename_stmts(self, stmts: list[ast.stmt]) -> list[ast.stmt]:
        out: list[ast.stmt] = []
        for stmt in stmts:
            out.append(self.rename_stmt(stmt))
        return out

    def rename_stmt(self, stmt: ast.stmt) -> ast.stmt:
        if isinstance(stmt, ast.Assign):
            stmt.value = self._rename_expr(stmt.value)
            stmt.targets = [self._rename_target(t) for t in stmt.targets]
            return stmt
        if isinstance(stmt, ast.AugAssign):
            stmt.value = self._rename_expr(stmt.value)
            stmt.target = self._rename_target(stmt.target)
            return stmt
        if isinstance(stmt, ast.AnnAssign):
            stmt.annotation = self._rename_expr(stmt.annotation)
            if stmt.value is not None:
                stmt.value = self._rename_expr(stmt.value)
                stmt.target = self._rename_target(stmt.target)
            else:
                stmt.target = self._rename_expr(stmt.target)
            return stmt
        if isinstance(stmt, (ast.FunctionDef, ast.AsyncFunctionDef)):
            if stmt.name in self.rename_map:
                self.active.add(stmt.name)
                stmt.name = self.rename_map[stmt.name]
            return self._rename_expr(stmt)  # type: ignore[return-value]
        if isinstance(stmt, ast.ClassDef):
            if stmt.name in self.rename_map:
                self.active.add(stmt.name)
                stmt.name = self.rename_map[stmt.name]
            return self._rename_expr(stmt)  # type: ignore[return-value]
        if isinstance(stmt, (ast.Import, ast.ImportFrom)):
            for alias in stmt.names:
                if alias.name == "*":
                    continue
                bound = alias.asname or alias.name.split(".")[0]
                if bound in self.rename_map:
                    self.active.add(bound)
                    alias.asname = self.rename_map[bound]
            return stmt
        if isinstance(stmt, (ast.For, ast.AsyncFor)):
            stmt.iter = self._rename_expr(stmt.iter)
            stmt.target = self._rename_target(stmt.target)
            stmt.body = self.rename_stmts(stmt.body)
            stmt.orelse = self.rename_stmts(stmt.orelse)
            return stmt
        if isinstance(stmt, ast.While):
            stmt.test = self._rename_expr(stmt.test)
            stmt.body = self.rename_stmts(stmt.body)
            stmt.orelse = self.rename_stmts(stmt.orelse)
            return stmt
        if isinstance(stmt, ast.If):
            stmt.test = self._rename_expr(stmt.test)
            stmt.body = self.rename_stmts(stmt.body)
            stmt.orelse = self.rename_stmts(stmt.orelse)
            return stmt
        if isinstance(stmt, (ast.With, ast.AsyncWith)):
            for item in stmt.items:
                item.context_expr = self._rename_expr(item.context_expr)
                if item.optional_vars is not None:
                    item.optional_vars = self._rename_target(item.optional_vars)
            stmt.body = self.rename_stmts(stmt.body)
            return stmt
        if isinstance(stmt, ast.Try) or (hasattr(ast, "TryStar") and isinstance(stmt, ast.TryStar)):
            stmt.body = self.rename_stmts(stmt.body)
            for handler in stmt.handlers:
                if handler.type is not None:
                    handler.type = self._rename_expr(handler.type)
                if handler.name and handler.name in self.rename_map:
                    self.active.add(handler.name)
                    handler.name = self.rename_map[handler.name]
                handler.body = self.rename_stmts(handler.body)
            stmt.orelse = self.rename_stmts(stmt.orelse)
            stmt.finalbody = self.rename_stmts(stmt.finalbody)
            return stmt
        if hasattr(ast, "Match") and isinstance(stmt, ast.Match):
            stmt.subject = self._rename_expr(stmt.subject)
            for case in stmt.cases:
                self._rename_pattern(case.pattern)
                if case.guard is not None:
                    case.guard = self._rename_expr(case.guard)
                case.body = self.rename_stmts(case.body)
            return stmt
        return self._rename_expr(stmt)  # type: ignore[return-value]


def isolate_cell_locals(
    cells: list[tuple[int, ast.Module, set[str]]],
) -> None:
    """Rename colliding local variables in-place across transpiled notebook cells.

    ``cells`` is a list of ``(cell_num, ast_module, exported_names)`` tuples in
    notebook order. Only local bindings that collide with a binding in at least one
    other cell are suffixed with ``_c<cell_num>``; exported names and unique locals
    keep their clean original names.
    """
    if len(cells) <= 1:
        return

    per_cell_bindings: list[tuple[set[str], set[str]]] = []
    binding_cell_counts: Counter[str] = Counter()
    all_identifiers: set[str] = set()

    for _, tree, exported in cells:
        bound = collect_scope_bindings(tree.body)
        # Skip internal runtime markers (`__exports__`, `__consts__`)
        bound.discard("__exports__")
        bound.discard("__consts__")
        locals_set = bound - exported
        per_cell_bindings.append((bound, locals_set))
        for name in bound | exported:
            binding_cell_counts[name] += 1
        all_identifiers.update(_collect_all_identifiers(tree))

    prior_exports: set[str] = set()
    used_names = set(all_identifiers)

    for (cell_num, tree, exported), (_, locals_set) in zip(cells, per_cell_bindings):
        rename_map: dict[str, str] = {}
        for name in sorted(locals_set):
            if binding_cell_counts[name] > 1:
                candidate = f"{name}_c{cell_num}"
                suffix = 2
                while candidate in used_names:
                    candidate = f"{name}_c{cell_num}_{suffix}"
                    suffix += 1
                used_names.add(candidate)
                rename_map[name] = candidate

        if rename_map:
            renamer = _CellTopLevelRenamer(rename_map, prior_exports)
            tree.body = renamer.rename_stmts(tree.body)

        prior_exports.update(exported)
