import fs from "node:fs";
import path from "node:path";

const outDir = path.resolve(process.cwd(), "out");
const hostingDir = path.resolve(process.cwd(), "..", "firebase-hosting");

if (!fs.existsSync(outDir)) {
  console.error("Missing Next.js static export directory:", outDir);
  process.exit(1);
}

const preservedEntries = new Set(["admin", "404.html"]);

for (const entry of fs.readdirSync(hostingDir)) {
  if (preservedEntries.has(entry)) continue;
  fs.rmSync(path.join(hostingDir, entry), { recursive: true, force: true });
}

for (const entry of fs.readdirSync(outDir)) {
  if (entry === "404.html" && fs.existsSync(path.join(hostingDir, "404.html"))) {
    continue;
  }
  fs.cpSync(path.join(outDir, entry), path.join(hostingDir, entry), {
    recursive: true,
  });
}

console.log("Synced Next.js export to firebase-hosting/ (preserved admin/ and 404.html)");
