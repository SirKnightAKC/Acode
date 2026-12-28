// Path suggestions for src, href, url() and import
var PATTERNS = [
  /(?:^|\s)(?:src|href|poster|action)\s*=\s*["']([^"'<>]*)$/i,
  /\burl\(\s*["']?([^"'()]*)$/i,
  /(?:\bfrom\s+|\bimport\s*\(?\s*|\brequire\(\s*)["'](\.[^"']*)$/
];

function typedPath(state, pos) {
  var line = state.doc.lineAt(pos);
  var before = line.text.slice(0, pos - line.from);
  for (var i = 0; i < PATTERNS.length; i++) {
    var m = PATTERNS[i].exec(before);
    // skip web links and #anchors
    if (m) return /^([a-z]+:|\/\/|#)/i.test(m[1]) ? null : m[1];
  }
  return null;
}

export default function initPathSuggest() {
  var cmState = acode.require("@codemirror/state");
  var view_ = acode.require("@codemirror/view");
  var EditorView = view_.EditorView;
  var fs = acode.require("fsOperation");
  var Url = acode.require("Url");
  var toast = acode.require("toast");
  var warned = false;
  var latest = 0;

  function projectRoot(file) {
    var folders = acode.require("addedfolder") || [];
    var found = folders.find(function (f) { return file.uri.indexOf(f.url) === 0; });
    return (found || folders[0] || {}).url;
  }

  async function findFolder(start, parts) {
    var dir = start;
    for (var i = 0; i < parts.length; i++) {
      var part = parts[i];
      if (!part || part === ".") continue;
      if (part === "..") { dir = Url.dirname(dir); }
      else {
        var list = await fs(dir).lsDir();
        var next = list.find(function (e) { return e.isDirectory && e.name === part; });
        dir = next && next.url;
      }
      if (!dir) return null;
    }
    return dir;
  }

  async function suggest(state) {
    var pos = state.selection.main.head;
    var typed = typedPath(state, pos);
    if (typed === null) return null;
    var file = editorManager.activeFile;
    if (!file || !file.uri || !file.location) {
      if (!warned) { warned = true; toast("Path Suggest: open the project with 'Open folder' and save this file"); }
      return null;
    }
    var cut = typed.lastIndexOf("/") + 1;
    var partial = typed.slice(cut);
    var start = typed.charAt(0) === "/" ? projectRoot(file) : file.location;
    if (!start) return null;
    try {
      var dir = await findFolder(start, typed.slice(0, cut).split("/"));
      if (!dir) return null;
      var list = await fs(dir).lsDir();
      var names = list
        .filter(function (e) {
          return e.name.toLowerCase().indexOf(partial.toLowerCase()) === 0 &&
            e.name !== partial && (partial.charAt(0) === "." || e.name.charAt(0) !== ".");
        })
        .sort(function (x, y) { return (y.isDirectory ? 1 : 0) - (x.isDirectory ? 1 : 0) || x.name.localeCompare(y.name); })
        .map(function (e) { return e.isDirectory ? e.name + "/" : e.name; });
      return names.length ? { from: pos - partial.length, to: pos, names: names, typed: partial.length } : null;
    } catch (error) {
      console.error("Path Suggest", error);
      return null;
    }
  }

  // our own popup, so Acode's completion settings don't affect it
  function accept(view, result, name) {
    view.dispatch({
      changes: { from: result.from, to: result.to, insert: name },
      selection: { anchor: result.from + name.length },
      userEvent: "input.complete"
    });
  }

  function make(tag, className, text) {
    var node = document.createElement(tag);
    node.className = className;
    if (text) node.textContent = text;
    return node;
  }

  // same class names as Acode's own suggestion list, so the theme styles it like Emmet's
  function popup(result) {
    return {
      pos: result.from,
      create: function (view) {
        var box = make("div", "cm-tooltip-autocomplete");
        var list = make("ul", "");
        list.setAttribute("role", "listbox");
        var rows = result.names.map(function (name) {
          var row = make("li", "");
          row.setAttribute("role", "option");
          var icon = name.slice(-1) === "/" ? "namespace" : "text";
          row.appendChild(make("div", "cm-completionIcon cm-completionIcon-" + icon));
          var label = make("span", "cm-completionLabel");
          label.appendChild(make("span", "cm-completionMatchedText", name.slice(0, result.typed)));
          label.appendChild(make("span", "", name.slice(result.typed)));
          row.appendChild(label);
          row.onmousedown = function (e) { e.preventDefault(); }; // keep keyboard open
          row.onclick = function () { accept(view, result, name); view.focus(); };
          list.appendChild(row);
          return row;
        });
        box.appendChild(list);
        var shown = -1;
        function highlight(state) {
          var open = state.field(field, false);
          if (!open || open.selected === shown) return;
          if (rows[shown]) rows[shown].removeAttribute("aria-selected");
          shown = open.selected;
          rows[shown].setAttribute("aria-selected", "true");
          if (rows[shown].scrollIntoView) rows[shown].scrollIntoView({ block: "nearest" });
        }
        highlight(view.state);
        return { dom: box, update: function (u) { highlight(u.state); } };
      }
    };
  }

  var show = cmState.StateEffect.define();
  var move = cmState.StateEffect.define();
  var close = cmState.StateEffect.define();

  var field = cmState.StateField.define({
    create: function () { return null; },
    update: function (value, tr) {
      // any edit or cursor move closes the old list
      if (tr.docChanged || tr.selection) value = null;
      tr.effects.forEach(function (e) {
        if (e.is(show)) value = { result: e.value, tip: popup(e.value), selected: 0 };
        if (e.is(close)) value = null;
        if (e.is(move) && value) {
          var n = value.result.names.length;
          value = { result: value.result, tip: value.tip, selected: (value.selected + e.value + n) % n };
        }
      });
      return value;
    },
    provide: function (f) { return view_.showTooltip.from(f, function (v) { return v && v.tip; }); }
  });

  // keys only act while the list is open
  function whenOpen(action) {
    return function (view) {
      var open = view.state.field(field, false);
      if (!open) return false;
      action(view, open);
      return true;
    };
  }
  var choose = whenOpen(function (view, open) { accept(view, open.result, open.result.names[open.selected]); });
  var keys = cmState.Prec.highest(view_.keymap.of([
    { key: "ArrowDown", run: whenOpen(function (view) { view.dispatch({ effects: move.of(1) }); }) },
    { key: "ArrowUp", run: whenOpen(function (view) { view.dispatch({ effects: move.of(-1) }); }) },
    { key: "Enter", run: choose },
    { key: "Tab", run: choose },
    { key: "Escape", run: whenOpen(function (view) { view.dispatch({ effects: close.of(null) }); }) }
  ]));

  var trigger = EditorView.updateListener.of(function (update) {
    if (!update.docChanged && !update.selectionSet) return;
    var view = update.view;
    var state = update.state;
    var id = ++latest;
    suggest(state).then(function (result) {
      // ignore answers that arrive after more typing
      if (id !== latest || view.state.doc !== state.doc) return;
      if (result) view.dispatch({ effects: show.of(result) });
    });
  });

  var slot = new cmState.Compartment();
  var extension = [field, keys, trigger];

  function attach() {
    setTimeout(function () {
      var view = editorManager.editor;
      if (view && slot.get(view.state) === undefined) {
        view.dispatch({ effects: cmState.StateEffect.appendConfig.of(slot.of(extension)) });
      }
    }, 0);
  }

  editorManager.on("switch-file", attach);
  editorManager.on("file-loaded", attach);
  attach();

}
