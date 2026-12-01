#!/usr/bin/env node
/**
 * Grants or revokes the `admin: true` Firebase Custom Claim for a user.
 *
 * Usage:
 *   node scripts/set-admin.mjs <email-or-uid> [--revoke] [--project <projectId>]
 *
 * Authentication:
 *   Uses Application Default Credentials (GOOGLE_APPLICATION_CREDENTIALS or `gcloud auth application-default login`).
 */

import { initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";

function printUsage() {
  console.error(
    "Usage: node scripts/set-admin.mjs <email-or-uid> [--revoke] [--project <projectId>]",
  );
}

const args = process.argv.slice(2);
let target = "";
let revoke = false;
let projectId = process.env.GCLOUD_PROJECT || process.env.FIREBASE_PROJECT_ID || "physpy-307b4";

for (let i = 0; i < args.length; i++) {
  const arg = args[i];
  if (arg === "--revoke") {
    revoke = true;
  } else if (arg === "--project" && args[i + 1]) {
    projectId = args[++i];
  } else if (arg === "-h" || arg === "--help") {
    printUsage();
    process.exit(0);
  } else if (!arg.startsWith("-") && !target) {
    target = arg;
  } else {
    console.error(`Unknown argument: ${arg}`);
    printUsage();
    process.exit(1);
  }
}

if (!target) {
  printUsage();
  process.exit(1);
}

initializeApp({ projectId });
const auth = getAuth();

async function main() {
  const user = target.includes("@")
    ? await auth.getUserByEmail(target)
    : await auth.getUser(target);

  const nextClaims = { ...(user.customClaims ?? {}) };
  if (revoke) {
    delete nextClaims.admin;
  } else {
    nextClaims.admin = true;
  }

  await auth.setCustomUserClaims(user.uid, nextClaims);
  const action = revoke ? "Revoked admin claim from" : "Granted admin: true to";
  console.log(`${action} ${user.email ?? "(no email)"} (uid: ${user.uid}) on project ${projectId}.`);
  console.log("Note: The user must sign out and sign in again (or refresh their ID token) for the claim to take effect.");
}

main().catch((err) => {
  console.error("Failed to update custom claims:", err instanceof Error ? err.message : err);
  process.exit(1);
});
