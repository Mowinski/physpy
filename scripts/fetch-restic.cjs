const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const RESTIC_VERSION = "0.20.0";
const BINARIES_DIR = path.resolve(__dirname, "../src-tauri/binaries");

const TRIPLE_TO_ASSET = {
  "aarch64-apple-darwin": {
    asset: `restic_${RESTIC_VERSION}_darwin_arm64.bz2`,
    type: "bz2",
  },
  "x86_64-apple-darwin": {
    asset: `restic_${RESTIC_VERSION}_darwin_amd64.bz2`,
    type: "bz2",
  },
  "x86_64-unknown-linux-gnu": {
    asset: `restic_${RESTIC_VERSION}_linux_amd64.bz2`,
    type: "bz2",
  },
  "aarch64-unknown-linux-gnu": {
    asset: `restic_${RESTIC_VERSION}_linux_arm64.bz2`,
    type: "bz2",
  },
  "x86_64-pc-windows-msvc": {
    asset: `restic_${RESTIC_VERSION}_windows_amd64.zip`,
    type: "zip",
  },
};

function detectHostTriple() {
  const { platform, arch } = process;
  if (platform === "darwin" && arch === "arm64") return "aarch64-apple-darwin";
  if (platform === "darwin" && arch === "x64") return "x86_64-apple-darwin";
  if (platform === "linux" && arch === "x64") return "x86_64-unknown-linux-gnu";
  if (platform === "linux" && arch === "arm64") return "aarch64-unknown-linux-gnu";
  if (platform === "win32" && arch === "x64") return "x86_64-pc-windows-msvc";
  throw new Error(`Unsupported platform/arch for restic sidecar: ${platform}/${arch}`);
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

function ensureResticBinary(targetTriple, force = false) {
  const triple = targetTriple || detectHostTriple();
  const mapping = TRIPLE_TO_ASSET[triple];
  if (!mapping) {
    throw new Error(`Unsupported target triple for restic sidecar: ${triple}`);
  }
  const isWin = triple.includes("windows");
  const destName = isWin ? `restic-${triple}.exe` : `restic-${triple}`;
  const destPath = path.join(BINARIES_DIR, destName);

  if (!force && fs.existsSync(destPath)) {
    return destPath;
  }

  fs.mkdirSync(BINARIES_DIR, { recursive: true });
  const url = `https://github.com/restic/restic/releases/download/v${RESTIC_VERSION}/${mapping.asset}`;
  const tmpDir = fs.mkdtempSync(path.join(BINARIES_DIR, ".tmp-restic-"));
  const archivePath = path.join(tmpDir, mapping.asset);

  console.log(`Downloading restic v${RESTIC_VERSION} for ${triple}...`);
  try {
    execFileSync("curl", ["-fsSL", "-L", url, "-o", archivePath], { stdio: "inherit" });

    if (mapping.type === "zip") {
      try {
        execFileSync("tar", ["-xf", archivePath, "-C", tmpDir], { stdio: "inherit" });
      } catch {
        execFileSync(
          "powershell",
          [
            "-NoProfile",
            "-Command",
            "Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::ExtractToDirectory($env:RESTIC_ARCHIVE, $env:RESTIC_DEST)",
          ],
          {
            stdio: "inherit",
            env: { ...process.env, RESTIC_ARCHIVE: archivePath, RESTIC_DEST: tmpDir },
          }
        );
      }
      const entries = fs.readdirSync(tmpDir);
      const exeName = entries.find((e) => e.endsWith(".exe"));
      if (!exeName) {
        throw new Error(`restic.exe not found in extracted archive ${archivePath}`);
      }
      fs.copyFileSync(path.join(tmpDir, exeName), destPath);
    } else {
      const outFd = fs.openSync(destPath, "w", 0o755);
      try {
        execFileSync("bzip2", ["-dc", archivePath], { stdio: ["ignore", outFd, "inherit"] });
      } finally {
        fs.closeSync(outFd);
      }
      fs.chmodSync(destPath, 0o755);
    }
    console.log(`Saved restic sidecar to ${destPath}`);
    return destPath;
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const target = parseTargetFromArgs(args);
  const force = args.includes("--force");
  ensureResticBinary(target, force);
}

module.exports = { ensureResticBinary, parseTargetFromArgs, detectHostTriple };
