# Isometric Piping — working notes for the next session

Read this before changing anything. It records who the app is for, how it
ships, and the decisions already taken, so they are not re-litigated.

## Who uses it, and how

- One user: Abu Zene, a fabricator doing welding and NDT work. He writes in
  Hebrew; answer in Hebrew, keep code and commits in English.
- He draws on an **iPad with an Apple Pencil**, in the installed app. Fingers
  pan and pinch; the pencil draws, taps and drags. A finger never lays pipe.
- Reference drawings are his own sheets (`Binder1.pdf`, uploaded during the
  first sessions; crops of pages 1, 16, 25, 33, 39 were used). Every symbol is
  expected to look like those sheets, not like a textbook. When in doubt, crop
  the sheet with pymupdf and compare side by side before changing a symbol.
- Sizes are in **inches**, dimensions in **mm**, weld numbers matter most.
  The sheet carries the PLATINUM logo and a **stamp**: AS MADE, FOR
  APPROVAL or APPROVED FOR CONSTRUCTION (`meta.stamp`, unset = AS MADE;
  `SHEET_STAMPS`/`sheetStamp`/`stampBox` in sheet.ts, a long label set
  smaller to fit an A4 box), picked in the Title tab (`[data-meta="stamp"]`)
  or the print dialog (`#sheet-stamp`); his ask, 2026-09-24. **His own
  notes** (`meta.notes`, one a line; Title tab `[data-meta="notes"]`,
  print dialog `#sheet-notes`; his ask, 2026-09-26) print above the
  sheet's own notes over the stamp, in capitals, wrapped to the column
  (`sheetNotes` in sheet.ts, up to 10 lines; the weld list gives way);
  the notes are set 1.2 mm in from the column's rule (they sat on it and
  lost their first letter). Output is
  **print to PDF only** (no SVG/PNG export).

## How it ships

- `npm run app` = typecheck + vite build + `scripts/artifact.mjs` +
  `scripts/pwa.mjs` → `dist/index.html` (installable PWA), `dist/artifact.html`
  (for the claude.ai artifact viewer), `sw.js`, manifest, icons.
- **GitHub Pages** publishes `dist/` from `main` only
  (`.github/workflows/pages.yml`); the `github-pages` environment rejects
  other branches. Live address: https://abuzene.github.io/app/. The installed
  app shows "New version ready — tap to reload" when a new build lands.
- Work happens on a `claude/...` branch. To update the installed app,
  fast-forward `main` to the branch head (`git push origin HEAD:main`); ask
  the user first unless he asked for the app to be updated.
- The claude.ai artifact https://claude.ai/artifact/JynwwYBpekzacDactAHym2
  is republished from `dist/artifact.html` after every change (use `url`).
- Drawings are stored in the browser's localStorage under
  `iso-draw.drawing.v1` (autosave of the current drawing) and exported with
  Save as `<name>.iso.json`; Open reads them back. Nothing is on a server.
  Every drawing worth keeping (a route or a name) also goes into the
  **library** (`iso-draw.library.v1`, `src/model/library.ts`, up to 80
  entries, keyed by `drawing.id`), grouped by `meta.project` in the
  **Projects** tab: five most recent projects, "show all", open/remove a
  sheet, and **New sheet in this project** (`newSheetInProject` in main.ts:
  title block carried over, sheets renumbered "k of n", the picked open end
  marked `CONT. ON SH.n`, the new sheet starting from a point marked
  `CONT. FROM SH.k`). **Sheets are numbered 1…n of n with no gap** (his
  complaint, 2026-09-30: "3 sheets, not 4" — 1, 2 and 4 of 4 were left
  after sheet 3 was removed): `renumberSheets` in library.ts (through
  `renumberKept` in main.ts, which brings the sheet on screen into line)
  runs after a Remove, after a Drive sync and a folder sync that brought
  or removed sheets, and at start; the `CONT. ON/FROM SH.k` notes follow
  their sheets' new numbers, and a renumbered sheet is stamped newer so a
  sync carries it over. **End the sheet here** (his idea, 2026-10-19: "draw
  it all on one sheet, then mark where the first sheet ends and move the
  rest to a new sheet after it; on the new one mark again" — the manual
  New sheet stays, for a PE piece someone else lays): a pipe's panel
  (`[data-a="split-sheet"]` → `host.splitSheetHere` → `splitSheetHere` in
  main.ts) cuts the pipe at the spot tapped (`sheetCutSpot`, to 10 mm,
  never inside an item; else the middle of its longest bare length) and
  `splitSheet` in edit.ts keeps the line's start side (the CONT. FROM end,
  else the first point) ending "CONT. ON SH.k+1"; all beyond, branches,
  equipment, hand dimensions and circles on it, becomes sheet k+1 starting
  at the cut "CONT. FROM SH.k". `makeRoomAfter` (library.ts) first moves
  every later sheet and every CONT. note past k up one; `retargetFrom`
  makes the sheet a moved "CONT. ON" end goes to read "FROM SH.k+1". The
  new sheet opens, to be cut again. Needs a project name.
  **Divide into sheets** (his ask, 2026-10-26: "divide the drawings into
  sheets so each is seen clearly, as few sheets as possible, and a way
  back if it does not suit me"): Projects tab `[data-a="divide-sheets"]` →
  `divideIntoSheets` in main.ts. A sheet **reads clearly**
  (`sheetLegibility` in sheet.ts) when its whole material list and weld
  list fit the column (`columnRoom`, the same sums as `renderSheet`) and
  its lettering is not crowded: the printed symbols at most
  `SHEET_CROWD_LIMIT` 1.25 × their size against the pipe on screen, or,
  bigger than that (a long line to scale), no two welds of different
  things nearer than `SHEET_WELD_SPACING` 1.6 printed symbols. Along the
  main line (`mainLineCuts`: from the start `splitSheet` keeps, straight
  on where it can, spots in the middle of each bare gap over 60 mm) the
  furthest spot whose start side still reads clearly is found by halving
  and cut with `cutSheet` (the core of End the sheet here), and the rest
  weighed up again. The project's sheets as they were are kept in
  localStorage `iso-draw.divide.v1`; **Undo division**
  (`[data-a="undo-divide"]`, shown while one is kept for the project on
  screen, asks first) removes the sheets it made (tombstoned, so Drive
  and the folder lose them) and puts the others back.
  **A removed sheet opened again goes back in its place** (his INBAR
  sheet 1, removed by mistake, 2026-11-24: opened from its file it sorted
  after the sheet that had become 1): Open of a sheet file whose id is
  not in the library (a removed id comes back new, `takeUp`) and whose
  number a sheet of its project holds (`putBackAt` in main.ts) first
  makes room (`makeRoomAfter(project, k - 1)`), then `mendFromPutBack`
  (library.ts) sets a moved sheet's "CONT. FROM" that now names itself
  back to k when the sheet put back goes on to it, and `renumberKept`.
  A removed sheet's copy is in Drive until the next sync deletes it (the
  tombstone): fetch it then, save it outside the app's folder.
  **Undo remove** (his ask, 2026-11-25): `removeDrawing` keeps the sheet
  in a bin (`iso-draw.library.bin`, `loadBin`/`takeFromBin` in
  library.ts, the last 12; not the sheets an Undo division takes out,
  `removeDrawing(id, false)`). For 30 s after a Remove the HUD offers
  **Undo remove** (`#hud-undo-remove`, `lastRemoved` in main.ts), and the
  Projects tab lists **Removed lately** with **Put back**
  (`[data-put-back]`, `binSection` in panels.ts): `putBackSheet` → the
  same `openInPlace` as Open, so it comes back in its place under a new
  id; the old id stays removed (Drive and the other device lose it).
- **Copy area and Paste** (his ask, 2026-11-25: "a box like Move area
  that gives me copy, then paste even on another sheet";
  `src/model/clipboard.ts`): Marks palette **Copy area**
  (`.tool[data-copy-area]` → `host.startCopyArea`, `areaForCopy` in
  main.ts; the same box as Move area, whose HUD also has **Copy**,
  `#hud-area-copy`) → `copyArea`: the pipes with both ends in the box,
  their items, points (one cut off from the rest loses its fitting, keeps
  its joint), hand dimensions between them and the support types they
  use, kept in `iso-draw.clipboard.v1` so any sheet can paste. **Paste**
  (`.tool[data-paste]`, disabled till something is copied; HUD **Paste
  here** `#hud-paste` on a picked open end) → `pasteClip`: new ids
  throughout; onto a picked open end the copy's anchor (the point it was
  cut off the line at, first along the route, else an open end) goes on
  it and is joined (`connectNodes`, same place); else beside the drawing,
  1500 mm east of it. Refused when a pasted pipe lies along one drawn.
  The pasted points are held in a Move area box to drag into place; one
  undo step. Equipment boxes, circles and weld numbers are not copied.

- **From a hand sketch** (his ask, 2026-12-28: "a place to upload a hand
  drawing as a picture, then with a button turn it into a drawing in the
  app"; first done by hand on his CHAM sheet, the skill
  `.claude/skills/hand-sketch`): Command tab, section at the top
  (`sketchSection` in panels.ts): `[data-f="sketch-file"]` photo (made
  ≤1568 px JPEG, `sketchImage`) or **a scanned PDF** (his ask, 2026-12-31;
  `[data-f="sketch-pdf"]`, `sketchSource`: sent as it is as a `document`
  block, at most `SKETCH_PDF_MAX` 20 MB, shown by name and page count,
  **every sketch in it a sheet of its own** (his ask, same day: "I got
  the first drawing — what about the rest?"; the answer is `{ sheets:
  SketchReading[] }`, streamed with `max_tokens` 64000, drawn one after
  another as sheets k…n of the project, renumbered, the first left on
  screen, the guesses headed "Sheet k:"), `[data-f="claude-key"]` his Claude API key
  (localStorage `iso-draw.claude.key`, this device only, charged to his
  account; a 401 clears it), an optional hint `[data-f="sketch-hint"]`,
  **Draw it** `[data-a="sketch-draw"]` → `drawFromSketch` in main.ts →
  `readSketch` in `src/model/sketch.ts`: `@anthropic-ai/sdk` in the browser
  (`dangerouslyAllowBrowser`), `claude-opus-5-6`, effort high, fallbacks
  "default", structured output (`SketchReading`: commands, project,
  lineNumber, weldCode, notes, stockWelds, assumptions). The reading rules
  are `SKETCH_PROMPT` (keep in step with the skill). The result goes on a
  new sheet (`startFreshSheet`, as New) through `applySketch`: the commands
  (`+SUP 500 H=2620` carries a support's detail; `END FLG` right after
  ORIGIN flanges the first end), not to scale, title block, notes, Weld
  every 6 m with a hand dimension over the run it cut, then Tidy; the
  commands stay in the box to correct and Apply, the guesses are listed
  under the photo. The SDK doubles the app file (~1 MB) and carries a literal U+FFFD, which
  the artifact server refuses: `scripts/artifact.mjs` writes it as `\uFFFD`. The smoke stands
  in for api.anthropic.com with `page.route`.

## Before every push

- `npm run app`, then `npm run smoke` (Playwright, ~5 min, ~236 checks). Run
  it in the background with a **fresh log name per run** and wait for its
  final line ("all checks passed" or "check(s) failed"); a shared log name
  once mixed two runs. Never `pkill -f` (it kills the shell), and do not
  wait with `pgrep -f smoke.mjs` (it matches the waiting shell itself). It
  needs `dist/artifact.html`, so build with `npm run app`, not
  `npm run build`, before it.
- Reproduce every complaint with a Playwright screenshot (a script in
  `scripts/_shot.mjs`, deleted before commit; `deviceScaleFactor` + `clip`
  for close-ups; pen via CDP `Input.dispatchMouseEvent` with
  `pointerType: 'pen'`, fingers via `Input.dispatchTouchEvent`).
- Test at an iPad viewport (1180×820 / 1366×1024) as well as desktop.

## Decisions already taken (do not undo)

- Symbols, tags, balloons and lettering are a **set size against the
  pipe** (`sheetScale` option, default 15 = "100%"; `symbolSizeFor`,
  `SYMBOL_MM` = 2.4 mm half-size). They do not scale with pipe length or
  zoom. Valves too (`faceReach` is capped). **View → Symbols**
  (`#opt-symbols` in the View menu, 53%…220% = sheetScale 8…33,
  `syncSymbolSelect` in main.ts) and the print dialog's "Symbols against the pipe" set it.
  The **printed sheet keeps the screen's proportions** (his complaint,
  2026-09-24: "on screen it looks good, printed the pipe comes out
  stretched"): `renderSheet` → `fitSheet` in sheet.ts uses the screen's
  symbol size (`sheetSymbolAt`), clamped on the paper to at least
  `SHEET_SYMBOL_MM` (1.35 × `SYMBOL_MM`, ≈3.2 mm; a long line once
  printed with tiny symbols) and at most `SHEET_SYMBOL_MAX_MM` (1.7 ×
  that). **Symbols set under 100% print in the screen's own
  proportions** (his DESHANIM sheets, 2026-11-11: "see how tidy it all is
  in the program, and how ugly when printed" — at Symbols 67% the sheet
  printed at the 100% least, 1.7 times as big against the pipe as on
  screen, and the weld tags he had laid out clear sat on each other; a
  least following the chosen size still printed them 1.15–1.65 times as
  big): `sheetSymbolFloor` is `SHEET_SYMBOL_MM` at 100% and over, else
  only `SHEET_SYMBOL_LEAST_MM` (0.65 × `SYMBOL_MM`, ≈1.6 mm). A dense sheet
  then prints small on A4: A3 it is, or Divide into sheets. **Weld numbers
  are always printed** (`showWelds: true` on the sheet; View → Weld nos is
  the screen's only — his sheet 1 printed a list of DSH numbers and none
  on the drawing). It fits **everything drawn** to the area — labels, dimensions,
  balloons — by measuring the rendered content with `getBBox` in a
  hidden SVG (`measureContent`, the `.hits` groups removed) and fitting
  again (up to three passes), so bigger lettering never runs off the
  frame. The note reads "SCALE 1:R (FITTED TO SHEET)". Dimension figures
  (`.dim-text` 1.15 × symbol) and weld numbers (`.weld-no` 1.0 ×, bold)
  are set large on his request; balloons stay at 0.72 ×. The weld
  number's box is **as tight as it reads** (`weldTagSize` in tidy.ts,
  used by the renderer and Tidy alike: width from the characters, a dot
  or space narrow, W wide, plus 0.55 symbol; 1.3 tall; his ask,
  2026-09-26: "the rectangle as small as it can be").
- Fitting reach is fixed (`FITTING_REACH`); weld marks sit on the symbol's
  end and are part of it — no line between dot and symbol.
- A flange **breaks the line** (`node.flange`, flanged joint). Continuing
  past a flange goes straight only. Ending a run with a flange draws that
  flange alone; a dashed mating flange appears only for a blind/equipment.
  A flanged joint picked shows **Remove flanges** on the HUD Delete button
  and in the panel: `removeFlangeJoint` in edit.ts takes the pair out and
  merges the two collinear runs into one (inline items re-offset, visual
  lengths summed), leaving no joint; on a turn only the flanges go.
- **One balloon per item number**; balloons and weld tags (rounded boxes)
  are on thin leaders and are **draggable** (`itemOverrides`,
  `weldOverrides[key].tag`). `analysis.items` holds **every** place an item
  is (`ItemInstance.line` = list line key); the renderer picks one per
  line: `drawing.balloons[line]` `{ at: instanceKey }` or `{ hidden }`,
  else the place whose balloon lands farthest from figures, weld tags and
  balloons already put down (capped at six radii, so the first place wins
  when all have room). Dragging a balloon pins it to that place. Items tab:
  a per-line select (`[data-balloon-at]`: room / each place "E N U" / none);
  point and item panels: "Balloon n here" / "No balloon n" buttons
  (`[data-a="balloon-here"]`, `[data-a="balloon-off"]`). Support callouts drag the same way
  (`itemOverrides['sup:<id>']`).
- **The letter keypad** (`openInlineEditor` in main.ts, mode `text`: weld
  numbers, support callouts, run notes) is a keyboard in capitals (his
  ask, 2026-09-28: "all the English letters, capitals, with a point and
  numbers"): 1–0, QWERTYUIOP, ASDFGHJKL., ZXCVBNM-/⌫, SPACE and OK, ten
  to a row; what a keyboard types there is set in capitals too, and a
  weld number typed anywhere in small letters (his "St 1/2" from the
  Welds tab) is read in capitals by `analyse`. **The mark opens at the end of the text** (his
  ask, 2026-10-01: "the mark right at the end, not over the whole name"):
  in text mode nothing is selected and a key adds to what is there
  (`fresh` only in numeric mode, where the first key still types over the
  figure).
- Weld numbers are editable (typed on the drawing or in the Welds tab). A
  joint can be marked **not welded** (`weldOverrides[key].skip`: hollow
  mark, no number, numbering runs on, off the list; "No weld here" on the
  weld keypad, "Weld after all" in the Welds tab).
- **Dimensions** are moved by dragging their figure (`dimOverrides[key]`
  `offset`/`along`, the figure's hit carries the frame) and taken off with
  the keypad's "Delete this dimension" (his word, 2026-09-23; still
  `hidden: true`, so off the drawing and the sheet; the run panel's
  Dimension: show brings it back).
- **A deleted dimension leaves its piece free** (his ask, 2026-09-28:
  "not only the display — all of it goes, and the piece is free, with no
  fixed dimension, until I dimension it again"): the keypad's Delete
  sets the override to `{ hidden: true }` alone (its drag offset goes
  too). A hidden pipe piece (run `runId:i` or header `hdr:<chain>:i`, not
  a valve's own face to face) is **free**: a dimension typed on the same
  straight line (`straightLine` in edit.ts, through every point where a
  run goes straight on) goes through `applyAgainstFree` first — what lies
  between the typed piece and the nearest free piece (after it, else
  before) moves as one, points with all that hangs off them and items
  alike, and the free piece gives; what lies past it stays. Refused when
  the free piece has no pipe left to give (says the most it can be). No
  free piece on the line: typed the usual way. A free piece running out
  to an **open end** with too little pipe to give (a valve's flange and
  blind) lets the end go instead, all past the typed piece with it (his
  Strauss sheet, 2026-09-28: "I cannot change the 120"); one with no
  pipe in it at all takes the end along whichever way (typed shorter it
  opened 11 mm of pipe between the valve and its blind, and the blind
  became a flange with a pipe after it — same day). `reseatLastFlange`
  (in `uncoverPoints`) puts such a sheet right: a valve with a
  `lastFlange` under 25 mm short of its open end gets the end back. A header's old
  dimensions count as taken off (`headerTakenOff` in drawing.ts, used by
  the renderer, `applyMeasureOnLine` and the run panel's Dimension
  select, which reads "hide" then) only when its old `chain:` pieces were
  hidden: an old `olet:` location hidden alone left the 3" line off his
  header with no dimension at all; Dimension: show clears those too. The pipe's panel lists its
  free pieces (`freeDimensions`, `[data-a="dim-again"]` "… — dimension it
  again"), which brings the figure back, fixed, to type.
- **Tidy** (toolbar `#tidy`, `tidyDrawing` in main.ts, `tidyLayout` in
  `src/render/tidy.ts`; his ask, 2026-09-23): lays out every dimension,
  weld tag, balloon and pipe letter so nothing clashes, close to the pipe,
  in one undo step, written as ordinary overrides (`dimOverrides`,
  `weldOverrides[k].tag`, `itemOverrides` + `balloons[line].at` pinned,
  `pc:` letters, cleared when the default spot is free) so all can still
  be dragged. The renderer hands over what is drawn through
  `RenderState.collect` (`LayoutSpecs`: pipes, symbol/weld points, fixed
  texts such as equipment names and run notes, dims, tags, balloons,
  letters); every shape is a capsule. Dimensions go first in **rows**:
  collinear, non-overlapping pieces (a run broken at valves) share one
  offset, a chain total or olet location its own row further out; nearest
  free row, away from the drawing's middle if it can. Then labels on
  leaders: 16 directions at growing reach, square off the pipe preferred,
  leaders kept off pipes and each other. Laid out at the larger of the
  on-screen and printed symbol size (`sheetSymbolSize` in sheet.ts), so it
  holds on the PDF too. A to-scale sheet with a 19 m pipe still crowds
  its fittings into a corner: nothing tidy can do but spread them.
  **Lines kept from crossing** (his ask, 2026-09-26, HILLEL sheet 4: "see
  how lines cross and lie on each other"): each leader is judged as it is
  drawn — a pipe's balloon or letter from the nearest point of its pipe
  (`feet`, the run's drawn segments, from the renderer), a tag from its
  weld; dimensions carry their whole line past the end ticks and their
  extension lines (`labelsOnly`, obstacles for labels, not for other
  dimensions); against a pipe only a real crossing counts, and symbols
  right by a leader's own point are ignored (at a tee every spot was
  "hit" and real crossings slipped through). Clashes are **weighted** by
  what they fall on (`UNDER_BOX`, `ACROSS`): lettering, labels and pipes
  worst, a dimension line next, another leader, a dashed extension line
  least. 24 directions, reaches out to 12 symbols, then three passes
  placing each label again against all the rest, **then all together**
  (his Strauss sheet, 2026-09-28: "the marked lines cross each other"):
  up to four passes in which each label is tried at its 20 best spots
  against the cost of the whole drawing (`totalClash`, recomputed only
  for the labels near the move), and two labels near one point change
  places when that costs less (one alone could not get there). Two
  leaders leaving one point — an olet's header weld and its balloon —
  used to count as crossing at their start and drove both to odd spots:
  two leaders count as crossing only where they cut each other past
  their starts (`cut`, a proper intersection, not a distance). A leader
  across a dimension line costs 5, across another leader 3; one running
  along a pipe within 0.3 symbol counts as on it. **Distance is priced
  in the same terms as a clash** (his second round, same evening, "see
  how I set them, do the same": everything close in, leaders short): a
  spot costs `(reach/s − 2.4) × 0.6 + (1 − square) × 0.5`, so a leader
  four symbols longer costs about a box on a dimension line, and a
  label is kept close rather than sent far off to clear a dashed
  extension line (it used to be clashes × 1000). Tags may sit from 1.8
  symbols and balloons from 1.9, right beside the pipe between it and
  its dimension row, as he sets them. A row of dimension pieces that cannot lie clear as
  one (a header with a branch off either side) is laid out **piece by
  piece**, each on its own side (`placeRow` on a copy first), as he does
  by hand; a row on its own may go out to 13.5 symbols.
  `tidyLayout(specs, trace?)` reports every label's cost and why, with a
  `probe` for any spot, for tuning. **The items as drawn** (his DESHANIM
  sheet, 2026-10-21: "Tidy is not doing the job well" — the dimension row
  ran through a support's base and the valves, a balloon sat on a figure,
  short figures ran together): `symbolOutlines` in main.ts renders the
  drawing into a hidden SVG and traces every shape of `g.component` (not
  `g.node`: a fitting hugs its point, and traced tees drove weld numbers
  across the dimensions on the HILLEL check) into segments every 0.6
  symbol (`LayoutSpecs.outlines`, kind `outline`). A symbol counts **once**
  per label however many segments it touches (box on it 9, leader on it 2;
  a leader may leave through its own item within 1.2 symbols). A label
  over a **figure or lettering costs 14**; a leader across a dimension
  line stays 5. A figure's capsule stands where the text really is
  (baseline 0.75 symbol off the line, middle 0.45 further). Figures in a
  row are kept 0.8 symbol apart, and a figure too wide for its piece may
  stand **past the piece's end** (`along` < 0 or > 1, the line carried on
  under it in `renderDimension`, a drag may take it four symbols out) but
  never beside another piece of its line, whichever side that piece's row
  is. A row that cannot lie clear as one is cut into **runs of
  neighbours** that can, each on one line (one by one they stepped out
  like a staircase). Dimension rows start 3
  symbols off the pipe so the **pipe letter** fits between, and a letter
  may sit anywhere along its pipe, close beside it with no leader
  (`besideAlong`; the renderer draws no leader within `LETTER_BESIDE`).
  **Line-end notes** ("CONT. FROM SH.1", `node.terminal.note`) are
  dragged with the pen like a balloon (`itemOverrides['en:<node>']`, the
  text centred there, a leader back to the end once moved; his ask,
  2026-09-26) and placed by Tidy as a label (`LayoutSpecs.notes`, left at
  home when that is clear). A reducing tee's note is a fixed text for it; the tee's note is set along the header off the tee, clear
  of the extension lines that leave the tee.
  A tag or balloon dragged over a figure sits above its target and once
  made the figure untappable ("the 468 won't let me edit it",
  2026-09-23): `buriedFigure` in canvas.ts looks through the element
  stack under the pointer and gives a tap within ~16 px of a figure's
  centre to the figure — and only when the tap is nearer the figure's
  centre than the tag's own (zoomed out, a dashed run's note sat within
  16 px of the run's figure and every tap on it went to the figure).
  Do not put `dimHits` on top of the tag layer
  instead: its radius grows with the view, and zoomed out it swallowed
  taps on the pipe.
- A run can be **fittings joined directly** (`run.direct`, HUD "No pipe —
  fittings touch", panel Pipe select, `setRunDirect`): pulled in to the sum
  of the take-outs, one weld mid-run "ELBOW / OLET", cut 0, no pipe on the
  list. A run with **no pipe left** in it (take-outs, including a terminal
  flange/transition, use it all; no inline items) counts as touching
  automatically (`touching` set in `analyse`): one weld named for both ends,
  never two welds on one spot.
- Dimensions are typed on the drawing: tap the figure. The editor opens on
  **pointerdown** (iOS only shows a keyboard inside the touch gesture) with a
  **keypad** above the tap (the box itself is the keypad's top row, so
  what is typed is always in sight: a keypad taller than the 168 px it was
  placed by — its Delete row — once covered the box, "I type the dimension
  and cannot see it", 2026-09-26; placed by its measured height, clear of
  the figure), and the canvas captures the pointer so
  the lift is not lost (a lost lift once turned every later tap into a
  pinch — `onPointerGone` in canvas.ts guards this).
- Not-to-scale mode draws each run at its tapped length (`run.visual`);
  handles on a picked run stretch it without turning it. **Drawn length**
  (`drawnLength`/`minDrawnLength` in drawing.ts, used by `layout`, the
  stretch maths and `slideDrawnTo`): `visual` if set and at least the
  floor, else the true length capped at `schematicLength` (1500); never
  under the floor of six symbols (`SYMBOL_MM × sheetScale × 6`, now
  defined in drawing.ts and re-exported by the renderer). A `visual` under
  the floor is a leftover (`splitRun` shares it in proportion, so a
  reducer's run got 5 mm; a 19 m header once carried 35) and is ignored;
  a drag clamps to the floor. His complaint (HILLEL YAFEH, 2026-09-23):
  the 19 m pipe drawn as a stub, and shortening it "changed the
  dimension" — his sheet was in fact **to scale** (`schematic: false`),
  where a handle drag is the true length by design. Not to scale, each
  piece is laid out from its first node's true position (was the origin,
  so two pieces overlapped), and an equipment box stands on the drawn
  position of the node at its `at`.
- **Items along a run not to scale** (his complaint, 2026-09-24: "spool 8
  is drawn squashed and I can't change its length; the print is fine",
  then "piece C, the same"): with big symbols, two valves on a short
  drawn run lay over each other and the spool between vanished.
  `drawnStations` in drawing.ts (kept per run in `analysis.stations`,
  schematic only) maps true distance along a run to drawn distance
  piecewise: each item (valve/reducer/transition…, not marks) takes its
  symbol's width (1.2 symbols + flange hub each side, none on a bare or
  last-flange-off side), each pipe piece at least 2.5 symbols (+1.4 at an
  end with a fitting/terminal; none where item faces touch, a hub against
  an end flange), the rest shared by true length. `runDrawnFloor` is the
  run's floor (at least `minDrawnLength`); `drawnLength` uses it, as do
  the stretch handles and `slideDrawnTo`. The renderer places items,
  dimension ends, chain dimensions and weld/letter/balloon points through
  `drawnShare`; `offsetFromPaper` in main.ts goes back with `trueAtShare`.
  To scale nothing changes. Lengthening the run (handles) gives the room
  to the pipe pieces. **Dragging an item** reads the pen through the
  stations and run ends as they were when the drag began, laid out
  without the item itself (`slideFrom.stations`/`ends` in main.ts):
  read through the live layout, which changes as the item moves (a gap
  opening adds its minimum), a valve flicked between two places ("it only
  jumps between two points", 2026-09-24). It is **taken hold of where the
  pen went down** (canvas.ts sends that point first, `drag.grabbed`;
  `slideFrom.grab`): it moves by as much as the pen moves, from where it
  stood, so it never jumps on being touched (the layout without it put
  the pen 40 mm off on an iPad-sized screen — "fixed for our case only,
  the other branch still does it").
- **A valve across a point** (his complaint, 2026-09-24, Strauss sheet: "a
  dimension to the centre of the valve"; "I can't pick pipe A between the
  two valves to put an olet"): valves put on an end once sat centred on it
  and the line was drawn on from that point. `uncoverPoints` in edit.ts
  (run on load, in `replaceDrawing` and after every `host.edit`) moves such
  a plain point out to the item's face, flange included, with everything
  beyond (`stretchRun(..., moveEnd)`), so the pipe after it keeps its cut
  length, then joins it through (`joinThrough`) and drops hand dimensions
  to it. `stretchRun` now refuses to make a run shorter than its items
  reach from the end that stays (the clamp left a valve across the end).
  A run whose items leave no pipe is still dimensioned unless all its
  items are reducers (`allItem`). **An olet goes into the pipe tapped**:
  a run selection carries the paper point tapped (`Selection` run `at`,
  set in canvas.ts), and `oletSpot` in tools.ts splits the run in the
  middle of the length of pipe between items that contains it
  (`runOffsetAtPaper` in the renderer), else of the longest one, never
  inside a valve; none left, it says so.
- **A valve's own dimension is typeable** (his ask, 2026-09-24: "dimensions
  from the fittings' centres, but a valve to its flange and the valve on
  its own, never to its centre; and the valve's dimension editable"). A
  run or header is dimensioned node/fitting centre to valve face, the
  valve face to face, and on (`dimensionStops`/`chainStops`, unchanged).
  Typing the valve's figure sets `comp.ff` (its face-to-face, read by
  `componentTakeout(kind, dn, flanged, ff)` everywhere the item is at
  hand) through `setValveFaceToFace` in edit.ts: the face on the run's
  start side (the chain's start side on a header) stays, the far face and
  flange move, refused if it would leave its run or reach an item beside.
- **A dimension up to a valve face moves what is bolted to it** (his
  complaint, 2026-09-27: "why can I not change this 250" — the pipe up to
  two valves bolted face to face): `applyDimension`'s "up to a valve
  face" case moves the valve and every item after it with no pipe
  between (faces or flanges touching, `bare`), and refuses, saying the
  most it can be, when that would run into the next item or off the end.
  It used to move the first valve alone, into the second.
- **Moving an item keeps the line's length** (his complaint, 2026-09-24:
  "moving the olet stretched the header; any item in a line or on its end
  must move without the pipe's length changing"). `onSlideNode` in
  main.ts restores the drag-start snapshot on every step and applies the
  absolute target (steps used to add up: not to scale each step grew the
  drawn line). To scale, `slideNodeTo` moves the point between the far
  ends, no nearer either end than that side's take-outs (`len - cut`) or
  the items on it (`itemHalf` in drawing.ts), and shifts the offsets of a
  run starting at the point so its items stay in space. Not to scale,
  `slideDrawnTo` shares the two sides' drawn total, each at least the
  floor. `slideLimits` keeps a dragged valve between its run's ends and
  its neighbours (marks pass freely; where it stands is always allowed).
  `splitRun` gives the halves the parent's **drawn** length in proportion
  when not to scale (each at least the floor), so an olet or valve put in
  a long run no longer draws it twice as long. The chain's dimensions
  are placed along the chain run by run as drawn, so an olet's location
  dimension ends on the olet not to scale too.
  **Still stretched, one way, a few times** (2026-09-24, second round), for
  two reasons, both fixed: at its limit the short side came back
  1e-13 under the floor and `drawnLength` drew it at its whole length
  (now a visual within 0.5 mm of the floor counts, and `slideDrawnTo`
  keeps both sides to 0.1 mm); and with the header picked, the stretch
  handle on its end lay over an olet beside it, so "dragging the olet"
  stretched the pipe — `nearestPoint` in canvas.ts now gives a pointerdown
  to whichever node/item/handle hit-dot under the pen has its centre
  nearest (the one touched unless another is 2 px nearer). A header
  stretched before the fix is drawn at its own length again with the run
  panel's **Redraw at its own length** (`[data-a="drawn-reset"]`, not to
  scale, when a run of the group has a `visual`; `resetDrawnLength` in
  edit.ts: one run loses its `visual`, a header group gets its capped
  total shared in proportion to the true lengths).
- Lines never overlap (`overlapsExisting`); crossings gap the rear line.
- Toolbar Joint select (BW/SW/THD) sets the picked point's joint, else the
  drawing default. **A line drawn from a threaded or socket-weld olet takes
  the olet's joint** (his complaint, 2026-09-24: the elbow on a line off a
  threadolet came out BW): `inheritedJoint` in `analyse` follows the
  olet's branch runs out to another olet, a flange or a point with its own
  `joint`; `pointJoint(node)` = own, else inherited, else the drawing's,
  used for every joint mark, weld, BOM suffix and terminal symbol, and
  exposed as `analysis.nodeJoint`/`analysis.inheritedJoint`. The node
  panel's Joint select reads "Automatic — Threaded, as its line from the
  threadolet" and can set the point on its own. SW marks' lips point back over the pipe. In SW/THD mode
  a flanged valve gets SW/THD flanges (`valveFlangeKind`).
- **ASA or DIN flanges** (his ask, 2026-11-15: "I have a lot of DIN
  flanges — let me choose ASA or DIN"; he chose a sheet default with each
  flange settable, DIN at PN16 only): `options.flangeStd` (unset = ASA),
  set by the **ASA | DIN switch under Flanges** in the palette
  (`[data-flange-std]`, kept when a new sheet is started), and per flange
  in its panel's **Standard** select (`[data-f="flange-std"]`: As the
  sheet / ASA / DIN) on an end flange (`terminal.std`), a flanged joint
  (`node.flangeStd`) and a flanged valve (`comp.flangeStd`, both its
  flanges); all through `setFlangeStd` in edit.ts, which keeps an item
  welded straight to an end flange against it (the end point comes in or
  out by the difference). `stdOf(drawing, own)` resolves it;
  `componentTakeout(…, ff, std)`, `terminalTakeoutOf(kind, dn, std)`,
  `flangeLength(dn, std)` and `NodeInfo.flangeStd` carry it. DIN is DIN
  2633 / EN 1092-1 type 11 PN16 (`DIN_WN_LEN`, 3": 50 against ASA's 68;
  `DIN_FLANGE_OD` for 3D); SW/THD flanges keep the ASA hub lengths. On the
  list a DIN flange reads `WELD NECK FLANGE DIN PN16` (`flangeStdSuffix`),
  an ASA one as ever; weld names stay `PIPE / WELD NECK FLANGE`. Valve
  face-to-face stays ASME (typed over where a DIN valve differs).
- **A blind keeps its flange's weld** (his complaint, 2026-09-27: "adding
  a blind takes away the weld between the flange and the pipe"): a
  `FLG_BLIND` end is a blind bolted to a flange welded on the pipe,
  `terminal.under` (WN / SW / THD; `setTerminal` keeps the flange already
  on the end, else the line's kind). `terminalWeldKind` gives that flange
  for the weld (joint, name `PIPE / WELD NECK FLANGE`, reach), the take-out,
  the list line beside the BLIND FLANGE one, and the symbol
  (`terminalSymbol(..., under)`).
- PE/CS transition: weld on the CS side, six dashes on the PE side; it ends
  the steel.
- Palette (`src/ui/tools.ts`): Flanges WN/SW/Thd/Blind (SO and Lap removed
  on request), Fittings, Valves (Ball, Ball air, **Ball SW, Ball Thd** — his
  ask 2026-09-24: tool `{ valve, ends }`, `place(host, kind, ends)` sets
  `comp.ends`; SW gets two SW welds, Thd marks and no welds, no flanges,
  never bolted on an end; the list names a valve with SW/THD ends like a
  fitting, `BALL VALVE SW 3000#` / `BALL VALVE SCR'D 3000#` via
  `jointSuffix` — small bores that default to threaded read so too),
  **Regulator, Filter, Relief** (his ask, 2026-09-27, symbols looked up
  on the web and shown him first): in-line items that behave as valves
  (`categoryOf` → VALVE: flanged, two flange welds, bolted on an end,
  face-to-face typed over, `VALVE_FF.REGULATOR/FILTER` = the globe's).
  `REGULATOR` (PRESSURE REGULATOR, commands REG/PCV): bowtie, diaphragm
  dome and spring on the stem, the **sensing line** dashed to a dot on
  the pipe downstream (`.sensing-line`), `comp.flip` = flow toward the
  run's start (panel "Flow"). `FILTER` (FILTER, FLT): a paper-filled
  diamond with a dashed line across (ISO 10628). `RELIEF` (RELIEF VALVE,
  PSV) is an angle valve: inlet along the line, outlet to the side with
  its flange and an arrow, spring over the inlet's line — meant for the
  end of a branch. All three in 3D (regulator dome + sensing tube,
  filter housing in green, relief outlet and bonnet). **Meter** (his ask,
  2026-10-18: "add a meter"): `METER` (commands METER/FM), in the Valves
  group after Filter, the same kind of in-line item: a paper-filled box
  reaching its faces with an M drawn in strokes, `VALVE_FF.METER` (turbine
  3×DN, 171 at the small rotary sizes; typed over like a valve's), on the
  list as METER, a yellow box with its register on top in 3D.
  **Couplings** in Fittings (his ask, 2026-09-26: "COUPLING SW, the
  socket one, and COUPLING NPT"). **A coupling is a fitting on a point**
  (same day: "every fitting splits the pipe it goes into in two, except
  olets"): `node.fittingOverride = 'COUPLING'` + `node.joint` SW/THD
  (`inferFitting` gives `COUPLING` on a straight degree-2 point),
  `couplingKindAt`/`couplingName` (`COUPLING SW 3000#` / `COUPLING NPT
  3000#`), take-out through `nodeFittingTakeout` (B16.11 "E"/2 + 1.6 mm
  set-back `SOCKET_GAP`; NPT "W"/2 − thread engagement), welds are fitting
  legs `n:<node>:<run>` (SW numbered, THD marked only) at `WeldReach`
  `coupling` = `COUPLING_REACH` 0.7 symbol, drawn as a paper-filled sleeve
  on the point (renderer's node loop). Palette `Cplg SW`/`Cplg NPT`
  (`placeCouplingTool` → `placeCoupling` in edit.ts): on a pipe, split in
  the middle of the length tapped (`oletSpot`) and the dimension up to it
  opens; on a plain point, on it. Its weld marks are no touch target
  (they lie over the point, which must stay pickable to drag); their
  numbers are typed on the tags. HUD/panel **Remove coupling**
  (`removeCoupling`, joined through). The kinds `COUPLING_SW/THD` stay as
  inline kinds only for commands (`+CPLSW`/`+CPLNPT`) and sheets made the
  first way: `couplingsToPoints` turns them into points. **A coupling
  every 6 m on pipe 1 1/2" and under**: `autoCouplings` in edit.ts, run
  after every `host.edit`, typed commands, on load and in
  `replaceDrawing`: each straight line through the app's own couplings
  (`node.autoCoupling`) is measured as one (`pipeSpans` on the whole,
  take-outs and items off) and cut every `PIPE_STOCK` 6000 of bare pipe;
  when the places change it is joined through and cut again, the points
  and runs **keeping their ids** (weld numbers typed on them stay); NPT
  where the line's start point is threaded, else SW; not on dashed/direct
  runs. One dragged or typed up to by hand loses `autoCoupling` (his);
  one removed sets `run.noAutoCoupling`; the run panel's Couplings select
  turns them on/off along the line (`setAutoCoupling`). 2" and over: never
  automatic, by hand only (his word: "on 2" only the option to put it in
  by hand"); `wantsAutoCoupling`/`offersAutoCoupling` are small bore only.
  **A butt weld every 6 m** (his ask, 2026-10-26: "a button that adds a
  weld every 6 m on BW pipe running longer than 6 m, on every piece at
  once"): Welds tab **Weld every 6 m** (`[data-a="stock-welds"]`) →
  `addStockWelds` in edit.ts: every length of pipe as cut
  (`analysis.pieces`) longer than `PIPE_STOCK` on a butt-welded line (both
  ends' `nodeJoint` BW, not dashed) is cut 6 m from the end the route
  comes from (`stockCutSpot`, through an olet on a header too, never
  within 100 mm of it) at a plain point welded pipe to pipe, again until
  none is longer; one undo step; pressed again it adds none.
  **Threaded union** (his ask, 2026-09-30: "add a threaded union; show it
  to me before adding it"; three symbols shown, he picked the book one
  and corrected it): a coupling point with `node.union` (palette
  `Union NPT`, `.tool[data-kind="UNION"]` → `placeCouplingTool` →
  `placeCoupling(…, union)`; `+UNION` commands go to a point through
  `couplingsToPoints`). `couplingKindAt` gives `UNION`, named `UNION NPT
  3000#` (`couplingName(joint, union)`), take-out from `UNION_THD_L`
  (MSS SP-83 class 3000 length / 2 less the thread made up). Drawn: its
  thread marks at `UNION_REACH` 0.5 symbol (closer in than a coupling's,
  `WeldReach` `coupling` carries `body`), **no pipe seen between them**
  (`.sym-gap`, a paper fill with no stroke) and the nut's double line
  across the middle, ±1.05 symbols, longer than the threads (his three
  corrections). HUD/panel **Remove union**; 3D: the ends and a wider nut.
  **Half coupling** (his ask, same day: "a half cplng that behaves exactly
  like a threadolet"): an olet point with `node.halfCoupling` (palette
  Branch `Half cplg`, `.tool[data-half]`, `{ olet: 'THD', half: true }` →
  `placeOlet(…, half)`, the olet dialog titled "Half coupling on …").
  Everything olets do (rides on the header, branch drawn from it, header
  weld BW, branch thread) with its own name `HALF COUPLING NPT 3000#`
  (`oletLabel(joint, half)`, on the list by the branch size), take-out
  `oletTakeout(…, half)` = header OD/2 + `halfCouplingLength` (half the
  coupling's W) less the thread made up, drawn as a sleeve standing on
  the header (`halfCouplingSymbol`), a straight sleeve in 3D, **Remove
  half coupling**; its panel's Ends select is Threaded / Socket weld. One
  point carries one kind (an olet and a half coupling do not share it).
  **An end note is typed over on the touch** (same day, his "CONT. FROM
  SH.2": "let me change this text"): `data-balloon="en:<node>"` →
  `onEditEndNote` (letter keypad, "Remove this text"), as a run note; the
  panel's End note field no longer drops the rest of the end (a
  continuation's `dn`/`schedule`).
  Branch (tee, olets), Marks
  (Support, L50 support, AG/UG), Joints (a BW weld: `placeWeld` splits the
  run at a plain point, welded pipe to pipe, dimension opened). Two columns
  on tablets so all fit.
- **A 45° elbow** (his ask, 2026-10-18: "add a 45 elbow to the
  fittings"): runs are otherwise along the six axes, but the analysis
  already takes any angle (`inferFitting` gives `ELBOW_45` at 45°, its
  take-out, `PIPE / 45 ELBOW LR` welds, the list line, the 3D sweep). The
  Fittings palette's **Elbow 45** (`.tool[data-elbow45]` → `placeElbow45`
  in tools.ts) works on an open end (picked, else the one the pencil is
  at, `host.drawingFrom`): `elbow45Dialog` in main.ts asks which way it
  turns (the axes square off the line, `[data-f="e45-turn"]`) and the pipe
  at 45°, centre to centre (`[data-f="e45-length"]`, default 500, the
  offset's two legs shown), then `route45` in edit.ts lays that run
  (`arrivalAt` = the way the line comes in) and the pencil is armed at its
  far end. Drawn on from there the way the line first went, the second
  45° of an offset comes by itself. The pipe at 45° is a SKEW run in the
  runs list; its figure is typed like any other (`stretchRun` goes along
  the run). Not on an end with a flange, cap or other end piece.
- **An elbow turned** (his HAM-LET sheet 2, 2026-10-18: "rotate the 90
  elbow between W5 and W6 to get pipe E pure east" — a riser, W 330, a 45°
  to the NW, wanted ending east): a corner point's panel has **Line after
  it goes** (`[data-f="elbow-turn"]`, `elbowTurns` in edit.ts, eight 45°
  steps, each named by the pipe after the elbow and, where the line turns
  again, the one after that: "North-east, then east"). `turnElbow` rolls
  everything on the elbow's turning side (the side without the drawing's
  first point, `elbowSides`) about the leg that stays (it must lie along an
  axis): points, pending olet ways and equipment boxes (those two only by
  quarter turns), refused when it would land on the line. Lengths, items
  and weld keys stay. A horizontal 45° pipe can fall on the screen's
  vertical in some views: Rotate shows it. The side that stays is the
  one the line starts from (`routeStart`, else the CONT. FROM end, else
  the first point). **A tee's branch turns the same way** (his ask,
  2026-10-26: "as I change an olet's direction, the same for a tee and
  elbows; these outlets to the other side"): a tee on a straight header
  (`teeSides`, via `turningSides`) offers **Branch goes** in the same
  `[data-f="elbow-turn"]` select, the branch and all that hangs off it
  rolled about the header's line by `turnElbow`; refused when the branch
  comes back to the header.
- **Closing a gap**: drawing from an open end and tapping an open end of
  **another piece** (`samePiece`) joins them (`connectNodes` in edit.ts, `onConnect`): one run when they lie
  on a line, else legs round a corner, the way with the fewest turns
  (straight out of / into the ends where possible), refused if it would lie
  along a line already drawn. Elbows come from the turns as usual. Tapping
  any other point while drawing still just moves the pencil there. An end
  joined straight on is **joined through** (`joinThrough`), so no plain
  "white point" is left where the gap was (his complaint); the tapped
  point may then be gone, and `onConnect` clears the selection/anchor.
  The HUD/panel say **Delete pipe** for a run (one length only).
  **Two ends of one line** (both off the same header, his complaint
  2026-09-24: "I marked the point but cannot join the two lines") are
  joined by hand: an open end picked offers **Join to another end** (HUD
  `#hud-join`, panel `[data-a="join-from"]`, `host.joinFrom` →
  `state.joinFrom`; the next node tapped completes it in `onSelect` via
  `joinPoints(from, to, dn, schedule, arm=false)`, the new pipe the size of
  the picked end's run; Escape cancels). Any piece, same one included.
  Two open ends whose **lines cross** (his STATION sheet: a branch up 430
  and a line at 440 ending 10 mm past it) are each carried along their own
  line to the crossing (`crossingOfEnds`/`moveOpenEnd` in edit.ts, never
  back past the far end, clear of other lines) and merged there: one
  elbow, no new pipe. Two open ends in the **same place** are merged into one point by
  `connectNodes` (a corner with its elbow, or joined straight through);
  tapping the picked end again finds the other end there
  (`endInSamePlace`). While drawing, tapping an end of the same line
  still only moves the pencil.
- **Tees** ask first (`placeTee` in tools.ts, the olet dialog with
  `kind: 'tee'`): Branch size, equal (the header's size) or smaller for a
  reducing tee, no direction; then the pencil is armed at the new point
  at that size (`setCurrentSize` after `continueFrom`, which would reset
  it) and the dimension up to it opens. Equal/reducing is still inferred
  from the branch drawn (`inferFitting`).
- **Pipe net** (Welds tab column, `Analysis.pieces`, `PipePiece`, `ROOT_GAP`
  = 2.5 mm): every length of pipe between its welds as cut: take-outs off
  and a 2.5 mm root gap off at each BW weld to a fitting/valve/flange/cap.
  A pipe-to-pipe BW weld takes its 2.5 mm off one of the two pieces (the
  first in route order; he said "one of them, whichever"), the header
  takes nothing at an olet and runs through it as one piece (merged
  in `analyse`; the header weld shows that whole length). Copy list carries
  the column. The printed sheet has the same as a **WELD LIST — PIPE CUT**
  table under the weld summary (`weldList` in sheet.ts), as many rows as the
  column has room for, then "AND n MORE". Every piece carries a **letter**
  (`PipePiece.letter`, `pieceLetter`: A…Z, AA…) drawn in a small box beside
  the pipe (`.pipe-letter`, a third of the way along, dimension side, close
  in; draggable via `itemOverrides['pc:<piece.key>']`, a leader appears
  once dragged); the Pipe net column reads "A 1257.5 / B 1211.5", and the
  Items tab has a **Pipe cut list** by letter (`pipeCutList`).
- **Reducers** (`RED_CONC`/`RED_ECC`, inline): `comp.dn` = large end,
  `comp.dn2` = small end, `comp.flip` = large end on the run's *end* side
  (default: large on the start side). Named `CON RED 4" X 2"` / `ECC RED …`
  (`reducerName`; `COMPONENT_LABEL` is 'CON RED'/'ECC RED'), on the list,
  in the weld joins and the panel heading; each of its two welds carries
  its own end's size. Picking one from the palette opens a **dialog**
  (`reducerDialog` in main.ts: Large end, Small end, a **picture with a
  Flip button** (`reducerPreview` in `src/ui/reducer-preview.ts`, sizes
  over the ends, LINE / OPEN END or RUN START / RUN END under them; he
  asked for "something simple like FLIP" instead of a flow select), and
  "Carry on drawing from its far end" on an open end). The panel has the
  same picture and Flip (`[data-a="red-flip"]`). A reducer always sits in
  **a run of its own** (`placeReducer` in tools.ts splits at both faces),
  so **both faces are points** he can tap: draw on from, or put a flange
  on. On an open end its far face is on the end, the pencil is armed there
  and `currentDn` becomes the outward size. `applyReducer` in edit.ts sets
  the sizes and makes the run each side the size of the end it meets, on
  through degree-2 points up to a branch or another reducer. The symbol
  reaches its faces like a valve (`faceReach`), and its weld marks sit on
  those faces (`WeldReach.comp` → `compCentre` in the renderer), never
  inside the body (his complaint, 2026-09-22). `faceOnNode` in `analyse`
  suppresses the PIPE/PIPE joint at a point an item's face sits on, and
  `jointAt` also matches joints by position. Turning the line right at a
  reducer's face (an elbow on the reducer) is not handled: the elbow's
  take-out wins and the reducer's welds get no pipe.
  **Dragged like a tee** (his ask, 2026-09-25: "does a reducer behave like
  a tee — put in a line, dragged, the pipe split in two"): a reducer in a
  run of its own with a straight run on each side (`blockOf` in main.ts)
  moves as one piece whether its body or either face point is dragged
  (`slideBlock`, from `onSlideComponent`/`onSlideNode`; `blockAt` finds
  the reducer of a face point). To scale both face points move and the
  runs either side change (`slideBlockTrue`, items on them keep their
  place, stopped by `roomOn`); not to scale the two sides share their
  drawn total (`slideBlockDrawn`). Taken hold of where the pen went down.
  **A flange straight on its face mid-line** (same ask): a WN/SW/THD flange
  picked with a reducer's face point selected goes through
  `flangeOnItemFace` in edit.ts: the point (now the joint's gasket) slides
  into the pipe beyond by the flange length at the reducer's end size
  (`stretchRun` through the point; moves what lies beyond only if there is
  no pipe to spare). `itemAtEnd` now also counts a flanged joint on the
  point (`node.flange`, back = its length at the side size), so the
  `n:<node>:flg:<run>` weld is named `CON RED 4" X 3" / WELD NECK FLANGE`
  at that size and the reducer's own weld there is dropped (`onTerminal`),
  `endTakeout` takes the side's size, and the reducer is drawn against the
  hub. `blockOf` accepts such a run, so it still drags with its flange.
  **Against a flange at both ends** (flange, reducer, flange closed up)
  the renderer makes the reducer fill the room between the two hubs
  (`faceHalf` = the room / 2, a flanged joint's hub counted past its
  `FLANGE_GAP`): it used to sit against the far flange only, so to scale a
  piece of pipe showed at the near one with its weld dot off the reducer
  (his marked-up screenshot, 2026-09-26: "here is the end and the weld
  should be; not here; unwanted pipe"). The reducer symbol's body now
  reaches `reach` (its `faceHalf`, where its welds sit) instead of a set
  0.9 symbols, and not to scale a run with **no pipe at all**
  (`drawnPieces` has no free pipe segment) is drawn at its floor
  whatever its true or pencilled length (`drawnLength`): at 206 mm, or
  pencilled long, the set-size reducer sat mid-run with pipe drawn both
  sides (his second marked-up screenshot, "want this to be like this").
  That floor is the **sum of its symbols** (hubs + reducer), not the
  six-symbol `minDrawnLength`: held to six, the reducer filled it half as
  long again ("the reducer's shape is too stretched", 2026-09-25).
  **A reducer keeps its large end in `comp.dn`**: its length is read from
  it (`componentTakeout` → `reducerLength(dn, dn)`). The dialog let him
  pick "large 2 in, small 4 in", measured 76 mm for 102, and the flanges
  closed up on it overlapped it. The dialog, `applyReducer` and
  `sortReducerSizes` (on load, via `uncoverPoints`) swap such a pair and
  turn it about (`flip`), so each end keeps its size.
- **An item straight on a flange** (`itemAtEnd`/`endDn` in drawing.ts): a
  reducer placed on an end that wears a flange/cap/transition sits against
  it (offset = flange length at the outward size + half), and a flange
  put on a reducer's far face point **moves the point out** by the
  flange's length (`setTerminal` in edit.ts; taken off, the point comes
  back in). Then there is **one weld** between them, keyed as the
  terminal's (`n:<node>:term`), named `CON RED 4" X 2" / WELD NECK FLANGE`,
  the size of the reducer's end; the item's own weld on that side is
  dropped, the flange takes that size on the list (`endDn`), and the
  symbol is drawn with its face on the flange hub. A pipe size with
  nothing cut in it (the reducer's own run) gets no list line.
  **Flange + reducer + flange with no pipe** (his ask, 2026-09-23): a
  flange put on the end of the reducer's run leaves a stub of pipe past
  the face with two welds; "No pipe — fittings touch" on that stub
  (`terminalStub` → `joinTerminalStub` in edit.ts, used by `setRunDirect`
  **and `deleteRun`**) removes the stub and puts the end piece on the face
  through `setTerminal`. **The end piece stays where it was** (a flange on
  an equipment nozzle is the datum) and everything on the face's side
  slides up to it (his complaint: "the flange must stay fixed and the
  reducer moves onto it, not the other way round"). `setRunDirect` returns
  that point and the HUD/panel select it. Weld overrides on
  `n:<end>:term` are carried to the face.
- **A valve's flange welded straight to a reducer** (his DESHANIM sheet,
  2026-10-20: "I still cannot draw the flange welded to the reducer" —
  reducer 3"x2", regulator, reducer 2"x3" with no pipe): a valve picked with
  a reducer's face point selected goes on that face (`valveOnItemFace` in
  edit.ts, into the pipe beyond, which gives its length, else what lies
  beyond goes on: `roomFor`); a reducer picked with a valve selected goes
  on the valve's flange, toward the run's end else its start, in a run of
  its own (`reducerOnValveFace`; the dialog shows the valve and LINE, large
  end outward to begin with, `ReducerAsk.sides`/`largeRight`). Two items
  whose faces meet with no pipe — in one run, or across a plain point —
  make **one weld** (`metFace` in `analyse`): named for both, a reducer
  first (`CON RED 3" X 2" / WELD NECK FLANGE`), made by the reducer, else
  the one first along the route; two flanged valves face to face are left
  alone. A dimension typed to the flange's length does the same.
  **One length of pipe picked** (same sheet, 2026-10-21: "the marked pipe
  should be only between W2 and W3, not through the valve and the filter,
  and I should be able to delete it"): the tap picks the bare pipe it
  falls on (`pipeStretchAt` in drawing.ts over `pipeSpans`, from the
  selection's `at`), **carried on through plain points** into the runs
  either side while their pipe reaches the point (his "tried, still not
  fixed", same day: between the regulator's flange and a reducer put along
  the pipe lay pipe, a point welded PIPE / PIPE and more pipe); picked only
  when an item's face ends it at one side at least, else the run is picked
  as before. The renderer draws only that length picked, with no stretch
  handles, and the HUD's Delete pipe and No pipe — fittings touch take it
  out (`closePickedPiece` in main.ts → `closePipeStretch` in edit.ts: the
  points between are joined through, then `closePipePiece`): the side the
  route starts from stays, the items past it and all beyond come back by
  its length, and what meets is welded straight (one weld, above). A
  picked length that is a **whole run**, face to face (his next "still not
  working": the pipe between the regulator's flange and the reducer was a
  run of its own, and closing it would leave a run of no length, so nothing
  happened), is first joined on to the run beyond its moving end (else its
  other end), through a plain point. The panel's Delete pipe — this length
  only does the same when a length is picked (`host.closePickedPiece`);
  otherwise it deletes the run.
  **A run with no pipe left and nothing in it** (his HAM-LET sheet 1,
  2026-11-04: "I delete pipe I and a piece of pipe always stays" — the
  elbow at the riser's foot onto the 4" x 3" reducer): not to scale it is
  drawn only as long as its end symbols reach (`noPipeReach` in
  drawing.ts, from `drawnLength`: 1.4 symbols for a fitting or end piece,
  none at a plain face point), the elbow's sweep reaches all of it
  (`trimInto` in the renderer; `towards` no longer stops half way), and
  its one weld sits on the face (the `d:` joint at the end with no
  take-out). It used to be held to six symbols, pipe drawn where none was.
  A reducer
  put along a pipe over a support moves the support to the longer pipe
  beside it (`placeReducer`; one was left inside the reducer).
  **A flange on the end, its size** (same sheet: "let me pick the flange
  and change its diameter"): the end point's panel (headed "line end —
  WELD NECK FLANGE") has **Size** (`[data-f="end-dn"]`, `endSizeRow` in
  panels.ts → `setEndSize` in edit.ts) for a flange, cap or blind end:
  alone it is its pipe's size (`setLineSize` on its line); welded to a
  reducer it sets that end of the reducer, the reducer's far face staying
  and the end piece coming in or out with the reducer's new length.
  **A valve beside a reducer in the same run takes that end's size**
  (same sheet: "a W7 I do not understand" — his regulator, drawn into the
  3" x 2" reducer's run before reducers had runs of their own, was 3"):
  `sizeItemsBesideReducers` (in `uncoverPoints`) gives it the reducer's end
  size, against the reducer's face, the line beyond brought to its far
  face when that was on the run's end; `reducerOnValveFace` sizes the
  valve to the new reducer's end the same way. A run with only marks and
  no pipe left counts as touching, and an item straight on a fitting at a
  run's end (`itemOnFitting`) or across a point from a touching run makes
  the one weld, named for both (`CON RED 3" X 2" / 90 ELBOW LR`).
  The **3D view** sizes an end flange (and a flanged joint's) by `endDn`,
  the reducer's end it is welded to, not the run's size (same day: "the
  flange is 3 and joins a 6 reducer — it must take the size itself").
- **List names typed over** (Items tab, `[data-bom-name]` inputs;
  `drawing.bomNames[lineKey]`, applied at the end of `analyse` after the
  sort, so item numbers stay put): capitalised, printed on the sheet's
  BILL OF MATERIALS as typed, cleared to get the list's own name back.
- **Olets ride on the header** (his complaint: "inserting an olet split the
  pipe like a tee"). Picking an olet with a run (or a plain point along a
  line) selected opens a **dialog** (`oletDialog` in main.ts: Branch size,
  Branch goes N/S/E/W/U/D minus the header's axis) and places the olet
  **alone**: `placeOlet` in tools.ts splits the run at the middle (an
  internal point — the header stays one piece, one letter, one cut length;
  the two dimensions are how he positions it, and the dimension up to it
  opens for typing), sets `fittingOverride: 'OLET'`, `node.joint` and
  `node.olet = { dir, dn }`. `inferFitting`/`oletLegs` treat a 2-run
  collinear node with `node.olet` as an olet with `branch: null`: header
  weld, BOM line "WELDOLET 6" x 1"", balloon, saddle drawn facing `dir`
  with a dashed stub, and **no "6"X1" NS" note** beside it (he asked: the
  sizes are on the list; a reducing tee keeps its note, from his sheets). The node panel shows Branch size / Branch goes and
  **Draw the branch from here** (`continueFrom` sets `currentDn` to the
  olet's size); HUD/panel **Remove olet** (`removeOlet` in edit.ts) joins
  the header back into one run. Never arm the pencil on placement.
  **The header through olets is one pipe in every UI** (his complaint,
  2026-09-23: "an olet still cuts the pipe in the middle; placing it must
  not touch the header; no dimension on placing"): `runGroupIds` in
  drawing.ts (the chain's runs, else the run alone) drives the selection
  highlight (renderer; handles at the chain's two ends only), the run
  panel (heading "Header — …, one pipe with n olets", length = chain
  total via `setGroupLength`, size/schedule/dashed on all its runs, no
  Split, no fittings-touch), the runs list (one row), and Delete pipe
  (`deleteRunGroup`, clears the olet marks). Internally the olet is still
  a point splitting the run (branches need a node). Placing an olet opens
  **no** dimension. A **hand dimension from an olet to a point on its
  header line** is typeable (`measureOnOlet`/`applyMeasureToOlet` →
  `applyChainDimension('olet:…')`): the olet moves, the point stays.
- **Several olets on one point** (`node.olets: {dir, dn}[]`; the old
  `node.olet` is still read through `oletMarks(node)`, never written):
  picking an olet with an olet point selected adds another mark (the
  dialog hides ways already taken). `oletLegs` returns `header`,
  `branches` (drawn, each with its `dir`), `branch` (the first) and
  `pending` (marks with no branch in their direction); `oletEntries` lists
  branches then pending. Each entry has a saddle, a list line (instance
  `node:<id>` then `node:<id>:<dir>`) and a header weld (`n:<node>:header`
  then `n:<node>:header:<dir>`); branch welds `n:<node>:branch` then
  `n:<node>:branch:<dir>`. The panel shows size/way per pending olet
  (`[data-olet-dn]`/`[data-olet-dir]` = mark index); Draw the branch from
  here arms the first pending one's size.
  **Olets already placed are put on one point** (his HYF sheet 1,
  2026-09-30: three 1/2" half couplings, "I cannot move them at all, and
  I want them at exactly the same point on the header" — not to scale,
  every piece of that header was drawn at its floor, so a drag had no
  room): `mergeOlet` in edit.ts, from a drag let go over another olet of
  the same header (`oletDropTarget` in main.ts, within 1.6 symbols; the
  HUD says "let go to put it on this point" while over it) or a place
  typed onto another's (`applyChainDimension`'s `olet:` case, the panel's
  On the header). Same kind only (half coupling or olet, same joint),
  each leaving its own way; its branch with all that hangs off it moves
  along the header with it, hand dimensions to it follow, the point it
  leaves is joined through, and weld overrides and dragged balloons are
  carried over **by direction** (the keys go by place in the list, which
  the merge changes).
- **Dimensions by hand** (`drawing.measures: {id, a, b}[]`, keys
  `meas:<id>`): pick a point, then the Marks palette "Dimension" tool, the
  HUD "Dimension from here" or the panel button (`host.measureFrom`,
  `state.measureFrom`), then tap the other point (`onSelect` completes it;
  anything else, or Escape, cancels). Drawn as a dimension on the far row
  reading the straight 3-D distance; its figure cannot be typed (a notice),
  the keypad offers "Remove this dimension" (`removeMeasure`); draggable
  like any dimension via `dimOverrides`.
- **Header chains** (`HeaderChain`, `headerChains`, `chainStops` in
  drawing.ts; `analysis.chains`/`chainOfRun`): runs collinear through olet
  points are one header. The renderer dimensions the chain **end to end as
  one** (keys `chain:<firstRunId>:<i>`, pieces broken at valve faces only)
  from its first run. **Since 2026-09-24 ("yes, each piece measured to the
  centre of the olet") the pieces break at valve faces and at every olet's
  centre** (`chainStops`), keys `hdr:<chainId>:<i>`, plus the whole header
  on a row further out (`hdr:<chainId>:all`); the old per-olet location
  dimensions from the start are gone (`olet:<nodeId>` is still the key
  `applyChainDimension` and `applyMeasureToOlet` move an olet by). A
  header whose old `chain:`/`olet:` dimensions were all taken off keeps
  them off (`takenOff` in the renderer) until it gets `hdr:` overrides or
  the run panel's Dimension: show (which clears both). Typing a piece
  that ends on an olet's centre moves that olet (the next piece gives);
  `all` moves the far end. **An olet moved by a dimension takes its
  branch with it** (everything hanging off it, equipment too; refused if
  the branch rejoins the header): left behind askew, `straightenBranches`
  squared it back on the next load and the olet with it — "I cannot
  change the 173" between two olets on his Strauss sheet, 2026-09-27.
  **An olet may pass another olet** (his ask, 2026-09-28, Strauss: "can
  the 3" branch go under the 2" one"): typed past it (a piece up to it,
  or the olet panel's **On the header** field `[data-f="olet-along"]`,
  mm from the header's start end, tried on a copy first), `reseatOlet`
  lifts it off the header (its two runs joined into one) and splits the
  run at the new place, the olet keeping its id (welds, numbers, branch);
  the split-off run takes no note. It never passes a valve face.
  Typed past the header's far end (nothing else between), the header is
  **carried on**, `HEADER_BEYOND` 100 mm past the olet (`stretchRun` on
  the last leg, `moveEnd`), then the olet moved ("still only up to 280");
  a piece typed from the header's start is kept exactly as typed.
  `applyChainDimension`
  in edit.ts: the olet's dimension moves the olet alone (inline items on
  the runs either side keep their place on the header); the last piece
  stretches the last run with `stretchRun(..., moveEnd = true)` — without
  it `stretchRun` slides a through point (the olet) instead of moving the
  end, which is its behaviour for plain points; up to a valve face slides
  the valve. The chain total's figure sits in the widest gap between olets. Dimension
  keys are now strings end to end (`editDimension(key)`,
  `onEditDimension(key)`), so never split a key on ':' and take two parts.
  His complaint: "the olet split the pipe into A and E and the 4000 kept
  changing when I moved the olet". The A/E was a real bug too: merging
  header pieces through a second olet compared against entries already
  rewritten (fixed by noting the two pieces first).
- **A weld removed from the weld itself** (his INBAR sheet, 2026-11-24:
  "an unnecessary weld 2.9 — a straight piece of 200 from the half
  coupling to the flange; deleting the weld deletes the whole line"): a
  pipe-to-pipe weld on a straight line (`n:<node>` on a plain point,
  `plainWeldPoint` in main.ts) offers **Remove this weld — one pipe** on
  its keypad (the third extra, `[data-extra="2"]`) and **Remove weld** on
  the HUD (`#hud-remove-weld`), both `removePlainWeld` → `deletePoint`: the
  point goes and the pipe runs on as one length. The weld itself had no
  delete, a tap beside it picked the pipe, and the drawing then **jumped
  out of sight**: a piece's shift (`pieceShift`) is kept by its first
  point, and his weld's point was it. `host.edit` now notes before every
  mutation where each point is drawn (`shiftBefore`) and after it
  `carryPieceShift` gives a shift whose point is gone to the piece's new
  first point (the first left of it in node order), set so that point is
  drawn where it was.
- **Deleting a plain point** (degree 2, collinear, no fitting/flange/olet;
  `isPlainPoint`, `deletePoint`, `joinThrough` in edit.ts — the merge that
  `removeFlangeJoint` also uses) removes only the point and joins the pipe
  through, as with a flange pair (his complaint: deleting the white face
  point of a reducer took the whole line). HUD/panel say "Remove point".
  A corner, branch or end still goes with its runs (`deleteNode`).
- **Leaders on pipe numbers and letters** end at the nearest point of the
  pipe (`nearestOnRuns` in the renderer), so a dragged balloon/letter keeps
  a short leader; fitting balloons still point at the fitting.
- **Equipment box** (`drawing.equipment`, `Equipment` in types.ts; Marks
  palette "Equipment", `placeEquipment` in tools.ts, needs a picked point):
  a dashed isometric rectangle (`.equip-box`) with the name in it
  (`.equip-text`), standing on the point, reaching `length` along `axis`
  (default: on past the line's last leg) and `width` centred along
  `across`, in mm. Panel: name (capitalised), length, width, axes, E/N/U;
  dragged as a whole on the drawing (paper offset `itemOverrides['eq:<id>']`,
  relative drag). Selection kind `equipment`; a note, not material.
  **Draw on from the far side** (HUD `#hud-equip-draw`, panel
  `[data-a="equip-draw"]`, `host.startFromEquipment` → `startFromEquipment`
  in edit.ts, `equipmentFarSide` = `at + axis × length`): puts a point on
  the middle of the far face and arms the pencil there, a new piece (a
  line otherwise only starts on an empty sheet). His complaint: "no way to
  carry on drawing after the equipment" (2026-09-23).
  **The line beyond goes with the box** (2026-09-24: "the flange after the
  equipment starts far off and I cannot bring it in" — the line had been
  drawn on from a 1500 box that was then made shorter): `Equipment.stand`
  (+ `standPos`) is the point it stands on, `Equipment.next` the far-side
  start point; `syncEquipment` in edit.ts, run in `host.edit` after every
  mutation, moves the box with its point and the whole piece at `next` to
  `equipmentFarSide` (unless joined back to the box's own piece). Older
  boxes adopt the point at `at` and the nearest free end on their axis
  beyond them. Not to scale, `layout` starts that piece from the box's
  drawn far face (after the piece the box stands on); the renderer stands
  the box on `stand`'s drawn position. The box's paper drag offset
  (`eq:<id>`) moves only the box. The box's hit
  polygon is in the **first** hits group, under the pipe, points and
  tags, so the point it stands on can still be picked.
- **Dashed run** (`run.dashed`, `setRunDashed` in edit.ts, HUD
  `#hud-dashed` "Dashed — next sheet"/"Solid line", panel Line select
  `[data-f="dashed"]`; his ask, 2026-09-23): drawn dashed (`.pipe.dashed`
  in style.ts, the elbow arc too when both runs are dashed), its pipe
  **left off** the material list, the pieces and the cut list (it is the
  next sheet's pipe); its welds stay. Made dashed it gets `run.note` =
  `DASHED_NOTE` ("CONT. ON NEXT SHEET") unless a note is already there;
  solid again, that default note goes. **Run notes are drawn** beside the
  run's middle on the side away from the dimension (`.run-note`, upper
  case), draggable via `itemOverrides['rn:<runId>']` (leader once moved)
  and typed over on the touch (`data-balloon="rn:<id>"` →
  `onEditRunNote`, like a support's callout) or in the panel's Note field.
- **A valve's last flange** (`comp.lastFlange?: 'none' | 'blind'`,
  `valveOpenSide`/`setLastFlange`; his ask, 2026-09-23): a flanged valve
  whose outer face (with flange) reaches an open end (degree 1, no end
  piece) offers "Last flange" in its panel: its flange / none / blind on
  the valve. None or blind: that side's flange is off the list, its weld
  gone, the end point comes in by the flange length (out again when put
  back), the drawn pipe ends at the valve face; blind adds a BLIND FLANGE
  line and draws a blind plate on the valve face. Blind from the palette
  with the valve, or the end point it stands on, selected does the same
  (not a terminal blind). A valve put on an **open end** goes on past it:
  the end point moves out by the valve's length, so the pipe keeps the
  length drawn (his complaint, 2026-09-27: "a 200 relief valve on the 290
  pipe made it 90 — it goes on the open end, not into the pipe already
  drawn"); `place` in tools.ts moves the end (or the start, shifting the
  items) before adding it. It used to sit inside the pipe, taking its
  length off it.
  The pipe list subtracts only the part of such a valve lying on the run.
- **Fittings one after another** (`boltValveOnEnd` in edit.ts, called
  from `place` in tools.ts for a valve on an end point, tried on a copy
  first; his ask, 2026-09-23, manual and actuated alike): on an end that
  wears a flange (WN/SW/THD), the flange becomes the valve's own flange
  on that side (terminal removed, weld override `n:<node>:term` carried to
  `c:<comp>:0|1`, the weld stays where it was) and the end moves out by
  the valve; on a flanged valve already on the open end, the new valve
  bolts face to face: `comp.bare = 0|1` on both (no flange, no weld, off
  the list, a gasket line only), the renderer draws each bolted valve with
  its bare face on the true joint so no pipe shows between. On the open
  end the drawn pipe stops at the valve (at the outer flange's weld, or
  its face with no flange). **A valve put on any end comes without its
  far flange** (`lastFlange: 'none'`; his complaint, 2026-09-23: "an extra
  flange came in with the valve; on a flange end I want the valve alone,
  I add what goes on it by hand — a flange, another valve, equipment"):
  bolted on a flange or valve, or on an open pipe end (its pipe-side
  flange stays, it is welded to the pipe). A WN/SW/THD flange picked with
  that valve or its end point selected goes on the valve face
  (`setLastFlange(…, 'flange')`), Blind bolts a blind there, another
  valve bolts face to face. A valve dropped **along** a line still comes
  with both flanges.
- **Run note removal**: the note's keypad has "Remove this text"
  (clears `run.note` and its drag offset); a dashed run stays dashed.
- **A hand dimension typed on a straight line keeps the others** (his
  complaint, 2026-09-28, the Strauss header: 100, 250 and 749 by hand, the
  header's own dimensions deleted — "it lets me change two, the third
  sets itself"): `applyMeasureOnLine` in edit.ts (tried first for every
  typed `meas:`) moves one of its two points with all on the line beyond
  it and all that hangs off that; of the two sides the one that changes
  fewest of the dimensions still standing on the line (other hand
  dimensions, shown run/header pieces) goes, then the smaller side, then
  the point tapped second; from an olet the olet alone moves (as before,
  `applyMeasureToOlet`) when that changes no more of them. Shorter, the pipe at the moving end must have
  it to give. `measureTypeable` accepts any two points on one straight
  line (`lineThroughBoth`).
- **A typed dimension keeps the others** (his complaint, 2026-09-30, HYF
  sheet: 6000 / 2949 / 3600 welded pipe to pipe, "the middle one should be
  6000 without changing the other dimensions; the ones beside it always
  change"): a run or header figure tapped and typed goes through
  `applyKeepingOthers` in edit.ts (after `applyAgainstFree`). It tries, each
  on a copy, the usual move (`applyDimension`/`applyChainDimension`), then
  all of the straight line past the piece moved on by the difference, then
  all before it moved back (`moveLineBeyond`: points, what hangs off them,
  equipment, items past the cut), and keeps the one that changes fewest of
  the dimensions on the drawing (`shownDimensions`, as the renderer shows
  them, header totals included); a tie goes to the usual move, so an olet
  typed still moves alone and the header's total stays. Not tried on a
  valve's own face to face, nor shorter than the piece's pipe allows. So
  a pipe typed up to a valve that would hit the next one moves both on
  (no longer refused), and an olet typed past the header's end carries the
  piece beyond it along. **A free piece with no pipe to give no longer
  blocks the line** (his DESHANIM sheet, 2026-10-21: "I cannot change the
  161 or the 120 — always let me, and change the total if need be"):
  `applyAgainstFree` is tried on a copy and, refused, the figure is typed
  through `applyKeepingOthers`; that never takes a move that leaves
  fittings overrunning their pipe more than before (`RunLengths.short`).
  A tap near a figure's centre is the figure's even under an item's or a
  pipe's touch target (`buriedFigure` in canvas.ts now weighs those too;
  the 161 and 120 sat under supports). **Mouse wheel zoom** (same day:
  "it goes on moving by itself after the wheel"): the steps of a frame are
  taken as one, only the view box moves while the wheel turns, and the
  sheet is drawn afresh 140 ms after it stops (`onWheel` in canvas.ts).
  **Right after placing an item** (valve, tee,
  weld, coupling: `host.editDimension` → `openDimensionEditor(…, placing)`)
  the usual move alone: the item goes where typed, the other side gives.
- **Hand dimensions along one straight line are typeable**
  (`measureAlongLine`/`measureTypeable` in edit.ts; flange to flange): the
  point tapped second moves with everything beyond it, by stretching the
  run that leads to it (`stretchRun(..., moveEnd=true)`); from an olet the
  olet moves instead. Anything else still says "move a point".
- **Starting a sheet** (his complaint, 2026-09-26: "set the page up or
  fill in the details first and the start of the drawing disappears; I
  cannot start drawing"): the first touch puts a point at the origin and
  arms the pencil. Put away before any pipe (Escape, Stop drawing, the
  app reopened), that lone point used to be drawn as nothing and a touch
  no longer started (only an empty `nodes` did). Now a point with no
  pipe is drawn on screen (`.node-mark.start`, dashed, not on the sheet:
  only when `hitSize` is set), the "Start the route" hint shows while
  there is no pipe and no pencil, and a touch with no pipe yet calls
  `onStart`, which arms the lone point (the picked one, else the last)
  instead of adding another.
- **An elbow is one size** (his complaint, 2026-09-26: "an elbow does not
  change the size; change one side and the other follows"): the run
  panel's Size and the toolbar size with a run picked go through
  `setLineSize` in edit.ts: the run (its header group) and on along the
  line through every degree-2 point (elbow, plain point, flanged joint),
  up to a branch or a reducer's run; a run holding a reducer takes the
  size alone; items that had the old size take the new. **The next sheet
  goes on at the same size**: `newSheetInProject` sets the toolbar size
  from the picked end's run and keeps it on the `CONT. FROM` point
  (`terminal.dn`/`schedule`), which `syncSizeFromSelection` (also called
  by `onStart`) reads, so it holds after the app is reopened.
- **A tee slides with its branch** (HILLEL sheet 4, 2026-09-26: two
  branches drawn SKEW after a dimension along the header was typed):
  `stretchRun`'s `slideThrough` moves a through point's branch (all that
  hangs off it, unless it loops back into the line) by as much as the
  point. `straightenBranches` in edit.ts (on load and in `replaceDrawing`)
  squares up a branch left askew off a tee on a straight header before
  this, moving it back along the header.
- **A dimension by hand ends on what is tapped** (`finishMeasure` in
  main.ts; "I can't put a dimension from the centre of the elbow to the
  pipe", same day): a point; a pipe, at its end nearest the start; a weld
  mark or tag `n:<node>…`, at its point (no weld keypad then,
  `measureDoneAt`). The point under a tee's welds and tags was hard to hit.
- **A reducing tee's note** ("4"X3" NS", `.branch-note`) sits off the
  header on the side away from the branch, far enough that the words
  clear the pipe (it was set beside the point and ran across the line);
  draggable (`itemOverrides['tn:<node>']`, leader once moved), in
  `figures` so weld tags keep off it, and a fixed text for Tidy.
- **An olet's line goes on to another sheet** (his ask, 2026-10-01: "add
  at the olets line 'continue on sheet no.', the number mine to change"):
  each olet mark waiting for its branch carries `note` (`node.olets[i].note`,
  `OletMark.note`), written past its dashed stub (`leaderNote` in the
  renderer, key `on:<node>:<dir>`, dragged with a leader back once moved,
  placed by Tidy as a note). Its panel's **Goes on, sheet**
  (`[data-olet-sheet]` = mark index) writes `CONT. ON SH.n` (or changes the
  number in the text there), cleared to take it off; a touch on the note
  opens the letter keypad (`editNote` in main.ts, "Remove this text").
  `renumberSheets` and `sheetNumberingOrder` read these notes as they do
  the line ends'. A branch drawn from the olet uses its end's End note.
- **Circle notes** (his ask, same day: "a circle round an object, and a
  comment with a line connected to the circle"): Marks palette **Circle
  note** (`.tool[data-circle]` → `host.startCircle`, `canvas.circleMode`):
  the next pen drag draws a circle from its middle out (`onCircleDrawn`),
  then the letter keypad asks for the note. Kept in `drawing.circles`
  (`CircleNote`: the nearest point `node` with the centre `dx`/`dy` off it
  on paper, so it stays round what it was drawn round; `x`/`y` if that
  point goes; `r`; `text`). Drawn on screen and sheet (`.circle-note`), the
  note on a leader from the circle (`cn:<id>`, dragged via
  `itemOverrides`, placed by Tidy). A touch on the note opens it, with
  **Remove the circle**; a circle left with no note goes. **Edited after
  it is put in** (his ask, same day: "size and place after inserting"):
  its ring is a hit (`data-circle`, first hits group, under the pipe and
  points) that picks it (Selection kind `circle`, ring drawn in the
  accent) and drags it (`canvas` drag `circle-move` → `onCircleEdit`,
  snapshot per step, one undo; let go, it re-anchors on the nearest
  point); picked, a handle on its right edge (`data-circle-size`, drag
  `circle-size`) sizes it round its middle; its panel (`circleProperties`)
  has Note, **Smaller / Bigger** (×0.8 / ×1.25) and Remove; the HUD's
  Delete circle removes it.
- **Right click while drawing** puts the pencil down (`onStopDrawing`
  from canvas.ts; the right button still pans when not drawing).
- Supports and the AG/UG mark are **notes, not material**: no BOM line, no
  welds. Supports are numbered along the line unless named. **No detail by
  default** (his ask, 2026-10-01): an L support reads "SUPPORT 2", not
  "SUPPORT 2 L50", unless a detail is typed (`comp.note`). **Tidy lays the
  support names out** with the other labels (same day): the renderer hands
  each over as a note (`LayoutSpecs.notes`, key `sup:<id>`, its box from
  the name's length), and Tidy's place is kept as `itemOverrides['sup:<id>']`
  with `centred: true` — the name drawn centred there, its leader to the
  box's edge, as a line-end note; a drag keeps it centred. One dragged by
  hand before has no `centred` and is drawn from its end as before.
- Printing happens from the page itself (`#print-root`, `@page` size); a
  hidden iframe printed blank on iPad. On desktop the sheet is **pinned**
  (`position: fixed`, 100%/100%) to the page box. On a tablet
  (`tabletPrinter`, `#print-root.tablet`) it is laid out **in the flow at
  95% width, height auto** (from his PDFs: iOS keeps ~5% side margins and
  a ~6% footer strip, and honours `@page size` since Safari 17). iOS prints
  nothing that is pinned (blank page),
  keeps its own margins and footer, ignores `@page`, and its vh is not the
  printable height (a 100vh sheet spilled on to a second page). The print
  dialog has a **Paper** choice (landscape / upright, upright by default on
  a tablet); upright turns the sheet itself (a rotated `<g>` in a portrait
  viewBox). A tablet gets **both** sheets (`.sheet-land`/`.sheet-port`),
  shows the expected one, and the print `orientation` media query (scoped
  to `.tablet`) overrides it with the paper's real orientation, since iOS
  ignores `@page size` and its own dialog decides the paper. Never use that
  query for desktop: Chromium evaluates it before applying `@page size`.
- **PDF sheet** (`makePdfSheet`/`sheetToPdf`/`assemblePdf` in main.ts): the
  sheet drawn onto a canvas at up to 240 dpi and written by hand into a
  one-page, one-image PDF (Flate, JPEG fallback) at the sheet's own size,
  handed to the share sheet (`navigator.share` with files) or downloaded.
  This is the way to a printout with the sheet's own 5 mm margins on iPad:
  its printer dialog always adds ~13 mm margins and a URL footer. It is the
  primary button on tablets; browser Print stays for desktop.
  **A project's sheets in one PDF** (his ask, 2026-09-26: "print one sheet
  of a project, or all its sheets in one PDF"): the print dialog's
  **Sheets** select (`#sheet-pages`: `here` = on screen, another sheet's
  id, `all`) lists the project's library sheets (`openPrintDialog({
  project, all })`, `keepNow` first, the on-screen one as it is now); the
  Projects tab's **PDF** button on each project (`[data-project-pdf]`,
  `host.printProject`) opens it with `all` picked. Several sheets go as
  one PDF, a page each (`sheetsToPdf` → `assemblePdf(pages)`), from PDF
  sheet; **Print sends them all to the printer dialog, a page each** (his
  complaint, 2026-10-20: "all the sheets — no print, only share"; Print
  used to make the PDF too): `printSheet(sheets[])` puts each in a
  `.print-page` in the flow with a page break after it (`#print-root.pages`;
  on a computer each page 100vw × 100vh, a tablet's as one sheet's), the
  document titled `<project>-all-sheets`. PDF named `<project>-all-sheets.pdf`, one other
  sheet `<line>-sheet-k.pdf`. Stamp, notes and symbol-size rows
  (`[data-here-only]`) show only for the sheet on screen; each other sheet
  prints with its own. **Each sheet's style is its own** (his complaint,
  2026-09-27: "one sheet prints neat, the whole set a mess"): a `<style>`
  in the page reaches every SVG in it, so in the preview of all sheets the
  last one's lettering sizes were used on all. `renderSheet` gives the
  sheet an id (`iso-sheet-n`) and sets its CSS under it (`scopeCss` in
  style.ts); `measureContent` does the same (`#iso-measure`).
  **Printed from the preview** (his ask, 2026-11-04: "a button to print
  from this view instead of going back and printing unseen"): View sheet
  first's overlay has a bar kept at its top (`.preview-bar`, sticky in
  `.dialog.previewing`) with Print (`[data-preview="print"]`, the same
  `printSheet` as the dialog's) and PDF sheet (`[data-preview="pdf"]`).
  **No touch targets on the sheet** (same day: "the preview looks good,
  the print does not" — his office PC printed through a Windows
  PostScript driver): the renderer leaves out the `.hits` groups and the
  point hit-dots unless `hitSize` is set (the screen), and an item's
  hit-dot unless the screen or Tidy (`collect`, whose `symbolOutlines`
  traces it) draws. Their transparent fill made Chrome hand the driver
  transparency, flattened into 150 ppi tiles: weld numbers lost
  characters ("HML ▯.8") and balloons sat in grey haloes.
- The toolbar pads for the iPad status bar (`env(safe-area-inset-top)`).
- **Only the drawing zooms** (his ask, 2026-09-26: "zoom in/out only the
  sheet, without moving the bars round it"): the viewport has
  `maximum-scale=1, user-scalable=no`, `html, body` are
  `touch-action: pan-x pan-y`, and main.ts refuses iOS `gesture*` events
  and two-finger `touchmove` off `#canvas` (iOS ignores the viewport's
  no-zoom on its own). The canvas pinch is its own (pointer events).
- **The equipment outline takes no touches** (`.equip-box` has
  `pointer-events: none`; the box's hit polygon picks it): its dashed
  stroke lay right over the point on its far face, so after "Draw on from
  the far side" that point (and a flange put on it) could not be pressed
  to draw on or picked (his complaint, 2026-09-26: "after the regulator it
  won't let me put a flange and carry on"; also why flange–reducer–flange
  at the FILTER failed). `syncEquipment` re-adopts the box's `next` when
  that point is merged away (a flange closed up on a reducer there).
  A box whose `stand` point is gone (or never set, nothing at `at`) stands
  on the **end of the line coming up to it** on its own axis (degree 1,
  its run coming from behind, not another box's stand, nearest) and moves
  there; and every piece starting on its axis beyond it, up to the next
  box, moves with it, not only the one at `next` (his HILLEL sheet,
  2026-09-25: REGULATUR floated at 1270 off the line ending at 950.5, the
  pipe after it in two pieces 16 mm apart: "I should come out of the
  regulator and carry on forward"). `syncEquipment` also runs on load and
  in `replaceDrawing`, and a sheet it (or `uncoverPoints`) put right on
  opening is written back at once. Two pieces left apart are joined by
  hand (Join to another end). `joinThrough` turning a run round turns its
  items' sides too (a reducer's `flip`, `bare`): joining his two pieces
  put the 4 in end where the 2 in was.
- **`replaceDrawing(next)` in main.ts** is the only way the drawing on
  screen is swapped for another state (New, undo/redo, Open, drag
  snapshots): it deletes every key first. `Object.assign` alone left
  optional parts behind (`equipment`, `measures`, `balloons`, `bomNames`,
  `dimOverrides`…) whenever the next state had none: New kept the last
  sheet's equipment, undoing the first box did not remove it.
- **North arrow on its own** (`options.northArrow`, degrees clockwise,
  `northArrowDir` in iso.ts used by the canvas compass and the sheet's):
  a tap on the compass overlay opens a **picker** of eight small compasses
  drawn as each would point (`openNorthPicker` in main.ts, `.north-picker`,
  `[data-north]`; the one in use marked; a touch elsewhere closes it; his
  ask, 2026-09-26: "choose it on the arrow itself"). No select in the
  toolbar any more. Rotate still turns the whole drawing
  (`northRotation`); he asked to keep both.
- **The toolbar is one row** (his ask, 2026-09-27: "put all these under
  View so the top bar is one row"): Dims, Items, Weld nos, Grid, Not to
  scale and **Symbols** (`#opt-symbols`) live in the **View** menu
  (`#view-menu`, a drop-down under its button on every screen width;
  `viewMenuEl` in main.ts closes it on a touch elsewhere). `.toolbar` is
  still `flex-wrap` as a last resort and never scrolls sideways; there is
  no forced second row any more. The smoke reaches the switches through
  `inViewMenu`.

- **Both ends of a run drag** (his complaint, 2026-09-27: "only one side
  drags; the other must stay put until I finish"): to scale this always
  held; not to scale a piece is laid out from its first point, so a run
  stretched by its start pushed the far side (and ran away, measured from
  a point that moved). `onStretchRun` (handles and end points alike) now
  measures from where the held end was when the drag began
  (`stretchFrom.fixed`/`fixedPaper`) and keeps it there by shifting the
  piece: `drawing.pieceShift[startId]` (a Vec3 in drawn mm, added in
  `layout` to the piece's first point; `analysis.pieceStart` maps each
  point to it).
- **Move area** (Marks palette `[data-area]`, `host.startArea`; his ask,
  same day: "a dashed rectangle, then move what is inside"): the next pen
  drag draws a dashed box (`canvas.areaMode`, `.area-band`); the points
  in it are held (`canvas.area`, `.area-box` round them, `.area-point`);
  a pen drag inside the box moves them along one axis (`onAreaMove` →
  `moveNodes` in edit.ts, snapshot per step, one undo on the lift). The
  pipes leaving the box must lie along the move (they get longer or
  shorter, items keep their place from the end that stays, never shorter
  than their take-outs/items); across them it refuses and says which way
  it can go. Not to scale those pipes' drawn length changes by as much.
  Equipment standing on a held point goes with it. HUD Done/Cancel,
  Escape, or picking anything lets go.
- **Replace an item** (same day: "replace a fitting with another"):
  `replaceComponent` in edit.ts — a valve by any valve (ball, air, SW/THD
  ends, gate, globe, check, butterfly, plug, regulator, filter, relief), a
  reducer by the other kind; same id (weld numbers stay), size, bare/last
  flange. A longer/shorter valve keeps its face on the pipe side: on an
  open end the end point goes out/in with the far face; along a line it
  must fit (refused, with why). The component panel's **Replace with**
  (`[data-f="replace"]`, `KIND|SW`) and the HUD **Replace…**
  (`#hud-replace` → `state.replacing`, the next palette valve/fitting
  picked goes in) → `host.replaceItem`.
- **3D view** (his ask, 2026-09-27: "can the pipe line be shown in 3D —
  and a picture of it put into the drawing, clearer for the shop"):
  toolbar `#view3d` → `open3dView` in `src/ui/view3d-window.ts`, a full
  window (`.v3d-backdrop`) over the app. The model is built to **true
  dimensions** from the points (`buildModel` in `src/render/view3d.ts`):
  pipe on `pipeSpans` at its OD, elbows swept at their radius (take-out
  / tan(θ/2)), tees, olets, couplings, reducers (eccentric flat below),
  WN/SW flanges from B16.5 Class 150 ODs (`FLANGE_OD`), valves red with
  their flanges (bare / last flange none / blind honoured), a lever,
  wheel or actuator box, caps, PE after a transition, a dark bead at
  every weld, dashed runs and equipment boxes see-through. An olet's
  header weld (`n:<node>:header[:dir]`) is a bead round the olet's foot
  on the header's outside (`oletFoot`), not a ring round the header (his
  marked-up 3D view, 2026-09-27). Weld tags carry `data-key`. WebGL only,
  no library (`Scene3D`, orthographic, lit from the side it is seen
  from — the winding is not consistent, so never light by
  `gl_FrontFacing`). Pen / one finger / left button turns, pinch or
  wheel zooms, two fingers or the right button moves; Iso (the sheet's,
  `isoAngles(northRotation)`), Plan, From S, From E, Fit; weld numbers
  as HTML tags over it (`[data-f="v3d-welds"]`). **Put on sheet**
  (`[data-a="v3d-sheet"]`) keeps `drawing.view3d = {az, el, welds,
  size S|M|L}`; the picture is drawn afresh from the drawing whenever
  the sheet is (`render3dImage`, 10 dots/mm PNG in the SVG,
  `image.view3d-picture`, caption "3D VIEW — NOT TO SCALE"), so it never
  goes stale. `fitWithPicture` in sheet.ts puts it in a corner the
  drawing leaves free (bottom left, bottom right, top right; the compass
  is top left), else fits the drawing beside or above it, whichever is
  bigger. "Take off sheet" (`[data-a="v3d-off"]`) deletes it. No WebGL:
  the window says so and the sheet has no picture.
- **Pipe supports of steel sections** (his ask, 2026-11-15: "draw pipe
  supports from standard profiles such as U and RHS, with a U-bolt and
  plates with holes"; he chose a separate detail sheet plus the mark on
  the isometric, five shapes, and a list of their own): `src/model/
  supports.ts`. A **support type** (`drawing.supportTypes`, `SupportType`:
  PS-1, PS-2 …) is one of `SUPPORT_SHAPES` — `POST_LOW` (short post, top
  plate, U-bolt through it), `POST_T` (post with a beam across its top),
  `POST_ARM` (post with a profile out of its side), `BRACKET_L` (arm from a
  wall plate), `BRACKET_BRACED` (arm with a diagonal brace) — with members
  from `PROFILES` (UPN 50–200, RHS/SHS, equal angles, kg/m), plates
  (`SupportPlate` w/l/t, hole Ø, hole from edge; the top plate's two holes
  are at the U-bolt's legs) and a DIN 3570 U-bolt (`uBoltRod` by the pipe's
  OD). `newSupportType` sizes a new one for the pipe; `memberLengths` cuts
  the members (post = height − base plate − top plate / beam depth);
  `supportParts` is its parts list; `supportMaterial` the sheet's support
  steel (members as metres by profile, plates and U-bolts by count, times
  the supports of each type). A SUPPORT/SUPPORT_L component points at one
  (`comp.supportType`): its panel's **Type** select (`[data-f="support-type"]`,
  "New type…" makes one and gives it the support), and the callout reads
  `SUPPORT 2 PS-1`. The **Supports** tab (`supportsTab` in panels.ts): the
  types (tap to edit, × deletes, the supports keep their place as marks),
  **New type** by shape (`[data-f="support-new"]`), the support material
  table, and **Print / PDF the detail sheets** (`[data-a="print-supports"]`
  → the print dialog with `supports` picked; it also offers "This sheet and
  its support details"). The editor (`supportTypeDialog` in main.ts,
  `[data-editor="support-type"]`, fields `[data-st=…]`, plate cells
  `[data-st="basePlate.hole"]`) shows the support as it is set
  (`supportPreview`). Each type's **detail sheet** (`renderSupportSheet` in
  `src/render/support-sheet.ts`, framed like the isometric with its
  stamp and title block, sheet "SUPPORT PS-1"): the support looking along
  the pipe at a standard scale (1:2.5, 1:5, 1:10 …) with the pipe, U-bolt
  and nuts, floor or wall hatched, dimensions and part balloons; each
  plate flat with its holes; the column has the parts list, "n OFF ON THIS
  SHEET", and the support material of all types. A new sheet in the
  project carries the types on.
  **His second round** (2026-11-16): a plate slot (base, top, wall) may be
  **None — welded to existing steel** (`[data-st-plate]` select; the plate
  undefined, the elevation draws the steel already there dashed and
  hatched, "EXISTING STEEL", and the sheet notes it); a plate is **set
  where he chooses** (`SupportPlate.shift`: base/top across the view, wall
  up the wall; the editor's shift cell, or dragged on the support in the
  arrange view, to 5 mm; a dimension to the post's centre / arm's top
  shows it). **Several supports on one detail sheet** (`SupportType.sheet`;
  types with one number share a sheet, unnumbered ones a sheet each,
  `supportSheetGroups`, up to six to a sheet in a grid with `.cell-rule`
  lines between; Supports tab **All on one sheet** / **Each on its own
  sheet**; the column's parts list is grouped by type, "PS-1 — 2 OFF").
  **Which supports a type is for, by their names on the drawing**
  (`supportMarks`: "SUPPORT 1", or its tag): the editor's checklist
  (`[data-st-mark]`), ticked ones take the type, unticked lose it; each
  box reads "FOR SUPPORTS 1, 2". **Arranged by hand** (`arrangeSupportSheets`
  in main.ts, Supports tab `[data-a="arrange-supports"]`,
  `[data-editor="support-arrange"]`): the sheet as it prints, every
  draggable part a `g[data-sd="<type id>|<key>"]` with a see-through grip
  rect added for the pen (`.arrange-grip`, only in this view, never on the
  print); a drag keeps `SupportType.layout[key]` {dx, dy} in sheet mm —
  `elev` the whole support, `pv:base|top|wall` a plate's own drawing (its
  middle kept in the support's box), `b:<mark>` a balloon, `dim:<key>` a
  dimension (its line moves square to itself, its figure slides along,
  the line carried on under a figure slid past the ends); `ps:<plate>`
  slides the plate itself (`shift`). One undo step a drag; **Put this
  sheet back as drawn** clears the layouts. **An arrangement belongs to the sheet's
  layout** (his DESHANIM sheet, 2026-11-16: "see how the plates are
  scattered at random" — plates dragged 140 mm on a sheet of their own
  sat on the lines and off the frame once five supports shared a 3×2
  sheet): layout keys are written `<cols>x<rows>|<key>` (the svg's
  `data-grid`); a key with no layout in front counts only on a sheet of
  its own (`1x1`). A plate's drawing, its title and figures with it, is
  kept wholly inside its support's box (centred when too big for it), its
  title set just above the plate. Scales go on to 1:75 and 1:100.
  **Billed at 5 kg a support at least** (his ask, 2026-11-16: "a support
  may weigh under 5 kg on its own, but the total I bill the customer by
  counts at least 5 kg a support"): `SUPPORT_BILL_MIN_KG`; one support's
  own weight stays as it is (parts list, "kg EACH"), every total takes
  `max(kg, 5) × qty` (`supportSchedule`: rows, `steel`, `billed`). The
  Supports tab's row "= n kg (5 kg each at least)", its table's **Steel**
  and **Billed** rows; on each detail sheet a **SUPPORT SCHEDULE —
  QUANTITIES** table first (every type of the line: type, shape, qty, kg
  each, kg billed with "(MIN)"), foot "n SUPPORTS · BILLED x KG (MIN 5 KG
  EACH)"; the material foot "TOTAL STEEL · BILLED". **How many, big at
  the foot of each box** (his marked-up sheet, same day: the small "3 OFF"
  in the subtitle crossed out, "QTY X 3" written large under the support):
  a 9 mm strip along the box's foot carries `QTY X n` (`.sd-qty`, 5 mm
  bold, underlined, bottom right), draggable in the arrange view (`qty`,
  kept inside the box); the subtitle no longer says it. The column's rows close up (down to 2.8 mm, smaller
  type) so the three tables fit above the notes.
  **A rib (gusset)** (same day: "a triangular rib between two profiles"):
  `SupportType.gusset {leg, t}`, the editor's **Rib (gusset)**
  (`[data-st-gusset]`, `[data-st="gusset.leg|t"]`), only on shapes with
  two members (`gussetCount`: T post 2 under the beam either side; post
  with arm, hanger, arm from wall, braced arm 1 in the arm's corner); drawn
  as a triangle in the corner with its balloon, on the parts list as
  `GUSSET PL t TRIANGLE` leg×leg, half a square's weight.
  **A quantity per type** (his ask, same day: "more than one of the same
  shape — enter a quantity and count it in the total weight"):
  `SupportType.qty`, typed in the Supports tab row (`[data-support-qty]`,
  "= n kg") or the editor (`[data-st="qty"]`, its picture's caption says
  "n off = kg"); unset, as many as the supports on the line of it.
  `supportQty` gives the count every weight uses (`supportMaterial`, the
  detail sheet's "PS-1 — 5 OFF" and "n OFF · kg EACH · kg IN ALL");
  `supportUses` stays the supports on the line. **A type given to no support on the
  line and no quantity counts one** (his DESHANIM sheet, same day: PS-1
  and PS-2 made from the Supports tab, neither ticked on a support, and
  "it did not count the quantities": 0 OFF, 0 kg); the tab row says "not
  on the line yet — counted as 1".
  **Hanger with arm** (`HANGER_ARM`, same day: "a profile coming down,
  fixed at the top to the steel there or a plate bolted to the roof, a
  profile out of it to the side, the pipe on it with a U-bolt"): the post
  hangs from a roof plate (the `basePlate` slot, named `ROOF PLATE` by
  `basePlateName`, "Roof plate (bolted)" in the editor, its anchors on the
  parts list as `ANCHOR BOLT M<hole−2> WITH NUT AND WASHER` × 4) or, with
  none, is welded to the steel above (drawn dashed, EXISTING STEEL); an
  arm (L 70x70x7 to begin with) welded to its foot, the pipe on the arm.
  `height` is roof to pipe bottom; the post is cut `height + arm depth −
  plate`. The pipe's size label now stands right of the U-bolt, clear of
  a post on its left.
- **The printed drawing keeps off the compass** (his DESHANIM sheet,
  2026-10-22: "it touches the north mark though there is room below"):
  the compass sits `COMPASS_AT` 16 mm into the drawing area's top left,
  reaching `COMPASS_REACH` 12.5 mm with its N. `clearOfCompass` in
  sheet.ts samples what is really drawn (`contentPoints`, every mm along
  each line and outline, lettering by its box — not the drawing's box,
  which takes in the empty corners of a diagonal) and, when any comes
  within the reach + 1.5 mm, moves the drawing down or across by the
  least that clears it (up to 40 mm, within the area, off the 3D
  picture); with no room it is fitted again below or beside the compass,
  whichever is bigger.

## How he actually draws (learned from his sheets)

- His **Station_test** sheet (3" SCH40): a WN flange at the start, two
  flanged ball valves (one air actuated) in a straight run with a
  threadolet branch between them, two L-supports, then an elbow down
  (with the AG/UG mark on the vertical) to an elbow and a PE/CS transition
  with **no pipe between** them. Printed from the **PDF sheet** button,
  A3 landscape. Expect lines like this: short, real, every joint matters.
- He draws with the pen, then edits by typing dimensions on the drawing.
  A run "just long enough" for its fittings is normal for him (elbow
  straight onto a transition, elbow onto an olet); the app must treat it
  as one weld, never two on a spot.
- He reads the **weld list** as a cut list: weld number, what it joins,
  and the pipe's net length. Wrong names there ("PIPE / BALL VALVE" at a
  flanged valve) are bugs to him, not cosmetics.
- His feedback comes as a PDF with weld numbers named ("W2, W3 should be
  …"). Render it with pymupdf at 200 dpi for the column and **900 dpi**
  round the weld in question: a hollow circle beside a dot is a joint he
  struck off by hand, which usually means the app put two welds on one
  spot.

## Welds: how they are made and named (`analyse` in drawing.ts)

- Every place pipe meets something is a joint with a stable key:
  `n:<node>:<run>` a fitting leg (elbow/tee), `n:<node>` pipe to pipe,
  `n:<node>:term` a line end (flange, cap, transition), `n:<node>:flg:<run>`
  a flanged joint, `n:<node>:header` / `n:<node>:branch` an olet,
  `c:<comp>:0|1` the two sides of an inline item, `d:<run>` the one weld
  of a run whose fittings touch. `weldOverrides` (number, skip, tag) hang
  off these keys, so keys must not change shape.
- Names are "what the pipe meets": `PIPE / 90 ELBOW LR`, `PIPE / WELD NECK
  FLANGE` at a flanged valve (never the valve), `HEADER / THREADOLET`,
  `BRANCH / WELDOLET`, `PIPE / TRANSITION JOINT PE/CS`; a touching run
  names both ends, `90 ELBOW LR / TRANSITION JOINT PE/CS`.
- Numbered W1… **along the route** (`routeOrder` in drawing.ts; his
  HAM-LET sheets, 2026-10-18: "numbers not in the right order" — they went
  by the order the runs were kept in and the way each was drawn): walked
  from the line's start (an end with a "CONT. FROM" note, else the first
  run's start, else the first end drawn), straight on through each point
  while it can, the main line to its end, then each branch in the order it
  was passed; pipe letters follow the same walk. THD joints and
  skipped ones are marked but unnumbered. A transition is welded on its
  CS side only. **Along the flow of the gas** (his ask, 2026-10-26: "a
  button that orders the weld numbers with the flow; I mark the start,
  weld 1 the nearest to it, and on from there in order"):
  `drawing.routeStart` (a point id) is where the gas comes in; `routeOrder`
  walks its piece from it before any other rule, so weld numbers and pipe
  letters follow (`splitSheet`/`mainLineCuts` start there too; the next
  sheet starts again at its CONT. FROM). Set by the point panel's **Weld 1
  starts here** (`[data-a="route-start"]`) or the Welds tab's **Number
  along the flow from the picked point** (`[data-a="flow-number"]`, a point
  or an `n:` weld picked), cleared by **Back to the line's own start**
  (`[data-a="flow-reset"]`), all through `host.numberFrom` → `numberFrom`
  in main.ts: numbers typed by hand would break the order, so they (and
  `alone`) are numbered afresh, after a confirmation. On screen only, the
  point wears a blue ring and START beyond it (`.flow-start`). **Numbers run on from the last one typed** (his ask,
  2026-09-25: "renamed TAR 4.8, the next becomes TAR 4.9"; his sheet read
  W10, -, W12): a typed number ending in digits sets the prefix and the
  count for the welds after it; one with no digits ("-", "FW") is a name
  of its own and takes nothing from the count.
  **Numbered across the project** (his ask, 2026-09-27: "three capital
  letters of the project, a space, the size, a point and a running number
  — HYF 1/2.1, HYF 3.1"): the Welds tab's **Numbering** select
  (`[data-f="weld-scheme"]`: per sheet / across the project, code field
  `[data-f="weld-code"]`, suggested by `suggestWeldCode`: initials, then
  consonants of the last word, HILLEL YAFEH → HYF) sets `meta.weldCode`
  on every kept sheet of the project and the one on screen
  (`setProjectWeldCode` in main.ts; `newSheetInProject` carries it). Then
  `analyse` numbers `${code} ${weldSizeTag(dn)}.${n}` (size as 1/2,
  1-1/2, 3), n counted per size from `drawing.weldStarts[dn]`
  (`WeldCounter {n, prefix}`), which `recompute` fills by running the
  project's earlier sheets **in order**, each started from the last one's
  `analysis.weldEnds` (`projectWeldStarts`, cached by id + stamp + code +
  incoming state; the print dialog does the same for other sheets). **A
  number typed over sets its size's count** (his ask, same day: "I
  changed a weld number; the ones after it follow, by size; the ones
  before do not change"): "HYF 3.20" makes the next 3" weld HYF 3.21, on
  this sheet and on the sheets after it; other sizes and earlier welds
  are untouched; the typed text before the digits becomes that size's
  prefix. A typed number with no digits takes nothing from the count.
  **His four asks, 2026-10-01** (`nextNumber`/`typedSize` in `analyse`,
  `sheetNumberingOrder` in main.ts): (1) the project's sheets are counted
  in the order they **carry on** — each right after the sheet its
  "CONT. FROM SH.k" names (else another sheet's "CONT. ON SH.n" pointing
  to it), otherwise by sheet number — so a sheet starts where the one it
  continues from ended; (2) **each size has its own count on a sheet of
  its own too**: a typed number with a size before its point ("TAR 4.8")
  sets that size's count only (it used to set the prefix and count for
  every weld after it, any size); a typed number with no size ("W12")
  still sets the sheet's W-count; (3) **Change this one only** on the weld
  keypad (`weldOverrides[k].alone`, `renumberWeld` in main.ts): the number
  shows, the weld keeps its place in its size's count and every other
  number stays (the Welds tab marks it "1"); (4) the size before the point
  is **checked against the weld's pipe** (`weldSizeTag`: "1/2", "1-1/2"
  or "1 1/2", "4"): a mismatch (`Weld.sizeMismatch`) moves no count, is
  said when typed, sits in `analysis.warnings` (HUD), is red in the Welds
  tab and, on screen only, on the drawing. **An olet's header weld is
  sized by the olet** (his HYF sheet, same day: "why are the welds marked
  red" — HYF 1/2.5 on a 1/2" half coupling's header weld read against the
  4" header): it is counted in the branch's size, and a number naming the
  header's size is taken too (`altSize` in `analyse`), standing on its own
  without moving a count. The counts are worked out
  afresh **at start** and after a Drive/folder sync (`recompute`): the
  first analysis used to read the `weldStarts` saved with the sheet, stale
  once an earlier sheet had changed.
- **Flange, reducer, flange with no pipe** (same day, HILLEL YAFEH sheet
  after the FILTER): "No pipe — fittings touch" on a run holding a reducer
  goes to `closeUpOnItem` in edit.ts (from `setRunDirect`): the end
  pieces at both ends (terminal, flanged joint, fitting take-out, at each
  side's size) close up on the reducer's faces; the end standing on
  equipment (else the start) stays, the other comes in with what lies
  beyond. `run.direct` is not set; the welds are the two
  `CON RED … / WELD NECK FLANGE` ones through `itemAtEnd`.
- Take-outs: `fittingTakeout` (elbow/tee by size), `componentTakeout`
  (valves face-to-face/2 + flange length when flanged, WN flange length,
  transition stub 120), `oletTakeout` (branch only; header loses nothing).

## Reproducing a sheet quickly (Command tab, used by the smoke)

```
3"            size (also DN80, 1 1/2")      STD | SCH40 | XS  schedule
E 3000        route (N S E W U D)           ORIGIN 0 0 0
+BALL 1500    valve at 1500 (+BALLAIR, +FLG 200, +RED, +ECC)
MARK t / GOTO t   a tee at t                END FLG | CAP | BLIND | TRANS | CONT
```
Olets and the touching flag are palette/HUD only: `.tool[data-olet="BW"]`
with a run selected, confirm the dialog (`.dialog [data-f="olet-dn"]`,
`[data-f="olet-dir"]`, `[data-confirm]`), then `#tab-body [data-a="draw-from"]`
on the olet point and tap where the branch goes; `#hud-direct` with a run
selected. Welds tab rows: `#tab-body table tbody tr` (No. is an input, so
innerText starts with a tab). In scripts select points by dispatching
`pointerdown`/`pointerup` on `circle.hit-dot[data-node]`; a plain click
can land on a weld tag or on a handle a redraw replaced.

## Where things live

- `src/model/` — types, `drawing.ts` (analysis: joints, BOM, items, layout),
  `edit.ts` (route/split/stretch/flange joints), `commands.ts` (text
  commands, aliases), `pipe-data.ts` (sizes, take-outs, valve face-to-face).
- `src/render/` — `symbols.ts` (every symbol, in a 3-axis `Frame`),
  `renderer.ts` (the drawing SVG and hit targets), `sheet.ts` (printed
  sheet), `style.ts` (shared CSS in paper units).
- `src/ui/` — `canvas.ts` (pointer handling), `tools.ts` (palette),
  `panels.ts` (side panel tabs), `src/main.ts` (host, editors, print, PWA).
- `scripts/smoke.mjs` — the regression suite (~480 checks); add a check
  for every fix, in a section named for the complaint.
- `reference/symbols.svg` — legend generated by `npm run symbols`.

- **Google Drive sync** (`src/model/drive.ts`, Projects tab "Google Drive"
  section): OAuth **implicit flow by full-page redirect** (no popup, no
  server, no secret; `response_type=token`, scope `drive.file`), token in
  localStorage (`iso-draw.drive.*`, ~1 h; a 401 signs out and offers "Sign
  in and sync"). Needs his own OAuth **Web application** client ID from
  Google Cloud, pasted once in the tab (origin `https://abuzene.github.io`,
  redirect URI `https://abuzene.github.io/app/`, `driveRedirectUri()` strips
  `index.html`). One folder "Isometric Piping", one file per sheet named
  `<project> - <line> - sheet k of n [<id>].iso.json`, `appProperties`
  `{isoId, savedAt}`. `syncDrive` merges by `savedAt` exactly (stamps are
  carried across verbatim, so equal means the same copy; a slack once
  swallowed a save made within 2 s of a sync): newer copy each way, missing goes over, a sheet removed here (tombstones
  `iso-draw.drive.removed`) is deleted there. `upsertDrawing` keeps the old
  stamp when the content is unchanged, so a copy taken from Drive is not
  bounced back, and stamps an edit at least 1 ms past the copy it was made
  from, so a device whose clock runs behind still wins with its edit. Syncs at start when the token is still good and on "Sync
  now"; the on-screen sheet is replaced if a newer copy came down. The
  smoke stands in for Google with `scripts/fake-drive.mjs` (page.route on
  googleapis.com) and a stub for accounts.google.com. **Save** goes to
  Drive once a client ID is set (connected: sync + "Saved to Google
  Drive."; expired: the sign-in page); a `.iso.json` download only where
  Drive is not set up. **Remove** in the Projects list (confirm says "on
  this device and in the Google Drive folder") runs a sync at once when
  connected, so the tombstone deletes the Drive file then and there (his
  ask, 2026-09-26); not connected, it goes at the next sync. **Removed is removed for good** (his complaint, same day: "I delete
  this drawing and it keeps coming back, in the list and in Drive"): the
  tombstones live in the library (`iso-draw.library.removed`,
  `removeDrawing`/`markRemoved`/`isRemoved`; the old
  `iso-draw.drive.removed` is read and folded in), are never cleared, and
  `upsertDrawing` refuses a removed id. The folder holds a list of them,
  `Removed sheets (keep this file).json` (`appProperties.isoRemoved`),
  merged both ways on every sync: a sheet removed on the other device
  goes from this list (`SyncResult.gone`, "n removed on the other
  device"), and a copy sent up again is deleted, never downloaded.
  Removing the **sheet on screen** clears the screen (`clearRemovedSheet`
  in main.ts: an empty sheet, logo/drawn-by/options kept, undo emptied);
  it used to take a new id and go straight back into the list and Drive.
  A removed id on the autosave opens as an empty sheet; a file of a
  removed sheet opened again gets a new id (`takeUp`). He set his own Google Cloud project up on
  2026-09-22 and is signed in on the PC.

- **A folder on this computer** (`src/model/folder.ts`, Projects tab
  "Folder on this computer"; his ask, 2026-09-26: "connect a local folder
  too, besides Google Drive"): the File System Access API
  (`showDirectoryPicker`, **Edge/Chrome only — Safari and so the iPad
  cannot**; the section says so there). The folder's handle is kept in
  IndexedDB (`iso-draw` / `handles`), its name in `iso-draw.folder.name`;
  after a restart the browser may want it allowed again ("Allow the
  folder", `requestPermission` needs a tap). One file per sheet, named as
  in Drive (`fileName` exported from drive.ts), the drawing's JSON, which
  Open reads too. `syncFolder`: per sheet, what changed since the last
  sync (`iso-draw.folder.synced`: library stamp and file time) goes the
  other way, changed on both the newer wins, identical content only gets
  its name brought up to date; a file only the folder has is read in; a
  removed sheet's file is deleted. Runs on connect, at start when still
  allowed, **2.5 s after every edit** (`persist` → `folderTimer`, quiet:
  says nothing unless a sheet came in), on Save, Sync now and Remove. The
  smoke fakes the folder in the page (`window.showDirectoryPicker`).

## Ideas not yet done

- Own domain for the app (CNAME on GitHub Pages) or hosting on Hostinger.
- Sending drawings by email (n8n); Drive is done.
- Slopes/skewed runs are not supported; runs are orthogonal.
- Selling it: one runtime dependency, `@anthropic-ai/sdk` (MIT, the
  sketch reader; otherwise vanilla TS, MIT-style dev tools only), the PLATINUM logo is his company's; per-user Drive needs the
  OAuth consent screen published (drive.file is non-sensitive, no
  verification), a domain, and some way to hand out the client ID.
