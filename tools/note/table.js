import { Facet, WidgetType, redo, undo } from "./codemirror.js";

const SAFE_URL = /^(https?:\/\/|mailto:)/i;

export const saveHandler = Facet.define();

export const INLINE_STYLES = {
  Emphasis: { tag: "em", className: "cm-md-em", marks: "EmphasisMark" },
  StrongEmphasis: { tag: "strong", className: "cm-md-strong", marks: "EmphasisMark" },
  Strikethrough: { tag: "del", className: "cm-md-strike", marks: "StrikethroughMark" },
  Highlight: { tag: "mark", className: "cm-md-highlight", marks: "HighlightMark" },
  InlineCode: { tag: "code", className: "cm-md-code", marks: "CodeMark" },
};

export function safeHref(url) {
  const href = url.replace(/^<|>$/g, "");
  if (SAFE_URL.test(href)) return href;
  if (/^www\./i.test(href)) return `https://${href}`;
  return null;
}

export function openLink(href) {
  window.open(href, "_blank", "noopener,noreferrer");
}

function renderInline(node, doc, parent) {
  let pos = node.from;
  const addText = (to) => {
    if (to > pos) parent.append(doc.sliceString(pos, to));
  };

  for (let child = node.firstChild; child; child = child.nextSibling) {
    addText(child.from);
    pos = child.to;
    const style = INLINE_STYLES[child.name];

    if (style) {
      const el = document.createElement(style.tag);
      el.className = style.className;
      renderInline(child, doc, el);
      parent.append(el);
    } else if (child.name === "Link" && child.getChild("URL")) {
      const [open, close] = child.getChildren("LinkMark");
      const url = child.getChild("URL");
      const href = safeHref(doc.sliceString(url.from, url.to));
      const link = document.createElement("span");
      link.className = "cm-md-link";
      if (href) link.dataset.href = href;
      link.textContent = doc.sliceString(open.to, close.from);
      parent.append(link);
    } else if (child.name === "Escape") {
      parent.append(doc.sliceString(child.from + 1, child.to));
    } else if (!child.name.endsWith("Mark")) {
      parent.append(doc.sliceString(child.from, child.to));
    }
  }
  addText(node.to);
}

function rowCells(row) {
  const cells = [];
  let pending = null;
  let first = true;
  for (let child = row.firstChild; child; child = child.nextSibling) {
    if (child.name === "TableDelimiter") {
      if (!first) cells.push(pending);
      pending = null;
    } else if (child.name === "TableCell") {
      pending = child;
    }
    first = false;
  }
  if (pending) cells.push(pending);
  return cells;
}

function alignment(delimiter) {
  if (delimiter.startsWith(":") && delimiter.endsWith(":")) return "center";
  return delimiter.endsWith(":") ? "right" : "left";
}

const unescapeCell = (text) => text.replace(/\\\|/g, "|");
const escapeCell = (text) => text.replace(/\s*\n\s*/g, " ").trim().replace(/\\?\|/g, "\\|");

function serialize(rows, delimiters) {
  const line = (cells) => `| ${cells.join(" | ")} |`;
  const [header, ...body] = rows;
  return [line(header), line(delimiters), ...body.map(line)].join("\n");
}

function select(range) {
  const selection = window.getSelection();
  selection.removeAllRanges();
  selection.addRange(range);
}

function caretTo(cell, edge = "end") {
  const range = document.createRange();
  range.selectNodeContents(cell);
  if (edge !== "all") range.collapse(edge === "start");
  select(range);
}

function caretToPoint(cell, x, y) {
  const position = document.caretPositionFromPoint?.(x, y);
  const range = position ? document.createRange() : document.caretRangeFromPoint?.(x, y);
  if (position) range.setStart(position.offsetNode, position.offset);
  if (!range || !cell.contains(range.startContainer)) {
    caretTo(cell);
    return;
  }
  range.collapse(true);
  select(range);
}

function caretAt(cell, edge) {
  const selection = window.getSelection();
  if (!selection.rangeCount || !selection.isCollapsed) return false;
  const range = selection.getRangeAt(0).cloneRange();
  if (edge === "start") range.setStart(cell, 0);
  else range.setEnd(cell, cell.childNodes.length);
  return range.toString() === "";
}

const isPreviewCell = (cell) => cell.classList.contains("cm-md-table-preview-cell");
const isPreviewRow = (row) => row.classList.contains("cm-md-table-preview-row");
const dataRowsOf = (table) => [...table.rows].filter((row) => !isPreviewRow(row));
const dataCellsOf = (row) => [...row.cells].filter((cell) => !isPreviewCell(cell));
const cellsOf = (wrapper) => dataRowsOf(wrapper.querySelector("table")).flatMap(dataCellsOf);
const cellAt = (wrapper, row, column) => dataCellsOf(dataRowsOf(wrapper.querySelector("table"))[row] || { cells: [] })[column];
const position = (cell) => {
  const rows = dataRowsOf(cell.closest("table"));
  const row = rows.indexOf(cell.parentElement);
  let column = 0;
  for (let c = cell.parentElement.cells[0]; c && c !== cell; c = c.nextElementSibling) {
    if (!isPreviewCell(c)) column++;
  }
  return { row, column };
};

function showCell(wrapper, cell) {
  const { row, column } = position(cell);
  const { node, text } = wrapper.cmTable.rows[row][column];
  if (cell === document.activeElement) {
    // Leave the cell being typed in alone, unless something else changed it (undo, menu).
    if (cell.textContent.trim() !== unescapeCell(text)) {
      cell.textContent = unescapeCell(text);
      caretTo(cell);
    }
    return;
  }
  cell.textContent = "";
  if (node) renderInline(node, wrapper.cmTable.doc, cell);
}

const PLAIN_TEXT_ONLY = (() => {
  const probe = document.createElement("div");
  try {
    probe.contentEditable = "plaintext-only";
    return probe.contentEditable === "plaintext-only";
  } catch {
    return false;
  }
})();

function createCell(tag) {
  const cell = document.createElement(tag);
  cell.contentEditable = PLAIN_TEXT_ONLY ? "plaintext-only" : "true";
  cell.spellcheck = true;
  return cell;
}

// Updates the existing DOM so the focused cell keeps its focus and caret.
function patch(wrapper) {
  wrapper.cmHidePreview?.();
  const { rows, delimiters } = wrapper.cmTable;
  const table = wrapper.querySelector("table");
  while (table.rows.length > rows.length) table.deleteRow(-1);

  rows.forEach((cells, rowIndex) => {
    const tr = table.rows[rowIndex] || table.insertRow();
    while (tr.cells.length > cells.length) tr.deleteCell(-1);
    cells.forEach((_, column) => {
      let cell = tr.cells[column];
      if (!cell) {
        cell = createCell(rowIndex ? "td" : "th");
        tr.append(cell);
      }
      cell.style.textAlign = alignment(delimiters[column]);
      showCell(wrapper, cell);
    });
  });
}

export function focusTableCell(view, from, row, column, selectAll = false) {
  const wrapper = [...view.contentDOM.querySelectorAll(".cm-md-table-wrap")].find(
    (el) => view.posAtDOM(el) === from
  );
  if (!wrapper) return false;
  wrapper.cmHidePreview?.();
  const last = dataRowsOf(wrapper.querySelector("table")).length - 1;
  const cell = cellAt(wrapper, row < 0 ? last : row, column);
  if (!cell) return false;
  cell.focus();
  caretTo(cell, selectAll ? "all" : "end");
  return true;
}

function editTable(view, wrapper, mutate) {
  wrapper.cmHidePreview?.();
  const { source, rows, delimiters } = wrapper.cmTable;
  const nextRows = rows.map((row) => row.map((cell) => cell.text));
  const nextDelimiters = [...delimiters];
  mutate(nextRows, nextDelimiters);
  const next = serialize(nextRows, nextDelimiters);

  if (source === next) return;

  // Replacing the whole table keeps consecutive keystrokes in one undo group.
  const from = view.posAtDOM(wrapper);
  view.dispatch({
    changes: { from, to: from + source.length, insert: next },
    userEvent: "input.type.table",
  });
}

// Moves the cursor to the line before or after the table, creating it if needed.
function leaveTable(view, wrapper, after) {
  wrapper.cmHidePreview?.();
  const from = view.posAtDOM(wrapper);
  const to = from + wrapper.cmTable.source.length;
  const needsLine = after ? to === view.state.doc.length : from === 0;
  view.focus();
  view.dispatch({
    changes: needsLine ? { from: after ? to : 0, insert: "\n" } : undefined,
    selection: { anchor: after ? to + 1 : Math.max(0, from - 1) },
    scrollIntoView: true,
  });
}

function deleteTable(view, wrapper) {
  wrapper.cmHidePreview?.();
  const from = view.posAtDOM(wrapper);
  const to = Math.min(view.state.doc.length, from + wrapper.cmTable.source.length + 1);
  view.focus();
  view.dispatch({ changes: { from, to }, selection: { anchor: from }, userEvent: "delete.table" });
}

export function runTableAction(view, cell, action) {
  const wrapper = cell.closest(".cm-md-table-wrap");
  if (!wrapper?.isConnected) return;
  wrapper.cmHidePreview?.();
  const from = view.posAtDOM(wrapper);
  let { row, column } = position(cell);
  const { length } = wrapper.cmTable.rows;
  const width = wrapper.cmTable.delimiters.length;

  if (action === "delete-table" || (action === "delete-row" && length === 1) || (action === "delete-column" && width === 1)) {
    deleteTable(view, wrapper);
    return;
  }

  editTable(view, wrapper, (rows, delimiters) => {
    if (action === "row-below") {
      rows.push(Array(width).fill(""));
      row = rows.length - 1;
    } else if (action === "column-right") {
      rows.forEach((cells) => cells.push(""));
      delimiters.push("---");
      column = delimiters.length - 1;
    } else if (action === "delete-row") {
      rows.splice(row, 1);
      row = Math.min(row, rows.length - 1);
    } else if (action === "delete-column") {
      rows.forEach((cells) => cells.splice(column, 1));
      delimiters.splice(column, 1);
      column = Math.min(column, delimiters.length - 1);
    }
  });
  focusTableCell(view, from, row, column);
}

function handleKey(view, wrapper, cell, e) {
  const { row, column } = position(cell);
  const cells = cellsOf(wrapper);
  const index = cells.indexOf(cell);
  const rowCount = wrapper.cmTable.rows.length;
  const mod = e.ctrlKey || e.metaKey;
  const key = e.key.toLowerCase();

  const go = (target, edge) => {
    target.focus();
    caretTo(target, edge);
  };
  const addRow = (targetColumn) => {
    const from = view.posAtDOM(wrapper);
    editTable(view, wrapper, (rows) => rows.push(Array(rows[0].length).fill("")));
    focusTableCell(view, from, rowCount, targetColumn);
  };

  if (e.isComposing) return;
  if (mod && (key === "z" || key === "y")) {
    (key === "y" || e.shiftKey ? redo : undo)(view);
    if (!wrapper.isConnected) view.focus();
  } else if (mod && key === "a") {
    caretTo(cell, "all");
  } else if (mod && key === "s") {
    view.state.facet(saveHandler).forEach((save) => save());
  } else if (mod && (key === "b" || key === "i" || key === "u")) {
    // Native rich-text shortcuts would not survive the round trip to Markdown.
  } else if (e.key === "Tab") {
    const next = cells[index + (e.shiftKey ? -1 : 1)];
    if (next) go(next);
    else if (e.shiftKey) leaveTable(view, wrapper, false);
    else addRow(0);
  } else if (e.key === "Enter") {
    if (row + 1 < rowCount) go(cellAt(wrapper, row + 1, column));
    else addRow(column);
  } else if (e.key === "Escape") {
    leaveTable(view, wrapper, true);
  } else if (e.key === "ArrowUp" && !e.shiftKey) {
    if (row > 0) go(cellAt(wrapper, row - 1, column));
    else leaveTable(view, wrapper, false);
  } else if (e.key === "ArrowDown" && !e.shiftKey) {
    if (row + 1 < rowCount) go(cellAt(wrapper, row + 1, column));
    else leaveTable(view, wrapper, true);
  } else if (e.key === "ArrowLeft" && !e.shiftKey && caretAt(cell, "start") && index > 0) {
    go(cells[index - 1]);
  } else if (e.key === "ArrowRight" && !e.shiftKey && caretAt(cell, "end") && cells[index + 1]) {
    go(cells[index + 1], "start");
  } else {
    return;
  }
  e.preventDefault();
}

export class TableWidget extends WidgetType {
  constructor(source, node, doc) {
    super();
    this.source = source;
    this.doc = doc;

    const delimiter = node.getChild("TableDelimiter");
    const delimiters = doc
      .sliceString(delimiter.from, delimiter.to)
      .replace(/^\s*\|/, "")
      .replace(/\|\s*$/, "")
      .split("|")
      .map((cell) => cell.trim());
    const rows = [node.getChild("TableHeader"), ...node.getChildren("TableRow")].filter(Boolean).map(rowCells);
    // Cells beyond the header are kept, so editing never drops them.
    const width = Math.max(delimiters.length, ...rows.map((row) => row.length));
    while (delimiters.length < width) delimiters.push("---");

    this.delimiters = delimiters;
    this.rows = rows.map((row) =>
      Array.from({ length: width }, (_, i) => ({
        node: row[i] || null,
        text: row[i] ? doc.sliceString(row[i].from, row[i].to) : "",
      }))
    );
  }

  eq(other) {
    return other.source === this.source;
  }

  updateDOM(wrapper) {
    wrapper.cmTable = this;
    patch(wrapper);
    return true;
  }

  toDOM(view) {
    const wrapper = document.createElement("div");
    wrapper.className = "cm-md-table-wrap";
    const table = document.createElement("table");
    table.className = "cm-md-table";
    wrapper.append(table);
    wrapper.cmTable = this;
    patch(wrapper);

    const cellFrom = (e) => {
      const cell = e.target.closest?.("th, td");
      return cell && !isPreviewCell(cell) ? cell : null;
    };

    let preview = null;
    const hidePreview = () => {
      if (!preview) return;
      preview.el.remove();
      preview = null;
    };
    wrapper.cmHidePreview = hidePreview;

    const previewButton = (label, kind) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "cm-md-table-add";
      button.tabIndex = -1;
      button.textContent = "+";
      button.title = label;
      button.setAttribute("aria-label", label);
      button.addEventListener("mousedown", (e) => e.preventDefault());
      return button;
    };
    const setupPreviewCell = (cell, label, kind) => {
      cell.className = "cm-md-table-preview-cell";
      cell.append(previewButton(label, kind));
      cell.addEventListener("mousedown", (e) => {
        e.preventDefault();
        e.stopPropagation();
      });
      cell.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        e.stopPropagation();
      });
      cell.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        const target = preview?.cell;
        if (!target) return;
        hidePreview();
        runTableAction(view, target, kind === "row" ? "row-below" : "column-right");
      });
    };

    const showRowPreview = (cell) => {
      const row = cell.parentElement;
      const tr = document.createElement("tr");
      tr.className = "cm-md-table-preview-row";
      tr.style.height = `${row.getBoundingClientRect().height}px`;
      const td = document.createElement("td");
      td.colSpan = wrapper.cmTable.delimiters.length;
      setupPreviewCell(td, "Insert row at end", "row");
      tr.append(td);
      row.after(tr);
      preview = { kind: "row", cell, el: tr };
    };

    const showColPreview = (cell) => {
      const rows = dataRowsOf(table);
      const header = rows[0];
      const column = position(cell).column;
      const anchor = dataCellsOf(header)[column] || header.lastElementChild;
      const td = document.createElement("td");
      td.rowSpan = Math.max(1, rows.length);
      td.style.width = `${cell.getBoundingClientRect().width}px`;
      setupPreviewCell(td, "Insert column at end", "column");
      anchor.after(td);
      preview = { kind: "col", cell, el: td, column };
    };

    const EDGE = 14;
    wrapper.addEventListener("pointermove", (e) => {
      if (e.pointerType === "touch") return;
      if (e.target.closest?.(".cm-md-table-preview-cell")) return;
      const rows = dataRowsOf(table);
      const lastRow = rows[rows.length - 1];
      const lastColumn = wrapper.cmTable.delimiters.length - 1;
      const tableRect = table.getBoundingClientRect();
      const cell = cellFrom(e);

      let showRow = false;
      let showCol = false;
      let anchor = cell;
      if (cell) {
        const { row, column } = position(cell);
        const rect = cell.getBoundingClientRect();
        const toRight = rect.right - e.clientX;
        const toBottom = rect.bottom - e.clientY;
        const nearRight = column === lastColumn && toRight >= 0 && toRight <= EDGE;
        const nearBottom = row === rows.length - 1 && toBottom >= 0 && toBottom <= EDGE;
        if (!nearRight && !nearBottom) {
          hidePreview();
          return;
        }
        const isRow = nearBottom && (!nearRight || toBottom <= toRight);
        showRow = isRow;
        showCol = !isRow;
      } else if (e.target === wrapper) {
        const nearRight =
          e.clientY >= tableRect.top && e.clientY <= tableRect.bottom &&
          e.clientX >= tableRect.right && e.clientX <= tableRect.right + EDGE;
        const nearBottom =
          e.clientX >= tableRect.left && e.clientX <= tableRect.right &&
          e.clientY >= tableRect.bottom && e.clientY <= tableRect.bottom + EDGE;
        if (!nearRight && !nearBottom) {
          hidePreview();
          return;
        }
        const isRow = nearBottom && (!nearRight || e.clientY - tableRect.bottom <= e.clientX - tableRect.right);
        showRow = isRow;
        showCol = !isRow;
        anchor = isRow ? dataCellsOf(lastRow).at(-1) : dataCellsOf(rows[0]).at(-1);
      } else {
        hidePreview();
        return;
      }

      if (showRow) {
        if (preview?.kind === "row" && preview.cell.parentElement === lastRow) {
          preview.cell = anchor;
          return;
        }
        hidePreview();
        showRowPreview(anchor);
      } else if (showCol) {
        if (preview?.kind === "col" && preview.column === lastColumn) {
          preview.cell = anchor;
          return;
        }
        hidePreview();
        showColPreview(anchor);
      }
    });
    wrapper.addEventListener("pointerleave", hidePreview);
    wrapper.addEventListener("scroll", hidePreview, { passive: true });

    wrapper.addEventListener("mousedown", (e) => {
      if (e.target.closest?.(".cm-md-table-preview-cell")) return;
      hidePreview();
      const cell = cellFrom(e);
      if (!cell) {
        const rect = table.getBoundingClientRect();
        if (e.button === 0 && e.clientY > rect.bottom) {
          e.preventDefault();
          leaveTable(view, wrapper, true);
        }
        return;
      }
      if (e.button === 1) return;
      const link = e.button === 0 && cell !== document.activeElement && e.target.closest("[data-href]");
      if (link) {
        e.preventDefault();
        openLink(link.dataset.href);
        return;
      }
      const { row, column } = position(cell);
      // Formatted cells switch to their source on focus, so the caret is placed afterwards.
      if (cell !== document.activeElement && cell.textContent !== unescapeCell(wrapper.cmTable.rows[row][column].text)) {
        e.preventDefault();
        cell.focus();
        caretToPoint(cell, e.clientX, e.clientY);
      }
    });
    wrapper.addEventListener("focusin", (e) => {
      hidePreview();
      const cell = cellFrom(e);
      if (!cell) return;
      const { row, column } = position(cell);
      const source = unescapeCell(wrapper.cmTable.rows[row][column].text);
      if (cell.textContent !== source) cell.textContent = source;
    });
    wrapper.addEventListener("focusout", (e) => {
      const cell = cellFrom(e);
      if (!cell) return;
      // Deferred: the cell is still the active element while it loses focus.
      queueMicrotask(() => {
        if (cell.isConnected && cell !== document.activeElement) showCell(wrapper, cell);
      });
    });
    wrapper.addEventListener("input", (e) => {
      hidePreview();
      const cell = cellFrom(e);
      if (!cell) return;
      const { row, column } = position(cell);
      editTable(view, wrapper, (rows) => {
        rows[row][column] = escapeCell(cell.textContent);
      });
    });
    wrapper.addEventListener("keydown", (e) => {
      hidePreview();
      const cell = cellFrom(e);
      if (!cell) return;
      // The cell owns its keyboard handling; CodeMirror must not see these keys.
      e.stopPropagation();
      handleKey(view, wrapper, cell, e);
    });
    wrapper.addEventListener("paste", (e) => {
      e.preventDefault();
      hidePreview();
      const text = e.clipboardData.getData("text/plain").replace(/\s*\n\s*/g, " ");
      document.execCommand("insertText", false, text);
    });
    wrapper.addEventListener("drop", (e) => e.preventDefault());
    return wrapper;
  }

  ignoreEvent() {
    return true;
  }
}
