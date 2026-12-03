import * as backend from "../backend";
import { renderStdoutWithLatexHtml } from "../markdownLatex";
import type { CellState } from "../types";

export function tablesToTsv(tables: backend.TableOutput[]): string {
  return tables
    .map((t) => {
      const headers = t.columns.map((c) => (c.unit ? `${c.name} [${c.unit}]` : c.name));
      const lines = [headers.join("\t"), ...t.rows.map((r) => r.cells.join("\t"))];
      return lines.join("\n");
    })
    .join("\n\n");
}

export function parseStdoutPipeTables(stdout: string): backend.TableOutput[] {
  const lines = stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  if (lines.length < 3) return [];
  if (!lines.every((l) => l.startsWith("|") && l.endsWith("|"))) return [];

  const splitRow = (line: string) =>
    line
      .slice(1, -1)
      .split("|")
      .map((cell) => cell.trim());

  const headers = splitRow(lines[0]);
  const sep = splitRow(lines[1]);
  if (
    headers.length === 0 ||
    sep.length !== headers.length ||
    !sep.every((s) => /^:?-{2,}:?$/.test(s))
  ) {
    return [];
  }

  const dataRows = lines.slice(2).map(splitRow);
  if (dataRows.some((r) => r.length !== headers.length)) return [];

  const isNumericCol = headers.map((_, ci) =>
    dataRows.every((r) => r[ci] === "" || /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(r[ci])),
  );

  return [
    {
      index_name: "",
      columns: headers.map((name, ci) => ({
        name,
        unit: null,
        is_numeric: isNumericCol[ci],
      })),
      rows: dataRows.map((cells, ri) => ({
        index: String(ri),
        cells,
      })),
      total_rows: dataRows.length,
      truncated: false,
      raw_text: stdout,
    },
  ];
}

export function renderCellTables(container: HTMLDivElement, tables: backend.TableOutput[]): void {
  container.innerHTML = "";
  for (const tbl of tables) {
    const card = document.createElement("div");
    card.className = "cell-table-card";

    const scroll = document.createElement("div");
    scroll.className = "cell-table-scroll";

    const table = document.createElement("table");
    table.className = "csv-table cell-output-table";

    const thead = document.createElement("thead");
    const headTr = document.createElement("tr");

    const cornerTh = document.createElement("th");
    cornerTh.className = "csv-corner-th";
    cornerTh.textContent = tbl.index_name || "#";
    headTr.append(cornerTh);

    for (const col of tbl.columns) {
      const th = document.createElement("th");
      const inner = document.createElement("div");
      inner.className = "cell-table-th-inner";

      const nameSpan = document.createElement("span");
      nameSpan.className = "cell-table-th-name";
      nameSpan.textContent = col.name;
      inner.append(nameSpan);

      if (col.unit) {
        const unitSpan = document.createElement("span");
        unitSpan.className = "cell-table-unit";
        unitSpan.textContent = `[${col.unit}]`;
        inner.append(unitSpan);
      }

      th.append(inner);
      headTr.append(th);
    }
    thead.append(headTr);
    table.append(thead);

    const tbody = document.createElement("tbody");
    for (const row of tbl.rows) {
      const tr = document.createElement("tr");
      const idxTh = document.createElement("th");
      idxTh.className = "csv-row-th";
      idxTh.textContent = row.index;
      tr.append(idxTh);

      row.cells.forEach((val, ci) => {
        const td = document.createElement("td");
        td.className = tbl.columns[ci]?.is_numeric ? "cell-table-td num" : "cell-table-td";
        td.textContent = val;
        tr.append(td);
      });
      tbody.append(tr);
    }
    table.append(tbody);
    scroll.append(table);
    card.append(scroll);

    const footer = document.createElement("div");
    footer.className = "cell-table-footer";
    const rowWord = tbl.total_rows === 1 ? "row" : "rows";
    const colWord = tbl.columns.length === 1 ? "column" : "columns";
    footer.textContent = tbl.truncated
      ? `Showing first ${tbl.rows.length} of ${tbl.total_rows} ${rowWord} × ${tbl.columns.length} ${colWord}`
      : `${tbl.total_rows} ${rowWord} × ${tbl.columns.length} ${colWord}`;
    card.append(footer);

    container.append(card);
  }
}

export function setOutputPreContent(pre: HTMLPreElement, stdout: string, stderr: string): void {
  pre.innerHTML = "";
  const rawParts: string[] = [];
  if (stdout) {
    rawParts.push(stdout);
    if (stdout.includes("$")) {
      pre.innerHTML = renderStdoutWithLatexHtml(stdout);
    } else {
      pre.append(stdout);
    }
  }
  if (stderr) {
    rawParts.push(stderr);
    const err = document.createElement("span");
    err.className = "stderr";
    err.textContent = stderr;
    pre.append(err);
  }
  pre.dataset.rawOutput = rawParts.join(stdout && stderr && !stdout.endsWith("\n") ? "\n" : "");
}

export function applyCellOutputView(cell: CellState): void {
  const hasTables = cell.lastTables.length > 0;
  cell.tableModeGroup.hidden = !hasTables;
  cell.outputWrap.classList.toggle("has-table-toggle", hasTables);

  if (hasTables) {
    cell.btnTableView.classList.toggle("active", cell.tableViewMode === "table");
    cell.btnTextView.classList.toggle("active", cell.tableViewMode === "text");
    if (cell.tableViewMode === "table") {
      cell.tablesWrap.hidden = false;
      setOutputPreContent(cell.outputPre, cell.lastNonTableStdout, cell.lastStderr);
      cell.outputPre.hidden = !(cell.lastNonTableStdout || cell.lastStderr);
    } else {
      cell.tablesWrap.hidden = true;
      const fullText =
        cell.lastFullStdout || cell.lastTables.map((t) => t.raw_text).join("\n\n");
      setOutputPreContent(cell.outputPre, fullText, cell.lastStderr);
      cell.outputPre.hidden = !(fullText || cell.lastStderr);
    }
  } else {
    cell.tablesWrap.hidden = true;
    setOutputPreContent(cell.outputPre, cell.lastFullStdout, cell.lastStderr);
    cell.outputPre.hidden = !(cell.lastFullStdout || cell.lastStderr);
  }
}

