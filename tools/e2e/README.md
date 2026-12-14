# Browser end-to-end verification

All picker drivers use real browsers and trusted input. They do not replace the picker with a
mock DOM or invent a result in the harness. Reports are read back from `storage.session`, and
fixtures are loopback-only files under `tools/e2e/fixtures/`.

Use Node 24 from fnm:

```sh
export PATH="$HOME/.local/share/fnm/aliases/default/bin:$PATH"
```

## Chromium and Microsoft Edge — `picker-chromium.mjs`

```sh
node tools/e2e/picker-chromium.mjs
RBX_CHROMIUM=/usr/bin/microsoft-edge-stable RBX_E2E_NAME=edge node tools/e2e/picker-chromium.mjs
```

The script loads a disposable unpacked copy with CDP `Extensions.loadUnpacked`, triggers the
real toolbar action with `Extensions.triggerAction`, opens the native side panel, and uses CDP
`Input.dispatchMouseEvent`, `Input.dispatchKeyEvent` and `Input.dispatchTouchEvent`. It checks:

- exact RGBA, CSS point, sampled device pixel and scale at DPR 1/2 and real 90%/150% page zoom;
- fixed PNGs, gradients, same-origin frames (including border/padding and a rotated-frame error),
  and a same-origin frame inserted **after** enable, including off/on without duplicate reports;
- preselected web-font, generic and measured-local families, a missing stack entry, a failed
  `@font-face`, input/textarea/shadow-root selections, and selection preservation;
- consumed links, selection drags and word double-clicks, hostile CSS/CSP, navigation grants,
  service-worker suspension, the panel switch, Escape, and loopback-only network traffic;
- real emulated touch: a tap picks and a moving touch-drag does not.

Evidence: `/fast/scratch/rosebuttonxxt-picker/chromium/result.json` and screenshots; Edge uses
`.../edge/`. `RBX_E2E_NAME` changes that subdirectory. `RBX_PANEL_SOURCE` selects the checkout
that supplies panel/core files when running in a sparse picker worktree.

## Firefox desktop — `picker-firefox.mjs`

```sh
xvfb-run -a -s "-screen 0 2600x1900x24" node tools/e2e/picker-firefox.mjs
RBX_FIREFOX_SURFACE=tab xvfb-run -a -s "-screen 0 2600x1900x24" node tools/e2e/picker-firefox.mjs
```

geckodriver/Marionette installs a real temporary XPI. The harness pins and clicks the actual
browser-action widget, uses W3C WebDriver Actions for page input, reads extension storage in the
privileged chrome context, and observes real HTTP request principals. The default run exercises
the native Firefox sidebar, DPR/zoom, fonts, frames, selections, link consumption, navigation,
background suspension, commands and offline CSP.

`RBX_FIREFOX_SURFACE=tab` removes `sidebar_action` and `commands` to reproduce the Android API
shape on desktop Firefox. It asserts the tab-surface contract: on/off leaves the page in front
and shows the page confirmation; only a pick opens or raises the panel; the existing panel is
reused and reports the page tab's state.

Evidence: `/fast/scratch/rosebuttonxxt-picker/firefox/evidence/results.json`, or
`.../firefox-tab/evidence/results.json`, plus browser logs and screenshots. `FIREFOX_BIN` and
`GECKODRIVER` select binaries; `RBX_FIREFOX_SCRATCH` changes the evidence/build directory.

### Frames added after enable

`scripting.executeScript({ allFrames: true })` covers frames present at injection time. For a
**same-origin** frame inserted later, the already-granted parent installs the picker into the
child DOM through a `MutationObserver` and the frame's `load` event; no added permission or new
toggle is needed. Off/on then hands the frame back to the browser's normal all-frames injection.

A cross-origin child document is not DOM-accessible to its parent and is outside this mechanism.
No permission is added and no pixel is guessed. The content script cannot call
`scripting.executeScript`, and there is no background frame-added event in the existing
permissions, so such a late cross-origin frame does not silently acquire the picker.

## Firefox for Android — `android-fenix.mjs` + `android-rdp.mjs`

```sh
node tools/e2e/android-fenix.mjs
```

This is a real Fenix run, not desktop Firefox with a mobile viewport. The harness:

1. boots or reuses `emulator-5594` (`rosebutton_engine`, Android 16 x86_64) and requires Fenix
   142 or newer (the default cached/downloaded official build is Mozilla Fenix 162.0);
2. runs `node tools/build.mjs --target firefox --out /fast/scratch/rosebuttonxxt-engine/build
   --no-zip`, retaining the release package's `sidebar_action` and `commands` deliberately;
3. enables Fenix's real remote-debugging preference and installs that package temporarily with
   `web-ext run --target=firefox-android`;
4. serves fixtures on host loopback and maps them with `adb reverse`—the extension needs no
   outside network (only an APK download on a host without the cached APK uses the network);
5. drives the real **More options → Extensions → rosebutton** action and the tab tray with
   `adb shell input tap`; drives a flat-color tap, stationary long-press swipe and link tap;
6. reads `PixelResult` / `FontResult` from real `storage.session` over Firefox RDP, checks the
   panel rows, selection survival, no navigation, off behavior and navigation-ended grants.

The on/off confirmation lives in a closed shadow root that the RDP content principal cannot
open. The harness therefore crops the actual Android screenshot and reads its text with
ImageMagick and Tesseract; it does not expose the root or synthesize page state.

Evidence lands in `/fast/scratch/rosebuttonxxt-engine/fenix/`:
`01-installed-page.png` through `08-navigation-off.png`, confirmation crops, `web-ext.log`,
`fenix-logcat.txt`, `manifest-log-lines.txt`, and `android-results.json`.

Fenix 162.0 accepts the release manifest but reports these descriptor warnings verbatim for the
two unsupported keys; installation and the background continue:

```text
Reading manifest: Warning processing commands: An unexpected property was found in the WebExtension manifest.
Reading manifest: Warning processing sidebar_action: An unexpected property was found in the WebExtension manifest.
```

The live API check observes `browser.commands`, `browser.sidebarAction` and `browser.sidePanel`
as `undefined`. Fenix also gives the page and panel tabs different `windowId` values. Its
`captureVisibleTab` can be taller than the CSS layout viewport while page `(0,0)` remains at the
bitmap origin; the verified 540×960 @ 240 dpi example returns 540×888 for a 360×528 @ 1.5
viewport. Pixel mapping accounts for that Fenix-specific shape without moving the origin.

### Emulator setup (once)

Required SDK packages: `emulator`, `platform-tools`, `cmdline-tools;latest`, and
`system-images;android-36;google_apis;x86_64`. `web-ext`, ImageMagick and Tesseract must also be
on `PATH`. Keep AVD and temporary state in scratch, not `~/.android` or `/tmp`:

```sh
A=/fast/scratch/rosebuttonxxt-engine
mkdir -p "$A/avd" "$A/emuhome" "$A/tmp"
export ANDROID_AVD_HOME="$A/avd" ANDROID_EMULATOR_HOME="$A/emuhome"
export ANDROID_SDK_ROOT="$HOME/Android/Sdk" TMPDIR="$A/tmp"
echo no | "$ANDROID_SDK_ROOT/cmdline-tools/latest/bin/avdmanager" create avd \
  -n rosebutton_engine -k 'system-images;android-36;google_apis;x86_64' \
  -p "$A/avd/rosebutton_engine.avd"
sed -i -e 's/^hw.lcd.width=.*/hw.lcd.width=540/' \
  -e 's/^hw.lcd.height=.*/hw.lcd.height=960/' \
  -e 's/^hw.lcd.density=.*/hw.lcd.density=240/' \
  -e 's/^hw.keyboard=.*/hw.keyboard=no/' "$A/avd/rosebutton_engine.avd/config.ini"
```

Useful overrides: `ANDROID_DEVICE`, `ANDROID_AVD`, `ANDROID_AVD_HOME`, `ANDROID_SDK`,
`FIREFOX_APK`, `SCRATCH`, and `EVIDENCE`. `android-rdp.mjs` is the zero-dependency UTF-8-safe
RDP client used by this harness; it is not a separate test lane.

## Panel rendering only — `panel-chromium.mjs`

`node tools/e2e/panel-chromium.mjs` drives the real panel DOM in Chromium, bundled font,
clipboard and responsive layouts with contract-shaped core/background test doubles. It is not a
picker integration test and does not establish activeTab behavior. Evidence:
`/fast/scratch/rosebuttonxxt-panel/result.json` and `shots/`.

## Still manual

- Press the physical **Alt+Shift+R** shortcut on Chrome, Edge and desktop Firefox. The Firefox
  suite invokes the registered `<key>` command, which verifies registration and routing but is
  not a physical key press. Fenix has no `commands` API.
- Exercise a physical Android handset's touch/selection handles and toolbar placement if those
  device-specific behaviors matter; the automated evidence is the named x86_64 emulator.
- Install a signed store build and repeat store-specific review flows. Temporary add-on and
  unpacked-extension installation are what these scripts verify.
