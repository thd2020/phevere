# Beyond selectable text — context capture & OCR plan

**2026-12-31 (screenshots):** Region captures now stay in place across monitor seams instead of snapping onto whichever display holds the midpoint (including when zooming or returning from Plain text). Capturing a region opens immediately in **Original image** mode with zero OCR on shot for the fastest possible capture, and offers three modes in the screenshot window and right-click menu: **Original image**, **Selectable image**, and **Plain text** (running OCR lazily on demand the first time you switch to Selectable image or Plain text and caching it for the window). **Copy image** now uses the standard overlapping-squares copy icon while **Copy all** uses a text-lines copy icon and appears only in Selectable image and Plain text modes (and Copy image hides in Plain text mode). In-place **Edit** now estimates each line's real ink bounds, alphabetic baseline, core ink colour (inverting anti-aliasing coverage), solid or gradient background, font family (sans, serif, monospace, and CJK across installed OS faces), weight, italic slant, and calibrated pixel size via render-by-synthesis matching (`packages/core/src/ocr-typography.ts`).

**2026-12-31:** The trigger shortcut (`Alt+C`) now always inspects the live selection and word under the pointer directly—never replaying stale cached hovers or blocking on an open pop-up—across both external apps and Phevere's own windows. Triggering on blank space (including blank space outside a focused Phevere window while text is selected inside it) opens the pop-up beside the selection itself rather than at the empty cursor. Selecting inside Phevere no longer leaks into the external UIA capture queue, typing or editing a word immediately clears stale selection holds and hover caches so re-hovering reads the edited word right away, and loading pop-ups lock onto their own target so concurrent selection debounces can no longer spawn duplicate pop-ups or overwrite a hovered word.

**2026-12-30:** Region Scan and Pin screenshot now cover every connected display with per-display native-DPI overlays: you can move the pointer across monitors to switch where the mode bar sits, toggle Scan/Pin in sync across all displays, right-click or press `Esc` on any display to cancel, and drag across monitor bezels (including mixed-DPI monitors) with stitched multi-display capture. Hover lookup and the trigger shortcut (`Alt+C`) now follow one spatial rule across both external apps (UIA/AX/AT-SPI) and Phevere's own windows (DOM): while dragging or while the pointer sits on an active selection, the selection wins (passive hover stays quiet and the shortcut looks up the selection); once you deliberately move the pointer onto another word, hover and the shortcut look up that word while keeping your selection intact; and pressing the shortcut over blank space while a selection is active falls back to the selection.

**2026-12-27:** The desktop scanned-text window is now borderless and sized tightly to the captured picture (zero OS title bar, zero dark mat around the image, in-place placement for Region Scan) with a hover-reveal top-right corner capsule (`⋯`, Pin, Close) that unfolds leftward on hover while keeping text selectable underneath. Screenshots can now be pinned always-on-top above other windows (`P` or the Pin button in the screenshot window, `P` / `Pin` inside the Region Scan overlay, or **Pin screenshot…** in the tray menu; **Close pinned screenshots** appears in the tray while any stay open). Dragging non-text areas or `Alt`-dragging moves the window while dragging over recognised words still selects and looks them up; `Ctrl`+wheel (or plain wheel when pinned) scales the window, `Alt`+wheel (`Shift`+wheel when pinned) adjusts opacity, middle-click resets both, and right-clicking opens the full action menu.

**2026-12-26:** Source capture and `Words → Sources` were solidified across desktop and Android: Windows UIA now matches Chinese address/page labels, skips unrelated selections during hover lookups, resolves UWP child windows, and ignores zoom boxes when reading PDF pages; local `file://` PDFs opened in browsers and arXiv `/pdf/` URLs retain their document names; mobile/alias site subdomains normalize cleanly (`en.m.wikipedia.org`, `old.reddit.com`, `twitter.com` → `x.com`); sentence extraction respects abbreviations (`Dr.`, `e.g.`, `U.S.`), word highlighting matches doubled-consonant and irregular inflections without substring false positives, and Learn cloze uses up to 320-character captured sentences; OCR screen scans, Now Playing media lookups, and Android selections capture their surrounding context; sync field-merges source contexts instead of dropping richer metadata; and original sentences plus sources now appear in Learn answer cards, Card View backs, expandable `Words → Sources` cards, Word Book expanded rows, and Anki exports (with `Words → Sources` falling back cleanly to My words in Learn and a privacy switch in Android Settings → Capture).

**2026-12-02:** Scan under pointer (`Ctrl+Alt+Shift+G`), Scan active window (`Ctrl+Alt+Shift+W`), Scan clipboard image (`Ctrl+Alt+Shift+I`), and Clipboard history (`Ctrl+Alt+Shift+V`) are now editable in Settings → Shortcuts with non-conflicting defaults; the clipboard image watcher checks Windows clipboard sequence numbers (and 32×32 thumbnails elsewhere) instead of PNG-encoding large bitmaps every two seconds, caps clipboard/pasted/dropped images at 4.2 megapixels before PNG conversion, and runs in-memory leak-free PP-OCR with ONNX CPU arena caching turned off.

**2026-11-06:** The scanned-text window and the phone's Scan screen have Translate, which paints each paragraph's translation over the picture. See "Translate in place" below.

**2026-11-06:** Whole images (pasted, dropped or clipboard images, Scan active window, and a scanned region with more than one line) open the scanned-text window: the picture with its recognised text in place. See "Text in place" below. A one-line region is still looked up straight away, and hover and Scan under pointer are unchanged.

**2026-09-04:** Hover OCR uses one probe for every PP-OCR pack (v5 is no longer a rigid mid-word box). Packaged screen crop uses the thumbnail’s real pixel size (not `display.scaleFactor` alone) so image OCR does not emit `c e n t r i f i c`. PP-OCRv5 must use `ppocrv5_dict.txt` (~18k classes), not v4 `ppocr_keys_v1.txt`.

Status: **active** · Selection + OCR ROI/hover/grab/window/clipboard/media shipped; packaging & cross-platform media open  
Audience: implementers extending Phevere past UIAutomation-selectable text  
Related: `src/services/native-selection.ts`, `src/services/hover-lookup.ts`, `src/services/ocr-engine.ts`, `resources/ocr-models/`

## Access modes

| Mode | How | Shortcut |
|------|-----|----------|
| Drag / double-click select | UIA + gesture gate | — |
| Shortcut + hold | Monitor mode `shortcut` | cycle / trigger (settings) |
| **Hover dwell** | ~450 ms idle → UIA `RangeFromPoint`, else OCR under cursor | **editable** (default Ctrl+Shift+H) |
| Region OCR | Drag rectangle → RapidOCR | **editable** (default Ctrl+Shift+O) |
| Scan under pointer | Small rect OCR at cursor | **editable** (default Ctrl+Alt+Shift+G) |
| Scan active window | Foreground HWND bounds → OCR | **editable** (default Ctrl+Alt+Shift+W) |
| Clipboard image | Win+Shift+S / copy image → OCR | **editable** (default Ctrl+Alt+Shift+I) |
| Clipboard history | Open Clipboard History panel in main window | **editable** (default Ctrl+Alt+Shift+V) |
| Now playing | Windows SMTC media session | **editable** (default Ctrl+Alt+Shift+P) |
| Translate and replace | Synthetic copy, translate, synthetic paste; clipboard restored | **editable**, off by default (default Ctrl+Alt+T) |
| Choose a translation | Same copy, then a panel of every engine; Enter pastes | **editable**, off by default (default Ctrl+Alt+Shift+T) |

## Principle

**OCR is the last resort, not the first.** For cases like Spotify titles, prefer:

1. Accessibility / selection text (existing UIA path)
2. Domain APIs (OS media session, etc.)
3. Screen capture + OCR

Multiple producers feed one consumer: `lookup(query, meta)`.

## Local OCR inventory (verified 2026-08)

| Asset | Notes |
|-------|--------|
| **Shipping:** `onnxruntime-node` 1.23.2 + `@gutenye/ocr-node` | In-process; models come from the OCR pack (`src/services/ocr-pack.ts`), downloaded into `userData/ocr-packs/pp-ocrv4`; `resources/ocr-models/` serves development only. 1.23.2 is the last npm that includes Intel Mac (`darwin/x64`) binaries. Packaged apps load these from `app.asar.unpacked` (see `scripts/packager-ignore.js`); no end-user Python. |
| PP-OCRv4 mobile det / rec / cls + `ppocr_keys_v1.txt` | ~16 MB ONNX set (Apache-2.0) |
| Python RapidOCR worker | Dev (`npm start`) only; packaged builds never spawn Python |
| `Windows.Media.Ocr` | Present; only `zh-Hans-CN` pack installed here |
| Tesseract | **Not** installed |

Prefer **`onnxruntime-node`** in-process (no end-user Python) so the same weights work on Win / macOS / Linux / arm64.

Reuse scoring from the frame-table-ocr skill: CH vs EN on the same crop; no glyph rewrite maps.

## Capture contract (Phase 0)

Generalize selection into a shared event:

```ts
interface ContextEvent {
  text: string;
  x: number;
  y: number;
  timestamp: number;
  origin: 'selection' | 'ocr' | 'media' | 'clipboard' | 'manual';
  confidence?: number;       // OCR / fuzzy
  bounds?: { x: number; y: number; width: number; height: number };
  imageHash?: string;        // OCR cache key
}
```

Producers (selection, OCR, media, clipboard) emit `ContextEvent`.  
Orchestration in `index.ts` stays mode-aware (`off` / `on` / `shortcut`) and opens the same popup → `dictionaryService.lookup`.

This interface is also the target for the **macOS AX draft** (`docs/MACOS_SELECTION.md`) and a future Linux AT-SPI backend.

## Phased roadmap

### Phase 0 — Contract + wiring

- [x] Define `ContextEvent` (and optional `ContextProducer` interface)
- [x] Adapt `SelectionEvent` → `ContextEvent` (`origin: 'selection'`)
- [x] Route popup / IPC through the shared handler without behavior change
- [x] Keep OCR shortcut wired to region capture (Phases 1–2)

### Phase 1 — Screen capture

- [x] Transparent overlay for region select
- [x] Optional “grab under cursor” small rect (**editable**, default `Ctrl+Alt+Shift+G`)
- [x] Prefer Electron `desktopCapturer` for portability; crop in the **returned bitmap’s** pixel space (`getSize()` / display DIP). Packaged Electron often ignores `thumbnailSize`, so using `display.scaleFactor` alone sliced glyphs.
- [x] Persist capture only in memory / short-lived temp; never upload by default

### Phase 2 — OCR engine

- [x] **Primary:** in-process `onnxruntime-node` + PP-OCRv4 mobile ONNX under `resources/ocr-models/` (via `@gutenye/ocr-node`). Optional download: PP-OCRv5 + RapidOCR `ppocrv5_dict.txt` (v4 keys file yields empty rec). No end-user Python.
- [x] Packaging (2026-11-03): no models in packages; the OCR pack is a release asset installed from Settings → Capture or by Windows Setup. Packager ignore keeps webpack externals; `asar.unpackDir` so `@gutenye` ESM and ONNX/sharp `.node` live in `app.asar.unpacked`. `ensure-ocr-natives` + `verify-ocr-pack`. CI: darwin x64 + arm64.
- [x] Settings → Capture: status only (“Embedded OCR ready” / error). No pip Install UX.
- [x] Python RapidOCR worker (`scripts/ocr_worker.py`) kept as **dev-only** fallback when `npm start` cannot load natives (packaged Electron never uses it).
- [x] Cache key via `imageHash` on ContextEvent
- [ ] Windows.Media.Ocr (WinRT await still unreliable from PowerShell — deprioritized)
- [x] Warm-up on app ready

### Phase 3 — Word targeting

- [x] Map cursor into OCR boxes → token / CJK char under cursor (hover path). Gutenye `Line.box` polygons (not `frame`). Same probe for v4 and v5: line strip to measure glyph height, recrop ~8em (Latin) / ~2em (CJK), then pick the token. DB unclip is 2.2 (Gutenye default 1.5 clips v5 rec). Adjacent letter boxes and tight fragments merge; whole-word boxes do not.
- [x] Feed recognized text through `text-normalize`

### Phase 4 — Triggers

- [x] Wire OCR region shortcut (editable in settings; default `Ctrl+Shift+O`) → region OCR → popup
- [x] Hover dwell lookup (UIA first, OCR fallback); toggle shortcut editable in settings. Popup anchor is the Electron DIP cursor (`coordSpace: 'dip'`). Win32 UIA `GetWordAtPoint` is called with physical pixels; its bounding rect is **not** used for placement (HiDPI `screenToDipPoint` on DIP points pinned the strip to one workArea corner).
- [x] Explicit “read this window” action (**editable**, default `Ctrl+Alt+Shift+W` / `⌘⌥⇧W`, foreground HWND or macOS System Events bounds + OCR)

### Phase 5 — Media sessions

- [x] Windows: `GlobalSystemMediaTransportControlsSessionManager` via `scripts/media_now_playing.ps1` (`Ctrl+Alt+Shift+P`, set in Settings → Shortcuts)
- [x] macOS: Music.app / Spotify via `scripts/media_now_playing.applescript` (`⌘⇧P`). Browser sessions need private MediaRemote (blocked in app bundles on 15.4+)
- [ ] Linux: MPRIS / D-Bus  
Solves Spotify-class apps with clean strings and no OCR.

### Phase 6 — Images & PDFs

- [x] Drag/drop or paste image → OCR → scanned-text window with the text in place (main window + settings dropzone)
- [x] Clipboard watcher: bitmap (e.g. Win+Shift+S / ⌘⌃⇧4) → sequence-gated balloon or Notification + **editable** `Ctrl+Alt+Shift+I` / `⌘⌥⇧I` OCR (images capped at 4.2 MP)
- [ ] UVDoc dewarp for photographed pages when quality needs it
- [ ] PDF page raster → OCR (deferred)

## Text in place (2026-11-06)

The model follows hOCR and ALTO: page, block, paragraph, line and word, each word with a box and a confidence. Every engine maps its output to `OcrRawPage` in `packages/core/src/ocr-layout.ts`: lines as four corners in the text's own reading direction (start-top, end-top, end-bottom, start-bottom) in image pixels, with the engine's words where it gives them.

| Engine | Where | What it gives |
|---|---|---|
| PP-OCRv4 or v5 (onnxruntime) | `src/services/ocr-page-onnx.ts` | Rotated line boxes; word boxes from the recogniser's CTC time steps, as RapidOCR's `return_word_box` does; mean character probability. GutenYe's `Ocr.detect()` is not used for pages, because it drops lines under 0.5 and joins boxes across the whole width; the page reader uses the same detector and recogniser sessions as the region scan. Lines of one or two characters under 0.5 are dropped (icons and textures read as text). Images over about 4.2 megapixels are read from a scaled copy and the boxes scaled back. |
| RapidOCR worker (development only) | `scripts/ocr_worker.py` | Line boxes and, with RapidOCR 3, word boxes. |
| ML Kit (Android) | `apps/mobile/android/.../Ocr.java` | Blocks, lines and elements with corner points and confidence. |
| Vision (iOS) | `PhevereViewController.swift` | Lines with corners and confidence; a box for each space-separated word. |

There is no system OCR (Windows.Media.Ocr, macOS Vision) in the desktop build; the desktop uses PP-OCR on every platform.

`buildOcrPage` then lays the page out the same way for every engine:

1. Deskew: the length-weighted dominant line direction defines the page frame, so a photo at an angle groups like a flat scan, and a page of vertical lines reads its columns right to left.
2. Rows: fragments of one visual line are joined unless the gap is a column gutter that the nearest lines above and below do not cross either.
3. Blocks and paragraphs: lines stacked with ordinary pitch, overlapping horizontally and of similar size (box height and character pitch) form a block. A box made taller by a footnote mark still counts as the same size when the character pitch matches. A block splits into paragraphs at extra pitch, a first-line indent, a list mark, a short line ending a sentence, a line after which the next line's first word would have fitted, or a block where every line starts with a capital. Short is measured against the margin the line wrapped at: a block whose text runs beside a picture and then below it is cut into stretches where the margin moves for good, and each line is measured against its own stretch.
4. Reading order: full-width white bands cut the page as an XY-cut does; within each band, Breuel's rule from OCRopus orders blocks (A before B when they overlap horizontally and A is above, or A is left of B and nothing between them spans both).
5. Text: words keep the engine's own spacing, CJK joins without spaces (but takes one where it meets Latin letters or digits across a gap of half the text height or more), a hyphen at a line end rejoins the word unless the page writes that compound with its hyphen elsewhere, and paragraphs are one line each.

The view (`packages/core/src/ocr-view.ts`) places every word over its pixels like pdf.js's text layer and OCRmyPDF's invisible text: font size from the box height, stretched to the box width, turned to the box angle. Edit paints a changed line over the picture in colours sampled from the line's box, at the letter widths the original text had (narrowing only when the new text is longer than the box), bold when its ink is heavier than most lines, and in a serif face when its upright strokes are at least 3 px and twice as thick as its cross strokes. `scripts/test-ocr-layout.js` checks the layout against saved outputs of both PP-OCR and RapidOCR on six rendered pages (`scripts/fixtures/ocr-layout/`). Measured on real browser screenshots of English and Chinese Wikipedia, the article paragraphs come out whole; a table is still read column by column, and two table cells stacked with ordinary spacing join when the upper one is the column's widest.

## Translate in place (2026-11-06)

Translate follows Google Lens, Google Translate's camera, Apple's Live Text and Microsoft Translator's image mode: whole paragraphs go to the engine, and each translation is painted over the paragraph it replaces. The logic is in `packages/core/src/ocr-translate.ts`, which has no DOM and is tested by `scripts/test-ocr-translate.js`; `packages/core/src/ocr-view.ts` paints it.

A unit of translation is a paragraph from the layout, with three corrections. A paragraph that ends without closing punctuation is joined with the next paragraph of its block when that one starts in lower case, because a centred slide or a short line can make the layout cut a sentence in two. A paragraph of several lines is a list, and each line is translated alone, when it is CJK with no punctuation at all (a menu or a sign board; a currency sign does not count as punctuation), when one of its lines has no letters (a table column of figures under its heading, which sent whole would come back with the figures altered and reflowed off their rows), or when two of its lines read the same (a column of repeated cells such as "[edit]"). A unit whose area would cover another unit's text, as happens when the layout joins lines of a photographed board across a neighbour, is split into its lines.

Each unit has an area, the union of its line boxes in the text's own direction (so a turned photo works), and a text box, which is the area less half of any strip a neighbouring unit's area shares across the text, so a wrapped translation never lands on the next line or column. The translation is wrapped greedily at word spaces and between CJK characters, keeping closing punctuation off a line start and opening punctuation off a line end. It starts at the original's size and line spacing and shrinks in 6% steps until every line fits across and all lines fit down; a word is cut between letters only at the smallest size. A one-line unit on an unturned page also knows the free space beside it in its row, up to half a letter's height from the nearest text or the page edge. When its translation would shrink below 90% of the original (a two-character Chinese label translated into English), it runs into that space instead, as far as it needs: forward from its start when it shares a start with a column, both ways when it is centred. The paint follows it. Vertical text stays vertical when the target is Chinese, Japanese or Korean, or when its column is more than twice as tall as wide; otherwise the translation runs across.

The paint reaches 12% of the font size past the area. When at least 55% of the sampled pixels inside the area are one colour, give or take JPEG noise, that colour is the background: this is the case on any screenshot, including the JPEG the phone makes of one, and it ignores a border or the gap between table rows that the ring outside may cross. Otherwise the colour is the commonest colour (16 levels a channel) of the pixels inside the area and on a ring just outside it, separately for the top and bottom halves, and a gradient when the two differ. When fewer than 45% of those pixels are within a few levels of it (a photo or a chalkboard rather than a screenshot), the area is filled instead from the pixels on either side of its short dimension, interpolated across and smoothed along each side by a median. Ink, bold and serif come from the unit's lines as for Edit. All backgrounds are laid before any text, so no paint covers a neighbour's words.

Units are sent in groups, as browser page translators send a page: up to 25 paragraphs and 1,500 characters a request, two requests at a time, through `DictionaryService.translateBatch` with the Translation engine from Settings. For Google that is one POST to the Chrome-extension endpoint (`translate_a/t?client=dict-chrome-ex`) with one `q` per paragraph, which answers a translation and the language it read for each; with a key it is the Cloud API's `q` array, and for DeepL its `text` list. When the engine takes no lists (MyMemory, Youdao) or its answer does not line up with the paragraphs, the group falls back to one `translateText` request a paragraph. The first group holds the paragraphs on screen and stays under 400 characters, so they appear after one short round trip; the rest follow in reading order. Identical paragraphs are asked once. Before sending, a unit with no letters (a price) is left alone, so is program code (two different kinds of code marks, such as a call and an operator, or one kind with brackets and operators making up a sixth of the characters), and so is one whose letters show it is in the target language already. Nothing else is checked before sending; an undecided paragraph goes to the engine, whose answer says what it read. On a fake network a page of 200 paragraphs took 224 requests before grouping and takes 14 now (`scripts/test-scan-translate-requests.js`), and a 200-line page in the phone preview took 11 real requests. A scan's requests wait while a lookup is translating and queue behind other requests to the host, so a scan never holds up the Lookup translation. Turning Translate off, starting Edit, closing the view or changing the language stops the run, and requests not yet sent are dropped; turning it on again carries on. Each arrival repaints only its own unit, not the whole layer. Results are cached for the session, so switching back to a language or reopening the page asks again only for what failed. Auto as the target means the usual pairing for the page's main language. A failed unit keeps its original with a dashed outline until Retry. On the computer the target is the quick translation target (`quick-translate.json`) and the main process does the translating through IPC in `src/services/ocr-result-window.ts`; on the phone it is the Translation language in the phone's settings.

## Packaging & platform notes

| Concern | Approach |
|---------|----------|
| Installer size | ~30–40 MB for small ONNX pair; medium optional download |
| Arch | Ship `onnxruntime-node` **1.23.2** per OS/arch (x64 + arm64). 1.24+ dropped Intel Mac (`darwin/x64`) prebuilds. Darwin AX addon is compiled for the package arch (`node-gyp --arch`, including Intel → arm64). |
| Wayland | Capture via portals; expect more friction than X11/Win |
| Privacy | Local-only by default; AI enrichment is a later opt-in |

## Explicit non-goals (for now)

- Continuous full-desktop OCR
- Requiring end-user Python for OCR (Python worker is `npm start` only)
- Scraping etymonline / Forvo as redistributed data
- Android in the same product as a separate native WebView app — [`docs/MOBILE.md`](MOBILE.md)

## Success criteria

1. Selecting normal text behaves as today (selection producer unchanged in UX).
2. Region OCR on unselectable UI yields a lookup-worthy string and opens the popup.
3. Spotify “what’s playing” works via media session without OCR when the OS exposes it.
4. No image leaves the machine unless the user opts into a cloud path later.
