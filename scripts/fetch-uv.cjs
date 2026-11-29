const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const UV_VERSION = "0.11.8";
const BINARIES_DIR = path.resolve(__dirname, "../src-tauri/binaries");

function detectHostTriple() {
  const { platform, arch } = process;
  if (platform === "darwin" && arch === "arm64") return "aarch64-apple-darwin";
  if (platform === "darwin" && arch === "x64") return "x86_64-apple-darwin";
  if (platform === "linux" && arch === "x64") return "x86_64-unknown-linux-gnu";
  if (platform === "linux" && arch === "arm64") return "aarch64-unknown-linux-gnu";
  if (platform === "win32" && arch === "x64") return "x86_64-pc-windows-msvc";
  throw new Error(`Unsupported platform/arch for uv sidecar: ${platform}/${arch}`);
}

function parseTargetFromArgs(args) {
  const idx = args.indexOf("--target");
  if (idx !== -1 && args[idx + 1]) {
    return args[idx + 1];
  }
  const eq = args.find((a) => a.startsWith("--target="));
  if (eq) return eq.slice("--target=".length);
  return null;
}

function ensureUvBinary(targetTriple, force = false) {
  const triple = targetTriple || detectHostTriple();
  const isWin = triple.includes("windows");
  const destName = isWin ? `uv-${triple}.exe` : `uv-${triple}`;
  const destPath = path.join(BINARIES_DIR, destName);

  if (!force && fs.existsSync(destPath)) {
    return destPath;
  }

  fs.mkdirSync(BINARIES_DIR, { recursive: true });
  const ext = isWin ? "zip" : "tar.gz";
  const archiveName = `uv-${triple}.${ext}`;
  const url = `https://github.com/astral-sh/uv/releases/download/${UV_VERSION}/${archiveName}`;
  const tmpDir = fs.mkdtempSync(path.join(BINARIES_DIR, ".tmp-uv-"));
  const archivePath = path.join(tmpDir, archiveName);

  console.log(`Downloading uv ${UV_VERSION} for ${triple}...`);
  try {
    execFileSync("curl", ["-fsSL", "-L", url, "-o", archivePath], { stdio: "inherit" });

    if (isWin) {
      try {
        execFileSync("tar", ["-xf", archivePath, "-C", tmpDir], { stdio: "inherit" });
      } catch {
        execFileSync(
          "powershell",
          [
            "-NoProfile",
            "-Command",
            "Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::ExtractToDirectory($env:UV_ARCHIVE, $env:UV_DEST)",
          ],
          {
            stdio: "inherit",
            env: { ...process.env, UV_ARCHIVE: archivePath, UV_DEST: tmpDir },
          }
        );
      }
      const extracted = path.join(tmpDir, "uv.exe");
      const nested = path.join(tmpDir, `uv-${triple}`, "uv.exe");
      const src = fs.existsSync(extracted) ? extracted : nested;
      if (!fs.existsSync(src)) {
        throw new Error(`uv.exe not found in extracted archive ${archivePath}`);
      }
      fs.copyFileSync(src, destPath);
    } else {
      execFileSync("tar", ["-xzf", archivePath, "-C", tmpDir], { stdio: "inherit" });
      const extracted = path.join(tmpDir, `uv-${triple}`, "uv");
      const flat = path.join(tmpDir, "uv");
      const src = fs.existsSync(extracted) ? extracted : flat;
      if (!fs.existsSync(src)) {
        throw new Error(`uv binary not found in extracted archive ${archivePath}`);
      }
      fs.copyFileSync(src, destPath);
      fs.chmodSync(destPath, 0o755);
    }
    console.log(`Saved uv sidecar to ${destPath}`);
    return destPath;
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const target = parseTargetFromArgs(args);
  const force = args.includes("--force");
  ensureUvBinary(target, force);
}

module.exports = { ensureUvBinary, parseTargetFromArgs, detectHostTriple };
