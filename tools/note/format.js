import { EditorSelection, syntaxTree } from "./codemirror.js";

const INLINE = {
  bold: { node: "StrongEmphasis", mark: "EmphasisMark", token: "**" },
  italic: { node: "Emphasis", mark: "EmphasisMark", token: "*" },
};

const LINE_PREFIX = {
  h1: "# ",
  bullet: "- ",
  task: "- [ ] ",
};

// Quote markers, indentation, then the block marker (heading, task, bullet or number).
const BLOCK_PREFIX = /^((?:[ \t]*>[ \t]?)*)([ \t]*)((?:#{1,6}|[-*+][ \t]+\[[ xX]\]|[-*+]|\d+[.)])(?:[ \t]+|$))?/;
const URL_ONLY = /^https?:\/\/\S+$/;

function markerKind(marker = "") {
  if (!marker) return "";
  if (marker.startsWith("#")) return `h${marker.trim().length}`;
  if (marker.includes("[")) return "task";
  return /^\d/.test(marker) ? "number" : "bullet";
}

function selectedLines(state) {
  const { from, to } = state.selection.main;
  const first = state.doc.lineAt(from).number;
  let last = state.doc.lineAt(to).number;
  if (last > first && to === state.doc.line(last).from) last--;

  const lines = [];
  for (let n = first; n <= last; n++) {
    const line = state.doc.line(n);
    // Markers added around a table row would break the table.
    if (!findEnclosing(state, "Table", line.from, line.to)) lines.push(line);
  }
  return lines;
}

function targetLines(state) {
  const lines = selectedLines(state);
  const filled = lines.filter((line) => line.text.trim());
  return lines.length > 1 && filled.length ? filled : lines;
}

function findEnclosing(state, name, from, to) {
  const tree = syntaxTree(state);
  for (const [pos, side] of [[from, 1], [to, -1]]) {
    for (let node = tree.resolveInner(pos, side); node; node = node.parent) {
      if (node.name === name && node.from <= from && node.to >= to) return node;
    }
  }
  return null;
}

function overlappingNodes(state, name, from, to) {
  const nodes = [];
  syntaxTree(state).iterate({
    from,
    to,
    enter: (ref) => {
      if (ref.name === name && ref.from < to && ref.to > from) nodes.push(ref.node);
    },
  });
  return nodes;
}

// Inline markers can't cross lines, so a selection is formatted one line at a time.
function inlineSegments(state) {
  const { from, to } = state.selection.main;
  const segments = [];
  for (const line of selectedLines(state)) {
    let start = Math.max(from, line.from);
    let end = Math.min(to, line.to);
    start = Math.max(start, line.from + BLOCK_PREFIX.exec(line.text)[0].length);
    while (start < end && /\s/.test(state.sliceDoc(start, start + 1))) start++;
    while (end > start && /\s/.test(state.sliceDoc(end - 1, end))) end--;
    if (end > start) segments.push({ from: start, to: end });
  }
  return segments;
}

function dispatch(view, changes, selection) {
  const changeSet = view.state.changes(changes);
  view.dispatch({
    changes: changeSet,
    selection: selection ? selection(changeSet) : view.state.selection.map(changeSet, 1),
    scrollIntoView: true,
    userEvent: "input.format",
  });
}

function removeMarks(node, markName) {
  return node.getChildren(markName).map((mark) => ({ from: mark.from, to: mark.to }));
}

function toggleInline(view, { node: name, mark, token }) {
  const { state } = view;
  const segments = inlineSegments(state);
  if (!segments.length) return;

  const enclosing = segments.map((s) => findEnclosing(state, name, s.from, s.to));
  if (enclosing.every(Boolean)) {
    dispatch(view, enclosing.flatMap((node) => removeMarks(node, mark)));
    return;
  }

  const changes = [];
  const wrapped = [];
  segments.forEach((segment, i) => {
    if (enclosing[i]) return;
    let start = segment.from;
    let end = segment.to;
    for (const node of overlappingNodes(state, name, start, end)) {
      start = Math.min(start, node.from);
      end = Math.max(end, node.to);
      changes.push(...removeMarks(node, mark));
    }
    changes.push({ from: start, insert: token }, { from: end, insert: token });
    wrapped.push({ from: start, to: end });
  });

  dispatch(view, changes, (changeSet) => {
    const start = wrapped[0].from;
    const end = wrapped[wrapped.length - 1].to;
    return EditorSelection.range(changeSet.mapPos(start, 1), changeSet.mapPos(end, -1));
  });
}

function toggleLink(view) {
  const { state } = view;
  const main = state.selection.main;

  const link = findEnclosing(state, "Link", main.from, main.to);
  if (link && link.getChild("URL")) {
    const [open, close] = link.getChildren("LinkMark");
    dispatch(view, [
      { from: link.from, to: open.to },
      { from: close.from, to: link.to },
    ]);
    return;
  }

  const segment = inlineSegments(state)[0];
  if (!segment) return;

  const { from, to } = segment;
  const text = state.sliceDoc(from, to);
  const isUrl = URL_ONLY.test(text);
  const insert = isUrl ? `[](${text})` : `[${text}](url)`;
  let selection = { anchor: from + 1 };
  if (!isUrl) selection = { anchor: from + text.length + 3, head: from + text.length + 6 };

  view.dispatch({ changes: { from, to, insert }, selection, userEvent: "input.format" });
}

function hasLineFormat(state, kind) {
  const lines = targetLines(state);
  return lines.length > 0 && lines.every((line) => markerKind(BLOCK_PREFIX.exec(line.text)[3]) === kind);
}

function toggleLineFormat(view, kind) {
  const active = hasLineFormat(view.state, kind);
  const changes = targetLines(view.state).map((line) => {
    const [, quote, indent, marker = ""] = BLOCK_PREFIX.exec(line.text);
    const from = line.from + quote.length;
    // An indented heading would turn into a code block.
    const keptIndent = !active && kind.startsWith("h") ? "" : indent;
    const insert = keptIndent + (active ? "" : LINE_PREFIX[kind]);
    return { from, to: from + indent.length + marker.length, insert };
  });
  dispatch(view, changes);
}

// A table needs blank lines around it to stay a block of its own.
function insertTable(view) {
  const { doc } = view.state;
  const line = doc.lineAt(view.state.selection.main.to);
  const blank = !line.text.trim();
  const filled = (n) => n >= 1 && n <= doc.lines && doc.line(n).text.trim() !== "";

  const prefix = !blank ? "\n\n" : filled(line.number - 1) ? "\n" : "";
  const suffix = filled(line.number + 1) ? "\n" : "";
  const from = blank ? line.from : line.to;
  const table = "| Column 1 | Column 2 |\n| --- | --- |\n|  |  |";
  view.dispatch({
    changes: { from, to: line.to, insert: prefix + table + suffix },
    selection: { anchor: from + prefix.length },
    scrollIntoView: true,
    userEvent: "input.format",
  });
}

export function applyFormat(view, action) {
  if (INLINE[action]) toggleInline(view, INLINE[action]);
  else if (LINE_PREFIX[action]) toggleLineFormat(view, action);
  else if (action === "link") toggleLink(view);
  else if (action === "table") insertTable(view);
}

export function isFormatActive(view, action) {
  const { state } = view;
  const { from, to } = state.selection.main;

  if (INLINE[action]) return !!findEnclosing(state, INLINE[action].node, from, to);
  if (LINE_PREFIX[action]) return hasLineFormat(state, action);
  if (action === "link") return !!findEnclosing(state, "Link", from, to);
  return false;
}
