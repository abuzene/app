---
name: hand-sketch
description: Turn a photo or scanned PDF of Abu's hand-drawn piping isometric (pen on isometric paper) into a drawing in the Isometric Piping app, delivered as a .iso.json he opens with Open. Use when he sends sketch photos and asks for a drawing made in the app ("תכין שרטוט בתוכנה מהתמונות").
---

# Hand sketch → drawing in the app

Learned on his CHAM sheet (2026-12-28). The app does the same by itself now
(Command tab → **From a hand sketch**, `src/model/sketch.ts`); keep the
reading rules here and in `SKETCH_PROMPT` there in step.

## 1. Read the sketch

- A scanned PDF: render its pages with pymupdf (200 dpi, 900 dpi round a
  doubtful figure) and read them as photos. Every separate sketch is a sheet
  of its own in one project (sheet k of n, CONT. ON/FROM where one goes on
  into the next); a page that is only a closer view goes with its sketch.
- Photos come turned (one was upside down). Find the sheet's upright from the
  title block (bottom right, PLATINUM logo) and the writing; read directions
  on the upright sheet.
- Directions (`src/model/iso.ts`): **N = up-right 30°, E = down-right, U = up**;
  S down-left, W up-left, D down.
- Not to scale: lengths only from the written figures (mm), elbow centre to
  elbow centre, or to the end of the line (flange face).
- Weld numbers `6.1, 6.2…` or `CHAM 6.1`: letters = project weld code, the
  number before the point = size in inches. Two numbers at a corner = the
  elbow's two welds. Count them: the drawing must give the same count.
- A short bar across a line end with a weld number = **WN flange welded there**
  (he confirmed: "6.1 and 6.13 are welded to WN flanges"). Do **not** draw the
  existing line past it as dashed pipe unless he asks.
- `FW →` = field weld → a sheet note. `1080 + 10` = route 1080, note the 10 mm
  field allowance.
- A numbered dot along a run over 6 m = pipe-to-pipe stock weld → Welds tab
  **Weld every 6 m** (`addStockWelds`), plus a hand dimension over the whole
  run so its full length (e.g. 8000) still reads.
- Supports: symbol on the pipe with a leg and a height (2620, 2555…). Place by
  the written figures ("500" from the elbow, "3000 between supports"); detail
  `H=<height>`. Unplaced → middle of its run.
- Scribbled-out writing is struck off. Hebrew: קיים existing, חיבור connection,
  תמיכה support, גובה height, בין between.

## 2. Build it with the app itself

Start the route at weld 1 so the welds number in his order. Command language
(`src/model/commands.ts`):

```
6"
STD
ORIGIN 0 0 0
END FLG            # right after ORIGIN: flange on the first end
S 900
W 750
U 1080
N 8000
+SUP 500 H=2620
+SUP 3500 H=2555
D 1205
E 840
+SUP H=1000        # no offset: middle of the run
END FLG
```

Drive the built app with Playwright (`npm ci && npm run app` first; script in
`scripts/_sketch.mjs`, deleted afterwards): load `dist/index.html`, clear
localStorage, Command tab → fill `#command-text` → `[data-a="run-commands"]`;
read the drawing from `localStorage['iso-draw.drawing.v1']`, set in JSON:
`options.schematic = true`, `meta.project`, `meta.lineNumber` (`6" CHAM`),
`meta.weldCode` (`CHAM`), `meta.notes` (one per line, capitals), a hand
`measures` entry over a stock-welded run; write it out, New, open it through
`#file-input`, Welds tab → `[data-a="stock-welds"]` if needed, `#tidy`, then
take the drawing from localStorage again as `<name>.iso.json`.

Check before sending: Welds tab numbers (`#tab-body table tbody tr input`)
run `CHAM 6.1 … 6.13` with the sketch's count, and a screenshot against the
photo.

## 3. Deliver

- Send the `.iso.json` with SendUserFile (from the scratchpad, never committed:
  his drawings are private). He opens it in the app with **Open**.
- A PDF only when he asks (print dialog → `[data-x="pdf"]` download).
- Answer in Hebrew: what was drawn, and a short list of what was guessed
  (schedule, support places, dimension to flange face or to the weld).
