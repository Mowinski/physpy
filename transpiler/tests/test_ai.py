"""Tests for Gemini AI cell assistant."""

from __future__ import annotations

import io
import json
import urllib.error
import urllib.request

from physpy import transpile
from physpy.ai import (
    PHYSPY_CHAT_SYSTEM_PROMPT,
    PHYSPY_SYSTEM_PROMPT,
    build_user_message,
    call_gemini,
    call_gemini_chat,
    list_gemini_models,
    sanitize_markdown_physpy_blocks,
    sanitize_physpy_subscripts,
)


def test_call_gemini_requires_api_key(monkeypatch):
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    monkeypatch.delenv("GOOGLE_API_KEY", raising=False)
    res = call_gemini({"prompt": "add velocity calculation", "cell_source": "x = 1"})
    assert res["ok"] is False
    assert "Missing Gemini API key" in res["error"]


def test_build_user_message_includes_context_exports_and_cell():
    msg = build_user_message(
        {
            "context_before": "export g = 9.81 [m/s^2]",
            "exports": {"g": "9.81 m/s²"},
            "cell_source": "h = 5 [m]",
            "prompt": "oblicz predkosc koncowa",
        }
    )
    assert "export g = 9.81 [m/s^2]" in msg
    assert "- g: 9.81 m/s²" in msg
    assert "h = 5 [m]" in msg
    assert "oblicz predkosc koncowa" in msg


def test_call_gemini_parses_structured_json_response(monkeypatch):
    captured = {}

    class FakeResponse:
        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def read(self):
            payload = {
                "candidates": [
                    {
                        "content": {
                            "parts": [
                                {
                                    "text": json.dumps(
                                        {
                                            "code": "v = (2 * g * h)^0.5\nprint(v.to('m/s'))",
                                            "explanation": "Obliczono prędkość ze spadku swobodnego.",
                                        }
                                    )
                                }
                            ]
                        }
                    }
                ]
            }
            return json.dumps(payload).encode("utf-8")

    def fake_urlopen(req, timeout=45, context=None):
        captured["url"] = req.full_url
        captured["headers"] = dict(req.header_items())
        captured["body"] = json.loads(req.data.decode("utf-8"))
        return FakeResponse()

    monkeypatch.setattr(urllib.request, "urlopen", fake_urlopen)
    res = call_gemini(
        {
            "api_key": "test-secret-key",
            "model": "gemini-2.5-flash",
            "prompt": "oblicz v",
            "cell_source": "h = 5 [m]",
        }
    )
    assert res["ok"] is True
    assert res["model"] == "gemini-2.5-flash"
    assert "v = (2 * g * h)^0.5" in res["code"]
    assert "Obliczono prędkość" in res["explanation"]
    assert captured["url"].endswith("/models/gemini-2.5-flash:generateContent")
    assert captured["headers"].get("X-goog-api-key") == "test-secret-key"


def test_call_gemini_reports_http_error(monkeypatch):
    def fake_urlopen(req, timeout=45, context=None):
        raise urllib.error.HTTPError(
            req.full_url,
            401,
            "Unauthorized",
            {},
            io.BytesIO(json.dumps({"error": {"message": "API key not valid."}}).encode("utf-8")),
        )

    monkeypatch.setattr(urllib.request, "urlopen", fake_urlopen)
    res = call_gemini({"api_key": "bad-key", "prompt": "test"})
    assert res["ok"] is False
    assert "401" in res["error"]
    assert "API key not valid." in res["error"]


def test_list_gemini_models_filters_generate_content(monkeypatch):
    class FakeResponse:
        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def read(self):
            return json.dumps(
                {
                    "models": [
                        {
                            "name": "models/embedding-001",
                            "displayName": "Embedding",
                            "supportedGenerationMethods": ["embedContent"],
                        },
                        {
                            "name": "models/gemini-3.8-flash",
                            "displayName": "Gemini 3.8 Flash",
                            "supportedGenerationMethods": ["generateContent", "countTokens"],
                        },
                        {
                            "name": "models/gemini-2.5-pro",
                            "displayName": "Gemini 2.5 Pro",
                            "supportedGenerationMethods": ["generateContent"],
                        },
                    ]
                }
            ).encode("utf-8")

    monkeypatch.setattr(urllib.request, "urlopen", lambda req, timeout=20, context=None: FakeResponse())
    res = list_gemini_models({"api_key": "test-key"})
    assert res["ok"] is True
    assert [m["id"] for m in res["models"]] == ["gemini-2.5-pro", "gemini-3.8-flash"]


def test_call_gemini_chat_multi_turn(monkeypatch):
    captured = {}

    class FakeResponse:
        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def read(self):
            return json.dumps(
                {
                    "candidates": [
                        {
                            "content": {
                                "parts": [
                                    {
                                        "text": "Okres drgań wahadła to $T = 2\\pi \\sqrt{L/g}$.",
                                    }
                                ]
                            }
                        }
                    ],
                    "usageMetadata": {
                        "promptTokenCount": 42,
                        "candidatesTokenCount": 18,
                        "totalTokenCount": 60,
                    },
                }
            ).encode("utf-8")

    def fake_urlopen(req, timeout=180, context=None):
        captured["body"] = json.loads(req.data.decode("utf-8"))
        return FakeResponse()

    monkeypatch.setattr(urllib.request, "urlopen", fake_urlopen)
    res = call_gemini_chat(
        {
            "api_key": "test-key",
            "model": "gemini-3.8-flash",
            "notebook_source": "export L = 1.2 [m]",
            "exports": {"L": "1.2 m"},
            "messages": [
                {"role": "user", "content": "Jaki jest wzór na okres wahadła?"},
                {"role": "assistant", "content": "Wzór zależy od L i g."},
                {"role": "user", "content": "Podaj dokładny wzór"},
            ],
        }
    )
    assert res["ok"] is True
    assert "$T = 2\\pi" in res["reply"]
    assert res["input_tokens"] == 42
    assert res["output_tokens"] == 18
    assert [c["role"] for c in captured["body"]["contents"]] == ["user", "model", "user"]


def test_call_gemini_chat_includes_context_files(monkeypatch):
    captured = {}

    class FakeResponse:
        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def read(self):
            return json.dumps(
                {
                    "candidates": [{"content": {"parts": [{"text": "Updated."}]}}],
                    "usageMetadata": {"promptTokenCount": 10, "candidatesTokenCount": 5, "totalTokenCount": 15},
                }
            ).encode("utf-8")

    def fake_urlopen(req, timeout=180, context=None):
        captured["body"] = json.loads(req.data.decode("utf-8"))
        return FakeResponse()

    monkeypatch.setattr(urllib.request, "urlopen", fake_urlopen)
    res = call_gemini_chat(
        {
            "api_key": "test-key",
            "model": "gemini-3.8-flash",
            "notebook_source": "",
            "exports": {},
            "context_files": [
                {"path": "notes/report.tex", "content": "\\section{Intro}", "editable": True},
                {"path": "data/vals.csv", "content": "x,y\n1,2\n", "editable": True},
            ],
            "messages": [{"role": "user", "content": "Update report.tex"}],
        }
    )
    assert res["ok"] is True
    sys_text = captured["body"]["systemInstruction"]["parts"][0]["text"]
    assert "### Attached file: `notes/report.tex`" in sys_text
    assert "\\section{Intro}" in sys_text
    assert "### Attached file: `data/vals.csv`" in sys_text
    assert "physpy-edit" in sys_text


def test_system_prompts_forbid_braced_subscripts():
    assert "\\u_ta" in PHYSPY_SYSTEM_PROMPT
    assert "\\u_{ta}" in PHYSPY_SYSTEM_PROMPT
    assert "\\u_ta" in PHYSPY_CHAT_SYSTEM_PROMPT
    assert "\\u_{ta}" in PHYSPY_CHAT_SYSTEM_PROMPT


def test_sanitize_physpy_subscripts_fixes_braced_variants_and_transpiles():
    src = (
        "export \\u_{ta} = 0.05\n"
        "\\rho_{max} = 1000\n"
        "\\Delta_{T} = 12.5\n"
        "\\bar{u}_{ta} = 3.0\n"
        "\\bar{u_{a}} = 4.0\n"
        "\\u_{\\bar{t}} = 5.0\n"
        "\\nabla_{\\theta} = 6.0\n"
        "\\u_{\\mathrm{ta}} = \\u_{ta} + 1\n"
        "\\v_{\\text{max}} = 20\n"
        "\\v_{\\max} = 21\n"
        "\\u_\\mathrm{eff} = 7\n"
        "\\u_{t, a} = 8\n"
        "\\u_{t_{a}} = 9\n"
        "\\sigma_{x}_{0} = 10\n"
        "\\u_{\\alpha\\beta} = 11\n"
        "\\u_{\\alpha t} = 12\n"
        "k_{ta} = 13\n"
    )
    cleaned = sanitize_physpy_subscripts(src)
    assert cleaned == (
        "export \\u_ta = 0.05\n"
        "\\rho_max = 1000\n"
        "\\Delta_T = 12.5\n"
        "\\bar{u}_ta = 3.0\n"
        "\\bar{u_a} = 4.0\n"
        "\\u_\\bar{t} = 5.0\n"
        "\\nabla_\\theta = 6.0\n"
        "\\u_ta = \\u_ta + 1\n"
        "\\v_max = 20\n"
        "\\v_max = 21\n"
        "\\u_eff = 7\n"
        "\\u_t_a = 8\n"
        "\\u_t_a = 9\n"
        "\\sigma_x_0 = 10\n"
        "\\u_\\alpha_\\beta = 11\n"
        "\\u_\\alpha_t = 12\n"
        "k_ta = 13\n"
    )
    # Strip export for standalone transpile check
    compiled = transpile(cleaned.replace("export ", ""))
    ns: dict = {}
    exec(compile(compiled, "<sanitized>", "exec"), ns)
    assert ns["u_ta"] == 1.05
    assert ns["k_ta"] == 13
    assert ns["ρ_max"] == 1000


def test_sanitize_physpy_subscripts_preserves_strings_comments_and_valid_syntax():
    src = (
        "# comment with \\u_{ta} stays untouched\n"
        'label = r"$u_{ta}$ and $\\rho_{max}$"\n'
        'plain = "\\u_{ta}"\n'
        "\\const{k_B}\n"
        "\\u_\\bar{t} = 1\n"
        'd = {"a": 1}\n'
        's1 = f"val_{x}"\n'
        's2 = f"$u_{{ta}} = {\\u_{ta}:.2f}$"\n'
        's3 = f"{x:_{width}}"\n'
        "bad_expr = \\u_{a + b}\n"
    )
    cleaned = sanitize_physpy_subscripts(src)
    assert cleaned == (
        "# comment with \\u_{ta} stays untouched\n"
        'label = r"$u_{ta}$ and $\\rho_{max}$"\n'
        'plain = "\\u_{ta}"\n'
        "\\const{k_B}\n"
        "\\u_\\bar{t} = 1\n"
        'd = {"a": 1}\n'
        's1 = f"val_{x}"\n'
        's2 = f"$u_{{ta}} = {\\u_ta:.2f}$"\n'
        's3 = f"{x:_{width}}"\n'
        "bad_expr = \\u_{a + b}\n"
    )


def test_sanitize_markdown_physpy_blocks_only_touches_code_blocks():
    md = (
        "Wzór w tekście: $u_{ta} = \\sqrt{\\rho_{max}}$.\n\n"
        "```physpy\n"
        "\\u_{ta} = 0.2 [s]\n"
        'print(r"$u_{ta}$")\n'
        "```\n\n"
        "```latex\n"
        "\\u_{ta} = 0.2\n"
        "```\n\n"
        '```physpy-edit path="lab.ppy"\n'
        "\\rho_{max} = 5\n"
        "```\n\n"
        '```physpy-edit path="report.tex"\n'
        "u_{ta} = 5\n"
        "```\n"
    )
    cleaned = sanitize_markdown_physpy_blocks(md)
    assert "$u_{ta} = \\sqrt{\\rho_{max}}$" in cleaned
    assert "```physpy\n\\u_ta = 0.2 [s]\nprint(r\"$u_{ta}$\")\n```" in cleaned
    assert "```latex\n\\u_{ta} = 0.2\n```" in cleaned
    assert '```physpy-edit path="lab.ppy"\n\\rho_max = 5\n```' in cleaned
    assert '```physpy-edit path="report.tex"\nu_{ta} = 5\n```' in cleaned


def test_call_gemini_sanitizes_braced_subscripts_in_response(monkeypatch):
    class FakeResponse:
        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def read(self):
            payload = {
                "candidates": [
                    {
                        "content": {
                            "parts": [
                                {
                                    "text": json.dumps(
                                        {
                                            "code": "\\u_{ta} = 0.05 [s]\n\\bar{u}_{a} = \\u_{ta} * 2",
                                            "explanation": "Obliczono niepewność.",
                                        }
                                    )
                                }
                            ]
                        }
                    }
                ]
            }
            return json.dumps(payload).encode("utf-8")

    monkeypatch.setattr(urllib.request, "urlopen", lambda req, timeout=180, context=None: FakeResponse())
    res = call_gemini({"api_key": "test-key", "prompt": "oblicz u_ta", "cell_source": ""})
    assert res["ok"] is True
    assert res["code"] == "\\u_ta = 0.05 [s]\n\\bar{u}_a = \\u_ta * 2"


def test_call_gemini_chat_sanitizes_physpy_blocks_but_keeps_katex(monkeypatch):
    class FakeResponse:
        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def read(self):
            reply = "Użyj $u_{ta}$:\n\n```physpy\n\\u_{ta} = 0.1 [s]\n```\n"
            return json.dumps({"candidates": [{"content": {"parts": [{"text": reply}]}}]}).encode("utf-8")

    monkeypatch.setattr(urllib.request, "urlopen", lambda req, timeout=180, context=None: FakeResponse())
    res = call_gemini_chat({"api_key": "test-key", "messages": [{"role": "user", "content": "kod"}]})
    assert res["ok"] is True
    assert "$u_{ta}$" in res["reply"]
    assert "\\u_ta = 0.1 [s]" in res["reply"]
