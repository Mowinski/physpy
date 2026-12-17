"""Code formatter for PhysPy and standard Python cells.

Formats Python code and PhysPy-extended code (preserving `export`, `\\symbol`, `plot`,
and `table` syntax) using `black` with line-length limit disabled (very high limit)
so mathematical expressions and physical equations remain on single readable lines.
"""

from __future__ import annotations

import ast
import io
import keyword
import re
import tokenize
from typing import Any

try:
    import black
    _HAS_BLACK = True
except ImportError:
    black = None  # type: ignore[assignment]
    _HAS_BLACK = False

from .symbolic import _SYM_LITERAL_START_RE, _scan_raw_sym_string
from .symbols import _CONST_CALL_RE, SYMBOL_RE as _SYMBOL_RE

_EXPORT_MARKER = "<__PPY_EXP_MARKER__>"
_STRUCT_MARKER = "<__PPY_STRUCT_MARKER__>"
_SYM_PREFIX = "__physpy_sym_"
_SYM_SUFFIX = "__"
_ACC_PREFIX = "__physpy_acc_"
_SYM_LIT_PREFIX = "__physpy_symlit_"
_PIPE_PLACEHOLDER = "__physpy_pipe_op__"
_TO_UNIT_PREFIX = ".__physpy_to_unit_"
_UNIT_ARROW_RE = re.compile(r"[ \t]*->[ \t]*(\[[^\[\]\n]+\])")
_STRING_START_RE = re.compile(r"(?i)([rbuft]{0,2})('''|\"\"\"|'|\")")


def _mask_symbols(src: str) -> str:
    """Mask \\symbol outside strings and comments into valid Python identifiers."""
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

        # Mask sym"..." raw LaTeX literals verbatim before regular string scan
        prev_is_ident = i > 0 and (src[i - 1].isalnum() or src[i - 1] == "_")
        if c == "s" and not prev_is_ident:
            m_sym_lit = _SYM_LITERAL_START_RE.match(src, i)
            if m_sym_lit:
                try:
                    _, end_idx = _scan_raw_sym_string(src, i, m_sym_lit.end(), m_sym_lit.group(1))
                    hex_raw = src[i:end_idx].encode("utf-8").hex()
                    out.append(f"{_SYM_LIT_PREFIX}{hex_raw}{_SYM_SUFFIX}")
                    i = end_idx
                    continue
                except Exception:
                    pass

        # Mask pipe operator `|>` as `| __physpy_pipe_op__ |` so Black can parse it
        if c == "|" and i + 1 < n and src[i + 1] == ">":
            out.append(f" | {_PIPE_PLACEHOLDER} | ")
            i += 2
            continue

        # Skip strings
        m_str = None if prev_is_ident else _STRING_START_RE.match(src, i)
        if m_str:
            prefix, quote = m_str.groups()
            out.append(prefix + quote)
            i = m_str.end()
            # scan string until closing quote
            while i < n:
                if src.startswith(quote, i):
                    out.append(quote)
                    i += len(quote)
                    break
                if len(quote) == 1 and src[i] == "\n":
                    break
                if src[i] == "\\":
                    out.append(src[i : i + 2])
                    i += 2
                    continue
                out.append(src[i])
                i += 1
            continue

        # Mask unit conversion `-> [unit]` as attribute access so Black can parse it
        if c == "-" or c in (" ", "\t"):
            m_arrow = _UNIT_ARROW_RE.match(src, i)
            if m_arrow and (out and not out[-1].endswith("\n")):
                unit_hex = m_arrow.group(1).strip().encode("utf-8").hex()
                out.append(f"{_TO_UNIT_PREFIX}{unit_hex}{_SYM_SUFFIX}")
                i = m_arrow.end()
                continue

        # Check for LaTeX symbol: \const{name}, \name, \accent{inner}tail, or \name_\accent{inner}
        if c == "\\":
            m_const = _CONST_CALL_RE.match(src, i)
            if m_const:
                hex_raw = m_const.group(0).encode("utf-8").hex()
                out.append(f"{_ACC_PREFIX}{hex_raw}{_SYM_SUFFIX}")
                i = m_const.end()
                continue
            m_sym = _SYMBOL_RE.match(src, i)
            if m_sym:
                accent, _inner, name, tail = m_sym.groups()
                if accent is not None or "\\" in tail:
                    hex_raw = m_sym.group(0).encode("utf-8").hex()
                    out.append(f"{_ACC_PREFIX}{hex_raw}{_SYM_SUFFIX}")
                else:
                    out.append(f"{_SYM_PREFIX}{name}{tail}{_SYM_SUFFIX}")
                i = m_sym.end()
                continue

        out.append(c)
        i += 1

    return "".join(out)


def _unmask_symbols(src: str) -> str:
    """Restore __physpy_sym_*__, __physpy_acc_*__, __physpy_symlit_*__, |>, and -> [unit] back to PhysPy syntax."""
    pipe_pattern = re.compile(rf"\|[ \t]*{_PIPE_PLACEHOLDER}[ \t]*\|")
    src = pipe_pattern.sub("|>", src)
    symlit_pattern = re.compile(rf"{_SYM_LIT_PREFIX}([0-9a-f]+){_SYM_SUFFIX}")
    src = symlit_pattern.sub(
        lambda m: bytes.fromhex(m.group(1)).decode("utf-8"),
        src,
    )
    unit_pattern = re.compile(rf"[ \t]*\.__physpy_to_unit_([0-9a-f]+){_SYM_SUFFIX}")
    src = unit_pattern.sub(
        lambda m: f" -> {bytes.fromhex(m.group(1)).decode('utf-8')}",
        src,
    )
    acc_pattern = re.compile(rf"{_ACC_PREFIX}([0-9a-f]+){_SYM_SUFFIX}")
    src = acc_pattern.sub(
        lambda m: bytes.fromhex(m.group(1)).decode("utf-8"),
        src,
    )
    pattern = re.compile(rf"{_SYM_PREFIX}([A-Za-z]+)(\w*){_SYM_SUFFIX}")
    return pattern.sub(r"\\\1\2", src)


_BINARY_OPS = {
    "+", "-", "*", "/", "//", "%", "**", "@",
    "==", "!=", "<", ">", "<=", ">=",
    "=", "+=", "-=", "*=", "/=", "//=", "%=", "**=", "@=",
    "&", "|", "^", "<<", ">>", "&=", "|=", "^=", "<<=", ">>=",
    ":=", "->",
}

_UNARY_PREV_OPS = _BINARY_OPS | {"(", "[", "{", ",", ":", ";"}
_UNARY_PREV_KW = {
    "return", "yield", "if", "elif", "while", "assert", "raise",
    "not", "and", "or", "in", "is", "lambda", "else", "await",
}
_SPACE_BEFORE_PAREN_KW = set(keyword.kwlist)


def _fallback_format_python(src: str) -> str:
    """Pure-stdlib Python spacing formatter used when `black` is not installed."""
    ast.parse(src)
    tokens = list(tokenize.generate_tokens(io.StringIO(src).readline))
    orig_lines = src.splitlines(keepends=True)
    # Track indentation from original physical lines
    lines_out: list[str] = []
    cur_line_parts: list[str] = []
    cur_lineno = 1
    prev_tok: tokenize.TokenInfo | None = None
    prev_was_unary = False
    bracket_stack: list[str] = []
    arg_has_colon_stack: list[bool] = []

    def flush_line(newline_str: str) -> None:
        nonlocal cur_line_parts, prev_tok, prev_was_unary
        line_text = "".join(cur_line_parts).rstrip(" \t")
        lines_out.append(line_text + newline_str)
        cur_line_parts = []
        prev_tok = None
        prev_was_unary = False

    for tok in tokens:
        if tok.type in (tokenize.ENCODING, tokenize.ENDMARKER, tokenize.INDENT, tokenize.DEDENT):
            continue

        while cur_lineno < tok.start[0]:
            nl = "\n"
            if 1 <= cur_lineno <= len(orig_lines) and orig_lines[cur_lineno - 1].endswith("\r\n"):
                nl = "\r\n"
            flush_line(nl)
            cur_lineno += 1

        if tok.type in (tokenize.NL, tokenize.NEWLINE):
            nl = tok.string if tok.string in ("\n", "\r\n") else "\n"
            flush_line(nl)
            cur_lineno += 1
            continue

        s = tok.string
        is_unary = False
        if s in ("+", "-", "~"):
            if (
                prev_tok is None
                or prev_tok.string in _UNARY_PREV_OPS
                or (prev_tok.type == tokenize.NAME and prev_tok.string in _UNARY_PREV_KW)
            ):
                is_unary = True

        if prev_tok is None:
            # Preserve exact leading indentation from the original line
            raw_line = orig_lines[tok.start[0] - 1] if tok.start[0] - 1 < len(orig_lines) else ""
            indent = raw_line[: tok.start[1]]
            cur_line_parts.append(indent + s)
        else:
            p = prev_tok.string
            sep = " "

            if tok.type == tokenize.COMMENT:
                sep = "  "
            elif prev_was_unary:
                sep = ""
            elif p in ("(", "[", "{") or s in (")", "]", "}"):
                sep = ""
            elif s in (",", ";"):
                sep = ""
            elif p in (",", ";"):
                sep = " "
            elif s == ".":
                sep = " " if (prev_tok.type == tokenize.NUMBER and "." not in p) else ""
            elif p == ".":
                sep = ""
            elif s == ":":
                sep = ""
            elif p == ":":
                in_slice = bool(bracket_stack and bracket_stack[-1] == "[")
                sep = "" if in_slice else " "
            elif s in ("(", "["):
                if prev_tok.type == tokenize.NAME and p not in _SPACE_BEFORE_PAREN_KW:
                    sep = ""
                elif p in (")", "]"):
                    sep = ""
                else:
                    sep = " "
            elif s == "=" and bracket_stack and bracket_stack[-1] == "(":
                has_colon = bool(arg_has_colon_stack and arg_has_colon_stack[-1])
                sep = " " if has_colon else ""
            elif p == "=" and bracket_stack and bracket_stack[-1] == "(":
                has_colon = bool(arg_has_colon_stack and arg_has_colon_stack[-1])
                sep = " " if has_colon else ""
            elif s in _BINARY_OPS or p in _BINARY_OPS:
                sep = " "
            elif prev_tok.type in (tokenize.NAME, tokenize.NUMBER, tokenize.STRING) and tok.type in (
                tokenize.NAME, tokenize.NUMBER, tokenize.STRING
            ):
                sep = " "
            else:
                sep = " "

            cur_line_parts.append(sep + s)

        if s in ("(", "[", "{"):
            bracket_stack.append(s)
            if s == "(":
                arg_has_colon_stack.append(False)
        elif s in (")", "]", "}") and bracket_stack:
            popped = bracket_stack.pop()
            if popped == "(" and arg_has_colon_stack:
                arg_has_colon_stack.pop()
        elif s == ":" and bracket_stack and bracket_stack[-1] == "(" and arg_has_colon_stack:
            arg_has_colon_stack[-1] = True
        elif s == "," and bracket_stack and bracket_stack[-1] == "(" and arg_has_colon_stack:
            arg_has_colon_stack[-1] = False

        prev_tok = tok
        prev_was_unary = is_unary

    if cur_line_parts:
        lines_out.append("".join(cur_line_parts).rstrip(" \t"))

    return "".join(lines_out)


def format_physpy_code(src: str, line_length: int = 999999) -> str:
    """Format PhysPy/Python source code with Black without line length limits.

    If the source cannot be parsed (e.g. invalid syntax or unbalanced parentheses while editing),
    the original source is returned untouched.
    """
    if not src or not src.strip():
        return src

    # 1. Mask exports and structs
    lines = src.splitlines(keepends=True)
    masked_lines: list[str] = []
    export_flags: list[bool] = []
    struct_flags: list[bool] = []

    for line in lines:
        m_exp = re.match(r"^([ \t]*)export[ \t]+(.*)$", line)
        if m_exp:
            indent, rest = m_exp.groups()
            export_flags.append(True)
            if re.match(r"^struct\b", rest):
                struct_flags.append(True)
                rest = re.sub(r"^struct\b", "class", rest, count=1)
            else:
                struct_flags.append(False)
            masked_lines.append(f"{indent}{rest.rstrip()}\n")
        else:
            export_flags.append(False)
            if re.match(r"^[ \t]*struct\b", line):
                struct_flags.append(True)
                masked_lines.append(re.sub(r"^([ \t]*)struct\b", r"\1class", line, count=1))
            else:
                struct_flags.append(False)
                masked_lines.append(line)

    masked_code = "".join(masked_lines)

    # 2. Mask symbols (\name -> __physpy_sym_name__)
    masked_code = _mask_symbols(masked_code)

    # 3. Mask plot and table keywords
    masked_code = re.sub(r"(?m)^([ \t]*)plot[ \t]+([^\n#]+)", r"\1__physpy_plot__(\2)", masked_code)
    masked_code = re.sub(r"(?m)^([ \t]*)table[ \t]+([^\n#]+)", r"\1__physpy_table__(\2)", masked_code)

    # 4. Attach export / struct marker comments
    pass1_lines = masked_code.splitlines(keepends=True)
    pass2_lines: list[str] = []
    for exp, is_struct, line in zip(export_flags, struct_flags, pass1_lines):
        markers: list[str] = []
        if exp:
            markers.append(_EXPORT_MARKER)
        if is_struct:
            markers.append(_STRUCT_MARKER)
        if markers and line.strip():
            stripped = line.rstrip("\r\n")
            pass2_lines.append(f"{stripped}  # {' '.join(markers)}\n")
        else:
            pass2_lines.append(line)

    prep_code = "".join(pass2_lines)

    # 5. Format using Black (or stdlib tokenize fallback if black is not installed)
    try:
        if _HAS_BLACK and black is not None:
            mode = black.Mode(line_length=line_length)
            formatted = black.format_str(prep_code, mode=mode)
        else:
            formatted = _fallback_format_python(prep_code)
    except Exception:
        # Syntax error, unbalanced brackets, or unparseable construct: safely return original
        return src

    # 6. Unmask plot and table
    unmasked = re.sub(r"(?m)^([ \t]*)__physpy_plot__\((.*)\)$", r"\1plot \2", formatted)
    unmasked = re.sub(r"(?m)^([ \t]*)__physpy_table__\((.*)\)$", r"\1table \2", unmasked)

    # 7. Unmask export & struct markers
    out_lines: list[str] = []
    for line in unmasked.splitlines(keepends=True):
        has_exp = _EXPORT_MARKER in line
        has_struct = _STRUCT_MARKER in line
        if has_exp or has_struct:
            cleaned = line
            for mk in (_EXPORT_MARKER, _STRUCT_MARKER):
                cleaned = cleaned.replace(mk, "")
            cleaned = re.sub(r"[ \t]*#[ \t]*$", "", cleaned.rstrip("\r\n")) + "\n"
            if has_struct:
                cleaned = re.sub(r"^([ \t]*)class\b", r"\1struct", cleaned, count=1)
            if has_exp:
                m_ind = re.match(r"^([ \t]*)(.*)$", cleaned)
                if m_ind:
                    ind, body = m_ind.groups()
                    cleaned = f"{ind}export {body.rstrip()}\n"
            out_lines.append(cleaned)
        else:
            out_lines.append(line)

    final_code = "".join(out_lines)

    # 8. Unmask symbols
    final_code = _unmask_symbols(final_code)

    # Match trailing newline with original input
    if not src.endswith("\n") and final_code.endswith("\n"):
        final_code = final_code[:-1]

    return final_code


def format_cells_batch(cells: list[str], line_length: int = 999999) -> list[str]:
    """Format a batch of cells, returning a list of formatted source strings."""
    return [format_physpy_code(c, line_length=line_length) for c in cells]
