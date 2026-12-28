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

function renderInline(node, doc, parent, from = node.from, to = node.to) {
  let pos = from;
  const addText = (end) => {
    if (end > pos) parent.append(doc.sliceString(pos, end));
  };

  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.to <= from || child.from >= to) continue;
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
      if (!open || !close || close.from <= open.to) {
        parent.append(doc.sliceString(child.from, child.to));
        continue;
      }
      const href = safeHref(doc.sliceString(url.from, url.to));
      const link = document.createElement("span");
      link.className = "cm-md-link";
      if (href) link.dataset.href = href;
      renderInline(child, doc, link, open.to, close.from);
      parent.append(link);
    } else if (child.name === "Escape") {
      parent.append(doc.sliceString(child.from + 1, child.to));
    } else if (!child.name.endsWith("Mark")) {
      parent.append(doc.sliceString(child.from, child.to));
    }
  }
  addText(to);
}

const HIDDEN_MARK = "cm-md-cell-mark-hidden";

function makeConstruct(meta, from, to) {
  const base = meta.base || 0;
  const construct = { from: from - base, to: to - base, marks: [], links: [] };
  meta.constructs.push(construct);
  return construct;
}

function addMark(doc, parent, from, to, construct) {
  if (to <= from) return;
  const mark = document.createElement("span");
  mark.className = `cm-md-mark ${HIDDEN_MARK}`;
  mark.textContent = doc.sliceString(from, to);
  construct.marks.push(mark);
  parent.append(mark);
}

// Renders a node range with every source character in the DOM, so the cell's
// textContent stays the exact Markdown source while delimiter spans can be hidden.
function renderFocusedRange(node, doc, from, to, parent, meta) {
  let pos = from;
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.to <= from || child.from >= to) continue;
    const start = Math.max(child.from, from);
    const end = Math.min(child.to, to);
    if (start > pos) parent.append(doc.sliceString(pos, start));
    if (child.from < from || child.to > to) parent.append(doc.sliceString(start, end));
    else renderFocusedChild(child, doc, parent, meta);
    pos = end;
  }
  if (to > pos) parent.append(doc.sliceString(pos, to));
}

function renderFocusedLink(node, doc, parent, meta) {
  const url = node.getChild("URL");
  const [open, close] = node.getChildren("LinkMark");
  if (!url || !open || !close || close.from <= open.to) {
    parent.append(doc.sliceString(node.from, node.to));
    return;
  }
  const construct = makeConstruct(meta, node.from, node.to);
  if (open.from > node.from) parent.append(doc.sliceString(node.from, open.from));
  addMark(doc, parent, open.from, open.to, construct);

  const href = safeHref(doc.sliceString(url.from, url.to));
  const link = document.createElement("span");
  link.className = "cm-md-link";
  if (href) {
    link.dataset.href = href;
    construct.links.push({ el: link, href });
  }
  renderFocusedRange(node, doc, open.to, close.from, link, meta);
  parent.append(link);

  addMark(doc, parent, close.from, node.to, construct);
}

function renderFocusedAutolink(node, doc, parent, meta) {
  const url = node.getChild("URL");
  if (!url) {
    parent.append(doc.sliceString(node.from, node.to));
    return;
  }
  const construct = makeConstruct(meta, node.from, node.to);
  const href = safeHref(doc.sliceString(url.from, url.to));
  let pos = node.from;
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.from > pos) parent.append(doc.sliceString(pos, child.from));
    if (child.name === "LinkMark") {
      addMark(doc, parent, child.from, child.to, construct);
    } else if (child.name === "URL") {
      const link = document.createElement("span");
      link.className = "cm-md-link";
      link.textContent = doc.sliceString(child.from, child.to);
      if (href) {
        link.dataset.href = href;
        construct.links.push({ el: link, href });
      }
      parent.append(link);
    } else {
      parent.append(doc.sliceString(child.from, child.to));
    }
    pos = child.to;
  }
  if (node.to > pos) parent.append(doc.sliceString(pos, node.to));
}

function renderFocusedChild(node, doc, parent, meta) {
  const style = INLINE_STYLES[node.name];
  if (style) {
    const el = document.createElement(style.tag);
    el.className = style.className;
    const construct = makeConstruct(meta, node.from, node.to);
    const marks = Array.isArray(style.marks) ? style.marks : [style.marks];
    let pos = node.from;
    for (let child = node.firstChild; child; child = child.nextSibling) {
      if (child.from > pos) el.append(doc.sliceString(pos, child.from));
      if (marks.includes(child.name)) addMark(doc, el, child.from, child.to, construct);
      else renderFocusedChild(child, doc, el, meta);
      pos = child.to;
    }
    if (node.to > pos) el.append(doc.sliceString(pos, node.to));
    parent.append(el);
    return;
  }

  if (node.name === "Link") {
    renderFocusedLink(node, doc, parent, meta);
    return;
  }

  if (node.name === "Autolink") {
    renderFocusedAutolink(node, doc, parent, meta);
    return;
  }

  if (node.name === "URL") {
    const href = safeHref(doc.sliceString(node.from, node.to));
    if (href) {
      const construct = makeConstruct(meta, node.from, node.to);
      const link = document.createElement("span");
      link.className = "cm-md-link";
      link.textContent = doc.sliceString(node.from, node.to);
      link.dataset.href = href;
      construct.links.push({ el: link, href });
      parent.append(link);
      return;
    }
  }

  if (node.name === "Escape") {
    const construct = makeConstruct(meta, node.from, node.to);
    addMark(doc, parent, node.from, Math.min(node.to, node.from + 1), construct);
    if (node.to > node.from + 1) parent.append(doc.sliceString(node.from + 1, node.to));
    return;
  }

  parent.append(doc.sliceString(node.from, node.to));
}

function renderFocusedCell(wrapper, cell, node) {
  cell.textContent = "";
  const meta = { base: node ? node.from : 0, constructs: [] };
  if (node) renderFocusedRange(node, wrapper.cmTable.doc, node.from, node.to, cell, meta);
  cell.cmCellMeta = meta;
}

function revealFocusedCell(cell, start, end) {
  const meta = cell.cmCellMeta;
  if (!meta) return;
  for (const construct of meta.constructs) {
    const revealed = start !== null && start <= construct.to && end >= construct.from;
    construct.marks.forEach((mark) => mark.classList.toggle(HIDDEN_MARK, !revealed));
    construct.links.forEach(({ el, href }) => {
      if (revealed) delete el.dataset.href;
      else el.dataset.href = href;
    });
  }
}

function pointOffset(cell, node, offset) {
  const range = document.createRange();
  range.selectNodeContents(cell);
  try {
    range.setEnd(node, offset);
  } catch {
    return null;
  }
  return range.toString().length;
}

function cellSelectionOffsets(cell) {
  const selection = window.getSelection();
  if (!selection?.rangeCount) return null;
  const range = selection.getRangeAt(0);
  if (!range.intersectsNode(cell)) return null;
  const length = cell.textContent.length;
  const bounds = document.createRange();
  bounds.selectNodeContents(cell);

  const startSide = bounds.comparePoint(range.startContainer, range.startOffset);
  const endSide = bounds.comparePoint(range.endContainer, range.endOffset);
  let start = startSide < 0 ? 0 : startSide > 0 ? length : pointOffset(cell, range.startContainer, range.startOffset);
  let end = endSide < 0 ? 0 : endSide > 0 ? length : pointOffset(cell, range.endContainer, range.endOffset);
  if (start === null) start = 0;
  if (end === null) end = length;
  if (start > end) [start, end] = [end, start];
  return { start, end };
}

function collectTextPoints(node, base, depth, hidden, points) {
  let pos = base;
  for (let i = 0; i < node.childNodes.length; i++) {
    const child = node.childNodes[i];
    if (child.nodeType === Node.TEXT_NODE) {
      const length = child.data.length;
      for (let j = 0; j <= length; j++) {
        points.push({ offset: pos + j, node: child, at: j, depth: depth + 1, hidden });
      }
      pos += length;
    } else if (child.nodeType === Node.ELEMENT_NODE) {
      points.push({ offset: pos, node, at: i, depth, hidden });
      const childHidden = hidden || child.classList.contains(HIDDEN_MARK);
      pos = collectTextPoints(child, pos, depth + 1, childHidden, points);
      points.push({ offset: pos, node, at: i + 1, depth, hidden });
    }
  }
  return pos;
}

// Finds a DOM point for a source offset, preferring outer element boundaries
// over points inside delimiter spans so typing does not land in hidden text.
function locateOffset(cell, offset) {
  const points = [];
  collectTextPoints(cell, 0, 0, false, points);
  const matches = points.filter((point) => point.offset === offset);
  if (!matches.length) return { node: cell, offset: cell.childNodes.length };
  const visible = matches.filter((point) => !point.hidden);
  const candidates = visible.length ? visible : matches;
  candidates.sort((a, b) => a.depth - b.depth);
  const point = candidates[0];
  return { node: point.node, offset: point.at };
}

function restoreCellSelection(cell, start, end) {
  const length = cell.textContent.length;
  const from = Math.max(0, Math.min(length, start));
  const to = Math.max(from, Math.min(length, end));
  const startPoint = locateOffset(cell, from);
  const endPoint = locateOffset(cell, to);
  const range = document.createRange();
  range.setStart(startPoint.node, startPoint.offset);
  range.setEnd(endPoint.node, endPoint.offset);
  select(range);
}

function updateCellSelection(cell) {
  if (!cell?.cmCellMeta) return;
  const offsets = cellSelectionOffsets(cell);
  if (offsets) revealFocusedCell(cell, offsets.start, offsets.end);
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

// Escapes table cell input and keeps a boundary map for caret restoration.
function escapeCellMapped(text) {
  let out = "";
  const newlineMap = new Array(text.length + 1);
  newlineMap[0] = 0;
  let last = 0;
  const newlines = /\s*\n\s*/g;
  let match;
  while ((match = newlines.exec(text))) {
    for (let i = last; i < match.index; i++) {
      out += text[i];
      newlineMap[i + 1] = out.length;
    }
    const outStart = out.length;
    out += " ";
    const end = match.index + match[0].length;
    for (let i = match.index + 1; i <= end; i++) newlineMap[i] = i === end ? out.length : outStart;
    last = end;
  }
  for (let i = last; i < text.length; i++) {
    out += text[i];
    newlineMap[i + 1] = out.length;
  }

  const lead = out.length - out.trimStart().length;
  const trimmedEnd = out.trimEnd().length;
  const trimmed = out.slice(lead, trimmedEnd);
  const trimMap = new Array(out.length + 1);
  for (let i = 0; i <= out.length; i++) {
    if (i <= lead) trimMap[i] = 0;
    else if (i >= trimmedEnd) trimMap[i] = trimmed.length;
    else trimMap[i] = i - lead;
  }

  let escaped = "";
  const pipeMap = new Array(trimmed.length + 1);
  pipeMap[0] = 0;
  last = 0;
  const pipes = /\\?\|/g;
  while ((match = pipes.exec(trimmed))) {
    for (let i = last; i < match.index; i++) {
      escaped += trimmed[i];
      pipeMap[i + 1] = escaped.length;
    }
    if (match[0].length === 1) {
      escaped += "\\|";
      pipeMap[match.index + 1] = escaped.length;
    } else {
      escaped += "\\|";
      pipeMap[match.index + 1] = escaped.length - 1;
      pipeMap[match.index + 2] = escaped.length;
    }
    last = match.index + match[0].length;
  }
  for (let i = last; i < trimmed.length; i++) {
    escaped += trimmed[i];
    pipeMap[i + 1] = escaped.length;
  }

  const map = newlineMap.map((i) => pipeMap[trimMap[i]]);
  return { text: escaped, map };
}

function serialize(rows, delimiters) {
  const line = (cells) => `| ${cells.join(" | ")} |`;
  const [header, ...body] = rows;
  return [line(header), line(delimiters), ...body.map(line)].join("\n");
}

function select(range) {
  const selection = window.getSelection();
  selection.removeAllRanges();
  selection.addRange(range);
  const node = range.startContainer;
  const element = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
  const cell = element?.closest?.("th, td");
  if (cell?.cmCellMeta) updateCellSelection(cell);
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

function showCell(wrapper, cell, pending = null) {
  const { row, column } = position(cell);
  const { node, text } = wrapper.cmTable.rows[row][column];
  if (cell === document.activeElement) {
    if (pending) {
      const start = Math.max(0, Math.min(text.length, pending.start));
      const end = Math.max(start, Math.min(text.length, pending.end));
      renderFocusedCell(wrapper, cell, node);
      revealFocusedCell(cell, start, end);
      restoreCellSelection(cell, start, end);
      return;
    }
    if (cell.cmCellMeta && cell.textContent === text) return;
    const offsets = cellSelectionOffsets(cell);
    const start = offsets ? Math.max(0, Math.min(text.length, offsets.start)) : text.length;
    const end = offsets ? Math.max(start, Math.min(text.length, offsets.end)) : text.length;
    renderFocusedCell(wrapper, cell, node);
    revealFocusedCell(cell, start, end);
    restoreCellSelection(cell, start, end);
    return;
  }
  cell.cmCellMeta = null;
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
  const pending = wrapper.cmPendingSelection;
  wrapper.cmPendingSelection = null;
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
      const selection = pending && pending.row === rowIndex && pending.column === column ? pending : null;
      showCell(wrapper, cell, selection);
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

function editTable(view, wrapper, mutate, selection = null) {
  wrapper.cmHidePreview?.();
  const { source, rows, delimiters } = wrapper.cmTable;
  const nextRows = rows.map((row) => row.map((cell) => cell.text));
  const nextDelimiters = [...delimiters];
  mutate(nextRows, nextDelimiters);
  const next = serialize(nextRows, nextDelimiters);

  if (source === next) return false;

  if (selection) wrapper.cmPendingSelection = selection;
  // Replacing the whole table keeps consecutive keystrokes in one undo group.
  const from = view.posAtDOM(wrapper);
  view.dispatch({
    changes: { from, to: from + source.length, insert: next },
    userEvent: "input.type.table",
  });
  return true;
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
  } else if ((e.key === "Home" || e.key === "End") && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey) {
    // Hidden delimiters would otherwise make native Home/End stop inside the first or last span.
    caretTo(cell, e.key === "Home" ? "start" : "end");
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
      // Formatted cells switch to their editable source DOM on focus, so the caret is placed afterwards.
      if (cell !== document.activeElement && cell.textContent !== wrapper.cmTable.rows[row][column].text) {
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
      const { node, text } = wrapper.cmTable.rows[row][column];
      if (cell.textContent !== text) renderFocusedCell(wrapper, cell, node);
      else if (!cell.cmCellMeta) cell.cmCellMeta = { constructs: [] };
    });
    wrapper.addEventListener("focusout", (e) => {
      const cell = cellFrom(e);
      if (!cell) return;
      // Deferred: the cell is still the active element while it loses focus.
      queueMicrotask(() => {
        if (cell.isConnected && cell !== document.activeElement) showCell(wrapper, cell);
      });
    });
    const commitCellInput = (cell) => {
      const { row, column } = position(cell);
      const domText = cell.textContent;
      const offsets = cellSelectionOffsets(cell) || { start: domText.length, end: domText.length };
      const { text, map } = escapeCellMapped(domText);
      const mapOffset = (offset) => map[Math.max(0, Math.min(map.length - 1, offset))];
      const selection = {
        row,
        column,
        start: mapOffset(offsets.start),
        end: mapOffset(offsets.end),
      };
      const changed = editTable(
        view,
        wrapper,
        (rows) => {
          rows[row][column] = text;
        },
        selection
      );
      if (changed || !cell.isConnected) return;
      const current = wrapper.cmTable.rows[row]?.[column];
      if (!current) return;
      // Typing trailing spaces is trimmed in the table source; keep them in the
      // DOM after the formatted content so the next character still separates words.
      let trailing = "";
      if (text === current.text && domText.startsWith(text)) {
        const extra = domText.slice(text.length);
        if (/^[ \t]+$/.test(extra)) trailing = extra;
      }
      renderFocusedCell(wrapper, cell, current.node);
      if (trailing) {
        cell.append(document.createTextNode(trailing));
        const start = Math.max(0, Math.min(domText.length, offsets.start));
        const end = Math.max(start, Math.min(domText.length, offsets.end));
        revealFocusedCell(cell, start, end);
        restoreCellSelection(cell, start, end);
      } else {
        const start = Math.max(0, Math.min(text.length, selection.start));
        const end = Math.max(start, Math.min(text.length, selection.end));
        revealFocusedCell(cell, start, end);
        restoreCellSelection(cell, start, end);
      }
    };
    wrapper.addEventListener("input", (e) => {
      hidePreview();
      const cell = cellFrom(e);
      if (!cell || e.isComposing) return;
      commitCellInput(cell);
    });
    wrapper.addEventListener("compositionend", (e) => {
      const cell = cellFrom(e);
      if (cell) commitCellInput(cell);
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

    const onSelectionChange = () => {
      if (!wrapper.isConnected) return;
      const active = document.activeElement;
      if (active && wrapper.contains(active) && active.matches?.("th, td") && !isPreviewCell(active)) {
        updateCellSelection(active);
      }
    };
    document.addEventListener("selectionchange", onSelectionChange);
    wrapper.cmCleanup = () => document.removeEventListener("selectionchange", onSelectionChange);
    return wrapper;
  }

  destroy(wrapper) {
    wrapper.cmHidePreview?.();
    wrapper.cmCleanup?.();
  }

  ignoreEvent() {
    return true;
  }
}
