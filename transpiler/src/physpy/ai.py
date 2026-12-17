"""Gemini AI code assistant for PhysPy notebook cells."""

from __future__ import annotations

import json
import os
import re
import ssl
import sys
import urllib.error
import urllib.parse
import urllib.request
from typing import Any

from .symbols import ACCENTS, SYMBOLS

DEFAULT_GEMINI_MODEL = "gemini-3.8-flash"

PHYSPY_SYSTEM_PROMPT = """You are an AI coding assistant embedded inside PhysPy, a physics & engineering Python notebook environment.
Your job is to write or modify the active PhysPy code cell according to the user's request and the notebook context.

PhysPy syntax rules (always prefer idiomatic PhysPy syntax when appropriate):
- Physical units are written as bracket literals after numbers: `g = 9.81 [m/s^2]`, `r = 220 [\\Omega]`, `dt = 5 [delta_degC]` (powered by `pint`, and compatible with `pint-pandas` columns `.astype("pint[mV]")`).
- Percentages are literals: `5%` compiles to `0.05` (so `0.05% * v` works directly).
- Greek, accent & subscript identifiers use TeX escapes WITHOUT curly braces on subscripts: `\\alpha`, `\\rho_0`, `\\u_ta`, `\\v_max`, `\\Delta_T`, `\\bar{u}_a`, `\\u_\\bar{t}`, `\\vec{v}`, `\\i`. NEVER wrap subscripts in `{...}` (write `\\u_ta`, `\\rho_max`, `\\bar{u}_a` — NEVER `\\u_{ta}`, `\\rho_{max}`, `\\bar{u}_{a}`). Only accents (`\\bar{x}`, `\\hat{p}`, `\\vec{v}`, `\\dot{q}`, `\\ddot{q}`, `\\tilde{y}`, `\\prime{x}`, `\\dprime{x}`) and `\\const{name}` use `{...}`.
- Matrix literals use `mat[...]`: `M = mat[1, 2; 3, 4]`.
- Cells have isolated namespaces: only variables marked `export x = ...`, `export const \\g = ...`, or `export import ...` persist across cells.
- Plots can use `plot plt` / `plot fig` / `plot ax` (rendered inline as PNG).
- Pandas DataFrames/Series can be displayed as interactive tables via `table df`, `display(df)`, `print(df)`, or leaving `df` as the last expression.
- Power operator `^` is supported in PhysPy math expressions (`x^2`, `10^-3`).

Return ONLY valid JSON matching the requested schema with:
- `code`: the complete updated code for the active cell (ready to replace or insert cleanly; never wrap in markdown fences inside JSON).
- `explanation`: a concise 1-2 sentence explanation in the same language as the user's prompt.
"""

PHYSPY_CHAT_SYSTEM_PROMPT = """You are an AI physics, mathematics, and coding assistant embedded inside PhysPy, a physics & engineering Python notebook IDE.
Respond clearly in the same language as the user's message using Markdown, KaTeX math (`$...$` inline and `$$...$$` display), and code blocks (` ```physpy ` or ` ```python `).

PhysPy language reference:
- Physical units are bracket literals after numbers: `g = 9.81 [m/s^2]`, `r = 220 [\\Omega]`, unit conversion uses `expr -> [unit]`.
- Built-in CODATA/SI constants use `\\const{name}` (e.g. `\\const{g}`, `\\const{c}`, `\\const{h}`, `\\const{hbar}`, `\\const{k_B}`, `\\const{N_A}`, `\\const{R}`, `\\const{e}`, `\\const{m_e}`, `\\const{m_p}`, `\\const{G}`, `\\const{eps_0}`, `\\const{mu_0}`, `\\const{sigma}`, `\\const{atm}`).
- Measurements with uncertainty: `9.885(33) [mm]` or `Pomiar(val, u)` with correlated first-order Gaussian uncertainty propagation (`+`, `-`, `*`, `/`, `^`, `np.sqrt`, `np.sin`, `np.cos`, etc.) and `.to('unit')` / `-> [unit]`. Prints in GUM concise notation (`9.24(6) cm³`) by default; use `f"{x:+-}"` or `f"{x:pm}"` for `±` notation.
- Data structures: `struct Nazwa:` creates a `@dataclass` with optional unit enforcement `pole: [jednostka]`.
- Greek letters, accents, primes & subscripts: `\\alpha`, `\\rho_0`, `\\u_ta`, `\\v_max`, `\\Delta_T`, `\\bar{x}`, `\\bar{u}_a`, `\\u_\\bar{t}`, `\\hat{p}`, `\\vec{v}`, `\\dot{q}`, `\\ddot{q}`, `\\tilde{y}`, `\\prime{x}`, `\\dprime{x}`, imaginary unit `\\i`. In PhysPy code blocks, NEVER wrap subscripts in curly braces `{...}` (write `\\u_ta`, `\\rho_max`, `\\bar{u}_a` — NEVER `\\u_{ta}`, `\\rho_{max}`, `\\bar{u}_{a}`; only accents and `\\const{name}` use `{...}`).
- Matrices: `M = mat[1, 2; 3, 4]`, percentages `5%` (`0.05`), powers `x^2`, space-grouped numbers `1 000 000`, implicit multiplication `2\\pi r`, pipe operator `x |> fn`.
- Cell isolation: only `export x = ...`, `export const x = ...`, `export struct ...`, or `export import ...` persist across cells.
- Visualization, tables & output: `plot fig` / `plot ax` / `plot plt` renders figures; `table df` renders DataFrames or lists of structs; `print(f"$E = {E}$")` renders `$...$` and `$$...$$` math via KaTeX in cell stdout.
"""

_FENCE_RE = re.compile(r"```(?:[a-zA-Z0-9_+-]+)?\s*\n(.*?)```", re.DOTALL)
_STRING_START_RE = re.compile(r"(?i)([rbuft]{0,2})('''|\"\"\"|'|\")")
_CONST_CALL_RE = re.compile(r"\\const\{[A-Za-z0-9_]+\}")
_VALID_ACCENT_INNER_RE = re.compile(r"^(?:\\[A-Za-z]+\w*|[A-Za-z_]\w*)$")
_ASCII_IDENT_RE = re.compile(r"[A-Za-z_][A-Za-z0-9_]*")
_ASCII_WORD_RE = re.compile(r"[A-Za-z]+")
_ASCII_ALNUM_RE = re.compile(r"[A-Za-z0-9]+")
_SUBSCRIPT_TEXT_WRAPPERS = frozenset(
    {
        "mathrm",
        "text",
        "textrm",
        "textsf",
        "texttt",
        "mathit",
        "mathbf",
        "mathsf",
        "mathtt",
        "mathnormal",
        "rm",
        "bf",
        "it",
        "sf",
        "tt",
        "operatorname",
        "mbox",
        "hbox",
    }
)
_MARKDOWN_CODE_BLOCK_RE = re.compile(r"(^|\n)([ \t]*)(`{3,})([^\n]*)\n(.*?)\n[ \t]*\3(?=[ \t]*(?:\n|$))", re.DOTALL)
_PHYSPY_EDIT_PATH_RE = re.compile(r"""(?:path|file)=["']?([^"'\r\n]+)["']?""")


def _find_matching_brace(src: str, open_idx: int) -> int:
    if open_idx >= len(src) or src[open_idx] != "{":
        return -1
    depth = 1
    i = open_idx + 1
    n = len(src)
    while i < n:
        ch = src[i]
        if ch in "\n\r":
            return -1
        if ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
            if depth == 0:
                return i
        i += 1
    return -1


def _sanitize_accent_inner(raw_inner: str) -> str | None:
    inner = raw_inner.strip()
    if not inner:
        return None
    # Unwrap font wrappers like \mathrm{u} inside an accent
    m_wrap = re.fullmatch(r"\\([A-Za-z]+)\s*\{([^{}\n\r]+)\}", inner)
    if m_wrap and m_wrap.group(1) in _SUBSCRIPT_TEXT_WRAPPERS:
        inner = m_wrap.group(2).strip()
    if "_{" in inner:
        inner = sanitize_physpy_subscripts(inner)
    if _VALID_ACCENT_INNER_RE.fullmatch(inner):
        return inner
    return None


def _parse_subscript_body(body: str) -> list[tuple[str, str, bool]] | None:
    """Parse LaTeX braced subscript contents into (kind, text, sep_before) tokens."""
    tokens: list[tuple[str, str, bool]] = []
    pending_sep = False
    i, n = 0, len(body)

    while i < n:
        ch = body[i]
        if ch in " \t,_":
            pending_sep = True
            i += 1
            continue
        if ch == "{":
            close = _find_matching_brace(body, i)
            if close == -1:
                return None
            inner_tokens = _parse_subscript_body(body[i + 1 : close])
            if inner_tokens is None:
                return None
            if inner_tokens:
                if pending_sep:
                    kind, text, _ = inner_tokens[0]
                    inner_tokens[0] = (kind, text, True)
                tokens.extend(inner_tokens)
                pending_sep = False
            i = close + 1
            continue
        if ch == "\\":
            m_cmd = _ASCII_WORD_RE.match(body, i + 1)
            if not m_cmd:
                if i + 1 < n and body[i + 1] in "_,; :":
                    pending_sep = True
                    i += 2
                    continue
                return None
            cmd = m_cmd.group(0)
            after = m_cmd.end()
            if cmd in _SUBSCRIPT_TEXT_WRAPPERS:
                j = after
                while j < n and body[j] in " \t":
                    j += 1
                if j < n and body[j] == "{":
                    close = _find_matching_brace(body, j)
                    if close == -1:
                        return None
                    inner_tokens = _parse_subscript_body(body[j + 1 : close])
                    if inner_tokens is None:
                        return None
                    if inner_tokens:
                        if pending_sep:
                            kind, text, _ = inner_tokens[0]
                            inner_tokens[0] = (kind, text, True)
                        tokens.extend(inner_tokens)
                        pending_sep = False
                    i = close + 1
                    continue
                i = after
                continue
            if cmd in ACCENTS:
                if after < n and body[after] == "{":
                    close = _find_matching_brace(body, after)
                    if close == -1:
                        return None
                    clean_inner = _sanitize_accent_inner(body[after + 1 : close])
                    if clean_inner is None:
                        return None
                    tokens.append(("accent", f"\\{cmd}{{{clean_inner}}}", pending_sep))
                    pending_sep = False
                    i = close + 1
                    continue
                return None
            if cmd in SYMBOLS:
                tokens.append(("symbol", f"\\{cmd}", pending_sep))
                pending_sep = False
                i = after
                continue
            if after < n and body[after] == "{":
                return None
            tokens.append(("plain", cmd, pending_sep))
            pending_sep = False
            i = after
            continue
        m_alnum = _ASCII_ALNUM_RE.match(body, i)
        if m_alnum:
            tokens.append(("plain", m_alnum.group(0), pending_sep))
            pending_sep = False
            i = m_alnum.end()
            continue
        return None

    return tokens if tokens else None


def _format_subscript_tokens(tokens: list[tuple[str, str, bool]]) -> str:
    parts: list[str] = []
    for idx, (kind, text, sep_before) in enumerate(tokens):
        if idx > 0:
            prev_kind = tokens[idx - 1][0]
            needs_sep = (
                sep_before
                or kind in ("symbol", "accent")
                or (prev_kind == "symbol" and kind == "plain" and text[0].isalpha())
            )
            if needs_sep:
                parts.append("_")
        parts.append(text)
    return "".join(parts)


def _consume_symbol_tail(src: str, i: int, out: list[str]) -> int:
    """Consume a symbol/identifier tail starting at ``i``, flattening braced subscripts ``_{...}``."""
    n = len(src)
    while i < n:
        if src[i] == "_":
            if i + 1 < n and src[i + 1] == "{":
                close = _find_matching_brace(src, i + 1)
                if close != -1:
                    tokens = _parse_subscript_body(src[i + 2 : close])
                    if tokens is not None:
                        out.append("_" + _format_subscript_tokens(tokens))
                        i = close + 1
                        continue
                break
            if i + 1 < n and src[i + 1] == "\\":
                m_cmd = _ASCII_WORD_RE.match(src, i + 2)
                if m_cmd:
                    cmd = m_cmd.group(0)
                    after = m_cmd.end()
                    if cmd in _SUBSCRIPT_TEXT_WRAPPERS and after < n and src[after] == "{":
                        close = _find_matching_brace(src, after)
                        if close != -1:
                            tokens = _parse_subscript_body(src[after + 1 : close])
                            if tokens is not None:
                                out.append("_" + _format_subscript_tokens(tokens))
                                i = close + 1
                                continue
                    if cmd in ACCENTS and after < n and src[after] == "{":
                        close = _find_matching_brace(src, after)
                        if close != -1:
                            clean_inner = _sanitize_accent_inner(src[after + 1 : close])
                            if clean_inner is not None:
                                out.append(f"_\\{cmd}{{{clean_inner}}}")
                                i = close + 1
                                continue
                    if cmd in SYMBOLS and (after >= n or not src[after].isalpha()):
                        out.append(f"_\\{cmd}")
                        i = after
                        continue
                break
            if i + 1 < n and (src[i + 1].isalnum() or src[i + 1] == "_"):
                out.append("_")
                i += 1
                continue
            break
        if src[i].isalnum():
            out.append(src[i])
            i += 1
            continue
        break
    return i


def _try_sanitize_code_token(src: str, i: int, out: list[str]) -> int | None:
    """If ``src[i:]`` starts a symbol/accent/identifier with a braced subscript, emit normalized form."""
    n = len(src)
    c = src[i]

    if c == "\\":
        m_const = _CONST_CALL_RE.match(src, i)
        if m_const:
            out.append(m_const.group(0))
            return m_const.end()
        m_cmd = _ASCII_WORD_RE.match(src, i + 1)
        if not m_cmd:
            return None
        cmd = m_cmd.group(0)
        after = m_cmd.end()
        if cmd in ACCENTS and after < n and src[after] == "{":
            close = _find_matching_brace(src, after)
            if close != -1:
                clean_inner = _sanitize_accent_inner(src[after + 1 : close])
                if clean_inner is not None:
                    out.append(f"\\{cmd}{{{clean_inner}}}")
                else:
                    out.append(src[i : close + 1])
                return _consume_symbol_tail(src, close + 1, out)
        out.append(f"\\{cmd}")
        return _consume_symbol_tail(src, after, out)

    if c.isalpha() or c == "_":
        m_ident = _ASCII_IDENT_RE.match(src, i)
        if not m_ident:
            return None
        ident = m_ident.group(0)
        end = m_ident.end()
        if (
            end < n
            and src[end] == "{"
            and ident.endswith("_")
            and not ident.endswith("__")
            and any(ch.isalpha() for ch in ident)
        ):
            close = _find_matching_brace(src, end)
            if close != -1:
                tokens = _parse_subscript_body(src[end + 1 : close])
                if tokens is not None:
                    out.append(ident + _format_subscript_tokens(tokens))
                    return _consume_symbol_tail(src, close + 1, out)
        out.append(ident)
        return end

    return None


def _scan_string_sanitize(src: str, i: int, quote: str, is_fstring: bool, out: list[str]) -> int:
    n = len(src)
    brace_depth = 0
    paren_depth = 0
    in_format_spec = False

    while i < n:
        c = src[i]
        if brace_depth == 0 and src.startswith(quote, i):
            out.append(quote)
            return i + len(quote)
        if len(quote) == 1 and c == "\n" and brace_depth == 0:
            return i

        if is_fstring:
            if brace_depth == 0 and c == "{":
                if i + 1 < n and src[i + 1] == "{":
                    out.append("{{")
                    i += 2
                    continue
                brace_depth = 1
                paren_depth = 0
                in_format_spec = False
                out.append(c)
                i += 1
                continue
            if brace_depth == 0 and c == "}":
                if i + 1 < n and src[i + 1] == "}":
                    out.append("}}")
                    i += 2
                    continue
            if brace_depth > 0:
                if not in_format_spec:
                    if c in "'\"" or c.isalpha():
                        prev_is_ident = i > 0 and (src[i - 1].isalnum() or src[i - 1] == "_")
                        m_str = None if prev_is_ident else _STRING_START_RE.match(src, i)
                        if m_str:
                            inner_prefix, inner_quote = m_str.groups()
                            out.append(m_str.group(0))
                            i = _scan_string_sanitize(
                                src, m_str.end(), inner_quote, "f" in inner_prefix.lower(), out
                            )
                            continue
                    if c in "([":
                        paren_depth += 1
                        out.append(c)
                        i += 1
                        continue
                    if c in ")]" and paren_depth > 0:
                        paren_depth -= 1
                        out.append(c)
                        i += 1
                        continue
                    if c == ":" and brace_depth == 1 and paren_depth == 0:
                        next_c = src[i + 1] if i + 1 < n else ""
                        if next_c != "=":
                            in_format_spec = True
                        out.append(c)
                        i += 1
                        continue
                if c == "{":
                    brace_depth += 1
                    out.append(c)
                    i += 1
                    continue
                if c == "}":
                    brace_depth -= 1
                    if brace_depth == 0:
                        in_format_spec = False
                        paren_depth = 0
                    out.append(c)
                    i += 1
                    continue
                if not in_format_spec and (c == "\\" or c.isalpha() or c == "_"):
                    next_i = _try_sanitize_code_token(src, i, out)
                    if next_i is not None:
                        i = next_i
                        continue
                out.append(c)
                i += 1
                continue

        if c == "\\":
            out.append(src[i : i + 2])
            i += 2
            continue
        out.append(c)
        i += 1
    return n


def sanitize_physpy_subscripts(src: str) -> str:
    """Normalize LaTeX braced subscripts in PhysPy code (e.g. ``\\u_{ta}`` -> ``\\u_ta``).

    Preserves comments, regular/raw string literals (such as KaTeX or matplotlib labels),
    and f-string literal text / format specs while fixing braced subscripts in code and
    inside f-string interpolation expressions.
    """
    if "_{" not in src and "_\\" not in src:
        return src
    out: list[str] = []
    i, n = 0, len(src)
    while i < n:
        c = src[i]
        if c == "#":
            end = src.find("\n", i)
            end = n if end == -1 else end
            out.append(src[i:end])
            i = end
            continue
        if c in "'\"" or c.isalpha():
            prev_is_ident = i > 0 and (src[i - 1].isalnum() or src[i - 1] == "_")
            m = None if prev_is_ident else _STRING_START_RE.match(src, i)
            if m:
                prefix, quote = m.groups()
                out.append(m.group(0))
                i = _scan_string_sanitize(src, m.end(), quote, "f" in prefix.lower(), out)
                continue
        if c == "\\" or c.isalpha() or c == "_":
            next_i = _try_sanitize_code_token(src, i, out)
            if next_i is not None:
                i = next_i
                continue
        out.append(c)
        i += 1
    return "".join(out)


def sanitize_markdown_physpy_blocks(markdown: str) -> str:
    """Sanitize braced subscripts inside fenced PhysPy/Python code blocks in AI Chat replies."""
    if ("_{" not in markdown and "_\\" not in markdown) or "```" not in markdown:
        return markdown

    def _replace_block(m: re.Match[str]) -> str:
        lead, indent, fence, info, body = m.groups()
        info_stripped = info.strip()
        lang = info_stripped.split(None, 1)[0].lower() if info_stripped else ""
        should_sanitize = lang in ("physpy", "python", "py", "ppy")
        if not should_sanitize and lang == "physpy-edit":
            path_m = _PHYSPY_EDIT_PATH_RE.search(info_stripped)
            if path_m:
                fpath = path_m.group(1).strip().lower()
                should_sanitize = fpath.endswith(".ppy") or fpath.endswith(".py")
        if not should_sanitize:
            return m.group(0)
        fixed = sanitize_physpy_subscripts(body)
        if fixed == body:
            return m.group(0)
        return f"{lead}{indent}{fence}{info}\n{fixed}\n{indent}{fence}"

    return _MARKDOWN_CODE_BLOCK_RE.sub(_replace_block, markdown)


def _build_ssl_context() -> ssl.SSLContext:
    ctx = ssl.create_default_context()
    try:
        import certifi

        cafile = certifi.where()
        if os.path.isfile(cafile):
            ctx.load_verify_locations(cafile=cafile)
            return ctx
    except Exception:
        pass
    if os.path.isfile("/etc/ssl/cert.pem"):
        try:
            ctx.load_verify_locations(cafile="/etc/ssl/cert.pem")
        except Exception:
            pass
    return ctx


def resolve_api_key(explicit_key: str | None) -> str:
    if explicit_key and explicit_key.strip():
        return explicit_key.strip()
    for env_name in ("GEMINI_API_KEY", "GOOGLE_API_KEY"):
        val = os.environ.get(env_name, "").strip()
        if val:
            return val
    return ""


def _strip_code_fences(text: str) -> str:
    m = _FENCE_RE.search(text)
    if m:
        return m.group(1).strip()
    return text.strip()


def build_user_message(payload: dict[str, Any]) -> str:
    parts: list[str] = []
    context_before = str(payload.get("context_before") or "").strip()
    if context_before:
        parts.append(f"### Preceding cells in notebook\n```physpy\n{context_before}\n```")

    exports = payload.get("exports")
    if isinstance(exports, dict) and exports:
        lines = [f"- {k}: {v}" for k, v in list(exports.items())[:40]]
        parts.append("### Active exported variables in current session\n" + "\n".join(lines))

    cell_source = str(payload.get("cell_source") or "")
    if cell_source.strip():
        parts.append(f"### Current active cell code\n```physpy\n{cell_source}\n```")
    else:
        parts.append("### Current active cell code\n(empty cell)")

    prompt = str(payload.get("prompt") or "").strip()
    parts.append(f"### User request\n{prompt}")
    return "\n\n".join(parts)


def _extract_candidate_text(resp_json: dict[str, Any]) -> str:
    candidates = resp_json.get("candidates")
    if not isinstance(candidates, list) or not candidates:
        block_reason = (resp_json.get("promptFeedback") or {}).get("blockReason")
        if block_reason:
            raise RuntimeError(f"Gemini blocked the prompt ({block_reason}).")
        raise RuntimeError("Gemini returned no candidates.")
    first = candidates[0]
    content = first.get("content") or {}
    parts = content.get("parts") or []
    texts = [p.get("text", "") for p in parts if isinstance(p, dict) and p.get("text")]
    return "\n".join(texts).strip()


def _format_http_error(exc: urllib.error.HTTPError) -> str:
    err_body = exc.read().decode("utf-8", errors="replace")
    msg = f"Gemini HTTP {exc.code}"
    try:
        err_json = json.loads(err_body)
        detail = (err_json.get("error") or {}).get("message")
        if detail:
            return f"Gemini API error ({exc.code}): {detail}"
    except Exception:
        pass
    if err_body.strip():
        return f"{msg}: {err_body.strip()[:300]}"
    return msg


def call_gemini(payload: dict[str, Any]) -> dict[str, Any]:
    provider = str(payload.get("provider") or "gemini").strip().lower()
    if provider not in ("", "gemini"):
        return {"ok": False, "error": f"Unsupported AI provider '{provider}'. Currently only 'gemini' is supported."}

    prompt = str(payload.get("prompt") or "").strip()
    if not prompt:
        return {"ok": False, "error": "Prompt cannot be empty."}

    api_key = resolve_api_key(payload.get("api_key"))
    if not api_key:
        return {
            "ok": False,
            "error": (
                "Missing Gemini API key. Set `ai_api_key` in Settings (~/.physpy/config.yaml) "
                "or set the GEMINI_API_KEY environment variable."
            ),
        }

    model = str(payload.get("model") or DEFAULT_GEMINI_MODEL).strip() or DEFAULT_GEMINI_MODEL
    custom_sys = str(payload.get("custom_system_prompt") or "").strip()
    system_text = PHYSPY_SYSTEM_PROMPT + (f"\nAdditional user instructions:\n{custom_sys}\n" if custom_sys else "")
    user_text = build_user_message(payload)

    url = f"https://generativelanguage.googleapis.com/v1beta/models/{urllib.parse.quote(model, safe='')}:generateContent"
    body = {
        "systemInstruction": {"parts": [{"text": system_text}]},
        "contents": [{"role": "user", "parts": [{"text": user_text}]}],
        "generationConfig": {
            "temperature": 0.2,
            "responseMimeType": "application/json",
            "responseSchema": {
                "type": "OBJECT",
                "properties": {
                    "code": {"type": "STRING"},
                    "explanation": {"type": "STRING"},
                },
                "required": ["code"],
            },
        },
    }

    req = urllib.request.Request(
        url,
        data=json.dumps(body).encode("utf-8"),
        headers={
            "Content-Type": "application/json",
            "x-goog-api-key": api_key,
        },
        method="POST",
    )

    try:
        with urllib.request.urlopen(req, timeout=180, context=_build_ssl_context()) as resp:
            raw_resp = resp.read().decode("utf-8")
    except urllib.error.HTTPError as exc:
        return {"ok": False, "error": _format_http_error(exc)}
    except urllib.error.URLError as exc:
        return {"ok": False, "error": f"Network error calling Gemini: {exc.reason}"}
    except Exception as exc:
        return {"ok": False, "error": f"Failed calling Gemini: {exc}"}

    try:
        resp_json = json.loads(raw_resp)
        raw_text = _extract_candidate_text(resp_json)
    except Exception as exc:
        return {"ok": False, "error": str(exc)}

    code = ""
    explanation = ""
    try:
        parsed = json.loads(raw_text)
        if isinstance(parsed, dict) and isinstance(parsed.get("code"), str):
            code = _strip_code_fences(parsed["code"])
            explanation = str(parsed.get("explanation") or "").strip()
        else:
            code = _strip_code_fences(raw_text)
    except Exception:
        code = _strip_code_fences(raw_text)

    if not code:
        return {"ok": False, "error": "Gemini returned an empty code suggestion."}

    code = sanitize_physpy_subscripts(code)

    usage = resp_json.get("usageMetadata")
    if not isinstance(usage, dict):
        usage = {}
    prompt_tokens = usage.get("promptTokenCount")
    candidates_tokens = usage.get("candidatesTokenCount")
    thoughts_tokens = usage.get("thoughtsTokenCount") or 0
    total_tokens = usage.get("totalTokenCount")
    output_tokens = (
        (candidates_tokens + thoughts_tokens)
        if isinstance(candidates_tokens, int)
        else None
    )

    return {
        "ok": True,
        "code": code,
        "explanation": explanation,
        "model": model,
        "input_tokens": prompt_tokens if isinstance(prompt_tokens, int) else None,
        "output_tokens": output_tokens,
        "total_tokens": total_tokens if isinstance(total_tokens, int) else None,
    }


def call_gemini_chat(payload: dict[str, Any]) -> dict[str, Any]:
    """Multi-turn conversational chat with Gemini using the active notebook context."""
    provider = str(payload.get("provider") or "gemini").strip().lower()
    if provider not in ("", "gemini"):
        return {"ok": False, "error": f"Unsupported AI provider '{provider}'. Currently only 'gemini' is supported."}

    raw_messages = payload.get("messages")
    if not isinstance(raw_messages, list) or not raw_messages:
        return {"ok": False, "error": "Chat messages cannot be empty."}

    api_key = resolve_api_key(payload.get("api_key"))
    if not api_key:
        return {
            "ok": False,
            "error": (
                "Missing Gemini API key. Set `ai_api_key` in Settings (~/.physpy/config.yaml) "
                "or set the GEMINI_API_KEY environment variable."
            ),
        }

    model = str(payload.get("model") or DEFAULT_GEMINI_MODEL).strip() or DEFAULT_GEMINI_MODEL
    custom_sys = str(payload.get("custom_system_prompt") or "").strip()

    sys_parts = [PHYSPY_CHAT_SYSTEM_PROMPT.strip()]
    if custom_sys:
        sys_parts.append(f"Additional user instructions:\n{custom_sys}")

    notebook_source = str(payload.get("notebook_source") or "").strip()
    if notebook_source:
        sys_parts.append(f"### Current notebook source\n```physpy\n{notebook_source[:16000]}\n```")

    exports = payload.get("exports")
    if isinstance(exports, dict) and exports:
        lines = [f"- {k}: {v}" for k, v in list(exports.items())[:50]]
        sys_parts.append("### Active exported variables in current session\n" + "\n".join(lines))

    raw_context_files = payload.get("context_files")
    if isinstance(raw_context_files, list) and raw_context_files:
        file_blocks: list[str] = []
        for item in raw_context_files[:20]:
            if not isinstance(item, dict):
                continue
            fpath = str(item.get("path") or "").strip()
            fcontent = str(item.get("content") or "")
            if not fpath:
                continue
            file_blocks.append(f"### Attached file: `{fpath}`\n```\n{fcontent[:20000]}\n```")
        if file_blocks:
            sys_parts.append("\n\n".join(file_blocks))
            sys_parts.append(
                "### Editing attached files\n"
                "When the user asks you to modify, update, or refactor one of the attached files, "
                "output a fenced code block with the `physpy-edit` language tag and `path=\"<exact attached path>\"`, "
                "containing the COMPLETE updated file content so the user can apply it with one click:\n"
                "```physpy-edit path=\"example.py\"\n"
                "# complete updated file content\n"
                "```\n"
                "Only emit `physpy-edit` blocks for files listed under `Attached file:` above."
            )

    system_text = "\n\n".join(sys_parts)

    contents: list[dict[str, Any]] = []
    for msg in raw_messages:
        if not isinstance(msg, dict):
            continue
        text = str(msg.get("content") or "").strip()
        if not text:
            continue
        role_raw = str(msg.get("role") or "user").strip().lower()
        role = "model" if role_raw in ("assistant", "model") else "user"
        contents.append({"role": role, "parts": [{"text": text}]})

    if not contents:
        return {"ok": False, "error": "Chat messages cannot be empty."}

    url = f"https://generativelanguage.googleapis.com/v1beta/models/{urllib.parse.quote(model, safe='')}:generateContent"
    body = {
        "systemInstruction": {"parts": [{"text": system_text}]},
        "contents": contents,
        "generationConfig": {
            "temperature": 0.3,
        },
    }

    req = urllib.request.Request(
        url,
        data=json.dumps(body).encode("utf-8"),
        headers={
            "Content-Type": "application/json",
            "x-goog-api-key": api_key,
        },
        method="POST",
    )

    try:
        with urllib.request.urlopen(req, timeout=180, context=_build_ssl_context()) as resp:
            raw_resp = resp.read().decode("utf-8")
    except urllib.error.HTTPError as exc:
        return {"ok": False, "error": _format_http_error(exc)}
    except urllib.error.URLError as exc:
        return {"ok": False, "error": f"Network error calling Gemini: {exc.reason}"}
    except Exception as exc:
        return {"ok": False, "error": f"Failed calling Gemini: {exc}"}

    try:
        resp_json = json.loads(raw_resp)
        reply_text = sanitize_markdown_physpy_blocks(_extract_candidate_text(resp_json))
    except Exception as exc:
        return {"ok": False, "error": str(exc)}

    usage = resp_json.get("usageMetadata")
    if not isinstance(usage, dict):
        usage = {}
    prompt_tokens = usage.get("promptTokenCount")
    candidates_tokens = usage.get("candidatesTokenCount")
    thoughts_tokens = usage.get("thoughtsTokenCount") or 0
    total_tokens = usage.get("totalTokenCount")
    output_tokens = (
        (candidates_tokens + thoughts_tokens)
        if isinstance(candidates_tokens, int)
        else None
    )

    return {
        "ok": True,
        "reply": reply_text,
        "model": model,
        "input_tokens": prompt_tokens if isinstance(prompt_tokens, int) else None,
        "output_tokens": output_tokens,
        "total_tokens": total_tokens if isinstance(total_tokens, int) else None,
    }


def list_gemini_models(payload: dict[str, Any]) -> dict[str, Any]:
    """Fetch available Gemini models supporting ``generateContent`` for the API key."""
    provider = str(payload.get("provider") or "gemini").strip().lower()
    if provider not in ("", "gemini"):
        return {"ok": False, "error": f"Unsupported AI provider '{provider}'."}

    api_key = resolve_api_key(payload.get("api_key"))
    if not api_key:
        return {
            "ok": False,
            "error": (
                "Missing Gemini API key. Paste `ai_api_key` or set the GEMINI_API_KEY environment variable."
            ),
        }

    url = "https://generativelanguage.googleapis.com/v1beta/models?pageSize=200"
    req = urllib.request.Request(
        url,
        headers={"x-goog-api-key": api_key},
        method="GET",
    )

    try:
        with urllib.request.urlopen(req, timeout=20, context=_build_ssl_context()) as resp:
            raw_resp = resp.read().decode("utf-8")
    except urllib.error.HTTPError as exc:
        return {"ok": False, "error": _format_http_error(exc)}
    except urllib.error.URLError as exc:
        return {"ok": False, "error": f"Network error calling Gemini: {exc.reason}"}
    except Exception as exc:
        return {"ok": False, "error": f"Failed listing Gemini models: {exc}"}

    try:
        resp_json = json.loads(raw_resp)
    except Exception as exc:
        return {"ok": False, "error": f"Invalid JSON from Gemini models API: {exc}"}

    raw_models = resp_json.get("models")
    if not isinstance(raw_models, list):
        return {"ok": False, "error": "Gemini models API returned no model list."}

    models: list[dict[str, str]] = []
    seen: set[str] = set()
    for m in raw_models:
        if not isinstance(m, dict):
            continue
        methods = m.get("supportedGenerationMethods") or []
        if "generateContent" not in methods:
            continue
        name = str(m.get("name") or "")
        model_id = name[len("models/") :] if name.startswith("models/") else name
        if not model_id or model_id in seen:
            continue
        seen.add(model_id)
        display_name = str(m.get("displayName") or model_id).strip()
        models.append({"id": model_id, "display_name": display_name})

    models.sort(key=lambda item: (0 if item["id"].startswith("gemini-") else 1, item["id"]))
    return {"ok": True, "models": models}


def run_ai_cli() -> int:
    """Read JSON request from stdin, invoke Gemini, and print JSON response to stdout."""
    try:
        payload = json.loads(sys.stdin.read() or "{}")
        if not isinstance(payload, dict):
            raise ValueError("Expected JSON object on stdin")
    except Exception as exc:
        print(json.dumps({"ok": False, "error": f"Invalid AI request JSON: {exc}"}))
        return 1

    action = str(payload.get("action") or "generate").strip().lower()
    if action == "list_models":
        result = list_gemini_models(payload)
    elif action == "chat":
        result = call_gemini_chat(payload)
    else:
        result = call_gemini(payload)
    print(json.dumps(result))
    return 0 if result.get("ok") else 1
