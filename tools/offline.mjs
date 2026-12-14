// Offline source scanner for packaged extension code.
//
// docs/CONTRACT.md promises that the extension never makes a network request
// and never runs remote code. This module is the static half of that promise.
// It is a lexer, not a parser: it never executes or fetches anything, and it
// does no scope or data-flow analysis beyond the one step defined below.
//
// FILES. `.js`, `.mjs` and `.cjs` are scanned as JavaScript; `.html`, `.htm`,
// `.xhtml` and `.svg` as markup (with their inline scripts, styles, style
// attributes and event handlers); `.css` as CSS. Nothing else is scanned: JSON,
// text, fonts and images cannot load anything by themselves.
//
// REMOTE URL. A run of characters starting with `http://`, `https://`, `ws://`
// or `wss://` (any case). Where a whole value names a resource, a
// protocol-relative value (`//host/path`) counts too.
//
// RULE "remote-url": a remote URL in a LOAD POSITION. Load positions are
//   JavaScript
//     - the specifier of `import`, `export … from` and `import()`;
//     - the target argument of fetch, importScripts, sendBeacon,
//       worklet.addModule, serviceWorker.register, XMLHttpRequest open,
//       window.open, location.assign / location.replace, runtime.setUninstallURL,
//       downloads.download, tabs.create / tabs.update / windows.create, and of
//       the constructors WebSocket, EventSource, WebTransport, Worker,
//       SharedWorker, Request and Audio;
//     - the right-hand side of an assignment to `location`, or to a property
//       named src, href, srcset, poster, action or formAction;
//     - setAttribute / setAttributeNS of one of the markup load attributes;
//     - markup sinks, whose string literals are scanned as markup: assignment
//       to innerHTML, outerHTML or srcdoc, insertAdjacentHTML, document.write /
//       writeln, setHTMLUnsafe, createContextualFragment, setAttribute("srcdoc");
//     - CSS sinks, whose string literals are scanned as CSS: assignment to
//       cssText, to `style` or to a property of `style`, insertRule,
//       replaceSync, style.setProperty, setAttribute("style"), and the source
//       argument of the FontFace constructor.
//   Markup
//     - the attributes src, href, xlink:href, srcset, imagesrcset, poster,
//       action, formaction, data, ping, background, manifest and codebase of
//       any element; `srcdoc` (scanned as markup); `<meta http-equiv=refresh>`;
//       `<?xml-stylesheet?>`; inline scripts, styles, style attributes and
//       `on*` handlers (scanned as JavaScript / CSS).
//   CSS
//     - `url(…)`, `@import`, and the strings of `image-set(…)`.
//   ONE STEP OF INDIRECTION. A name counts as its literal: when a file binds a
//   name to an expression containing a remote URL (`NAME = …`, a declaration,
//   a default parameter, a class field, a property assignment `x.NAME = …`, or
//   an object-literal key `NAME: …`), every use of that name in a load position
//   of the same file is a load. A binding written as `export const|let|var`
//   also counts in every other packaged file. Names are matched file-wide,
//   without scopes; a binding to another name is not followed.
//   A template literal with interpolations counts when its first static chunk
//   starts with the URL; code inside `${…}` is scanned like any other code.
//
// NOT A LOAD (allowed): a URL in a comment, in a regular expression, in a
// string that reaches no load position (a label, `textContent`, `title`, a
// `data-*` attribute, an object that is never used as a target, a `new URL(…)`
// that is never used as a target), in markup text, in an attribute outside the
// list above (`xmlns`, `data-*`, `content`), in a doctype, in non-JavaScript
// `<script type>` data, and in a CSS string or `@namespace`.
//
// RULE "network-api": a call that can only reach the network, whatever its
// argument: fetch (bare or on window / self / globalThis), navigator.sendBeacon,
// `new XMLHttpRequest`, `new WebSocket`, `new EventSource`, `new WebTransport`,
// `new RTCPeerConnection`; and `import()` / `importScripts()` whose specifier
// is not a string literal. (The packaged CSP is `connect-src 'none'`, so none of
// these can serve a packaged file either.) A call already reported as
// "remote-url" is not reported twice.
//
// RULE "dynamic-code": `eval` called or referenced (also through window / self
// / globalThis, so `(0, eval)(…)` is caught), `Function(…)` / `new Function(…)`,
// and setTimeout / setInterval / setImmediate / execScript whose first argument
// starts with a string literal. A declaration or method definition with one of
// these names is not a call.
//
// Known limits, covered at run time by the manifest rules the validator also
// enforces (no host permissions, `connect-src 'none'`, `script-src 'self'`):
// URLs assembled from pieces that are not literals, aliases of eval / Function,
// and bindings more than one step away.

import { Buffer } from "node:buffer";

const REMOTE_RULE = "remote-url";
const NETWORK_RULE = "network-api";
const DYNAMIC_RULE = "dynamic-code";

const REMOTE_URL = /(?<![A-Za-z0-9_])(?:https?|wss?):\/\/[^\s"'`<>\\]*/gi;
const REMOTE_URL_TEST = /(?<![A-Za-z0-9_])(?:https?|wss?):\/\//i;
const PROTOCOL_RELATIVE = /^\s*\/\/[^\s/"'`<>\\][^\s"'`<>\\]*/;

const JS_EXTENSIONS = [".js", ".mjs", ".cjs"];
const HTML_EXTENSIONS = [".html", ".htm", ".xhtml", ".svg"];
const CSS_EXTENSIONS = [".css"];

const HTML_LOAD_ATTRS = new Set([
  "src",
  "href",
  "srcset",
  "poster",
  "action",
  "formaction",
  "data",
  "xlink:href",
  "imagesrcset",
  "ping",
  "background",
  "manifest",
  "codebase",
]);

// DOM properties that point a browser at a resource or a navigation target.
const LOAD_PROPERTIES = new Set(["src", "href", "srcset", "srcSet", "poster", "action", "formAction", "formaction"]);
// DOM properties whose string value is parsed as markup.
const MARKUP_PROPERTIES = new Set(["innerHTML", "outerHTML", "srcdoc"]);

const HTTP_METHODS = new Set(["GET", "POST", "PUT", "DELETE", "HEAD", "OPTIONS", "PATCH", "CONNECT", "TRACE"]);
const ASSIGNMENT_OPERATORS = new Set([
  "=",
  "+=",
  "-=",
  "*=",
  "/=",
  "%=",
  "**=",
  "<<=",
  ">>=",
  ">>>=",
  "&=",
  "|=",
  "^=",
  "&&=",
  "||=",
  "??=",
]);
const EXPRESSION_CONTINUATIONS = new Set([
  ".",
  "?.",
  "(",
  "[",
  "+",
  "-",
  "*",
  "/",
  "%",
  "?",
  ":",
  "&&",
  "||",
  "??",
  "=",
  "=>",
  ",",
  "<",
  ">",
  "<=",
  ">=",
  "==",
  "===",
  "!=",
  "!==",
  "&",
  "|",
  "^",
  "**",
  "<<",
  ">>",
]);
const OPERATOR_WORDS = new Set(["new", "typeof", "instanceof", "in", "of", "delete", "void", "await", "yield", "return", "throw", "case"]);
const EXPRESSION_ENDINGS = new Set([")", "]", "}", "++", "--"]);
const WINDOW_OPEN_RECEIVERS = new Set(["window", "self", "globalThis", "top", "parent"]);
const GLOBAL_RECEIVERS = new Set(["window", "self", "globalThis"]);
// Constructors whose first argument is fetched or connected to.
const URL_CONSTRUCTORS = new Set(["WebSocket", "EventSource", "WebTransport", "Worker", "SharedWorker", "Request", "Audio"]);
// Constructors that only exist to reach the network.
const NETWORK_CONSTRUCTORS = new Set(["WebSocket", "EventSource", "WebTransport", "XMLHttpRequest", "RTCPeerConnection"]);
const STRING_TIMERS = new Set(["setTimeout", "setInterval", "setImmediate", "execScript"]);
const JS_TYPES = new Set([
  "module",
  "text/javascript",
  "application/javascript",
  "text/ecmascript",
  "application/ecmascript",
  "text/jscript",
  "application/x-javascript",
]);
const RAW_TEXT_TAGS = new Set(["title", "textarea", "xmp", "iframe", "noembed", "noframes", "plaintext", "noscript"]);

function fileKind(name) {
  const lower = name.toLowerCase();
  if (JS_EXTENSIONS.some((extension) => lower.endsWith(extension))) return "js";
  if (HTML_EXTENSIONS.some((extension) => lower.endsWith(extension))) return "html";
  if (CSS_EXTENSIONS.some((extension) => lower.endsWith(extension))) return "css";
  return null;
}

/**
 * Scans one file. Every record is `{ rule, file, message }`; the validator adds
 * the target.
 *
 * @param {string} file packaged path; its extension selects the scanner
 * @param {string|Buffer|Uint8Array|ArrayBuffer} text
 * @param {{ exports?: Map<string, object[]> }} [options] URL bindings exported
 *   by the other packaged files, from `exportedUrlBindings()`
 * @returns {{ rule: "remote-url"|"network-api"|"dynamic-code", file: string, message: string }[]}
 */
export function scanSource(file, text, options = {}) {
  const name = String(file);
  const kind = fileKind(name);
  if (!kind) return [];
  const source = sourceText(text);
  if (kind === "js") return scanJs(source, name, { exports: options.exports });
  if (kind === "html") return scanHtml(source, name, { exports: options.exports });
  return scanCss(source, name);
}

/**
 * The names a JavaScript file exports bound to a remote URL literal
 * (`export const NAME = "https://…"`), for the cross-file step of the rule.
 *
 * @returns {Map<string, { name: string, file: string, token: object }[]>}
 */
export function exportedUrlBindings(file, text) {
  const name = String(file);
  if (fileKind(name) !== "js") return new Map();
  const source = sourceText(text);
  return collectBindings(source, jsStreams(source, 0, source.length), name).exported;
}

/**
 * Scans packaged entries in iteration order. Exported URL bindings are
 * collected from every JavaScript file first, so a name exported by one file is
 * recognised in the load positions of the others.
 *
 * @param {Map<string, Buffer|string>|Iterable<[string, Buffer|string]>} entries
 * @returns {{ rule: "remote-url"|"network-api"|"dynamic-code", file: string, message: string }[]}
 */
export function scanPackagedSources(entries) {
  const files = [];
  for (const [file, data] of entries) {
    const name = String(file);
    if (fileKind(name)) files.push([name, sourceText(data)]);
  }
  const exports = new Map();
  for (const [file, source] of files) {
    for (const [name, bound] of exportedUrlBindings(file, source)) {
      exports.set(name, [...(exports.get(name) ?? []), ...bound]);
    }
  }
  const findings = [];
  for (const [file, source] of files) findings.push(...scanSource(file, source, { exports }));
  return findings;
}

function sourceText(value) {
  if (typeof value === "string") return value;
  if (Buffer.isBuffer(value)) return value.toString("utf8");
  if (value instanceof Uint8Array) return Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString("utf8");
  if (value instanceof ArrayBuffer) return Buffer.from(value).toString("utf8");
  throw new TypeError(`offline scanner: expected source text or bytes for ${typeof value}`);
}

// ---------------------------------------------------------------------------
// Shared helpers

/** Index of the first character of every line. */
function lineStartsFor(source) {
  const starts = [0];
  for (let i = 0; i < source.length; i += 1) {
    if (source.charCodeAt(i) === 10) starts.push(i + 1);
  }
  return starts;
}

/** 1-based line for a character offset. */
function lineAt(starts, offset) {
  let low = 0;
  let high = starts.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (starts[middle] <= offset) low = middle + 1;
    else high = middle;
  }
  return Math.max(1, low);
}

/**
 * Line numbering shared by the three scanners. `lineOf(offset)` is the 1-based
 * line of an offset in `source`; `nested(offset)` is what a scan of a slice
 * starting at `offset` inherits. `options.line` pins every finding of a scan to
 * one line (a literal scanned as markup or CSS reports the line it is used on).
 */
function lineContext(source, options) {
  if (options.line !== undefined) {
    return { lineOf: () => options.line, nested: () => ({ line: options.line }) };
  }
  const lineStarts = options.lineStarts ?? lineStartsFor(source);
  const baseOffset = options.baseOffset ?? 0;
  return {
    lineOf: (offset) => lineAt(lineStarts, baseOffset + offset),
    nested: (offset) => ({ baseOffset: baseOffset + offset, lineStarts }),
  };
}

/** Every remote URL anywhere in a text. */
function findRemoteUrls(text) {
  return text.match(REMOTE_URL) ?? [];
}

/** Remote URLs in a value that names a resource as a whole (also `//host/…`). */
function findTargetUrls(text) {
  const urls = findRemoteUrls(text);
  if (urls.length > 0) return urls;
  const relative = text.match(PROTOCOL_RELATIVE);
  return relative ? [relative[0].trim()] : [];
}

function unescapeSlashes(text) {
  return text.includes("\\/") ? text.replace(/\\\//g, "/") : text;
}

function isStringLike(token) {
  return Boolean(token) && (token.type === "string" || token.type === "template");
}

function tokenUrls(token) {
  if (!token) return [];
  if (token.type === "string") return findTargetUrls(unescapeSlashes(token.value));
  if (token.type === "template") {
    // A template with interpolations only counts when its first static chunk
    // starts with the URL; the rest of the expression is unknown data, not a
    // directly written remote resource.
    if (token.parts.length === 1) return findTargetUrls(unescapeSlashes(token.parts[0]));
    const first = unescapeSlashes(token.parts[0] ?? "").trimStart();
    if (!/^(?:(?:https?|wss?):)?\/\//i.test(first)) return [];
    return findTargetUrls(first).map((url) => `${url}\${…}`);
  }
  return [];
}

/** The text a string or template literal stands for, close enough to scan as markup or CSS. */
function literalText(token) {
  const raw = token.type === "template" ? token.parts.join("") : token.value;
  return raw.replace(/\\n/g, "\n").replace(/\\(["'`/\\])/g, "$1");
}

/** True when a literal contains a remote URL anywhere, or is protocol-relative. */
function literalHasRemote(token) {
  const text = unescapeSlashes(token.type === "template" ? token.parts.join("") : token.value);
  return REMOTE_URL_TEST.test(text) || PROTOCOL_RELATIVE.test(text);
}

function punctOf(token) {
  return token && token.type === "punct" ? token.value : null;
}

// ---------------------------------------------------------------------------
// JavaScript

const JS_WHITESPACE = /\s/;
const JS_IDENT_START = /[A-Za-z_$\u0080-\uFFFF]/;
const JS_IDENT_PART = /[A-Za-z0-9_$\u0080-\uFFFF]/;
const JS_NUMBER = /[0-9]/;
const JS_OPERATORS = [
  ">>>=",
  "===",
  "!==",
  "**=",
  "<<=",
  ">>=",
  "&&=",
  "||=",
  "??=",
  "...",
  ">>>",
  "=>",
  "==",
  "!=",
  "<=",
  ">=",
  "+=",
  "-=",
  "*=",
  "/=",
  "%=",
  "&=",
  "|=",
  "^=",
  "&&",
  "||",
  "??",
  "++",
  "--",
  "**",
  "<<",
  ">>",
  "?.",
];
const REGEX_PREFIX_WORDS = new Set([
  "return",
  "typeof",
  "instanceof",
  "in",
  "of",
  "new",
  "delete",
  "void",
  "case",
  "do",
  "else",
  "yield",
  "await",
  "throw",
]);

/** Tokens of `source[from, to)`, with positions relative to the whole source. */
function tokenizeJs(source, from = 0, to = source.length) {
  const tokens = [];
  const length = to;
  let index = from;
  if (from === 0 && source.startsWith("#!")) {
    while (index < length && source[index] !== "\n" && source[index] !== "\r") index += 1;
  }
  while (index < length) {
    const character = source[index];

    if (JS_WHITESPACE.test(character)) {
      index += 1;
      continue;
    }
    if (character === "/" && source[index + 1] === "/") {
      index += 2;
      while (index < length && source[index] !== "\n" && source[index] !== "\r") index += 1;
      continue;
    }
    // Annex B HTML-like comments: `<!--` anywhere and `-->` at the start of a
    // line are line comments in classic scripts.
    if (source.startsWith("<!--", index) || (source.startsWith("-->", index) && atLineStart(source, index))) {
      while (index < length && source[index] !== "\n" && source[index] !== "\r") index += 1;
      continue;
    }
    if (character === "/" && source[index + 1] === "*") {
      index += 2;
      while (index < length && !(source[index] === "*" && source[index + 1] === "/")) index += 1;
      index = Math.min(length, index + 2);
      continue;
    }
    if (character === '"' || character === "'") {
      const quoted = scanJsString(source, index);
      tokens.push({ type: "string", value: source.slice(index + 1, quoted.valueEnd), start: index, end: quoted.end });
      index = quoted.end;
      continue;
    }
    if (character === "`") {
      const template = scanJsTemplate(source, index);
      tokens.push({
        type: "template",
        value: template.parts.join(""),
        parts: template.parts,
        expressions: template.expressions,
        start: index,
        end: template.end,
      });
      index = template.end;
      continue;
    }
    if (character === "/" && regexAllowed(tokens[tokens.length - 1])) {
      const end = scanJsRegex(source, index);
      if (end > index + 1) {
        tokens.push({ type: "regex", value: source.slice(index, end), start: index, end });
        index = end;
        continue;
      }
    }
    if (JS_IDENT_START.test(character)) {
      let end = index + 1;
      while (end < length && JS_IDENT_PART.test(source[end])) end += 1;
      tokens.push({ type: "word", value: source.slice(index, end), start: index, end });
      index = end;
      continue;
    }
    if (JS_NUMBER.test(character) || (character === "." && JS_NUMBER.test(source[index + 1] ?? ""))) {
      const end = scanJsNumber(source, index);
      tokens.push({ type: "number", value: source.slice(index, end), start: index, end });
      index = end;
      continue;
    }

    let operator = null;
    for (const candidate of JS_OPERATORS) {
      if (source.startsWith(candidate, index)) {
        operator = candidate;
        break;
      }
    }
    if (operator) {
      tokens.push({ type: "punct", value: operator, start: index, end: index + operator.length });
      index += operator.length;
      continue;
    }
    tokens.push({ type: "punct", value: character, start: index, end: index + 1 });
    index += 1;
  }
  return tokens;
}

function atLineStart(source, index) {
  let cursor = index - 1;
  while (cursor >= 0 && source[cursor] !== "\n" && source[cursor] !== "\r") {
    if (!JS_WHITESPACE.test(source[cursor])) return false;
    cursor -= 1;
  }
  return true;
}

function scanJsString(source, start) {
  const quote = source[start];
  let index = start + 1;
  while (index < source.length) {
    const character = source[index];
    if (character === "\\") {
      index += 2;
      continue;
    }
    if (character === quote) return { valueEnd: index, end: index + 1 };
    if (character === "\n" || character === "\r") return { valueEnd: index, end: index };
    index += 1;
  }
  return { valueEnd: source.length, end: source.length };
}

/** Static chunks of a template literal and the `[from, to)` range of each `${…}` body. */
function scanJsTemplate(source, start) {
  const parts = [];
  const expressions = [];
  let partStart = start + 1;
  let index = start + 1;
  while (index < source.length) {
    const character = source[index];
    if (character === "\\") {
      index += 2;
      continue;
    }
    if (character === "`") {
      parts.push(source.slice(partStart, index));
      return { parts, expressions, end: index + 1 };
    }
    if (character === "$" && source[index + 1] === "{") {
      parts.push(source.slice(partStart, index));
      const bodyStart = index + 2;
      index = skipTemplateExpression(source, bodyStart);
      expressions.push([bodyStart, Math.max(bodyStart, index - 1)]);
      partStart = index;
      continue;
    }
    index += 1;
  }
  parts.push(source.slice(partStart, source.length));
  return { parts, expressions, end: source.length };
}

/** The token stream of a range, followed by one stream per `${…}` body, recursively. */
function jsStreams(source, from, to, streams = []) {
  const tokens = tokenizeJs(source, from, to);
  streams.push(tokens);
  for (const token of tokens) {
    if (token.type !== "template") continue;
    for (const [bodyStart, bodyEnd] of token.expressions) jsStreams(source, bodyStart, bodyEnd, streams);
  }
  return streams;
}

function skipTemplateExpression(source, start) {
  let index = start;
  let depth = 1;
  while (index < source.length) {
    const character = source[index];
    if (character === '"' || character === "'") {
      index = scanJsString(source, index).end;
      continue;
    }
    if (character === "`") {
      index = scanJsTemplate(source, index).end;
      continue;
    }
    if (character === "/" && source[index + 1] === "/") {
      index += 2;
      while (index < source.length && source[index] !== "\n") index += 1;
      continue;
    }
    if (character === "/" && source[index + 1] === "*") {
      index += 2;
      while (index < source.length && !(source[index] === "*" && source[index + 1] === "/")) index += 1;
      index = Math.min(source.length, index + 2);
      continue;
    }
    if (character === "{") depth += 1;
    else if (character === "}") {
      depth -= 1;
      if (depth === 0) return index + 1;
    }
    index += 1;
  }
  return source.length;
}

function scanJsRegex(source, start) {
  let index = start + 1;
  let inClass = false;
  while (index < source.length) {
    const character = source[index];
    if (character === "\\") {
      index += 2;
      continue;
    }
    if (character === "\n" || character === "\r") return start;
    if (character === "[") inClass = true;
    else if (character === "]") inClass = false;
    else if (character === "/" && !inClass) {
      index += 1;
      while (index < source.length && /[A-Za-z]/.test(source[index])) index += 1;
      return index;
    }
    index += 1;
  }
  return start;
}

function scanJsNumber(source, start) {
  let index = start;
  if (source[index] === "0" && /[xXbBoO]/.test(source[index + 1] ?? "")) {
    index += 2;
    while (index < source.length && /[0-9A-Fa-f_]/.test(source[index])) index += 1;
    return index;
  }
  while (index < source.length && /[0-9_]/.test(source[index])) index += 1;
  if (source[index] === ".") {
    index += 1;
    while (index < source.length && /[0-9_]/.test(source[index])) index += 1;
  }
  if (/[eE]/.test(source[index] ?? "")) {
    index += 1;
    if (/[+-]/.test(source[index] ?? "")) index += 1;
    while (index < source.length && /[0-9]/.test(source[index])) index += 1;
  }
  return index > start ? index : start + 1;
}

function regexAllowed(previous) {
  if (!previous) return true;
  if (previous.type === "punct") {
    return previous.value !== ")" && previous.value !== "]" && previous.value !== "}" && previous.value !== "++" && previous.value !== "--";
  }
  if (previous.type === "word") return REGEX_PREFIX_WORDS.has(previous.value);
  return false;
}

function matchingParen(tokens, openIndex) {
  let depth = 0;
  for (let index = openIndex; index < tokens.length; index += 1) {
    const punctuation = punctOf(tokens[index]);
    if (punctuation === "(") depth += 1;
    else if (punctuation === ")") {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

/** Token spans for each call argument, split on top-level commas. */
function argumentSpans(tokens, openIndex) {
  const spans = [];
  let depth = 0;
  let start = openIndex + 1;
  for (let index = openIndex + 1; index < tokens.length; index += 1) {
    const punctuation = punctOf(tokens[index]);
    if (punctuation === "(" || punctuation === "[" || punctuation === "{") {
      depth += 1;
      continue;
    }
    if (punctuation === ")" || punctuation === "]" || punctuation === "}") {
      if (depth === 0) {
        if (punctuation === ")") spans.push([start, index]);
        return spans;
      }
      depth -= 1;
      continue;
    }
    if (punctuation === "," && depth === 0) {
      spans.push([start, index]);
      start = index + 1;
    }
  }
  spans.push([start, tokens.length]);
  return spans;
}

function literalArgument(tokens, openIndex, argumentIndex) {
  const span = argumentSpans(tokens, openIndex)[argumentIndex];
  if (!span || span[1] - span[0] !== 1) return null;
  const token = tokens[span[0]];
  if (token.type === "string") return token.value;
  if (token.type === "template" && token.parts.length === 1) return token.parts[0];
  return null;
}

function memberReceiver(tokens, index) {
  const separator = punctOf(tokens[index - 1]);
  if (separator !== "." && separator !== "?.") return null;
  const receiver = tokens[index - 2];
  return receiver && receiver.type === "word" ? receiver.value : null;
}

function hasNewBefore(tokens, index) {
  let cursor = index - 1;
  while (cursor >= 1 && punctOf(tokens[cursor]) === "." && tokens[cursor - 1].type === "word") cursor -= 2;
  return cursor >= 0 && tokens[cursor].type === "word" && tokens[cursor].value === "new";
}

/** `function eval() {}` and `{ eval() {} }` are declarations, not calls. */
function isDefinition(tokens, index, openIndex) {
  const previous = tokens[index - 1];
  if (previous && previous.type === "word" && (previous.value === "function" || previous.value === "class")) return true;
  const previousPunctuation = punctOf(previous);
  if (previousPunctuation === "." || previousPunctuation === "?.") return false;
  const close = matchingParen(tokens, openIndex);
  return close !== -1 && punctOf(tokens[close + 1]) === "{";
}

/** True when a token can continue the expression on the next line. */
function continuesExpression(token) {
  if (token.type === "punct") return EXPRESSION_CONTINUATIONS.has(token.value);
  if (token.type === "word") return token.value === "instanceof" || token.value === "in";
  return false;
}

/** True when the token cannot finish an expression by itself. */
function needsRightOperand(token) {
  if (token.type === "word") return OPERATOR_WORDS.has(token.value);
  if (token.type === "punct") return !EXPRESSION_ENDINGS.has(token.value);
  return false;
}

/**
 * Index one past the last token of the expression that starts after
 * `operatorIndex` (an `=` or a `:`). It ends at a `;`, at a closing bracket of
 * an enclosing construct, at a top-level `,` when `stopAtComma` is set, and at
 * a line break that neither side continues.
 */
function expressionEnd(source, tokens, operatorIndex, stopAtComma = false) {
  let depth = 0;
  let previous = tokens[operatorIndex];
  let cursor = operatorIndex + 1;
  for (; cursor < tokens.length; cursor += 1) {
    const token = tokens[cursor];
    const punctuation = punctOf(token);

    if (depth === 0 && cursor > operatorIndex + 1 && source.slice(previous.end, token.start).includes("\n")) {
      if (!continuesExpression(token) && !needsRightOperand(previous)) break;
    }
    if (punctuation === "(" || punctuation === "[" || punctuation === "{") {
      depth += 1;
    } else if (punctuation === ")" || punctuation === "]" || punctuation === "}") {
      if (depth === 0) break;
      depth -= 1;
    } else if (depth === 0 && (punctuation === ";" || (stopAtComma && punctuation === ","))) {
      break;
    }
    previous = token;
  }
  return cursor;
}

/**
 * The one step of indirection: every name a file binds to an expression that
 * contains a remote URL literal.
 *
 * @returns {{ local: Map<string, object[]>, exported: Map<string, object[]> }}
 *   name → `{ name, file, token }` per literal; `exported` holds the subset
 *   declared as `export const|let|var`.
 */
function collectBindings(source, streams, file) {
  const local = new Map();
  const exported = new Map();
  const bind = (map, name, token) => {
    const list = map.get(name) ?? [];
    list.push({ name, file, token });
    map.set(name, list);
  };
  for (const tokens of streams) {
    for (let index = 0; index < tokens.length; index += 1) {
      const token = tokens[index];
      if (token.type !== "word") continue;
      const operator = punctOf(tokens[index + 1]);
      let end;
      if (operator === "=") {
        end = expressionEnd(source, tokens, index + 1);
      } else if (operator === ":" && (punctOf(tokens[index - 1]) === "{" || punctOf(tokens[index - 1]) === ",")) {
        end = expressionEnd(source, tokens, index + 1, true);
      } else {
        continue;
      }
      const declaration = tokens[index - 1];
      const isExport =
        operator === "=" &&
        declaration?.type === "word" &&
        (declaration.value === "const" || declaration.value === "let" || declaration.value === "var") &&
        tokens[index - 2]?.type === "word" &&
        tokens[index - 2].value === "export";
      for (let cursor = index + 2; cursor < end; cursor += 1) {
        const literal = tokens[cursor];
        if (!isStringLike(literal) || !literalHasRemote(literal)) continue;
        bind(local, token.value, literal);
        if (isExport) bind(exported, token.value, literal);
      }
    }
  }
  return { local, exported };
}

/** The load position an assignment writes to, or null. */
function assignmentSink(tokens, index) {
  const previous = tokens[index - 1];
  const before = punctOf(tokens[index - 2]);
  if (!previous || previous.type !== "word") return null;
  const name = previous.value;
  if (before === "." || before === "?.") {
    const receiver = tokens[index - 3];
    const receiverName = receiver && receiver.type === "word" ? receiver.value : null;
    if (name === "href" && receiverName === "location") return { context: "JS location.href assignment", kind: "url" };
    if (name === "location") return { context: "JS location assignment", kind: "url" };
    if (LOAD_PROPERTIES.has(name)) return { context: `JS element ${name} assignment`, kind: "url" };
    if (MARKUP_PROPERTIES.has(name)) return { context: `JS ${name} assignment`, kind: "html" };
    if (name === "cssText" || name === "style" || receiverName === "style") {
      return { context: `JS style ${name} assignment`, kind: "css" };
    }
    return null;
  }
  if (name === "location") return { context: "JS location assignment", kind: "url" };
  return null;
}

function scanJs(source, file, options = {}) {
  const prefix = options.prefix ?? "";
  const { lineOf } = lineContext(source, options);
  const streams = jsStreams(source, 0, source.length);
  const bindings = collectBindings(source, streams, file).local;
  const exports = options.exports ?? new Map();
  const findings = [];
  let tokens = streams[0];

  const addRemote = (token, context, url) => {
    findings.push({
      rule: REMOTE_RULE,
      file,
      message: `${prefix}${context}: remote URL ${url} (line ${lineOf(token.start)})`,
    });
  };
  const addNetwork = (token, context, why = "network API") => {
    findings.push({
      rule: NETWORK_RULE,
      file,
      message: `${prefix}${context}: ${why} (line ${lineOf(token.start)})`,
    });
  };
  const addDynamic = (token, context) => {
    findings.push({
      rule: DYNAMIC_RULE,
      file,
      message: `${prefix}${context}: dynamic code (line ${lineOf(token.start)})`,
    });
  };

  /** Bindings of a name: this file's, else the ones other packaged files export. */
  const boundTo = (name) => {
    const own = bindings.get(name);
    if (own) return own;
    return (exports.get(name) ?? []).filter((entry) => entry.file !== file);
  };

  /** Reports what one literal loads in a position of `kind`; returns the finding count. */
  const emitLiteral = (literal, at, context, kind, entry = null) => {
    const through = entry
      ? ` through ${entry.name}${entry.file && entry.file !== file ? ` (exported by ${entry.file})` : ""}`
      : "";
    if (kind === "url") {
      const urls = tokenUrls(literal);
      for (const url of urls) addRemote(at, `${context}${through}`, url);
      return urls.length;
    }
    const nested = { prefix: `${prefix}${context}${through}: `, line: lineOf(at.start), exports: options.exports };
    const found = kind === "html" ? scanHtml(literalText(literal), file, nested) : scanCss(literalText(literal), file, nested);
    findings.push(...found);
    return found.length;
  };

  /** Scans the tokens `[start, end)` of a load position: literals, then bound names. */
  const emitSpan = (context, start, end, kind = "url") => {
    let count = 0;
    // `CONFIG.api` reaches one literal through two names; report it once.
    const reported = new Set();
    for (let cursor = start; cursor < end; cursor += 1) {
      const token = tokens[cursor];
      if (isStringLike(token)) {
        count += emitLiteral(token, token, context, kind);
      } else if (token.type === "word" && punctOf(tokens[cursor + 1]) !== ":") {
        for (const entry of boundTo(token.value)) {
          if (reported.has(entry.token)) continue;
          reported.add(entry.token);
          count += emitLiteral(entry.token, token, context, kind, entry);
        }
      }
    }
    return count;
  };
  const emitArgument = (context, openIndex, argumentIndex, kind = "url") => {
    const spans = argumentSpans(tokens, openIndex);
    const selected = argumentIndex === "all" ? spans : spans[argumentIndex] ? [spans[argumentIndex]] : [];
    let count = 0;
    for (const [start, end] of selected) count += emitSpan(context, start, end, kind);
    return count;
  };
  /** True when every argument of the call is one interpolation-free string literal. */
  const literalArguments = (openIndex) => {
    const spans = argumentSpans(tokens, openIndex).filter(([start, end]) => end > start);
    return spans.length > 0 && spans.every((_, position) => literalArgument(tokens, openIndex, position) !== null);
  };

  const handleImport = (index) => {
    const next = tokens[index + 1];
    const nextPunct = punctOf(next);
    if (nextPunct === "(") {
      const count = emitArgument("JS dynamic import()", index + 1, 0);
      if (count === 0 && !literalArguments(index + 1)) {
        addNetwork(tokens[index], "JS dynamic import()", "the specifier is not a string literal");
      }
      return;
    }
    if (nextPunct === "." || nextPunct === ":") return;
    if (isStringLike(next)) {
      emitSpan("JS static import", index + 1, index + 2);
      return;
    }
    let depth = 0;
    for (let cursor = index + 1; cursor < tokens.length; cursor += 1) {
      const token = tokens[cursor];
      const punctuation = punctOf(token);
      if (punctuation === "(" || punctuation === "[" || punctuation === "{") {
        depth += 1;
        continue;
      }
      if (punctuation === ")" || punctuation === "]" || punctuation === "}") {
        if (depth > 0) depth -= 1;
        continue;
      }
      if (punctuation === ";" && depth === 0) return;
      if (depth === 0 && cursor > index + 1 && token.type === "word" && (token.value === "import" || token.value === "export")) {
        return;
      }
      if (depth === 0 && token.type === "word" && token.value === "from" && isStringLike(tokens[cursor + 1])) {
        emitSpan("JS static import", cursor + 1, cursor + 2);
        return;
      }
    }
  };

  const handleExport = (index) => {
    if (punctOf(tokens[index + 1]) === ":") return;
    let depth = 0;
    for (let cursor = index + 1; cursor < tokens.length; cursor += 1) {
      const token = tokens[cursor];
      const punctuation = punctOf(token);
      if (punctuation === "(" || punctuation === "[" || punctuation === "{") {
        depth += 1;
        continue;
      }
      if (punctuation === ")" || punctuation === "]" || punctuation === "}") {
        if (depth > 0) depth -= 1;
        continue;
      }
      if (punctuation === ";" && depth === 0) return;
      if (depth === 0 && cursor > index + 1 && token.type === "word" && (token.value === "import" || token.value === "export")) {
        return;
      }
      if (depth === 0 && token.type === "word" && token.value === "from" && isStringLike(tokens[cursor + 1])) {
        emitSpan("JS export-from", cursor + 1, cursor + 2);
        return;
      }
    }
  };

  const handleOpen = (index) => {
    const receiver = memberReceiver(tokens, index);
    if (receiver === null) {
      emitArgument("JS window.open()", index + 1, 0);
      return;
    }
    const method = literalArgument(tokens, index + 1, 0);
    if (method && HTTP_METHODS.has(method.trim().toUpperCase())) {
      emitArgument("JS XMLHttpRequest.open()", index + 1, 1);
      return;
    }
    if (WINDOW_OPEN_RECEIVERS.has(receiver)) emitArgument("JS window.open()", index + 1, 0);
  };

  const handleSetAttribute = (index) => {
    const namespaced = tokens[index].value === "setAttributeNS";
    const name = literalArgument(tokens, index + 1, namespaced ? 1 : 0);
    if (!name) return;
    const trimmed = name.trim();
    const lower = trimmed.toLowerCase();
    const kind = lower === "style" ? "css" : lower === "srcdoc" ? "html" : HTML_LOAD_ATTRS.has(lower) ? "url" : null;
    if (!kind) return;
    emitArgument(`JS setAttribute("${trimmed}")`, index + 1, namespaced ? 2 : 1, kind);
  };

  const handleEval = (index, isMember, isCall) => {
    const token = tokens[index];
    const previous = tokens[index - 1];
    if (previous?.type === "word" && (previous.value === "function" || previous.value === "class")) return;
    if (isCall) {
      if (!isDefinition(tokens, index, index + 1)) addDynamic(token, "JS eval()");
      return;
    }
    if (isMember) {
      const receiver = memberReceiver(tokens, index);
      if (receiver !== null && GLOBAL_RECEIVERS.has(receiver)) addDynamic(token, "JS eval reference");
      return;
    }
    // `{ eval: … }` is a property name, not a reference to the global.
    if (punctOf(tokens[index + 1]) === ":") return;
    addDynamic(token, "JS eval reference");
  };

  const scanCalls = () => {
    for (let index = 0; index < tokens.length; index += 1) {
      const token = tokens[index];
      if (token.type !== "word") continue;
      const value = token.value;
      const before = punctOf(tokens[index - 1]);
      const isMember = before === "." || before === "?.";
      const isCall = punctOf(tokens[index + 1]) === "(";

      if (value === "import") {
        if (!isMember) handleImport(index);
        continue;
      }
      if (value === "export") {
        if (!isMember) handleExport(index);
        continue;
      }
      if (value === "eval") {
        handleEval(index, isMember, isCall);
        continue;
      }
      if (NETWORK_CONSTRUCTORS.has(value) && hasNewBefore(tokens, index)) {
        const count = isCall ? emitArgument(`JS ${value}()`, index + 1, 0) : 0;
        if (count === 0) addNetwork(token, `JS new ${value}()`);
        continue;
      }
      if (!isCall) continue;
      // `function fetch(url) {}` and `{ fetch(url) {} }` are declarations, not calls.
      if (isDefinition(tokens, index, index + 1)) continue;
      const receiver = isMember ? memberReceiver(tokens, index) : null;

      if (value === "Function") {
        addDynamic(token, hasNewBefore(tokens, index) ? "JS new Function()" : "JS Function()");
      } else if (STRING_TIMERS.has(value)) {
        const first = argumentSpans(tokens, index + 1)[0];
        if (first && first[1] > first[0] && isStringLike(tokens[first[0]])) addDynamic(token, `JS ${value}(string)`);
      } else if (value === "fetch") {
        const count = emitArgument("JS fetch()", index + 1, 0);
        if (count === 0 && (!isMember || GLOBAL_RECEIVERS.has(receiver))) addNetwork(token, "JS fetch()");
      } else if (value === "sendBeacon") {
        const count = emitArgument("JS navigator.sendBeacon()", index + 1, 0);
        if (count === 0 && (!isMember || receiver === "navigator")) addNetwork(token, "JS navigator.sendBeacon()");
      } else if (value === "importScripts") {
        const count = emitArgument("JS importScripts()", index + 1, "all");
        if (count === 0 && !literalArguments(index + 1)) {
          addNetwork(token, "JS importScripts()", "the specifier is not a string literal");
        }
      } else if (value === "addModule") {
        if (isMember) emitArgument("JS worklet.addModule()", index + 1, 0);
      } else if (value === "register") {
        if (receiver === "serviceWorker") emitArgument("JS serviceWorker.register()", index + 1, 0);
      } else if (value === "assign" || value === "replace") {
        if (receiver === "location") emitArgument(`JS location.${value}()`, index + 1, 0);
      } else if (value === "open") {
        handleOpen(index);
      } else if (value === "setAttribute" || value === "setAttributeNS") {
        handleSetAttribute(index);
      } else if (value === "setUninstallURL") {
        emitArgument("JS runtime.setUninstallURL()", index + 1, 0);
      } else if ((value === "create" || value === "update") && receiver === "tabs") {
        emitArgument(`JS tabs.${value}()`, index + 1, "all");
      } else if (value === "create" && receiver === "windows") {
        emitArgument("JS windows.create()", index + 1, "all");
      } else if (value === "download" && receiver === "downloads") {
        emitArgument("JS downloads.download()", index + 1, "all");
      } else if (URL_CONSTRUCTORS.has(value)) {
        emitArgument(`JS ${value}()`, index + 1, 0);
      } else if (value === "FontFace") {
        emitArgument("JS FontFace()", index + 1, 1, "css");
      } else if (value === "insertAdjacentHTML") {
        emitArgument("JS insertAdjacentHTML()", index + 1, 1, "html");
      } else if (value === "setHTMLUnsafe" || value === "createContextualFragment") {
        emitArgument(`JS ${value}()`, index + 1, 0, "html");
      } else if ((value === "write" || value === "writeln") && receiver === "document") {
        emitArgument(`JS document.${value}()`, index + 1, "all", "html");
      } else if (value === "insertRule" || value === "replaceSync") {
        if (isMember) emitArgument(`JS ${value}()`, index + 1, 0, "css");
      } else if (value === "setProperty") {
        if (isMember) emitArgument("JS style.setProperty()", index + 1, 1, "css");
      }
    }
  };

  const scanAssignments = () => {
    for (let index = 0; index < tokens.length; index += 1) {
      const token = tokens[index];
      if (token.type !== "punct" || !ASSIGNMENT_OPERATORS.has(token.value)) continue;
      const sink = assignmentSink(tokens, index);
      if (!sink) continue;
      emitSpan(sink.context, index + 1, expressionEnd(source, tokens, index), sink.kind);
    }
  };

  for (const stream of streams) {
    tokens = stream;
    scanCalls();
    scanAssignments();
  }
  return findings;
}

// ---------------------------------------------------------------------------
// HTML

function scanHtml(source, file, options = {}) {
  const prefix = options.prefix ?? "";
  const lines = lineContext(source, options);
  const findings = [];

  const addRemote = (offset, context, url) => {
    findings.push({
      rule: REMOTE_RULE,
      file,
      message: `${prefix}${context}: remote URL ${url} (line ${lines.lineOf(offset)})`,
    });
  };

  let index = 0;
  while (index < source.length) {
    const open = source.indexOf("<", index);
    if (open === -1) break;

    if (source.startsWith("<!--", open)) {
      const end = source.indexOf("-->", open + 4);
      index = end === -1 ? source.length : end + 3;
      continue;
    }
    if (source.startsWith("<![CDATA[", open)) {
      const end = source.indexOf("]]>", open + 9);
      index = end === -1 ? source.length : end + 3;
      continue;
    }
    if (source.startsWith("<!", open) || source.startsWith("<?", open)) {
      const end = source.indexOf(">", open + 2);
      index = end === -1 ? source.length : end + 1;
      // A doctype's public and system identifiers are names, not loads; an
      // `<?xml-stylesheet href=…?>` processing instruction is a stylesheet link.
      if (/^<\?xml-stylesheet[\s?]/i.test(source.slice(open, open + 18))) {
        for (const url of findRemoteUrls(source.slice(open, index))) addRemote(open, "XML <?xml-stylesheet?>", url);
      }
      continue;
    }

    let cursor = open + 1;
    let closing = false;
    if (source[cursor] === "/") {
      closing = true;
      cursor += 1;
    }
    if (!/[A-Za-z]/.test(source[cursor] ?? "")) {
      index = open + 1;
      continue;
    }

    const nameStart = cursor;
    while (cursor < source.length && /[A-Za-z0-9:-]/.test(source[cursor])) cursor += 1;
    const tagName = source.slice(nameStart, cursor);
    const tagLower = tagName.toLowerCase();
    const attributes = [];
    let tagEnd = source.length;

    while (cursor < source.length) {
      while (cursor < source.length && /\s/.test(source[cursor])) cursor += 1;
      if (cursor >= source.length) break;
      if (source[cursor] === ">") {
        cursor += 1;
        tagEnd = cursor;
        break;
      }
      if (source[cursor] === "/" && source[cursor + 1] === ">") {
        cursor += 2;
        tagEnd = cursor;
        break;
      }
      if (source[cursor] === "/") {
        cursor += 1;
        continue;
      }

      const attributeStart = cursor;
      while (cursor < source.length && !/[\s=>/]/.test(source[cursor])) cursor += 1;
      const attributeName = source.slice(attributeStart, cursor);
      if (attributeName === "") {
        cursor += 1;
        continue;
      }

      let value = null;
      let valueStart = cursor;
      let probe = cursor;
      while (probe < source.length && /\s/.test(source[probe])) probe += 1;
      if (source[probe] === "=") {
        probe += 1;
        while (probe < source.length && /\s/.test(source[probe])) probe += 1;
        if (source[probe] === '"' || source[probe] === "'") {
          const quote = source[probe];
          valueStart = probe + 1;
          const valueEnd = source.indexOf(quote, probe + 1);
          if (valueEnd === -1) {
            value = source.slice(probe + 1);
            cursor = source.length;
          } else {
            value = source.slice(probe + 1, valueEnd);
            cursor = valueEnd + 1;
          }
        } else {
          valueStart = probe;
          let valueEnd = probe;
          while (valueEnd < source.length && !/[\s>]/.test(source[valueEnd])) valueEnd += 1;
          value = source.slice(probe, valueEnd);
          cursor = valueEnd;
        }
      } else {
        cursor = probe;
      }

      attributes.push({
        name: attributeName,
        lower: attributeName.toLowerCase(),
        value,
        start: attributeStart,
        valueStart,
      });
    }

    if (!closing) {
      for (const attribute of attributes) {
        if (attribute.value === null) continue;
        if (HTML_LOAD_ATTRS.has(attribute.lower)) {
          for (const url of findTargetUrls(attribute.value)) {
            addRemote(attribute.start, `HTML <${tagName} ${attribute.name}>`, url);
          }
        }
        if (attribute.value.trim() === "") continue;
        const nested = lines.nested(attribute.valueStart);
        if (attribute.lower === "style") {
          findings.push(...scanCss(attribute.value, file, { ...nested, prefix: `${prefix}HTML style attribute: ` }));
        } else if (attribute.lower === "srcdoc") {
          findings.push(
            ...scanHtml(attribute.value, file, {
              ...nested,
              prefix: `${prefix}HTML srcdoc attribute: `,
              exports: options.exports,
            }),
          );
        } else if (attribute.lower.startsWith("on")) {
          findings.push(
            ...scanJs(attribute.value, file, {
              ...nested,
              prefix: `${prefix}HTML ${attribute.name} attribute: `,
              exports: options.exports,
            }),
          );
        }
      }

      if (tagLower === "meta") {
        const httpEquiv = attributeValue(attributes, "http-equiv");
        const content = attributeValue(attributes, "content");
        if (httpEquiv && httpEquiv.trim().toLowerCase() === "refresh" && content && /\burl\s*=/i.test(content)) {
          const contentAttribute = attributes.find((attribute) => attribute.lower === "content");
          for (const url of findRemoteUrls(content)) {
            addRemote(contentAttribute.start, 'HTML <meta http-equiv="refresh">', url);
          }
        }
      }

      if (tagLower === "script" || tagLower === "style") {
        const contentStart = tagEnd;
        const close = findRawTextEnd(source, tagLower, contentStart);
        const contentEnd = close === -1 ? source.length : close;
        if (tagLower === "script") {
          const hasSource = attributes.some((attribute) => attribute.lower === "src");
          if (!hasSource && isJavaScriptType(attributeValue(attributes, "type"))) {
            findings.push(
              ...scanJs(source.slice(contentStart, contentEnd), file, {
                ...lines.nested(contentStart),
                prefix: `${prefix}HTML inline <script>: `,
                exports: options.exports,
              }),
            );
          }
        } else if (isCssType(attributeValue(attributes, "type"))) {
          findings.push(
            ...scanCss(source.slice(contentStart, contentEnd), file, {
              ...lines.nested(contentStart),
              prefix: `${prefix}HTML inline <style>: `,
            }),
          );
        }
        index = contentEnd;
        continue;
      }

      if (RAW_TEXT_TAGS.has(tagLower)) {
        const close = findRawTextEnd(source, tagLower, tagEnd);
        index = close === -1 ? source.length : close;
        continue;
      }
    }

    index = tagEnd;
  }

  return findings;
}

function attributeValue(attributes, name) {
  for (const attribute of attributes) {
    if (attribute.lower === name && attribute.value !== null) return attribute.value;
  }
  return null;
}

function isJavaScriptType(value) {
  if (value === null) return true;
  const type = value.split(";")[0].trim().toLowerCase();
  return type === "" || JS_TYPES.has(type);
}

function isCssType(value) {
  if (value === null) return true;
  return value.split(";")[0].trim().toLowerCase() === "text/css";
}

function findRawTextEnd(source, tagName, from) {
  const needle = `</${tagName}`;
  for (let index = from; index <= source.length - needle.length; index += 1) {
    if (source[index] !== "<") continue;
    if (source.slice(index, index + needle.length).toLowerCase() !== needle) continue;
    const after = source[index + needle.length] ?? "";
    if (after === "" || after === ">" || after === "/" || /\s/.test(after)) return index;
  }
  return -1;
}

// ---------------------------------------------------------------------------
// CSS

function scanCss(source, file, options = {}) {
  const prefix = options.prefix ?? "";
  const { lineOf } = lineContext(source, options);
  const findings = [];

  const addRemote = (offset, context, url) => {
    findings.push({
      rule: REMOTE_RULE,
      file,
      message: `${prefix}${context}: remote URL ${url} (line ${lineOf(offset)})`,
    });
  };

  let index = 0;
  while (index < source.length) {
    const character = source[index];
    if (character === "/" && source[index + 1] === "*") {
      index = skipCssComment(source, index);
      continue;
    }
    if (character === '"' || character === "'") {
      index = readCssString(source, index).end;
      continue;
    }
    if (character === "@") {
      let end = index + 1;
      while (end < source.length && isCssIdentPart(source[end])) end += 1;
      const name = source.slice(index + 1, end).toLowerCase();
      if (name === "import") {
        index = scanCssImport(source, index, end, addRemote);
        continue;
      }
      if (name === "namespace") {
        // `@namespace url(http://www.w3.org/1999/xhtml)` names a namespace; nothing is fetched.
        while (end < source.length && source[end] !== ";" && source[end] !== "{") end += 1;
      }
      index = end;
      continue;
    }
    if (isCssIdentStart(character)) {
      let end = index;
      while (end < source.length && isCssIdentPart(source[end])) end += 1;
      const name = source.slice(index, end).toLowerCase();
      if (name === "url") {
        const open = skipCssTrivia(source, end);
        if (source[open] === "(") {
          const parsed = parseCssUrl(source, open);
          for (const url of findTargetUrls(unescapeSlashes(parsed.value))) addRemote(index, "CSS url()", url);
          index = parsed.end;
          continue;
        }
      }
      if (name === "image-set" || name === "-webkit-image-set") {
        // A bare string inside image-set() is a URL, exactly like url("…").
        let cursor = skipCssTrivia(source, end);
        if (source[cursor] === "(") {
          let depth = 0;
          for (; cursor < source.length; cursor += 1) {
            const inner = source[cursor];
            if (inner === "(") depth += 1;
            else if (inner === ")") {
              depth -= 1;
              if (depth === 0) break;
            } else if (inner === '"' || inner === "'") {
              const string = readCssString(source, cursor);
              for (const url of findTargetUrls(unescapeSlashes(string.value))) addRemote(cursor, "CSS image-set()", url);
              cursor = string.end - 1;
            } else if (/[uU]/.test(inner) && /^url\(/i.test(source.slice(cursor, cursor + 4))) {
              const parsed = parseCssUrl(source, cursor + 3);
              for (const url of findTargetUrls(unescapeSlashes(parsed.value))) addRemote(cursor, "CSS url()", url);
              cursor = parsed.end - 1;
            }
          }
          index = cursor + 1;
          continue;
        }
      }
      index = end;
      continue;
    }
    index += 1;
  }

  return findings;
}

function scanCssImport(source, atIndex, nameEnd, addRemote) {
  let cursor = skipCssTrivia(source, nameEnd);
  let end = cursor;
  let context = "CSS @import";
  let urls = [];

  if (source[cursor] === '"' || source[cursor] === "'") {
    const string = readCssString(source, cursor);
    urls = findTargetUrls(unescapeSlashes(string.value));
    end = string.end;
  } else {
    let identEnd = cursor;
    while (identEnd < source.length && isCssIdentPart(source[identEnd])) identEnd += 1;
    if (source.slice(cursor, identEnd).toLowerCase() === "url") {
      const open = skipCssTrivia(source, identEnd);
      if (source[open] === "(") {
        const parsed = parseCssUrl(source, open);
        urls = findTargetUrls(unescapeSlashes(parsed.value));
        end = parsed.end;
        context = "CSS @import url()";
      }
    }
  }

  if (urls.length === 0 && end === cursor) {
    let preludeEnd = cursor;
    while (preludeEnd < source.length && !/[;{}]/.test(source[preludeEnd])) preludeEnd += 1;
    urls = findRemoteUrls(unescapeSlashes(source.slice(cursor, preludeEnd)));
    end = preludeEnd;
  }

  for (const url of urls) addRemote(atIndex, context, url);
  return end > atIndex ? end : atIndex + 1;
}

function parseCssUrl(source, openIndex) {
  let cursor = skipCssTrivia(source, openIndex + 1);
  let value = "";
  if (source[cursor] === '"' || source[cursor] === "'") {
    const string = readCssString(source, cursor);
    value = string.value;
    cursor = string.end;
  } else {
    const start = cursor;
    while (cursor < source.length && source[cursor] !== ")") cursor += 1;
    value = source.slice(start, cursor).trim();
  }
  cursor = skipCssTrivia(source, cursor);
  if (source[cursor] === ")") cursor += 1;
  return { value, end: cursor };
}

function readCssString(source, start) {
  const quote = source[start];
  let index = start + 1;
  while (index < source.length) {
    const character = source[index];
    if (character === "\\") {
      index += 2;
      continue;
    }
    if (character === quote) return { value: source.slice(start + 1, index), end: index + 1 };
    if (character === "\n" || character === "\r") return { value: source.slice(start + 1, index), end: index };
    index += 1;
  }
  return { value: source.slice(start + 1), end: source.length };
}

function skipCssComment(source, start) {
  const end = source.indexOf("*/", start + 2);
  return end === -1 ? source.length : end + 2;
}

function skipCssTrivia(source, start) {
  let index = start;
  while (index < source.length) {
    if (/\s/.test(source[index])) {
      index += 1;
      continue;
    }
    if (source[index] === "/" && source[index + 1] === "*") {
      index = skipCssComment(source, index);
      continue;
    }
    break;
  }
  return index;
}

function isCssIdentStart(character) {
  return /[A-Za-z_-]/.test(character);
}

function isCssIdentPart(character) {
  return /[A-Za-z0-9_-]/.test(character);
}
