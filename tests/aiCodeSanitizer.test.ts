import { describe, expect, it } from "vitest";
import {
  sanitizeAiChatMarkdown as sanitizeFrontendMarkdown,
  sanitizePhyspySubscripts as sanitizeFrontendSubscripts,
} from "../src/aiCodeSanitizer";
import {
  sanitizeAiChatMarkdown as sanitizeCloudMarkdown,
  sanitizePhyspySubscripts as sanitizeCloudSubscripts,
} from "../functions/src/physpySanitize";

const SANITIZERS = [
  { name: "frontend (src/aiCodeSanitizer)", sanitizeCode: sanitizeFrontendSubscripts, sanitizeMd: sanitizeFrontendMarkdown },
  { name: "cloud (functions/src/physpySanitize)", sanitizeCode: sanitizeCloudSubscripts, sanitizeMd: sanitizeCloudMarkdown },
];

for (const { name, sanitizeCode, sanitizeMd } of SANITIZERS) {
  describe(`AI PhysPy subscript sanitizer — ${name}`, () => {
    it("flattens braced subscripts on Latin, Greek, and accented symbols", () => {
      const input = [
        "export \\u_{ta} = 0.05 [s]",
        "\\rho_{max} = 1000 [kg/m^3]",
        "\\Delta_{T} = 12.5 [K]",
        "\\bar{u}_{ta} = 3.0",
        "\\bar{u_{a}} = 4.0",
        "\\bar{\\u_{ta}} = 4.5",
        "\\u_{\\bar{t}} = 5.0",
        "\\sigma_{\\hat{x}} = 5.5",
        "\\nabla_{\\theta} = 6.0",
        "\\u_{\\mathrm{ta}} = \\u_{ta} + 1",
        "\\v_{\\text{max}} = 20 [m/s]",
        "\\v_{\\max} = 21 [m/s]",
        "\\u_\\mathrm{eff} = 7",
        "\\u_{t, a} = 8",
        "\\u_{t_{a}} = 9",
        "\\sigma_{x}_{0} = 10",
        "\\u_{\\alpha\\beta} = 11",
        "\\u_{\\alpha t} = 12",
        "u_{ta} = 13",
      ].join("\n");

      const expected = [
        "export \\u_ta = 0.05 [s]",
        "\\rho_max = 1000 [kg/m^3]",
        "\\Delta_T = 12.5 [K]",
        "\\bar{u}_ta = 3.0",
        "\\bar{u_a} = 4.0",
        "\\bar{\\u_ta} = 4.5",
        "\\u_\\bar{t} = 5.0",
        "\\sigma_\\hat{x} = 5.5",
        "\\nabla_\\theta = 6.0",
        "\\u_ta = \\u_ta + 1",
        "\\v_max = 20 [m/s]",
        "\\v_max = 21 [m/s]",
        "\\u_eff = 7",
        "\\u_t_a = 8",
        "\\u_t_a = 9",
        "\\sigma_x_0 = 10",
        "\\u_\\alpha_\\beta = 11",
        "\\u_\\alpha_t = 12",
        "u_ta = 13",
      ].join("\n");

      expect(sanitizeCode(input)).toBe(expected);
    });

    it("preserves comments, strings, KaTeX labels, dicts, f-string text & format specs, and valid syntax", () => {
      const input = [
        "# comment \\u_{ta} untouched",
        'plt.xlabel(r"$u_{ta}$ [s]")',
        'plain = "\\u_{ta}"',
        "g = \\const{g}",
        "k = \\const{k_B}",
        "\\u_\\bar{t} = 1",
        'd = {"a": 1}',
        's1 = f"val_{x}"',
        's2 = f"$u_{{ta}} = {\\u_{ta}:.2f}$"',
        's3 = f"{x:_{width}}"',
        "bad = \\u_{a + b}",
      ].join("\n");

      const expected = [
        "# comment \\u_{ta} untouched",
        'plt.xlabel(r"$u_{ta}$ [s]")',
        'plain = "\\u_{ta}"',
        "g = \\const{g}",
        "k = \\const{k_B}",
        "\\u_\\bar{t} = 1",
        'd = {"a": 1}',
        's1 = f"val_{x}"',
        's2 = f"$u_{{ta}} = {\\u_ta:.2f}$"',
        's3 = f"{x:_{width}}"',
        "bad = \\u_{a + b}",
      ].join("\n");

      expect(sanitizeCode(input)).toBe(expected);
    });

    it("sanitizes only PhysPy/Python fenced blocks in AI Chat markdown", () => {
      const md = [
        "Wartość $u_{ta}$ i $$\\rho_{max}$$ zostaje bez zmian.",
        "",
        "```physpy",
        "\\u_{ta} = 0.05 [s]",
        'print(r"$u_{ta}$")',
        "```",
        "",
        "```latex",
        "\\u_{ta} = 0.05",
        "```",
        "",
        '```physpy-edit path="lab.ppy"',
        "\\rho_{max} = 42",
        "```",
        "",
        '```physpy-edit path="notes/report.tex"',
        "u_{ta} = 42",
        "```",
      ].join("\n");

      const result = sanitizeMd(md);
      expect(result).toContain("$u_{ta}$ i $$\\rho_{max}$$");
      expect(result).toContain('```physpy\n\\u_ta = 0.05 [s]\nprint(r"$u_{ta}$")\n```');
      expect(result).toContain("```latex\n\\u_{ta} = 0.05\n```");
      expect(result).toContain('```physpy-edit path="lab.ppy"\n\\rho_max = 42\n```');
      expect(result).toContain('```physpy-edit path="notes/report.tex"\nu_{ta} = 42\n```');
    });
  });
}
