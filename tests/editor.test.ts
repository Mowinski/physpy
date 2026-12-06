import { describe, expect, it } from "vitest";
import {
  ACCENTS,
  PHYSICAL_CONSTANTS,
  SYMBOLS,
  accentToLatex,
  getConstantOverrides,
  getEffectiveConstant,
  isValidAccentSymbol,
  isValidSymbol,
  replaceSymbolsInIdent,
  resolveAccentSymbolIdent,
  resolveSymbolIdent,
  setConstantOverrides,
  toLatex,
  varNameToLatex,
} from "../src/editor/symbols";
import { findMatrixLiterals } from "../src/editor/matrixConceal";
import { findUnitLiteralsInLine, formatUnitParts } from "../src/editor/mathSymbols";
import { findActiveCallAt } from "../src/editor/pythonAssist";
import { physpyIndentService } from "../src/editor/pythonIndent";
import { EditorState, Text } from "@codemirror/state";
import { getIndentation, indentUnit } from "@codemirror/language";
import { python } from "@codemirror/lang-python";

describe("editor symbols, matrices, and call site detection", () => {
  describe("symbols.ts", () => {
    it("loads shared symbol and physical constant tables", () => {
      expect(SYMBOLS.rho).toBe("ρ");
      expect(SYMBOLS.Omega).toBe("Ω");
      expect(SYMBOLS.nabla).toBe("∇");
      expect(PHYSICAL_CONSTANTS.g.unit).toBe("m/s^2");
      expect(PHYSICAL_CONSTANTS.c.value).toBe(299792458);
      expect(Object.keys(ACCENTS)).toContain("bar");
    });

    it("validates plain and accented symbols", () => {
      expect(isValidSymbol("rho", "_0")).toBe(true);
      expect(isValidSymbol("i", "")).toBe(true);
      expect(isValidSymbol("m", "_0")).toBe(true);
      expect(isValidSymbol("unknownsym", "")).toBe(false);

      expect(isValidAccentSymbol("bar", "u")).toBe(true);
      expect(isValidAccentSymbol("hat", "\\theta")).toBe(true);
      expect(isValidAccentSymbol("bar", "\\i")).toBe(false);
      expect(isValidAccentSymbol("unknown_acc", "u")).toBe(false);
    });

    it("converts symbols and accents to KaTeX LaTeX strings", () => {
      expect(toLatex("i", "")).toBe("i");
      expect(toLatex("rho", "_0")).toBe("\\rho_{0}");
      expect(toLatex("v", "_max")).toBe("v_{\\mathrm{max}}");

      expect(accentToLatex("bar", "u", "_a")).toBe("\\bar{u}_{a}");
      expect(accentToLatex("overline", "czas", "")).toBe("\\overline{\\text{czas}}");
      expect(accentToLatex("prime", "t", "_0")).toBe("{t}'_{0}");
      expect(accentToLatex("dprime", "\\theta", "")).toBe("{\\theta}''");

      expect(varNameToLatex("u_\\beta1_2")).toBe("u_{\\beta{\\mathrm{1\\_2}}}");
      expect(varNameToLatex("u_\\alpha")).toBe("u_{\\alpha}");
      expect(varNameToLatex("vel_\\theta")).toBe("\\mathrm{vel}_{\\theta}");
    });

    it("resolves symbols to normalized Python identifiers", () => {
      expect(resolveSymbolIdent("i", "")).toBe("1j");
      expect(resolveSymbolIdent("rho", "_0")).toBe("ρ_0");
      expect(resolveSymbolIdent("nabla", "")).toBe("nabla");
      expect(resolveSymbolIdent("nabla", "_V")).toBe("nabla_V");
      expect(resolveSymbolIdent("nabla", "_\\theta")).toBe("nabla_θ");
      expect(toLatex("nabla", "_V")).toBe("\\nabla_{V}");
      expect(toLatex("nabla", "_\\theta")).toBe("\\nabla_{\\theta}");
      expect(toLatex("Delta", "_\\phi")).toBe("\\Delta_{\\phi}");
      expect(varNameToLatex("nabla")).toBe("\\nabla");
      expect(varNameToLatex("\\nabla_\\theta")).toBe("\\nabla_{\\theta}");
      expect(resolveSymbolIdent("m", "_0")).toBe("m_0");
      expect(resolveAccentSymbolIdent("bar", "u", "_a")).toBe("u\u0304_a".normalize("NFKC"));
      expect(replaceSymbolsInIdent("\\rho_0 + \\bar{u}_a")).toBe(
        `ρ_0 + ${"u\u0304_a".normalize("NFKC")}`,
      );
    });

    it("supports overriding and resetting physical constants", () => {
      setConstantOverrides({ g: 9.8123, unknown_const: 42, c: Number.NaN });
      expect(getConstantOverrides()).toEqual({ g: 9.8123 });

      const gEff = getEffectiveConstant("g");
      expect(gEff?.value).toBe(9.8123);
      expect(gEff?.defaultValue).toBe(9.80665);
      expect(gEff?.overridden).toBe(true);

      const cEff = getEffectiveConstant("c");
      expect(cEff?.value).toBe(299792458);
      expect(cEff?.overridden).toBe(false);

      setConstantOverrides({});
      expect(getEffectiveConstant("g")?.value).toBe(9.80665);
      expect(getEffectiveConstant("g")?.overridden).toBe(false);
    });
  });

  describe("matrixConceal (findMatrixLiterals)", () => {
    it("detects 2D semicolon-separated matrix literals while ignoring normal lists, strings, and comments", () => {
      const code = [
        "# [1, 2; 3, 4] in comment",
        's = "[1, 2; 3, 4]"',
        "normal_list = [1, 2, 3]",
        "M1 = [1, 2; 3, 4]",
        "M2 = [\n  a[0], a[1];\n  b[0], b[1]\n]",
      ].join("\n");

      const found = findMatrixLiterals(code);
      expect(found).toHaveLength(2);
      expect(found[0].raw).toBe("[1, 2; 3, 4]");
      expect(found[1].raw).toContain("a[0], a[1];");
    });
  });

  describe("pythonAssist (findActiveCallAt)", () => {
    it("identifies active function call, positional argument index, and keyword argument name", () => {
      const code = "res = np.linspace(0.0, 10.0, num=50";
      const pos0 = code.indexOf("0.0") + 1;
      const pos1 = code.indexOf("10.0") + 1;
      const pos2 = code.length;

      expect(findActiveCallAt(code, pos0)).toEqual({
        expr: "np.linspace",
        parenPos: code.indexOf("("),
        argIndex: 0,
        kwargName: null,
      });

      expect(findActiveCallAt(code, pos1)).toEqual({
        expr: "np.linspace",
        parenPos: code.indexOf("("),
        argIndex: 1,
        kwargName: null,
      });

      expect(findActiveCallAt(code, pos2)).toEqual({
        expr: "np.linspace",
        parenPos: code.indexOf("("),
        argIndex: 2,
        kwargName: "num",
      });
    });

    it("returns null outside calls or after control-flow keywords like if (...)", () => {
      expect(findActiveCallAt("if (x > 0", 8)).toBeNull();
      expect(findActiveCallAt("x = (1 + 2)", 11)).toBeNull();
    });
  });

  describe("pythonIndent (physpyIndentService)", () => {
    const indentAtEnd = (doc: string) => {
      const state = EditorState.create({
        doc,
        extensions: [indentUnit.of("    "), physpyIndentService, python()],
      });
      return getIndentation(state, doc.length);
    };

    it("does not leak ArgList indentation after \\bar{...} and export const", () => {
      const doc = [
        "export const \\psi_1 = np.abs(\\bar{\\beta_1_1} - \\bar{\\beta_1_2})/2",
        "export const \\psi_2 = np.abs(\\bar{\\beta_2_1} - \\bar{\\beta_2_2})/2",
        "",
        "export const \\delta_1 = np.abs(\\bar{\\alpha_1_1} - \\bar{\\alpha_1_2})/2",
        "export const \\delta_2 = np.abs(\\bar{\\alpha_2_1} - \\bar{\\alpha_2_2})/2",
        "",
        "print('Kąt łamania pryzmatu 1:', \\psi_1.to('deg'))",
        "print('Kat najmniejszego odchylenia:', \\delta_2.to('deg'))",
        "",
      ].join("\n");
      expect(indentAtEnd(doc)).toBe(0);
    });

    it("indents blocks, multi-line brackets, and dedents closing brackets and return", () => {
      expect(indentAtEnd("def f(x):\n")).toBe(4);
      expect(indentAtEnd("def f(x):\n    return x\n")).toBe(0);
      expect(indentAtEnd("const b = np.array([\n")).toBe(4);
      expect(indentAtEnd("const b = np.array([\n    1,\n])\n")).toBe(0);
    });
  });

  describe("mathSymbols (unit pill detection & formatting)", () => {
    it("formats powers, multiplication dots, and Greek symbols inside unit literals", () => {
      expect(formatUnitParts("kg/m^3")).toEqual([
        { kind: "text", value: "kg/m" },
        { kind: "sup", value: "3" },
      ]);
      expect(formatUnitParts("m/s^-2")).toEqual([
        { kind: "text", value: "m/s" },
        { kind: "sup", value: "-2" },
      ]);
      expect(formatUnitParts("W/(m^2*K^4)")).toEqual([
        { kind: "text", value: "W/(m" },
        { kind: "sup", value: "2" },
        { kind: "text", value: "·K" },
        { kind: "sup", value: "4" },
        { kind: "text", value: ")" },
      ]);
      expect(formatUnitParts("m**(-1/2)")).toEqual([
        { kind: "text", value: "m" },
        { kind: "sup", value: "-1/2" },
      ]);
      expect(formatUnitParts("\\Omega")).toEqual([{ kind: "text", value: "Ω" }]);
      expect(formatUnitParts("\\mu m^2")).toEqual([
        { kind: "text", value: "μm" },
        { kind: "sup", value: "2" },
      ]);
    });

    it("detects NUMBER [unit], -> [unit], and struct field units while ignoring indexing and lists", () => {
      expect(findUnitLiteralsInLine("export const \\rho_0 = 1000.0 [kg/m^3]").map((u) => u.inner)).toEqual([
        "kg/m^3",
      ]);
      expect(findUnitLiteralsInLine("v = 100 [m] / 9.58 [s]").map((u) => u.inner)).toEqual(["m", "s"]);
      expect(findUnitLiteralsInLine("u1 = 1.5 [V] -> [mV]").map((u) => u.inner)).toEqual(["V", "mV"]);
      expect(findUnitLiteralsInLine("p_0 = 10^5 [Pa] + 10^-3 [m]").map((u) => u.inner)).toEqual(["Pa", "m"]);
      expect(findUnitLiteralsInLine("d = 9.885(33) [mm] + 1.23(4)e-5 [m]").map((u) => u.inner)).toEqual(["mm", "m"]);

      // Must NOT match identifier indexing, lists, matrices, or return type hints
      expect(findUnitLiteralsInLine("x = arr_1[0] + v0[1] + \\rho_0[2]")).toEqual([]);
      expect(findUnitLiteralsInLine("arr = [1, 2, 3]; y = [10, 20][1]")).toEqual([]);
      expect(findUnitLiteralsInLine("M = [1, 2; 3, 4]")).toEqual([]);
      expect(findUnitLiteralsInLine("def f(x: int) -> list[int]:")).toEqual([]);
      expect(findUnitLiteralsInLine("d = {\n    a: [mm]\n}")).toEqual([]);

      // Struct field unit annotations inside a struct block
      const structDoc = Text.of([
        "export struct WynikiPret:",
        "    name: str",
        "    a: [mm]",
        "    \\u_a: [kg/m^3] = 1000.0 [kg/m^3]",
      ]);
      expect(findUnitLiteralsInLine(structDoc.line(3).text, 3, structDoc).map((u) => u.inner)).toEqual(["mm"]);
      expect(findUnitLiteralsInLine(structDoc.line(4).text, 4, structDoc).map((u) => u.inner)).toEqual([
        "kg/m^3",
        "kg/m^3",
      ]);

      // Dict entry with same shape outside a struct must NOT match
      const dictDoc = Text.of(["d = {", "    a: [mm]", "}"]);
      expect(findUnitLiteralsInLine(dictDoc.line(2).text, 2, dictDoc)).toEqual([]);
    });
  });
});
