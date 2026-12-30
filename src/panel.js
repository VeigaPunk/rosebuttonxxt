// The single page used by Chromium's side panel, Firefox's sidebar and Firefox for Android's
// full tab. State lives in the background/session storage; this entry only wires it to UI.
import * as color from "./color/index.js";
import * as font from "./font/index.js";
import { KEY } from "./lib/messages.js";
import { createPanelApi } from "./ui/extension-api.js";
import { renderEmpty, renderOffState, renderResult } from "./ui/render.js";

const api = createPanelApi();
const core = {
  formatAll: color.formatAll,
  fromRgba8: color.fromRgba8,
  parseColor: color.parseColor,
  formatFontAll: font.formatFontAll,
};

function mount(selector) {
  const element = document.querySelector(selector);
  if (!element) throw new Error(`panel.html is missing ${selector}`);
  return element;
}

const resultRoot = mount("[data-result]");
const toggle = mount("[data-picker-toggle]");
const switchWord = mount("[data-switch-word]");
const statusLine = mount("[data-panel-status]");
const announcer = mount("[data-announce]");
const shortcutHelp = mount("[data-shortcut-help]");
// The most-used rows have their own compact section; every complete family starts folded.
const openFamilies = new Set();

let state = { on: false, tabId: null, surface: "", reason: "Reading the picker state…" };
let stateError = false;
let lastResult = null;
let shortcut = "";
let stateRevision = 0;
let resultRevision = 0;

function messageOf(error) {
  return error instanceof Error ? error.message : String(error);
}

function announce(text) {
  // Changing the same live region, rather than adding nodes, also announces repeated results.
  announcer.textContent = text;
}

function renderOptions() {
  return {
    document,
    clipboard: navigator.clipboard,
    announce,
    openFamilies,
    shortcut,
    surface: state.surface,
  };
}

function render() {
  toggle.checked = state.on === true;
  switchWord.textContent = state.on ? "On" : "Off";
  document.body.setAttribute("data-picker-state", state.on ? "on" : "off");
  statusLine.textContent = state.on && !stateError
    ? "On for this tab. Select text and click for its font, or click a pixel for its color."
    : (state.reason || "Off for this tab.");
  statusLine.setAttribute("data-tone", stateError ? "bad" : state.on ? "on" : "off");
  shortcutHelp.textContent = state.surface === "tab"
    ? "Use the switch above or Browser menu → Extensions → rosebutton on the page's tab to toggle the picker."
    : shortcut ? `Toolbar or ${shortcut} also toggles this tab.` : "The toolbar button also toggles this tab.";

  const children = [];
  if (!state.on) children.push(renderOffState(state, shortcut, renderOptions()));
  if (lastResult) children.push(renderResult(lastResult, core, renderOptions()));
  else if (state.on) children.push(renderEmpty(renderOptions()));
  resultRoot.replaceChildren(...children);
}

function announceResult() {
  if (!lastResult) return;
  const headline = resultRoot.querySelector(".hero-value, .rendered-family, [data-error]")?.textContent ?? "";
  announce(`${lastResult.kind === "font" ? "Font" : lastResult.kind === "pixel" ? "Pixel" : "Error"} result: ${headline}`);
}

async function refreshState() {
  const revision = ++stateRevision;
  try {
    const next = await api.getState();
    if (!next || typeof next.on !== "boolean") throw new Error(next?.message || "The background could not complete the request.");
    if (revision !== stateRevision) return;
    // An unchanged state (for example a window refocus) keeps the current result nodes and focus.
    if (
      !stateError &&
      next.on === state.on &&
      next.tabId === state.tabId &&
      next.surface === state.surface &&
      next.reason === state.reason
    ) return;
    state = next;
    stateError = false;
    render();
  } catch (error) {
    if (revision !== stateRevision) return;
    state = {
      ...state,
      reason: `Cannot read this tab's picker state: ${messageOf(error)}`,
    };
    stateError = true;
    render();
    announce(state.reason);
  }
}

async function readStoredResult() {
  const revision = resultRevision;
  try {
    const stored = await api.readSession();
    // KEY.STATE is read here as well as observed below; get-state remains authoritative for
    // the current window's active tab because the session value contains every injected tab.
    if (revision !== resultRevision) return;
    lastResult = stored[KEY.LAST] ?? null;
    render();
  } catch (error) {
    if (revision !== resultRevision) return;
    statusLine.textContent = `Cannot read the last result: ${messageOf(error)}`;
    statusLine.setAttribute("data-tone", "bad");
    announce(statusLine.textContent);
  }
}

toggle.addEventListener("change", () => {
  const on = toggle.checked;
  const revision = ++stateRevision;
  toggle.disabled = true;
  statusLine.textContent = on ? "Turning the picker on…" : "Turning the picker off…";
  api.setOn(on).then((next) => {
    if (!next || typeof next.on !== "boolean") throw new Error(next?.message || "The background could not complete the request.");
    if (revision !== stateRevision) return;
    state = next;
    stateError = false;
    render();
    announce(state.on ? "Picker on for this tab." : `Picker off. ${state.reason || ""}`);
  }).catch((error) => {
    if (revision !== stateRevision) return;
    state = {
      ...state,
      reason: `Cannot ${on ? "turn on" : "turn off"} the picker: ${messageOf(error)}`,
    };
    stateError = true;
    render();
    announce(state.reason);
  }).finally(() => {
    // A storage event can start a newer state refresh before this reply arrives; that must
    // not leave the only control disabled after the outstanding set-on operation settles.
    toggle.disabled = false;
  });
});

api.onSessionChanged((changes) => {
  if (Object.hasOwn(changes, KEY.LAST)) {
    resultRevision += 1;
    lastResult = changes[KEY.LAST].newValue ?? null;
    render();
    announceResult();
  }
  if (Object.hasOwn(changes, KEY.STATE)) void refreshState();
});

// A side panel/sidebar survives a tab switch. Storage events describe picker writes, but not
// an ordinary activation or focus change, so ask the background which tab is now in front.
api.onFrontTabChanged(() => {
  void refreshState();
});

void refreshState();
void readStoredResult();
void api.toggleShortcut().then((value) => {
  shortcut = value;
  if (shortcut) toggle.setAttribute("aria-keyshortcuts", shortcut);
  render();
}).catch((error) => {
  // Shortcut discovery is optional on Android; state and results remain fully usable.
  shortcutHelp.textContent = `Shortcut unavailable: ${messageOf(error)}`;
});
