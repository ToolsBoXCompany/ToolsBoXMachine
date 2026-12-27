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
import {
  INLINE_STYLES,
  TableWidget,
  focusTableCell,
  openLink,
  runTableAction,
  safeHref,
  saveHandler,
} from "./table.js";

const SPACE_OR_EDGE = /^$|\s/;
const PUNCTUATION = /[\p{P}\p{S}]/u;
const LIST_LINE = /^[\s>]*([-*+]|\d+[.)])(\s|$)/;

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

function parse(state) {
  return ensureSyntaxTree(state, state.doc.length, 100) || syntaxTree(state);
}

// Top-level tables, as whole lines.
function findTables(state) {
  const tables = [];
  for (let node = parse(state).topNode.firstChild; node; node = node.nextSibling) {
    if (node.name !== "Table") continue;
    tables.push({ from: state.doc.lineAt(node.from).from, to: state.doc.lineAt(node.to).to });
  }
  return tables;
}

// A table being written by hand stays as text until the cursor leaves it.
function typedTable(value, tr) {
  if (!tr.docChanged && !tr.selection) return value.typing;
  const { state } = tr;
  const head = state.selection.main.head;
  // The line right after counts too: that is where the next row gets typed.
  const table = findTables(state).find((t) => head > t.from && head <= t.to + 1);
  if (!table) return null;
  if (value.typing !== null && tr.changes.mapPos(value.typing) === table.from) return table.from;

  // Pasted tables are rendered right away; only tables typed by hand stay as source.
  const byHand = tr.docChanged && (tr.isUserEvent("input.type") || tr.isUserEvent("delete"));
  const rendered = value.tables.some((t) => tr.changes.mapPos(t.from) === table.from);
  return byHand && !rendered ? table.from : null;
}

function buildDecorations(state, focused, typing) {
  const { doc, selection } = state;
  const ranges = [];
  const tables = [];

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

  parse(state).iterate({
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
          if (node.parent.name !== "Document" || (focused && typing === start)) {
            lines(from, to, "cm-md-tableline");
            return;
          }
          tables.push({ from: start, to: end });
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

  const atomic = Decoration.set(tables.map((t) => Decoration.replace({}).range(t.from, t.to)));
  return { decorations: Decoration.set(ranges, true), tables, atomic };
}

const setFocused = StateEffect.define();
const setPointerDown = StateEffect.define();
const External = Annotation.define();

const livePreviewField = StateField.define({
  create(state) {
    return { focused: false, pointerDown: false, typing: null, ...buildDecorations(state, false, null) };
  },
  update(value, tr) {
    let { focused, pointerDown } = value;
    const typing = typedTable(value, tr);
    for (const effect of tr.effects) {
      if (effect.is(setFocused)) focused = effect.value;
      if (effect.is(setPointerDown)) pointerDown = effect.value;
    }
    // Revealing syntax mid-drag would shift the text under the pointer.
    if (pointerDown && !tr.docChanged) return { ...value, focused, pointerDown, typing };

    const changed =
      tr.docChanged ||
      tr.selection ||
      focused !== value.focused ||
      pointerDown !== value.pointerDown ||
      syntaxTree(tr.startState) !== syntaxTree(tr.state);
    if (!changed) return value;
    return { focused, pointerDown, typing, ...buildDecorations(tr.state, focused, typing) };
  },
  provide: (field) => [
    EditorView.decorations.from(field, (value) => value.decorations),
    EditorView.atomicRanges.of((view) => view.state.field(field).atomic),
  ],
});

// Text typed against a table would otherwise become part of it.
const separateFromTables = EditorState.transactionFilter.of((tr) => {
  if (!tr.docChanged || !tr.isUserEvent("input") || tr.isUserEvent("input.type.table")) return tr;

  const { doc } = tr.startState;
  const { tables } = tr.startState.field(livePreviewField);
  const changes = [];
  tr.changes.iterChanges((fromA, toA, fromB, toB, inserted) => {
    const text = inserted.toString();
    if (!text) return;
    for (const { from, to } of tables) {
      if (fromA === to) changes.push({ from: fromB, insert: text.startsWith("\n") ? "\n" : "\n\n" });
      else if (fromA === to + 1 && !doc.lineAt(fromA).length && !text.startsWith("\n")) {
        changes.push({ from: fromB, insert: "\n" });
      } else if (toA === from) changes.push({ from: toB, insert: text.endsWith("\n") ? "\n" : "\n\n" });
      else if (toA === from - 1 && !doc.lineAt(toA).length && !text.endsWith("\n")) {
        changes.push({ from: toB, insert: "\n" });
      }
    }
  });
  return changes.length ? [tr, { changes, sequential: true }] : tr;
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

    // A table ending the note has no line box below it, so clicking there cannot place the caret.
    const lastTable = view.state.field(livePreviewField).tables.at(-1);
    if (event.target === view.contentDOM && lastTable?.to === view.state.doc.length) {
      const wrapper = view.contentDOM.querySelector(".cm-md-table-wrap:last-of-type");
      if (wrapper && event.clientY > wrapper.getBoundingClientRect().bottom) {
        event.preventDefault();
        view.dispatch({
          changes: { from: lastTable.to, insert: "\n" },
          selection: { anchor: lastTable.to + 1 },
        });
        view.focus();
        return true;
      }
    }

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

function enterTable(direction) {
  return (view) => {
    const range = view.state.selection.main;
    if (!range.empty) return false;
    const { head } = range;
    const forward = direction === "down" || direction === "right";
    const vertical = direction === "down" || direction === "up";
    const target = vertical ? view.moveVertically(range, forward).head : head + (forward ? 1 : -1);

    const table = view.state.field(livePreviewField).tables.find(({ from, to }) =>
      forward ? (head < from && target >= from) || head === from : (head > to && target <= to) || head === to
    );
    if (!table) return false;

    const row = forward ? 0 : -1;
    const column = direction === "left" ? view.state.doc.lineAt(table.to).text.split(/(?<!\\)\|/).length - 3 : 0;
    return focusTableCell(view, table.from, row, Math.max(0, column));
  };
}

// Deleting next to a table moves into it rather than removing it or merging text into it.
function guardTable(backward) {
  return (view) => {
    const { doc, selection } = view.state;
    const { head, empty } = selection.main;
    if (!empty) return false;
    const line = doc.lineAt(head);
    const gap = line.length ? 2 : 1;

    const table = view.state.field(livePreviewField).tables.find(({ from, to }) => {
      if (backward) return head === to || (head === line.from && head > to && head - to <= gap);
      return head === from || (head === line.to && head < from && from - head <= gap);
    });
    return !!table && focusTableCell(view, table.from, backward ? -1 : 0, 0);
  };
}

export function createLivePreview({ parent, doc, noteId, placeholderText, onChange, onSave }) {
  let currentNoteId = noteId;

  const extensions = [
    history(),
    markdownSupport.extension,
    indentUnit.of("\t"),
    livePreviewField,
    separateFromTables,
    saveHandler.of(onSave),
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
      { key: "ArrowUp", run: enterTable("up") },
      { key: "ArrowDown", run: enterTable("down") },
      { key: "ArrowLeft", run: enterTable("left") },
      { key: "ArrowRight", run: enterTable("right") },
      { key: "Backspace", run: guardTable(true) },
      { key: "Delete", run: guardTable(false) },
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
      // A new table starts with its first header selected.
      if (action === "table") focusTableCell(view, view.state.selection.main.from, 0, 0, true);
    },

    tableAction: (cell, action) => runTableAction(view, cell, action),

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
