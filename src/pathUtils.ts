/**
 * Compute a relative path from `rootDir` to `targetPath`.
 * Normalizes both `/` and `\` separators and returns POSIX-style `/` segments.
 */
export function toRelativePath(rootDir: string, targetPath: string): string {
  const normRoot = normalizePath(rootDir);
  const normTarget = normalizePath(targetPath);

  const rootDrive = extractDrivePrefix(normRoot);
  const targetDrive = extractDrivePrefix(normTarget);
  if (rootDrive !== targetDrive) {
    return targetPath;
  }

  const rootBody = normRoot.slice(rootDrive.length).replace(/^\/+/, "");
  const targetBody = normTarget.slice(targetDrive.length).replace(/^\/+/, "");

  const rootParts = rootBody ? rootBody.split("/") : [];
  const targetParts = targetBody ? targetBody.split("/") : [];

  let common = 0;
  while (
    common < rootParts.length &&
    common < targetParts.length &&
    rootParts[common] === targetParts[common]
  ) {
    common++;
  }

  const ups = new Array<string>(rootParts.length - common).fill("..");
  const rest = targetParts.slice(common);
  const joined = [...ups, ...rest].join("/");
  return joined || ".";
}

function normalizePath(p: string): string {
  const slashed = p.replace(/\\/g, "/");
  if (slashed.length > 1 && !/^[A-Za-z]:\/$/.test(slashed)) {
    return slashed.replace(/\/+$/, "");
  }
  return slashed;
}

function extractDrivePrefix(p: string): string {
  const m = p.match(/^([A-Za-z]:)/);
  return m ? m[1].toUpperCase() : "";
}

/**
 * Return the parent directory of `filePath`, or `""` if it has no parent.
 */
export function getParentDir(filePath: string): string {
  const trimmed = filePath.replace(/[\\/]+$/, "");
  const idx = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  if (idx < 0) return "";
  if (idx === 0) return trimmed[0];
  return trimmed.slice(0, idx);
}

/**
 * Return the final path segment (file or folder name) of `filePath`.
 */
export function getBasename(filePath: string): string {
  const trimmed = filePath.replace(/[\\/]+$/, "");
  const idx = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  return idx >= 0 ? trimmed.slice(idx + 1) : trimmed;
}

/**
 * Remap `targetPath` when `oldPath` is moved or renamed to `newPath`.
 */
export function remapPathPrefix(
  targetPath: string,
  oldPath: string,
  newPath: string,
  isDir: boolean,
): string {
  if (targetPath === oldPath) return newPath;
  if (isDir) {
    if (targetPath.startsWith(`${oldPath}/`) || targetPath.startsWith(`${oldPath}\\`)) {
      return `${newPath}${targetPath.slice(oldPath.length)}`;
    }
  }
  return targetPath;
}
