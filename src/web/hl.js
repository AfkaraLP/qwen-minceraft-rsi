// Tiny dependency-free syntax highlighter for the dashboard and trace pages (served at /hl.js).
// hlJson(text): pretty-prints JSON when it parses and colors keys, strings, numbers, literals.
// hlJs(code):   colors JavaScript (comments, strings, keywords, numbers, calls).
// hlText(text): tool results and prompts: pretty-prints a JSON body, colors JSON-ish tokens, errors and the status line.
(() => {
  const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const span = (cls, s) => '<span class="hl-' + cls + '">' + esc(s) + "</span>";

  function tokenize(text, re, classify) {
    let out = "", last = 0, m;
    re.lastIndex = 0;
    while ((m = re.exec(text))) {
      if (m[0] === "") { re.lastIndex++; continue; }
      out += esc(text.slice(last, m.index)) + classify(m);
      last = m.index + m[0].length;
    }
    return out + esc(text.slice(last));
  }

  const JSON_RE = /("(?:\\.|[^"\\\n])*")(\s*:)?|\b(true|false|null)\b|(-?\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b)/g;
  const jsonTok = (m) => m[1] ? (m[2] ? span("key", m[1]) + esc(m[2]) : span("str", m[1])) : m[3] ? span("lit", m[3]) : span("num", m[4]);

  function pretty(text) {
    const t = String(text ?? "").trim();
    if (!/^[\[{]/.test(t)) return null;
    let out; try { out = JSON.stringify(JSON.parse(t), null, 2); } catch { return null; }
    // Keep short arrays of plain values (coordinates, item lists) on one line.
    return out.replace(/\[\n\s*([^\[\]{}]*?)\n\s*\]/g, (m, inner) => inner.length > 120 ? m : "[" + inner.split(/,\n\s*/).join(", ") + "]");
  }

  window.hlJson = (text) => tokenize(pretty(text) ?? String(text ?? ""), JSON_RE, jsonTok);

  const KW = "await|async|break|case|catch|class|const|continue|default|delete|do|else|export|extends|finally|for|function|if|import|in|instanceof|let|new|of|return|switch|throw|try|typeof|var|void|while|yield";
  const JS_RE = new RegExp(
    "(//[^\\n]*|/\\*[\\s\\S]*?\\*/)" +                                   // 1 comment
    "|(\"(?:\\\\.|[^\"\\\\\\n])*\"|'(?:\\\\.|[^'\\\\\\n])*'|`(?:\\\\.|[^`\\\\])*`)" + // 2 string
    "|\\b(" + KW + ")\\b" +                                               // 3 keyword
    "|\\b(true|false|null|undefined|NaN|Infinity|this)\\b" +              // 4 literal
    "|(\\b\\d+(?:\\.\\d+)?(?:[eE][+-]?\\d+)?\\b)" +                        // 5 number
    "|([A-Za-z_$][\\w$]*)(?=\\s*\\()", "g");                               // 6 call
  const jsTok = (m) => m[1] ? span("com", m[1]) : m[2] ? span("str", m[2]) : m[3] ? span("kw", m[3]) : m[4] ? span("lit", m[4]) : m[5] ? span("num", m[5]) : span("fn", m[6]);
  window.hlJs = (code) => tokenize(String(code ?? ""), JS_RE, jsTok);

  // Results look like "<console output>\n[hp 20/20 · food ... ]": split off the status line, pretty-print a JSON body.
  window.hlText = (text) => {
    let body = String(text ?? ""), status = "";
    const sm = body.match(/\s*(\[hp [^\]\n]*\])\s*$/);
    if (sm) { status = sm[1]; body = body.slice(0, sm.index); }
    const p = pretty(body);
    let html = p != null ? tokenize(p, JSON_RE, jsonTok)
      : body.split("\n").map((l) => /^\s*(Error|TypeError|ReferenceError|SyntaxError|RangeError)\b|^\s*at /.test(l) ? span("err", l) : tokenize(l, JSON_RE, jsonTok)).join("\n");
    if (status) html += (body ? "\n" : "") + span("dim", status);
    return html;
  };

  // Copy buttons on every <pre class="hl-copy">.
  document.addEventListener("click", (ev) => {
    const b = ev.target.closest(".hl-copybtn"); if (!b) return;
    const pre = b.parentElement.querySelector("pre"); if (!pre) return;
    navigator.clipboard?.writeText(pre.innerText).then(() => { b.textContent = "Copied"; setTimeout(() => (b.textContent = "Copy"), 1200); });
  });
  window.hlCopyWrap = (preHtml) => '<div class="hl-wrap"><button class="hl-copybtn">Copy</button>' + preHtml + "</div>";

  const css = document.createElement("style");
  css.textContent =
    ".hl-key{color:#9cdcfe}.hl-str{color:#ce9178}.hl-num{color:#b5cea8}.hl-lit{color:#569cd6}" +
    ".hl-kw{color:#c586c0}.hl-com{color:#6a9955;font-style:italic}.hl-fn{color:#dcdcaa}.hl-err{color:#f48771}.hl-dim{color:#7d8590}" +
    ".hl-wrap{position:relative}.hl-copybtn{position:absolute;top:6px;right:8px;font-size:11px;padding:2px 8px;opacity:.75;cursor:pointer;" +
    "background:#1f242c;color:#c9d1d9;border:1px solid #30363d;border-radius:4px;z-index:1}.hl-copybtn:hover{opacity:1}";
  document.head.appendChild(css);
})();
