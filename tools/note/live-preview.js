import {
  Annotation,
  Decoration,
  EditorSelection,
  EditorState,
  EditorView,
  Language,
  StateEffect,
  StateField,
  Strikethrough,
  Table,
  TaskList,
  Autolink,
  WidgetType,
  commonmarkLanguage,
  defaultKeymap,
  ensureSyntaxTree,
  history,
  historyKeymap,
  indentLess,
  indentMore,
  indentUnit,
  keymap,
  markdownKeymap,
  placeholder,
  syntaxTree,
} from "./codemirror.js";
import { applyFormat, isFormatActive } from "./format.js";

const SPACE_OR_EDGE = /^$|\s/;
const PUNCTUATION = /[\p{P}\p{S}]/u;
const LIST_LINE = /^[\s>]*([-*+]|\d+[.)])(\s|$)/;
const SAFE_URL = /^(https?:\/\/|mailto:)/i;

const HighlightDelimiter = { resolve: "Highlight", mark: "HighlightMark" };

const Highlight = {
  defineNodes: ["Highlight", "HighlightMark"],
  parseInline: [
    {
      name: "Highlight",
      parse(cx, next, pos) {
        if (next !== 61 || cx.char(pos + 1) !== 61 || cx.char(pos + 2) === 61) return -1;
        const before = cx.slice(pos - 1, pos);
        const after = cx.slice(pos + 2, pos + 3);
        const spaceBefore = SPACE_OR_EDGE.test(before);
        const spaceAfter = SPACE_OR_EDGE.test(after);
        const punctBefore = PUNCTUATION.test(before);
        const punctAfter = PUNCTUATION.test(after);
        return cx.addDelimiter(
          HighlightDelimiter,
          pos,
          pos + 2,
          !spaceAfter && (!punctAfter || spaceBefore || punctBefore),
          !spaceBefore && (!punctBefore || spaceAfter || punctAfter)
        );
      },
      after: "Emphasis",
    },
  ],
};

const markdownSupport = new Language(
  commonmarkLanguage.data,
  commonmarkLanguage.parser.configure([Table, TaskList, Strikethrough, Autolink, Highlight]),
  [],
  "markdown"
);

const INLINE_STYLES = {
  Emphasis: { tag: "em", className: "cm-md-em", marks: "EmphasisMark" },
  StrongEmphasis: { tag: "strong", className: "cm-md-strong", marks: "EmphasisMark" },
  Strikethrough: { tag: "del", className: "cm-md-strike", marks: "StrikethroughMark" },
  Highlight: { tag: "mark", className: "cm-md-highlight", marks: "HighlightMark" },
  InlineCode: { tag: "code", className: "cm-md-code", marks: "CodeMark" },
};

function safeHref(url) {
  const href = url.replace(/^<|>$/g, "");
  if (SAFE_URL.test(href)) return href;
  if (/^www\./i.test(href)) return `https://${href}`;
  return null;
}

function openLink(href) {
  window.open(href, "_blank", "noopener,noreferrer");
}

class BulletWidget extends WidgetType {
  eq() {
    return true;
  }

  toDOM() {
    const bullet = document.createElement("span");
    bullet.className = "cm-md-bullet";
    bullet.textContent = "•";
    return bullet;
  }

  ignoreEvent() {
    return false;
  }
}

class RuleWidget extends WidgetType {
  eq() {
    return true;
  }

  toDOM() {
    const rule = document.createElement("span");
    rule.className = "cm-md-hr";
    return rule;
  }

  ignoreEvent() {
    return false;
  }
}

class TaskWidget extends WidgetType {
  constructor(checked) {
    super();
    this.checked = checked;
  }

  eq(other) {
    return other.checked === this.checked;
  }

  toDOM(view) {
    const box = document.createElement("input");
    box.type = "checkbox";
    box.className = "cm-md-task";
    box.checked = this.checked;
    box.setAttribute("aria-label", "Toggle task");
    box.addEventListener("mousedown", (e) => e.preventDefault());
    box.addEventListener("click", (e) => {
      e.preventDefault();
      const from = view.posAtDOM(box);
      const line = view.state.doc.lineAt(from);
      const match = /\[[ xX]\]/.exec(line.text.slice(from - line.from));
      if (!match) return;
      const at = from + match.index + 1;
      view.dispatch({
        changes: { from: at, to: at + 1, insert: this.checked ? " " : "x" },
        userEvent: "input.toggle",
      });
    });
    return box;
  }

  ignoreEvent() {
    return true;
  }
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

function columnAlignments(delimiterRow) {
  return delimiterRow
    .replace(/^\s*\|/, "")
    .replace(/\|\s*$/, "")
    .split("|")
    .map((cell) => {
      const value = cell.trim();
      if (value.startsWith(":") && value.endsWith(":")) return "center";
      return value.endsWith(":") ? "right" : "left";
    });
}

class TableWidget extends WidgetType {
  constructor(source, node, doc) {
    super();
    this.source = source;
    this.node = node;
    this.doc = doc;
  }

  eq(other) {
    return other.source === this.source;
  }

  toDOM(view) {
    const { node, doc } = this;
    const wrapper = document.createElement("div");
    wrapper.className = "cm-md-table-wrap";
    const table = document.createElement("table");
    table.className = "cm-md-table";

    const delimiter = node.getChild("TableDelimiter");
    const alignments = delimiter ? columnAlignments(doc.sliceString(delimiter.from, delimiter.to)) : [];
    const header = node.getChild("TableHeader");
    const rows = [header, ...node.getChildren("TableRow")].filter(Boolean);
    const columns = alignments.length;

    rows.forEach((row) => {
      const tr = document.createElement("tr");
      const cells = rowCells(row);
      for (let i = 0; i < columns; i++) {
        const td = document.createElement(row === header ? "th" : "td");
        td.style.textAlign = alignments[i];
        const cell = cells[i];
        if (cell) renderInline(cell, doc, td);
        td.dataset.offset = (cell ? cell.to : row.to) - node.from;
        tr.append(td);
      }
      table.append(tr);
    });

    wrapper.append(table);
    wrapper.addEventListener("mousedown", (e) => {
      if (e.button === 1 || (e.button === 2 && e.shiftKey)) return;
      e.preventDefault();
      const link = e.button === 0 && e.target.closest("[data-href]");
      if (link) {
        openLink(link.dataset.href);
        return;
      }
      const cell = e.target.closest("[data-offset]");
      const start = view.posAtDOM(wrapper);
      view.focus();
      view.dispatch({ selection: { anchor: start + (cell ? Number(cell.dataset.offset) : 0) } });
    });
    return wrapper;
  }

  ignoreEvent() {
    return true;
  }
}

function buildDecorations(state, focused) {
  const { doc, selection } = state;
  const ranges = [];

  const touches = (from, to) => focused && selection.ranges.some((r) => r.from <= to && r.to >= from);
  const lineTouched = (from, to = from) => touches(doc.lineAt(from).from, doc.lineAt(to).to);

  const hide = (from, to) => {
    if (to > from) ranges.push(Decoration.replace({}).range(from, to));
  };
  const mark = (from, to, className, attributes) => {
    if (to > from) ranges.push(Decoration.mark({ class: className, attributes }).range(from, to));
  };
  const replace = (from, to, widget) => ranges.push(Decoration.replace({ widget }).range(from, to));
  const lines = (from, to, className) => {
    const last = doc.lineAt(to).number;
    for (let n = doc.lineAt(from).number; n <= last; n++) {
      ranges.push(Decoration.line({ class: className }).range(doc.line(n).from));
    }
  };
  const toggleMark = (from, to, revealed) => {
    if (revealed) mark(from, to, "cm-md-mark");
    else hide(from, to);
  };
  const skipSpaces = (pos) => {
    while (/[ \t]/.test(doc.sliceString(pos, pos + 1))) pos++;
    return pos;
  };

  const tree = ensureSyntaxTree(state, doc.length, 100) || syntaxTree(state);

  tree.iterate({
    enter: (ref) => {
      const { name, from, to } = ref;
      const node = ref.node;

      const style = INLINE_STYLES[name];
      if (style) {
        mark(from, to, style.className);
        const revealed = touches(from, to);
        node.getChildren(style.marks).forEach((m) => toggleMark(m.from, m.to, revealed));
        return;
      }

      const heading = /^(ATX|Setext)Heading(\d)$/.exec(name);
      if (heading) {
        const [, kind, level] = heading;
        const marks = node.getChildren("HeaderMark");
        if (kind === "Setext") {
          const underline = marks[marks.length - 1];
          lines(from, underline.from - 1, `cm-md-heading cm-md-h${level}`);
          toggleMark(underline.from, underline.to, touches(from, to));
          return;
        }
        lines(from, to, `cm-md-heading cm-md-h${level}`);
        const revealed = lineTouched(from);
        marks.forEach((m) => {
          if (m.from === from) {
            toggleMark(m.from, skipSpaces(m.to), revealed);
          } else {
            let start = m.from;
            while (/[ \t]/.test(doc.sliceString(start - 1, start))) start--;
            toggleMark(start, m.to, revealed);
          }
        });
        return;
      }

      switch (name) {
        case "Blockquote":
          lines(from, to, "cm-md-quote");
          return;

        case "QuoteMark": {
          const end = doc.sliceString(to, to + 1) === " " ? to + 1 : to;
          toggleMark(from, end, lineTouched(from));
          return;
        }

        case "ListMark": {
          const item = node.parent;
          if (item.getChild("Task")) return;
          if (item.parent.name === "BulletList" && !touches(from, to)) replace(from, to, new BulletWidget());
          else mark(from, to, "cm-md-list-mark");
          return;
        }

        case "Task": {
          const marker = node.getChild("TaskMarker");
          const listMark = node.parent.getChild("ListMark");
          const start = node.parent.parent.name === "BulletList" ? listMark.from : marker.from;
          const checked = /x/i.test(doc.sliceString(marker.from, marker.to));
          if (touches(start, marker.to)) mark(start, marker.to, "cm-md-mark");
          else replace(start, marker.to, new TaskWidget(checked));
          if (checked) mark(skipSpaces(marker.to), to, "cm-md-task-done");
          return;
        }

        case "HorizontalRule":
          if (touches(from, to)) mark(from, to, "cm-md-mark");
          else replace(from, to, new RuleWidget());
          return;

        case "CodeBlock":
          lines(from, to, "cm-md-codeblock");
          return;

        case "FencedCode": {
          lines(from, to, "cm-md-codeblock");
          lines(from, from, "cm-md-codeblock-first");
          lines(to, to, "cm-md-codeblock-last");
          const revealed = touches(from, to);
          [...node.getChildren("CodeMark"), ...node.getChildren("CodeInfo")].forEach((m) =>
            toggleMark(m.from, m.to, revealed)
          );
          return;
        }

        case "Link": {
          const url = node.getChild("URL");
          const [open, close] = node.getChildren("LinkMark");
          if (!url || !close || close.from <= open.to) return;
          const revealed = touches(from, to);
          const href = safeHref(doc.sliceString(url.from, url.to));
          mark(open.to, close.from, "cm-md-link", !revealed && href ? { "data-href": href } : undefined);
          toggleMark(from, open.to, revealed);
          toggleMark(close.from, to, revealed);
          return;
        }

        case "Image":
          return false;

        case "Autolink": {
          const url = node.getChild("URL");
          if (!url) return false;
          const revealed = touches(from, to);
          const href = safeHref(doc.sliceString(url.from, url.to));
          mark(url.from, url.to, "cm-md-link", !revealed && href ? { "data-href": href } : undefined);
          node.getChildren("LinkMark").forEach((m) => toggleMark(m.from, m.to, revealed));
          return false;
        }

        case "URL": {
          if (node.parent.name === "Link") return;
          const href = safeHref(doc.sliceString(from, to));
          mark(from, to, "cm-md-link", !touches(from, to) && href ? { "data-href": href } : undefined);
          return;
        }

        case "Escape":
          toggleMark(from, from + 1, touches(from, to));
          return;

        case "Table": {
          const start = doc.lineAt(from).from;
          const end = doc.lineAt(to).to;
          if (node.parent.name !== "Document" || touches(start, end)) {
            lines(from, to, "cm-md-tableline");
            return;
          }
          ranges.push(
            Decoration.replace({
              widget: new TableWidget(doc.sliceString(start, end), node, doc),
              block: true,
            }).range(start, end)
          );
          return false;
        }
      }
    },
  });

  return Decoration.set(ranges, true);
}

const setFocused = StateEffect.define();
const setPointerDown = StateEffect.define();
const External = Annotation.define();

const livePreviewField = StateField.define({
  create(state) {
    return { focused: false, pointerDown: false, decorations: buildDecorations(state, false) };
  },
  update(value, tr) {
    let { focused, pointerDown } = value;
    for (const effect of tr.effects) {
      if (effect.is(setFocused)) focused = effect.value;
      if (effect.is(setPointerDown)) pointerDown = effect.value;
    }
    // Revealing syntax mid-drag would shift the text under the pointer.
    if (pointerDown && !tr.docChanged) return { ...value, focused, pointerDown };

    const changed =
      tr.docChanged ||
      tr.selection ||
      focused !== value.focused ||
      pointerDown !== value.pointerDown ||
      syntaxTree(tr.startState) !== syntaxTree(tr.state);
    if (!changed) return value;
    return { focused, pointerDown, decorations: buildDecorations(tr.state, focused) };
  },
  provide: (field) => EditorView.decorations.from(field, (value) => value.decorations),
});

const pointerHandlers = EditorView.domEventHandlers({
  mousedown(event, view) {
    // Place the cursor for the context menu before revealed syntax can shift the text.
    if (event.button === 2 && !event.shiftKey) {
      const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
      const { from, to, empty } = view.state.selection.main;
      event.preventDefault();
      view.focus();
      if (pos !== null && (empty || pos < from || pos > to)) view.dispatch({ selection: { anchor: pos } });
      return true;
    }
    if (event.button !== 0) return false;

    const link = event.target.closest(".cm-md-link[data-href]");
    if (link) {
      event.preventDefault();
      openLink(link.dataset.href);
      return true;
    }

    view.dispatch({ effects: setPointerDown.of(true) });
    document.addEventListener(
      "mouseup",
      () => {
        if (view.dom.isConnected) view.dispatch({ effects: setPointerDown.of(false) });
      },
      { once: true }
    );
    return false;
  },
});

function onListLine(command) {
  return (view) => {
    const line = view.state.doc.lineAt(view.state.selection.main.head);
    return LIST_LINE.test(line.text) && command(view);
  };
}

// Vertical motion jumps over block widgets, so step into a rendered table explicitly.
function enterTable(forward) {
  return (view) => {
    const { doc, selection } = view.state;
    const range = selection.main;
    if (!range.empty) return false;

    const current = doc.lineAt(range.head).number;
    const target = doc.lineAt(view.moveVertically(range, forward).head).number;
    if (Math.abs(target - current) <= 1) return false;

    const next = doc.line(current + (forward ? 1 : -1));
    let isTable = false;
    view.state.field(livePreviewField).decorations.between(next.from, next.to, (from, to, deco) => {
      if (deco.spec.block && deco.spec.widget) isTable = true;
    });
    if (!isTable) return false;

    view.dispatch({ selection: { anchor: next.from }, scrollIntoView: true, userEvent: "select" });
    return true;
  };
}

export function createLivePreview({ parent, doc, noteId, placeholderText, onChange, onSave }) {
  let currentNoteId = noteId;

  const extensions = [
    history(),
    markdownSupport.extension,
    indentUnit.of("\t"),
    livePreviewField,
    pointerHandlers,
    EditorView.focusChangeEffect.of((_, focusing) => setFocused.of(focusing)),
    EditorView.lineWrapping,
    EditorView.contentAttributes.of({
      spellcheck: "true",
      autocorrect: "on",
      autocapitalize: "sentences",
      "aria-label": "Note content",
    }),
    placeholder(placeholderText),
    keymap.of([
      {
        key: "Mod-s",
        run: () => {
          onSave();
          return true;
        },
      },
      { key: "ArrowUp", run: enterTable(false) },
      { key: "ArrowDown", run: enterTable(true) },
      { key: "Tab", run: onListLine(indentMore), shift: onListLine(indentLess) },
      ...markdownKeymap,
      ...historyKeymap,
      ...defaultKeymap,
    ]),
    EditorView.updateListener.of((update) => {
      if (update.docChanged && !update.transactions.some((tr) => tr.annotation(External))) onChange();
    }),
  ];

  const createState = (text) => EditorState.create({ doc: text, extensions });
  const view = new EditorView({ parent, state: createState(doc) });

  return {
    getValue: () => view.state.doc.toString(),

    setValue(text, id) {
      if (id !== currentNoteId) {
        currentNoteId = id;
        view.setState(createState(text));
        if (view.hasFocus) view.dispatch({ effects: setFocused.of(true) });
        view.scrollDOM.scrollTop = 0;
        return;
      }

      const current = view.state.doc.toString();
      // Saved content is trimmed, so whitespace alone must not move the caret.
      if (current.trim() === text.trim()) return;
      const head = Math.min(view.state.selection.main.head, text.length);
      view.dispatch({
        changes: { from: 0, to: current.length, insert: text },
        selection: EditorSelection.cursor(head),
        annotations: External.of(true),
      });
    },

    focus: () => view.focus(),

    format(action) {
      view.focus();
      applyFormat(view, action);
    },

    isFormatActive: (action) => isFormatActive(view, action),

    getSelection: () => view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to),

    replaceSelection(text) {
      view.focus();
      view.dispatch(view.state.replaceSelection(text), {
        scrollIntoView: true,
        userEvent: text ? "input.paste" : "delete.cut",
      });
    },

    selectAll() {
      view.focus();
      view.dispatch({ selection: { anchor: 0, head: view.state.doc.length } });
    },

    destroy: () => view.destroy(),
  };
}
