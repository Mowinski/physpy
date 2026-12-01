export const WARNING_CELL_TITLE_MAX_CHARS = 40;

/**
 * Formats a warning location pill label using the cell's user-defined title
 * (truncated to `maxChars` with `...`) or falling back to `Cell <index>`.
 */
export function formatWarningLocationLabel(
  cellIndex: number,
  line: number,
  cellTitle?: string,
  maxChars = WARNING_CELL_TITLE_MAX_CHARS,
): { text: string; title: string } {
  const fullName = cellTitle?.trim() || `Cell ${cellIndex}`;
  const displayName =
    fullName.length > maxChars
      ? `${fullName.slice(0, maxChars).trimEnd()}...`
      : fullName;
  return {
    text: `${displayName}:${line}`,
    title: `Jump to ${fullName}, line ${line}`,
  };
}
