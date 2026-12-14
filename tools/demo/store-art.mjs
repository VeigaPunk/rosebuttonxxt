// Store artwork rendered in Chromium, with the extension's own interface font.
//
// tools/capture-store.mjs calls these builders after it has captured the real page and side
// panel. Every image passed in is a 1:1 crop of those captures; these templates only place
// them, add the rosebutton mark and the marketing line. No image is redrawn or simulated.
//
// The pages are served from the capture script's loopback origin and link the bundled
// JetBrains Mono NL Nerd Font Mono from src/assets/fonts; nothing here requests the network.

const FONT_STACK = `"JetBrainsMonoNL Nerd Font Mono", ui-monospace, monospace`;

const BASE_CSS = `
  @font-face {
    font-family: "JetBrainsMonoNL Nerd Font Mono";
    src: url("/fonts/JetBrainsMonoNLNerdFontMono-Regular.woff2") format("woff2");
    font-style: normal;
    font-weight: 400;
    font-display: block;
  }
  @font-face {
    font-family: "JetBrainsMonoNL Nerd Font Mono";
    src: url("/fonts/JetBrainsMonoNLNerdFontMono-SemiBold.woff2") format("woff2");
    font-style: normal;
    font-weight: 600;
    font-display: block;
  }
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    background: #171114;
    color: #f7f0e7;
    font-family: ${FONT_STACK};
    -webkit-font-smoothing: antialiased;
    text-rendering: geometricPrecision;
    overflow: hidden;
  }
  .wordmark { display: flex; align-items: center; gap: 13px; }
  .wordmark .mark { display: block; color: #f43f5e; }
  .wordmark .mark-disc { fill: none; stroke: currentColor; stroke-width: 1.5; opacity: .45; }
  .wordmark .mark-dot { fill: currentColor; }
  .wordmark .mark-rose { fill: none; stroke: #171114; stroke-width: 1.1; stroke-linecap: round; }
  .wordmark .name { display: block; font-size: 23px; font-weight: 600; letter-spacing: -0.035em; line-height: 1; }
  .wordmark .sub {
    display: block;
    margin-top: 5px;
    font-size: 9px;
    font-weight: 400;
    letter-spacing: 0.24em;
    text-transform: uppercase;
    color: #b2a196;
  }
`;

/** The real mark from src/panel.html, at whatever pixel size the caller sets. */
function mark(size) {
  return `<svg class="mark" width="${size}" height="${size}" viewBox="0 0 32 32" aria-hidden="true">
      <circle class="mark-disc" cx="16" cy="16" r="12"/>
      <circle class="mark-dot" cx="16" cy="16" r="8"/>
      <path class="mark-rose" d="M16 10.4c1.7 1.3 2.6 3.2 2.6 5.7M16 10.4c-1.7 1.3-2.6 3.2-2.6 5.7M12.6 14.5c2-.5 4.8-.5 6.8 0"/>
    </svg>`;
}

function wordmark({ size = 30, className = "" } = {}) {
  return `<span class="wordmark ${className}">${mark(size)}<span><span class="name">rosebutton</span><span class="sub">fonts &amp; colors</span></span></span>`;
}

function documentFor({ width, height, css, body }) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>rosebutton store art</title>
<style>
  html, body { width: ${width}px; height: ${height}px; }
  ${BASE_CSS}
  ${css}
</style>
</head>
<body>${body}</body>
</html>`;
}

/**
 * The 1280x88 marketing bar placed above the two 1280x800 screenshots.
 * It is drawn in the interface font; the page and panel below it stay untouched.
 */
export function barHtml({ width, height, caption }) {
  const css = `
    .bar {
      position: relative;
      display: flex;
      align-items: center;
      justify-content: space-between;
      width: ${width}px;
      height: ${height}px;
      padding: 0 36px;
      background:
        radial-gradient(560px 150px at 8% 0%, rgba(244, 63, 94, 0.20), transparent 70%),
        linear-gradient(90deg, #171114 0%, #1d1418 56%, #171114 100%);
      border-bottom: 1px solid rgba(255, 255, 255, 0.10);
      overflow: hidden;
    }
    .bar::after {
      content: "";
      position: absolute;
      left: 0;
      right: 0;
      bottom: 0;
      height: 1px;
      background: linear-gradient(90deg, transparent, rgba(244, 63, 94, 0.55), transparent);
    }
    .caption {
      display: flex;
      align-items: center;
      gap: 11px;
      font-size: 13.5px;
      font-weight: 400;
      letter-spacing: 0.01em;
      color: #eadcd0;
    }
    .caption::before {
      content: "";
      width: 7px;
      height: 7px;
      border-radius: 50%;
      background: #f43f5e;
      box-shadow: 0 0 0 4px rgba(244, 63, 94, 0.14);
    }
    .caption .dim { color: #9d8b80; }
  `;
  const body = `<div class="bar">
    ${wordmark({ size: 28 })}
    <div class="caption">${caption.replace(/ · /g, ` <span class="dim">·</span> `)}</div>
  </div>`;
  return documentFor({ width, height, css, body });
}

/**
 * 440x280 small promotional tile: the name, one marketing line, and the real panel's
 * picked-color block at 1:1 so the value is legible.
 */
export function smallTileHtml({ width, height, pixel, hex }) {
  const css = `
    body {
      background:
        radial-gradient(420px 220px at 92% 8%, rgba(244, 63, 94, 0.22), transparent 68%),
        radial-gradient(320px 200px at 0% 100%, rgba(217, 160, 91, 0.12), transparent 70%),
        #171114;
    }
    .tile {
      width: ${width}px;
      height: ${height}px;
      padding: 17px 20px 0;
      display: flex;
      flex-direction: column;
    }
    .head { display: flex; align-items: center; justify-content: space-between; }
    .head .wordmark .name { font-size: 20px; }
    .head .wordmark .sub { font-size: 8px; margin-top: 4px; }
    .hex {
      font-size: 10px;
      letter-spacing: 0.04em;
      color: #f0c9bb;
      border: 1px solid rgba(244, 63, 94, 0.45);
      border-radius: 999px;
      padding: 4px 8px;
      background: rgba(244, 63, 94, 0.08);
    }
    h1 {
      margin: 10px 0 0;
      font-size: 23px;
      line-height: 1.15;
      font-weight: 400;
      letter-spacing: -0.04em;
      color: #fbf5ee;
    }
    h1 em { font-style: normal; color: #f43f5e; }
    h1 .thin { color: #b3a298; }
    .proof {
      margin-top: auto;
      width: 400px;
      overflow: hidden;
      border-radius: 10px;
      background: #171114;
      box-shadow: inset 0 0 0 1px rgba(244, 63, 94, 0.42), 0 14px 34px rgba(0, 0, 0, 0.36);
    }
    .proof img { display: block; width: ${pixel.width}px; height: ${pixel.height}px; }
    .proof-caption {
      width: 400px;
      padding: 7px 2px 9px;
      font-size: 9px;
      letter-spacing: 0.13em;
      text-transform: uppercase;
      color: #a08d81;
      display: flex;
      justify-content: space-between;
    }
  `;
  const body = `<div class="tile">
    <div class="head">
      ${wordmark({ size: 25 })}
      <span class="hex">${hex}</span>
    </div>
    <h1>One click.<br><em>Font</em> or <em>color</em>.<br><span class="thin">Every notation.</span></h1>
    <div class="proof"><img src="${pixel.src}" width="${pixel.width}" height="${pixel.height}" alt=""></div>
    <div class="proof-caption"><span>The real side panel</span><span>No network</span></div>
  </div>`;
  return documentFor({ width, height, css, body });
}

/**
 * 1400x560 marquee: marketing copy in the interface font beside two 1:1 crops of the real
 * side panel — the selected text's font report and the clicked pixel's color report.
 */
export function marqueeHtml({ width, height, font, pixel, hex, family }) {
  const fontWidth = 384;
  const fontScale = fontWidth / font.width;
  const fontHeight = Math.round(font.height * fontScale);
  const pixelWidth = 326;
  const pixelScale = pixelWidth / pixel.width;
  const pixelHeight = Math.round(pixel.height * pixelScale);
  const css = `
    body {
      background:
        radial-gradient(720px 460px at 82% 16%, rgba(244, 63, 94, 0.20), transparent 66%),
        radial-gradient(560px 420px at 100% 96%, rgba(217, 160, 91, 0.13), transparent 70%),
        #171114;
    }
    .stage {
      position: relative;
      width: ${width}px;
      height: ${height}px;
      padding: 56px 64px;
      overflow: hidden;
    }
    .ring {
      position: absolute;
      right: -150px;
      top: -190px;
      width: 720px;
      height: 720px;
      border: 1px solid rgba(244, 63, 94, 0.20);
      border-radius: 50%;
    }
    .ring::after {
      content: "";
      position: absolute;
      inset: 74px;
      border: 1px solid rgba(244, 63, 94, 0.13);
      border-radius: 50%;
    }
    .copy {
      position: relative;
      z-index: 2;
      width: 560px;
    }
    .copy .wordmark { margin-bottom: 34px; }
    .copy .wordmark .name { font-size: 30px; }
    .copy .wordmark .sub { font-size: 10px; letter-spacing: 0.26em; }
    h1 {
      margin: 0;
      font-size: 42px;
      line-height: 1.12;
      font-weight: 600;
      letter-spacing: -0.045em;
      color: #fcf6ef;
      white-space: nowrap;
    }
    h1 em { font-style: normal; color: #f43f5e; }
    h1 .thin { color: #b3a298; font-weight: 400; }
    .lede {
      margin: 22px 0 0;
      max-width: 500px;
      font-size: 14px;
      line-height: 1.65;
      color: #c9b8ac;
      letter-spacing: -0.01em;
    }
    .lede strong { color: #f7f0e7; font-weight: 400; }
    .badges { display: flex; gap: 8px; margin-top: 28px; }
    .badge {
      font-size: 10px;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      color: #cbb9ad;
      border: 1px solid rgba(255, 255, 255, 0.14);
      border-radius: 999px;
      padding: 7px 11px;
    }
    .badge.rose { color: #f7cfc5; border-color: rgba(244, 63, 94, 0.42); background: rgba(244, 63, 94, 0.08); }
    .legal {
      position: absolute;
      left: 64px;
      bottom: 34px;
      font-size: 9px;
      letter-spacing: 0.18em;
      text-transform: uppercase;
      color: #7e6d63;
    }
    .cards { position: absolute; inset: 0; pointer-events: none; }
    .card { position: absolute; background: #171114; border: 1px solid rgba(255, 255, 255, 0.13); border-radius: 14px; box-shadow: 0 30px 70px rgba(0, 0, 0, 0.45); overflow: hidden; }
    .card img { display: block; }
    .card-label {
      position: absolute;
      font-size: 9.5px;
      letter-spacing: 0.15em;
      text-transform: uppercase;
      color: #a18f84;
      white-space: nowrap;
    }
    .font-card { left: 642px; top: 84px; width: ${fontWidth}px; }
    .font-card img { width: ${fontWidth}px; height: ${fontHeight}px; }
    .font-label { left: 642px; top: 62px; }
    .pixel-card { left: 1050px; top: 84px; width: ${pixelWidth}px; border-color: rgba(244, 63, 94, 0.42); }
    .pixel-card img { width: ${pixelWidth}px; height: ${pixelHeight}px; }
    .pixel-label { left: 1050px; top: 62px; color: #d8a79b; }
    .value {
      position: absolute;
      left: 642px;
      top: 412px;
      font-size: 12px;
      letter-spacing: 0.02em;
      color: #9c8a7e;
    }
    .value strong { color: #f1d9cf; font-weight: 400; }
    .notations {
      position: absolute;
      left: 642px;
      top: 446px;
      width: 730px;
      padding-top: 16px;
      border-top: 1px solid rgba(255, 255, 255, 0.10);
      font-size: 11.5px;
      line-height: 1.9;
      letter-spacing: 0.01em;
      color: #8c7a6f;
    }
    .notations b { color: #d9c6ba; font-weight: 400; }
  `;
  const body = `<div class="stage">
    <div class="ring"></div>
    <div class="copy">
      ${wordmark({ size: 44 })}
      <h1>One click.<br>The <em>font</em> of the text.<br><span class="thin">The color of the pixel.</span></h1>
      <p class="lede">Every definition a browser can hold, and every notation the color core can write. <strong>Nothing leaves the page.</strong></p>
      <div class="badges">
        <span class="badge">Chrome</span><span class="badge">Edge</span><span class="badge">Firefox</span><span class="badge rose">Offline</span>
      </div>
    </div>
    <p class="legal">No account · no network · no telemetry</p>
    <div class="cards">
      <span class="card-label font-label">Real side panel · selected text · ${family}</span>
      <div class="card font-card"><img src="${font.src}" width="${fontWidth}" height="${fontHeight}" alt=""></div>
      <span class="card-label pixel-label">Real side panel · clicked pixel · ${hex}</span>
      <div class="card pixel-card"><img src="${pixel.src}" width="${pixelWidth}" height="${pixelHeight}" alt=""></div>
      <div class="value">Picked <strong>${hex}</strong> from the rendered page · the same report, unretouched</div>
      <div class="notations"><b>#hex</b> · rgb() · hsl() · hwb() · lab() · lch() · oklab() · oklch() · color() · <b>CMYK</b> · HSV · OKHSL · OKHSV · <b>Android</b> · Compose · SwiftUI · GLSL</div>
    </div>
  </div>`;
  return documentFor({ width, height, css, body });
}
