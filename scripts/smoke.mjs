/**
 * Smoke test: drives the built app in a real browser and checks that routing,
 * editing, the take-off tables and export all still work.
 *
 * Run `npm run build` first, then `npm run smoke`.
 */
import { chromium } from 'playwright';
import { mkdtemp, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fakeDrive } from './fake-drive.mjs';

const APP = `file://${process.cwd()}/dist/index.html`;
const out = await mkdtemp(join(tmpdir(), 'iso-smoke-'));

const failures = [];
const check = (label, actual, predicate, expectation) => {
  const ok = predicate(actual);
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${label}: ${JSON.stringify(actual)}${ok ? '' : `  (expected ${expectation})`}`);
  if (!ok) failures.push(label);
};

// The environment ships its own Chromium; fall back to it when the bundled
// build is not the one Playwright expects.
const executablePath = process.env.CHROMIUM_PATH ?? '/opt/pw-browsers/chromium-1194/chrome-linux/chrome';
const launchOptions = existsSync(executablePath) ? { executablePath } : {};
const browser = await chromium.launch(launchOptions);
const page = await browser.newPage({ viewport: { width: 1500, height: 940 } });
// What the sheet shows lives in the View menu (his ask, 2026-09-27: the
// bar one row): opened for the switch, closed again after.
const inViewMenu = async (act) => {
  if (!(await page.locator('#view-menu.open').count())) await page.click('#view-menu-button');
  await page.waitForTimeout(120);
  await act();
  if (await page.locator('#view-menu.open').count()) await page.click('#view-menu-button');
  await page.waitForTimeout(120);
};

const consoleErrors = [];
page.on('console', (m) => m.type() === 'error' && consoleErrors.push(m.text()));
page.on('pageerror', (e) => consoleErrors.push(`pageerror: ${e.message}`));

await page.goto(APP);
await page.evaluate(() => localStorage.clear());
await page.reload();
await page.waitForTimeout(400);

/** Clears the drawing, answering the in-page confirmation if it appears. */
async function startNewDrawing() {
  await page.keyboard.press('Escape');
  await page.click('#new');
  const confirmButton = page.locator('.dialog-backdrop [data-confirm]');
  try {
    await confirmButton.waitFor({ state: 'visible', timeout: 1500 });
    await confirmButton.click();
  } catch {
    // Nothing to confirm on an empty drawing.
  }
  // The route must be gone before anything is drawn on the fresh sheet; a
  // fixed wait once let a new line land on top of the old one.
  await page
    .waitForFunction(() => JSON.parse(localStorage.getItem('iso-draw.drawing.v1') ?? '{"runs":[]}').runs.length === 0, null, { timeout: 4000 })
    .catch(() => console.log('WARN  the drawing was not cleared'));
  await page.waitForTimeout(300);
}

check('empty hint shown on a blank drawing', await page.locator('#empty-hint').isVisible(), (v) => v === true, 'true');

// Route the example line through the command language.
await page.click('[data-a="load-sample"]');
await page.waitForTimeout(500);

const drawn = await page.evaluate(() => ({
  pipes: document.querySelectorAll('#canvas line.pipe').length,
  joints: document.querySelectorAll('#canvas .joint-bw').length,
  dims: document.querySelectorAll('#canvas .dim').length,
  components: document.querySelectorAll('#canvas .component').length,
}));
check('example line draws pipe runs', drawn.pipes, (v) => v === 5, '5');
check('joint marks are drawn', drawn.joints, (v) => v > 10, 'more than 10');
// Five runs, and the flanged valve breaks its run into three: pipe, valve, pipe.
check('dimensions are drawn', drawn.dims, (v) => v === 9, '9');
check('inline components are drawn', drawn.components, (v) => v === 2, '2');
await page.screenshot({ path: join(out, '01-sample.png') });

// Bill of materials.
await page.click('#tabs button:has-text("Items")');
await page.waitForTimeout(200);
check('bill of materials has lines', await page.locator('#tab-body tbody tr').count(), (v) => v >= 5, 'at least 5');
const bom = await page.locator('#tab-body').innerText();
check('take-off lists pipe', bom, (v) => /PIPE, SMLS/.test(v), 'a seamless pipe line');
check('sizes are written in inches', bom, (v) => /3"/.test(v) && !/DN80/.test(v), '3" and no DN80');
check('take-off lists elbows', bom, (v) => /90 ELBOW LR/.test(v), 'a 90 degree elbow line');
check('take-off lists the tee', bom, (v) => /EQUAL TEE/.test(v), 'an equal tee line');
check('take-off lists the ball valve', bom, (v) => /BALL VALVE/.test(v), 'a ball valve line');

// Weld schedule.
await page.click('#tabs button:has-text("Welds")');
await page.waitForTimeout(200);
const weldRows = await page.locator('#tab-body tbody tr').count();
check('weld schedule is populated', weldRows, (v) => v > 10, 'more than 10');
const weldNumbers = await page.locator('#tab-body [data-weld-no]').evaluateAll((els) => els.map((e) => e.value));
check('welds are numbered plainly', weldNumbers[0], (v) => v === 'W1', 'W1');
check('no shop or field column', await page.locator('#tab-body').innerText(), (v) => !/SHOP|FIELD/.test(v), 'neither word');

// Draw a run with the mouse.
await page.click('#tabs button:has-text("Route")');
await page.waitForTimeout(200);
const before = await page.locator('#tab-body .run-list tbody tr').count();
// Pick a point that sits well inside the canvas so the drag has room.
const canvasBox = await page.locator('#canvas').boundingBox();
const handles = await page.locator('#canvas circle.hit-dot[data-node]').all();
// Dragging an end or a point along a line moves it; only a corner routes
// when dragged. So find an elbow, well inside the canvas, and drag from that.
let node = null;
for (const handle of handles) {
  const box = await handle.boundingBox();
  if (!box) continue;
  if (!(box.x > canvasBox.x + 40 && box.x + 220 < canvasBox.x + canvasBox.width && box.y + 160 < canvasBox.y + canvasBox.height)) continue;
  await handle.click({ force: true });
  await page.waitForTimeout(150);
  if (/ELBOW/.test(await page.locator('#tab-body').innerText())) {
    node = box;
    break;
  }
}
if (!node) throw new Error('no elbow available inside the canvas to drag from');
await page.click('#tab-body [data-a="draw-from"]');
await page.waitForTimeout(250);
await page.mouse.move(node.x + node.width / 2, node.y + node.height / 2);
await page.mouse.down();
await page.mouse.move(node.x + 170, node.y + 100, { steps: 14 });
await page.waitForTimeout(150);
const hud = (await page.locator('#hud').innerText()).replace(/\n/g, ' ');
await page.mouse.up();
await page.waitForTimeout(350);
check('drag preview reports a direction and length', hud, (v) => /^[NSEWUD] [\d,]+ mm/.test(v), 'e.g. "E 1,500 mm"');
check('dragging adds a run', await page.locator('#tab-body .run-list tbody tr').count(), (v) => v === before + 1, `${before + 1}`);
await page.screenshot({ path: join(out, '02-drawn.png') });

// Edit a dimension.
const lengthInput = page.locator('#tab-body .run-list input[data-run-len]').first();
await lengthInput.fill('3350');
await lengthInput.press('Enter');
await page.waitForTimeout(300);
check('a length can be typed', await page.locator('#tab-body .run-list input[data-run-len]').first().inputValue(), (v) => v === '3350', '3350');

// Palette.
await page.locator('#tab-body .run-list tbody tr').first().click();
await page.waitForTimeout(200);
check('the palette carries the fittings, couplings (SW, NPT), the threaded union, ball valves (flanged, air, SW, threaded), regulator, filter, relief, tee, olets, the half coupling, marks, equipment, move area, copy area, paste, circle note, a 45° elbow, a meter and a weld', await page.locator('.tool').count(), (v) => v === 35, '35');
check('and no slip-on or lap joint flange, which are not used here', await page.locator('.tool[data-kind="FLG_SO"], .tool[data-kind="FLG_LAP"]').count(), (v) => v === 0, '0');
check('a tee can be placed on a header', await page.locator('.tool[data-branch="TEE"]').count(), (v) => v === 1, '1');
check('the actuated ball valve is there', await page.locator('.tool[data-kind="BALL_ACT"]').count(), (v) => v === 1, '1');
await page.locator('.tool[data-kind="BALL"]').click();
await page.waitForTimeout(300);
const withBall = await page.locator('#canvas .component').count();
check('palette adds a component', withBall, (v) => v === 3, '3');

await page.click('#undo');
await page.waitForTimeout(250);
check('undo removes it', await page.locator('#canvas .component').count(), (v) => v === 2, '2');
await page.click('#redo');
await page.waitForTimeout(250);
check('redo restores it', await page.locator('#canvas .component').count(), (v) => v === 3, '3');

// Sheet orientation and not-to-scale mode.
await page.click('#rotate');
await inViewMenu(() => page.check('#opt-schematic'));
await page.waitForTimeout(350);
// At least one line per run: one crossing another is drawn in two, with a gap.
check('not-to-scale mode still draws', await page.locator('#canvas line.pipe').count(), (v) => v >= 6, 'at least 6');
await page.screenshot({ path: join(out, '03-rotated-schematic.png') });
await inViewMenu(() => page.uncheck('#opt-schematic'));
for (let i = 0; i < 3; i += 1) await page.click('#rotate');
await page.waitForTimeout(300);

// Title block.
await page.click('#tabs button:has-text("Title")');
await page.waitForTimeout(200);
// Filling several fields in a row must not lose what was already typed.
await page.fill('[data-meta="lineNumber"]', '80-P-1201-A1A');
await page.fill('[data-meta="project"]', 'Smoke Test Plant');
await page.fill('[data-meta="drawnBy"]', 'AB');
await page.locator('[data-meta="drawnBy"]').blur();
await page.waitForTimeout(250);
check('title fields survive editing each other', await page.inputValue('[data-meta="lineNumber"]'), (v) => v === '80-P-1201-A1A', 'the line number');
check('a second title field is kept', await page.inputValue('[data-meta="project"]'), (v) => v === 'Smoke Test Plant', 'the project name');

// Print: the sheet is inspected through its preview, since the only output now
// is the printer dialog.
await page.click('#print');
await page.waitForTimeout(250);
await page.click('[data-x="preview"]');
await page.waitForTimeout(600);
const svg = await page.locator('.sheet-preview').innerHTML();
check('sheet is A3 landscape', svg, (v) => /viewBox="0 0 420 297"/.test(v), 'a 420x297 viewBox');
check('sheet carries the title block', svg, (v) => v.includes('Smoke Test Plant') && v.includes('80-P-1201-A1A'), 'the project name and line number');
check('sheet carries the AS MADE stamp', svg, (v) => v.includes('AS MADE'), 'an AS MADE stamp');
check('sheet carries the material list', svg, (v) => v.includes('DESCRIPTION'), 'a material list header');
check('sheet carries the weld list', svg, (v) => v.includes('WELDS'), 'a weld summary');
check('and under it every weld with the pipe at it as cut', svg, (v) => v.includes('WELD LIST') && v.includes('PIPE NET') && />W1<\/text>/.test(v) && /PIPE \/ WELD NECK FLANGE/.test(v), 'a WELD LIST — PIPE CUT table with W1');
check('the side column is a quarter of the sheet', svg, (v) => {
  const divider = Number(v.match(/<line class="frame" x1="([\d.]+)"/)?.[1] ?? 0);
  return divider >= 420 * 0.7;
}, 'a divider at or past 70% of the width');
check('sheet carries the company mark', svg, (v) => v.includes('PLATINUM') || v.includes('image'), 'a logo');
check('sheet states the units', svg, (v) => v.includes('ALL DIMENSIONS IN MILLIMETRES'), 'the millimetre note');
check('sheet has no design data on it', svg, (v) => !/DESIGN PRESS|PWHT|INSULATION/.test(v), 'none of the specification fields');
await page.click('[data-close]');
await page.waitForTimeout(250);

// Reload to prove the drawing persists.
await page.reload();
await page.waitForTimeout(500);
check('drawing survives a reload', await page.locator('#canvas line.pipe').count(), (v) => v === 6, '6');

// Routing back along an axis that already carries a run must reuse it rather
// than laying a second pipe on top of the first.
await startNewDrawing();
await page.click('#tabs button:has-text("Command")');
await page.waitForTimeout(200);
await page.fill('#command-text', 'DN50\nSTD\nORIGIN 0 0 0\nMARK o\nE 2000\nGOTO o\nE 800');
await page.click('[data-a="run-commands"]');
await page.waitForTimeout(400);
await page.click('#tabs button:has-text("Route")');
await page.waitForTimeout(250);
const overlapRuns = await page.locator('#tab-body .run-list tbody tr').count();
check('re-routing along an existing run splits it instead of duplicating', overlapRuns, (v) => v === 2, '2');
const overlapLengths = await page.locator('#tab-body .run-list input[data-run-len]').evaluateAll((els) => els.map((e) => e.value));
check('the split lands at the right dimensions', overlapLengths.sort(), (v) => v.join('/') === '1200/800', '800 and 1200');
await page.click('#tabs button:has-text("Items")');
await page.waitForTimeout(250);
const overlapBom = await page.locator('#tab-body').innerText();
check('no phantom bend is taken off', overlapBom, (v) => !/BEND/.test(v), 'no BEND line');

// Joint type drives every mark on the drawing and decides what counts as a weld.
await startNewDrawing();
await page.click('#tabs button:has-text("Command")');
await page.waitForTimeout(200);
await page.fill('#command-text', 'DN80\nSTD\nORIGIN 0 0 0\nE 2000\nN 1500\nEND CAP');
await page.click('[data-a="run-commands"]');
await page.waitForTimeout(500);
await page.keyboard.press('Escape');

const dots = () => page.locator('#canvas .joint-bw').count();
const buttWeldDots = await dots();
check('butt welds are drawn as filled dots', buttWeldDots, (v) => v === 3, '3 — two elbow legs and one at the cap');
check('a butt welded cap shows its body', await page.locator('#canvas .node path.sym-fill').count(), (v) => v >= 1, 'at least 1');

await page.selectOption('#joint', 'SW');
await page.waitForTimeout(500);
check('switching to socket weld replaces every dot', await dots(), (v) => v === 0, '0');

await page.selectOption('#joint', 'THD');
await page.waitForTimeout(500);
await page.click('#tabs button:has-text("Welds")');
await page.waitForTimeout(300);
const threadedWelds = await page.locator('#tab-body').innerText();
check('threaded joints are not welds', threadedWelds, (v) => /Welds are generated/.test(v), 'an empty weld schedule');

await page.selectOption('#joint', 'BW');
await page.waitForTimeout(400);
await page.click('#tabs button:has-text("Welds")');
await page.waitForTimeout(300);
check('switching back restores the weld schedule', await page.locator('#tab-body tbody tr').count(), (v) => v === buttWeldDots, `${buttWeldDots}`);

// A branch of a different size is a reducing tee, drawn and taken off as one.
await startNewDrawing();
await page.click('#tabs button:has-text("Command")');
await page.waitForTimeout(200);
await page.fill('#command-text', 'DN80\nSTD\nORIGIN 0 0 0\nE 2000\nMARK t\nE 2000\nGOTO t\nDN50\nN 1500');
await page.click('[data-a="run-commands"]');
await page.waitForTimeout(500);
await page.keyboard.press('Escape');
check(
  'a reducing tee is called out by its sizes',
  await page.locator('#canvas .branch-note').evaluateAll((els) => els.map((e) => e.textContent)),
  (v) => v.some((t) => /3"X2" NS/.test(t ?? '')),
  '3"X2" NS beside the branch',
);
await page.click('#tabs button:has-text("Items")');
await page.waitForTimeout(300);
check('the reducing tee is taken off with its branch size', await page.locator('#tab-body').innerText(), (v) => /REDUCING TEE 3" x 2"/.test(v), 'REDUCING TEE 3" x 2"');

// A flange picked against the end of a line terminates it; it must not land
// half way along the last run.
await startNewDrawing();
await page.click('#tabs button:has-text("Command")');
await page.waitForTimeout(200);
await page.fill('#command-text', '3"\nSTD\nORIGIN 0 0 0\nE 2000');
await page.click('[data-a="run-commands"]');
await page.waitForTimeout(500);
await page.keyboard.press('Escape');

// Select the far end of the line, then pick a weld neck flange.
const ends = await page.locator('#canvas circle.hit-dot[data-node]').all();
const endBoxes = [];
for (const h of ends) endBoxes.push({ h, box: await h.boundingBox() });
endBoxes.sort((a, b) => b.box.x - a.box.x);
await endBoxes[0].h.click();
await page.waitForTimeout(300);
await page.locator('.tool[data-kind="FLG_WN"]').click();
await page.waitForTimeout(400);
await page.click('#tabs button:has-text("Items")');
await page.waitForTimeout(300);
const flangeBom = await page.locator('#tab-body').innerText();
check('a flange on the line end is taken off once', flangeBom, (v) => /WELD NECK FLANGE/.test(v), 'a weld neck flange');
// A flange leaves the route ready to carry on, so stop drawing before poking
// at the drawing again.
await page.keyboard.press('Escape');
await page.waitForTimeout(200);
await page.click('#tabs button:has-text("Route")');
await page.waitForTimeout(300);
const endHandles = await page.locator('#canvas circle.hit-dot[data-node]').all();
let farthest = null;
for (const handle of endHandles) {
  const box = await handle.boundingBox();
  if (box && (!farthest || box.x > farthest.box.x)) farthest = { handle, box };
}
await farthest.handle.click({ force: true });
await page.waitForTimeout(300);
check(
  'the flange became the end of the line, not a mid-run item',
  await page.locator('#tab-body [data-f="terminal"]').inputValue(),
  (v) => v === 'FLG_WN',
  'FLG_WN as the end type',
);

// Both panels fold away so the drawing can fill the screen.
const panelWidth = async () => (await page.locator('.panel').boundingBox()).width;
const beforeFold = await panelWidth();
await page.click('#wide');
await page.waitForTimeout(400);
check('wide mode gives the drawing the whole width', await panelWidth(), (v) => v < beforeFold, `less than ${Math.round(beforeFold)}`);
await page.click('#wide');
await page.waitForTimeout(400);

// An olet is welded to the header wall, so the header keeps its full length
// and the branch pays for the fitting.
await startNewDrawing();
await page.click('#tabs button:has-text("Command")');
await page.waitForTimeout(200);
await page.fill('#command-text', '6"\nSTD\nORIGIN 0 0 0\nE 4000');
await page.click('[data-a="run-commands"]');
await page.waitForTimeout(500);
await page.keyboard.press('Escape');
await page.click('#tabs button:has-text("Route")');
await page.waitForTimeout(300);

const headerCut = async () => {
  const cells = await page.locator('#tab-body .run-list tbody tr').all();
  let total = 0;
  for (const row of cells) {
    const size = await row.locator('td').nth(2).innerText();
    if (size !== '6"') continue;
    total += Number((await row.locator('td.num').last().innerText()).replace(/,/g, ''));
  }
  return total;
};
const runCountNow = () => page.evaluate(() => JSON.parse(localStorage.getItem('iso-draw.drawing.v1')).runs.length);
const tapNodeEarly = async (id) => {
  const el = page.locator(`#canvas circle.hit-dot[data-node="${id}"]`);
  const b = await el.boundingBox();
  const at = { bubbles: true, pointerId: 7, pointerType: 'mouse', button: 0, clientX: b.x + b.width / 2, clientY: b.y + b.height / 2, isPrimary: true };
  await el.dispatchEvent('pointerdown', at);
  await page.waitForTimeout(80);
  await el.dispatchEvent('pointerup', at);
  await page.waitForTimeout(300);
};
const cutBefore = await headerCut();
check('header starts at its full length', cutBefore, (v) => v === 4000, '4000');

await page.locator('#tab-body .run-list tbody tr').first().click();
await page.waitForTimeout(250);
await page.locator('.tool[data-olet="BW"]').click();
await page.waitForTimeout(400);
// An olet is placed on its own first: which way its branch will go and what
// size, and it rides on the header waiting for the branch.
check('picking an olet asks its branch size and which way it goes', await page.locator('.dialog[data-editor="olet"] [data-f="olet-dir"] option').allInnerTexts().then((v) => v.join(',')), (v) => v === 'North,South,Up,Down', 'the four ways off an east-west header');
await page.selectOption('.dialog [data-f="olet-dn"]', 'DN25');
await page.click('.dialog [data-confirm]');
await page.waitForTimeout(500);
await page.keyboard.press('Escape');
await page.waitForTimeout(150);
check('the header is still whole before the branch is drawn', await headerCut(), (v) => v === 4000, '4000');
check('the olet is drawn on the header, facing the way its branch will go, with no branch yet', `${await page.locator('#canvas .olet').count()} ${await page.locator('#canvas .olet line').count()} ${await runCountNow()}`, (v) => v === '1 1 2', '1 saddle, 1 stub, 2 header runs');
check('with no size note beside it: its sizes are on the list', await page.locator('#canvas .branch-note').count(), (v) => v === 0, '0');
await page.click('#tabs button:has-text("Items")');
await page.waitForTimeout(300);
check('and is on the list already, with both sizes', await page.locator('#tab-body').innerText(), (v) => /WELDOLET 6" x 1"/.test(v), 'WELDOLET 6" x 1"');
await page.click('#tabs button:has-text("Route")');
await page.waitForTimeout(200);
const oletNode = await page.evaluate(() => JSON.parse(localStorage.getItem('iso-draw.drawing.v1')).nodes.find((n) => n.olets).id);
await tapNodeEarly(oletNode);
check('its panel offers the branch size, the way it goes, and drawing the branch', `${await page.locator('#tab-body [data-olet-dn]').count()} ${await page.locator('#tab-body [data-olet-dir]').count()} ${await page.locator('#tab-body [data-a="draw-from"]').innerText()}`, (v) => v === '1 1 Draw the branch from here', '1 1 Draw the branch from here');
// Route the 1" branch off the olet by clicking where it goes: the size is the olet's.
await page.click('#tab-body [data-a="draw-from"]');
await page.waitForTimeout(250);
check('drawing from the olet lays the branch at the branch size', await page.inputValue('#dn'), (v) => v === 'DN25', 'DN25');
const oletHandle = await page.locator(`#canvas circle.hit-dot[data-node="${oletNode}"]`).boundingBox();
await page.mouse.move(oletHandle.x + 130, oletHandle.y - 95, { steps: 10 });
await page.waitForTimeout(200);
await page.mouse.click(oletHandle.x + 130, oletHandle.y - 95);
await page.waitForTimeout(600);
await page.keyboard.press('Escape');
await page.waitForTimeout(200);

check('the olet saddle is drawn on the header', await page.locator('#canvas .olet').count(), (v) => v === 1, '1');
check('the header loses no length to the olet', await headerCut(), (v) => v === 4000, '4000');

await page.click('#tabs button:has-text("Items")');
await page.waitForTimeout(300);
const oletBom = await page.locator('#tab-body').innerText();
check('the olet is taken off with both sizes', oletBom, (v) => /WELDOLET 6" x 1"/.test(v), 'WELDOLET 6" x 1"');
check('no tee is taken off for the branch', oletBom, (v) => !/TEE/.test(v), 'no tee');

await page.click('#tabs button:has-text("Welds")');
await page.waitForTimeout(300);
const oletWelds = await page.locator('#tab-body tbody tr').allInnerTexts();
check('a weldolet has two welds: header and branch', oletWelds.length, (v) => v === 2, '2');
check('one of them joins the header', oletWelds.join(' '), (v) => /HEADER \/ WELDOLET/.test(v), 'a header weld');
check('the other joins the branch', oletWelds.join(' '), (v) => /BRANCH \/ WELDOLET/.test(v), 'a branch weld');
check('the header weld shows the header whole: nothing off for the olet', oletWelds.find((r) => /HEADER/.test(r)) ?? '', (v) => /\t[A-Z]+ 4000$/.test(v), 'HEADER … A 4000');

// Switching the olet type changes the branch connection, not the header.
await page.click('#tabs button:has-text("Route")');
await page.waitForTimeout(250);

// Find the olet by asking each point what it is, rather than by position.
// Selecting redraws the canvas, so each handle is looked up afresh.
await page.keyboard.press('Escape');
await page.waitForTimeout(200);
let oletFound = false;
const pointCount = await page.locator('#canvas circle.hit-dot[data-node]').count();
for (let i = 0; i < pointCount; i += 1) {
  // Touched through the events themselves: a selection redraws the canvas
  // under a click, and the handle it was aimed at can be gone by the time
  // the click lands.
  const handle = page.locator('#canvas circle.hit-dot[data-node]').nth(i);
  const at = { bubbles: true, pointerId: 5, pointerType: 'mouse', button: 0, isPrimary: true };
  await handle.dispatchEvent('pointerdown', at);
  await page.waitForTimeout(60);
  await handle.dispatchEvent('pointerup', at);
  await page.waitForTimeout(250);
  const heading = await page.locator('#tab-body h3').first().innerText();
  if (/OLET/.test(heading)) {
    oletFound = true;
    break;
  }
}
check('the olet names itself in the point editor', oletFound, (v) => v === true, 'a point reading WELDOLET');

if (oletFound) {
  await page.locator('#tab-body [data-f="joint"]').selectOption('THD');
  await page.waitForTimeout(500);
  await page.click('#tabs button:has-text("Items")');
  await page.waitForTimeout(300);
  check('switching it makes it a threadolet', await page.locator('#tab-body').innerText(), (v) => /THREADOLET 6" x 1"/.test(v), 'THREADOLET 6" x 1"');
  await page.click('#tabs button:has-text("Welds")');
  await page.waitForTimeout(300);
  check(
    'a threadolet welds to the header only',
    await page.locator('#tab-body tbody tr').count(),
    (v) => v === 1,
    '1 — the threaded branch is not a weld',
  );
}

// A tee placed on a header, then branched, is taken off as a tee.
await startNewDrawing();
await page.click('#tabs button:has-text("Command")');
await page.waitForTimeout(200);
await page.fill('#command-text', '6"\nSCH40\nORIGIN 0 0 0\nE 4000');
await page.click('[data-a="run-commands"]');
await page.waitForTimeout(500);
await page.keyboard.press('Escape');
await page.click('#tabs button:has-text("Route")');
await page.waitForTimeout(300);
await page.locator('#tab-body .run-list tbody tr').first().click();
await page.waitForTimeout(250);
await page.locator('.tool[data-branch="TEE"]').click();
await page.waitForTimeout(300);
// A tee asks its branch size first: equal, or smaller for a reducing tee.
check('a tee asks whether it is equal or reducing', await page.locator('.dialog[data-editor="tee"] [data-f="olet-dn"] option').allInnerTexts().then((v) => v.some((t) => /equal tee/.test(t)) && v.some((t) => /reducing tee/.test(t))), (v) => v === true, 'equal and reducing choices');
await page.selectOption('.dialog[data-editor="tee"] [data-f="olet-dn"]', 'DN80');
await page.click('.dialog[data-editor="tee"] [data-confirm]');
await page.waitForTimeout(450);
const teeHandle = await page.locator('#canvas .node.selected circle.hit-dot').boundingBox();
check('and arms the branch at that size', await page.inputValue('#dn'), (v) => v === 'DN80', 'DN80');
await page.mouse.move(teeHandle.x + 130, teeHandle.y - 95, { steps: 10 });
await page.waitForTimeout(200);
await page.mouse.click(teeHandle.x + 130, teeHandle.y - 95);
await page.waitForTimeout(600);
await page.keyboard.press('Escape');
await page.waitForTimeout(200);
await page.click('#tabs button:has-text("Items")');
await page.waitForTimeout(300);
const teeBom = await page.locator('#tab-body').innerText();
check('the tee is taken off with its branch size', teeBom, (v) => /REDUCING TEE 6" x 3"/.test(v), 'REDUCING TEE 6" x 3"');

// Pipe schedule and fitting thickness are recorded separately.
check('pipe carries its schedule', teeBom, (v) => /PIPE, SMLS, 6" x SCH40/.test(v), 'SCH40 pipe');
check('fittings carry their own thickness', teeBom, (v) => /REDUCING TEE[^\n]*STD/.test(v), 'STD fittings');

await page.click('#tabs button:has-text("Title")');
await page.waitForTimeout(300);
await page.locator('[data-f="pipesch"]').selectOption('SCH80');
await page.waitForTimeout(450);
await page.click('#tabs button:has-text("Items")');
await page.waitForTimeout(300);
const schBom = await page.locator('#tab-body').innerText();
check('changing the pipe schedule carries to every run', schBom, (v) => /PIPE, SMLS, 6" x SCH80/.test(v), 'SCH80 pipe');
check('the fittings stay at their own thickness', schBom, (v) => /REDUCING TEE[^\n]*STD/.test(v), 'STD fittings');

// Valves come flanged over an inch and threaded under, without being asked.
await startNewDrawing();
await page.click('#tabs button:has-text("Command")');
await page.waitForTimeout(200);
await page.fill('#command-text', '3"\nSCH40\nORIGIN 0 0 0\nE 3000\n+BALL');
await page.click('[data-a="run-commands"]');
await page.waitForTimeout(500);
await page.keyboard.press('Escape');
await page.click('#tabs button:has-text("Items")');
await page.waitForTimeout(300);
const bigValve = (await page.locator('#tab-body').innerText()).replace(/\t/g, ' ');
check('a 3-inch valve is flanged', bigValve, (v) => /BALL VALVE/.test(v) && /WELD NECK FLANGE/.test(v), 'a valve and its flanges');
check('it brings a pair of flanges', bigValve, (v) => /WELD NECK FLANGE[^\n]* 2 /.test(v), '2 flanges');
await page.click('#tabs button:has-text("Welds")');
await page.waitForTimeout(300);
check('a flanged valve is welded in through its flanges', await page.locator('#tab-body tbody tr').count(), (v) => v === 2, '2');

await startNewDrawing();
await page.click('#tabs button:has-text("Command")');
await page.waitForTimeout(200);
await page.fill('#command-text', '1"\nSCH40\nORIGIN 0 0 0\nE 3000\n+BALL');
await page.click('[data-a="run-commands"]');
await page.waitForTimeout(500);
await page.keyboard.press('Escape');
await page.click('#tabs button:has-text("Items")');
await page.waitForTimeout(300);
const smallValve = await page.locator('#tab-body').innerText();
check('a 1-inch valve is threaded', smallValve, (v) => /BALL VALVE/.test(v) && !/FLANGE/.test(v), 'a valve and no flanges');
await page.click('#tabs button:has-text("Welds")');
await page.waitForTimeout(300);
check('a threaded valve takes no welds', await page.locator('#tab-body tbody tr').count(), (v) => v === 0, '0');

// Drawing is a continuous tool: touch once to put a point down, then keep
// clicking where the pipe goes.
await startNewDrawing();
const canvasArea = await page.locator('#canvas').boundingBox();
await page.mouse.click(canvasArea.x + canvasArea.width * 0.35, canvasArea.y + canvasArea.height * 0.5);
await page.waitForTimeout(500);
check('the first touch puts a point down', await page.locator('#canvas circle.hit-dot[data-node]').count(), (v) => v === 1, '1');
check('and the app says it is drawing', await page.locator('#hud').innerText(), (v) => /click where the pipe goes|drawing/.test(v), 'a drawing prompt');

for (const [dx, dy] of [[210, 120], [0, -150], [190, 110]]) {
  const anchor = await page.locator('#canvas .node.selected circle.hit-dot').boundingBox();
  const tx = anchor.x + anchor.width / 2 + dx;
  const ty = anchor.y + anchor.height / 2 + dy;
  await page.mouse.move(tx, ty, { steps: 6 });
  await page.waitForTimeout(160);
  await page.mouse.click(tx, ty);
  await page.waitForTimeout(400);
}
await page.click('#tabs button:has-text("Route")');
await page.waitForTimeout(250);
check('each click after that adds a run', await page.locator('#tab-body .run-list tbody tr').count(), (v) => v === 3, '3');

await page.keyboard.press('Escape');
await page.waitForTimeout(300);
check('Escape stops drawing', await page.locator('#hud').innerText(), (v) => !/click to place|drawing/.test(v), 'no drawing prompt');

// With drawing stopped, clicking a point only selects it.
const runsBeforeLook = await page.locator('#tab-body .run-list tbody tr').count();
await page.locator('#canvas circle.hit-dot[data-node]').first().click({ force: true });
await page.waitForTimeout(300);
await page.mouse.click(canvasArea.x + canvasArea.width * 0.8, canvasArea.y + canvasArea.height * 0.25);
await page.waitForTimeout(350);
check(
  'looking at a point does not start laying pipe',
  await page.locator('#tab-body .run-list tbody tr').count(),
  (v) => v === runsBeforeLook,
  `${runsBeforeLook}`,
);

// Items are ballooned to the material list; welds are dots, not numbers.
check('items are ballooned', await page.locator('#canvas .balloon').count(), (v) => v > 0, 'at least one');
check('weld numbers are shown', await page.locator('#canvas .weld-no').count(), (v) => v > 0, 'at least one');
// SVG text has no innerText, so read it as text content.
const balloonNumbers = await page
  .locator('#canvas .balloon-no')
  .evaluateAll((els) => els.map((e) => Number(e.textContent)));
await page.click('#tabs button:has-text("Items")');
await page.waitForTimeout(300);
const listRows = await page.locator('#tab-body tbody tr').count();
check(
  'every balloon points at a line in the material list',
  balloonNumbers.length > 0 && balloonNumbers.every((n) => n >= 1 && n <= listRows),
  (v) => v === true,
  'all within the list',
);
check(
  'each item number is ballooned once',
  balloonNumbers.length === new Set(balloonNumbers).size,
  (v) => v === true,
  'no number twice',
);

// New must actually clear the drawing, and must keep the job details.
await page.click('#tabs button:has-text("Title")');
await page.waitForTimeout(250);
await page.fill('[data-meta="project"]', 'Carried Over');
await page.fill('[data-meta="lineNumber"]', '6"-P-9999');
await page.locator('[data-meta="lineNumber"]').blur();
await page.waitForTimeout(300);
await startNewDrawing();
check('New clears the route', await page.locator('#canvas line.pipe').count(), (v) => v === 0, '0');
await page.click('#tabs button:has-text("Title")');
await page.waitForTimeout(250);
check('New keeps the project', await page.inputValue('[data-meta="project"]'), (v) => v === 'Carried Over', 'Carried Over');
check('New clears the line number', await page.inputValue('[data-meta="lineNumber"]'), (v) => v === '', 'empty');

// Things that sit in the line are dragged to where they belong, not left in
// the middle of the run they were dropped on.
await startNewDrawing();
await page.click('#tabs button:has-text("Command")');
await page.waitForTimeout(200);
await page.fill('#command-text', '6"\nSCH40\nORIGIN 0 0 0\nE 4000\n+BALL');
await page.click('[data-a="run-commands"]');
await page.waitForTimeout(500);
await page.keyboard.press('Escape');
await page.waitForTimeout(200);
await page.click('#tabs button:has-text("Route")');
await page.waitForTimeout(250);

const valveHandle = await page.locator('#canvas circle.hit-dot[data-component]').first().boundingBox();
await page.locator('#canvas circle.hit-dot[data-component]').first().click({ force: true });
await page.waitForTimeout(300);
const offsetOf = async () => Number(await page.locator('#tab-body [data-f="offset"]').inputValue());
const middle = await offsetOf();
check('a valve lands in the middle to begin with', middle, (v) => v === 2000, '2000');

// Drag it back along the pipe towards the start.
await page.mouse.move(valveHandle.x + valveHandle.width / 2, valveHandle.y + valveHandle.height / 2);
await page.mouse.down();
await page.mouse.move(valveHandle.x - 150, valveHandle.y - 87, { steps: 14 });
await page.waitForTimeout(200);
await page.mouse.up();
await page.waitForTimeout(500);
const dragged = await offsetOf();
check('dragging slides it along the pipe', dragged, (v) => v < middle - 200, `well under ${middle}`);
check('and it stays on the pipe', dragged, (v) => v >= 0 && v <= 4000, 'within the run');

await page.click('#undo');
await page.waitForTimeout(400);
await page.locator('#canvas circle.hit-dot[data-component]').first().click({ force: true });
await page.waitForTimeout(300);
check('undo puts it back where it was', await offsetOf(), (v) => v === middle, `${middle}`);

// A flange is a break in the line. The line carries on past one only by
// bolting another flange to it, straight on; the flange itself stays.
await startNewDrawing();
await page.click('#tabs button:has-text("Command")');
await page.waitForTimeout(200);
await page.fill('#command-text', '6"\nSCH40\nORIGIN 0 0 0\nE 2000\nEND FLG');
await page.click('[data-a="run-commands"]');
await page.waitForTimeout(500);
await page.click('#tabs button:has-text("Route")');
await page.waitForTimeout(250);
const runsBeforeFlange = await page.locator('#tab-body .run-list tbody tr').count();
// Typed commands leave the route armed at the end they finished on; find that
// end by position, since nothing is selected.
let flangedEnd = null;
for (const handle of await page.locator('#canvas circle.hit-dot[data-node]').all()) {
  const box = await handle.boundingBox();
  if (box && (!flangedEnd || box.x > flangedEnd.x)) flangedEnd = box;
}
const fx = flangedEnd.x + flangedEnd.width / 2;
const fy = flangedEnd.y + flangedEnd.height / 2;
// Turning north straight off the flange is refused: nothing bolts to a bend.
await page.mouse.move(fx + 140, fy - 82, { steps: 10 });
await page.waitForTimeout(200);
await page.mouse.click(fx + 140, fy - 82);
await page.waitForTimeout(500);
check(
  'a bend straight off a flanged end is refused',
  await page.locator('#tab-body .run-list tbody tr').count(),
  (v) => v === runsBeforeFlange,
  `${runsBeforeFlange}`,
);
check('and it says why', await page.locator('#hud').innerText(), (v) => /straight on/.test(v), 'a message about continuing straight');
// Carrying straight on (east) bolts a second flange to the first.
await page.mouse.move(fx + 140, fy + 82, { steps: 10 });
await page.waitForTimeout(200);
await page.mouse.click(fx + 140, fy + 82);
await page.waitForTimeout(500);
check(
  'the line carries on past a flange',
  await page.locator('#tab-body .run-list tbody tr').count(),
  (v) => v === runsBeforeFlange + 1,
  `${runsBeforeFlange + 1}`,
);
await page.click('#tabs button:has-text("Items")');
await page.waitForTimeout(300);
check(
  'and the joint is a pair of flanges',
  await page.locator('#tab-body').innerText(),
  (v) => /WELD NECK FLANGE\t6"\tSTD\t2/.test(v),
  'two weld neck flanges',
);
await page.click('#tabs button:has-text("Welds")');
await page.waitForTimeout(300);
check(
  'each welded to its own pipe',
  (await page.locator('#tab-body').innerText().then((t) => t.match(/PIPE \/ WELD NECK FLANGE/g) ?? [])).length,
  (v) => v === 2,
  '2',
);
await page.click('#tabs button:has-text("Route")');
await page.waitForTimeout(200);
await page.keyboard.press('Escape');
await page.waitForTimeout(200);
await page.mouse.click(fx, fy);
await page.waitForTimeout(300);
check(
  'the point reads as a flanged joint',
  await page.locator('#tab-body').innerText(),
  (v) => /FLANGED JOINT/.test(v),
  'a flanged joint heading',
);

// A flange picked from the palette breaks the run it is put on, and slides.
await page.keyboard.press('Escape');
await page.waitForTimeout(200);
await page.locator('#canvas [data-run]').first().click({ force: true });
await page.waitForTimeout(300);
const runsBeforeSplit = await page.locator('#tab-body .run-list tbody tr').count();
await page.click('.tool[data-kind="FLG_WN"]');
await page.waitForTimeout(400);
check(
  'a flange from the palette breaks the run in two',
  await page.locator('#tab-body .run-list tbody tr').count(),
  (v) => v === runsBeforeSplit + 1,
  `${runsBeforeSplit + 1}`,
);
const jointBox = await page.locator('#canvas .node.selected circle.hit-dot').first().boundingBox();
check('and the joint is selected, ready to drag', jointBox !== null, (v) => v === true, 'true');
const eastOf = async () => Number(await page.locator('#tab-body [data-f="e"]').inputValue());
const jointEastBefore = await eastOf();
await page.mouse.move(jointBox.x + jointBox.width / 2, jointBox.y + jointBox.height / 2);
await page.mouse.down();
await page.mouse.move(jointBox.x + jointBox.width / 2 - 70, jointBox.y + jointBox.height / 2 - 40, { steps: 10 });
await page.mouse.up();
await page.waitForTimeout(400);
await page.locator('#canvas .node.selected circle.hit-dot').first().click({ force: true }).catch(() => {});
await page.waitForTimeout(200);
check('dragging slides the flanged joint along the line', await eastOf(), (v) => v < jointEastBefore, `less than ${jointEastBefore}`);
check('elbows are drawn round', await page.locator('#canvas path.pipe').count(), (v) => v === 0, '0 — no elbows on a straight line');

// The valve's run is dimensioned to its faces, and the valve face to face.
await startNewDrawing();
await page.click('#tabs button:has-text("Command")');
await page.waitForTimeout(200);
await page.fill('#command-text', '3"\nSCH40\nORIGIN 0 0 0\nE 1000\n+BALL 500\nN 800');
await page.click('[data-a="run-commands"]');
await page.waitForTimeout(500);
const dimTexts = await page.evaluate(() => [...document.querySelectorAll('#canvas .dim-text')].map((t) => t.textContent));
check('a valve breaks the dimension at its faces', dimTexts.sort().join(' '), (v) => v === '203 399 399 800', '203 399 399 800');
check('and the elbow between the runs is round', await page.locator('#canvas path.pipe').count(), (v) => v === 1, '1');
await page.keyboard.press('Escape');
await page.waitForTimeout(200);

/* ------------------------------------------------------- pencil and finger */

// An iPad pencil reports pointerType "pen" and, on most iPads, never hovers:
// the first the app hears of it is the contact. Fingers report "touch" and
// must never lay pipe, or a resting palm would draw. Playwright's mouse always
// says "mouse", so these go through the devtools protocol instead.
const cdp = await page.context().newCDPSession(page);
const pen = (type, x, y) =>
  cdp.send('Input.dispatchMouseEvent', {
    type,
    x,
    y,
    button: type === 'mouseMoved' ? 'none' : 'left',
    buttons: type === 'mouseReleased' ? 0 : 1,
    clickCount: type === 'mouseMoved' ? 0 : 1,
    pointerType: 'pen',
    force: 0.5,
  });
/** Touch and lift, with no hover beforehand — what a pencil actually does. */
const penTap = async (x, y) => {
  await pen('mousePressed', x, y);
  await page.waitForTimeout(120);
  await pen('mouseReleased', x, y);
  await page.waitForTimeout(400);
};
const finger = (type, x, y) =>
  cdp.send('Input.dispatchTouchEvent', {
    type,
    touchPoints: type === 'touchEnd' ? [] : [{ x, y, id: 1, force: 1 }],
  });

await startNewDrawing();
const penBox = await page.locator('#canvas').boundingBox();
const penX = penBox.x + penBox.width * 0.4;
const penY = penBox.y + penBox.height * 0.55;

await penTap(penX, penY);
check(
  'a pencil puts the first point down on contact',
  await page.locator('#canvas circle.hit-dot[data-node]').count(),
  (v) => v === 1,
  '1',
);

// No hover in between: straight from lifting the pencil to the next contact.
await penTap(penX + 150, penY - 88);
check('and draws the run on the next tap, with no hover', await page.locator('#canvas line.pipe').count(), (v) => v === 1, '1');

await penTap(penX + 300, penY - 176);
check('and keeps going tap by tap', await page.locator('#canvas line.pipe').count(), (v) => v === 2, '2');

// A finger is for moving the sheet, never for drawing.
const viewBefore = await page.locator('#canvas').getAttribute('viewBox');
await finger('touchStart', penX + 420, penY - 240);
await page.waitForTimeout(80);
await finger('touchMove', penX + 320, penY - 180);
await page.waitForTimeout(80);
await finger('touchEnd', penX + 320, penY - 180);
await page.waitForTimeout(400);
check('a finger drag pans instead of drawing', await page.locator('#canvas line.pipe').count(), (v) => v === 2, 'still 2');
check(
  'and it actually moves the sheet',
  await page.locator('#canvas').getAttribute('viewBox'),
  (v) => v !== viewBefore,
  'a different viewBox',
);

// A palm or a stray finger tap must not put pipe down either.
await finger('touchStart', penX + 460, penY - 260);
await page.waitForTimeout(80);
await finger('touchEnd', penX + 460, penY - 260);
await page.waitForTimeout(400);
check('and a stray finger tap lays nothing', await page.locator('#canvas line.pipe').count(), (v) => v === 2, 'still 2');

// Picking the route back up needs no double tap.
await page.keyboard.press('Escape');
await page.waitForTimeout(200);
await page.click('#tabs button:has-text("Route")');
await page.waitForTimeout(200);
await page.locator('#canvas circle.hit-dot[data-node]').first().click({ force: true });
await page.waitForTimeout(300);
check(
  'a point offers a button to carry on from it',
  await page.locator('#tab-body [data-a="draw-from"]').count(),
  (v) => v === 1,
  '1',
);
await page.click('#tab-body [data-a="draw-from"]');
await page.waitForTimeout(300);
const firstNode = await page.locator('#canvas circle.hit-dot[data-node]').first().boundingBox();
await penTap(firstNode.x + firstNode.width / 2, firstNode.y + firstNode.height / 2 - 150);
check('and drawing carries on from there', await page.locator('#canvas line.pipe').count(), (v) => v === 3, '3');

// No Esc key on a tablet: stopping is a button, and a finger tap on open sheet.
check('a Stop button shows while drawing', await page.locator('#hud-stop').count(), (v) => v === 1, '1');
await page.click('#hud-stop');
await page.waitForTimeout(250);
check('and pressing it puts the pencil down', await page.locator('#hud-stop').count(), (v) => v === 0, '0');
const pipesBeforeStop = await page.locator('#canvas line.pipe').count();
await penTap(penX + 260, penY + 120);
check('after which a tap draws nothing', await page.locator('#canvas line.pipe').count(), (v) => v === pipesBeforeStop, `${pipesBeforeStop}`);
await page.locator('#canvas circle.hit-dot[data-node]').first().click({ force: true });
await page.waitForTimeout(200);
await page.click('#tab-body [data-a="draw-from"]');
await page.waitForTimeout(250);
check('drawing again arms the pencil', await page.locator('#hud-stop').count(), (v) => v === 1, '1');
await finger('touchStart', penX + 300, penY + 160);
await page.waitForTimeout(80);
await finger('touchEnd', penX + 300, penY + 160);
await page.waitForTimeout(300);
check('and a finger tap on open sheet stops it', await page.locator('#hud-stop').count(), (v) => v === 0, '0');

await page.keyboard.press('Escape');
await page.waitForTimeout(200);

// On a tablet the toolbar has to keep working: the view switches used to be
// hidden outright, and Print used to scroll off the end.
for (const [width, height, shape] of [
  [1194, 834, 'landscape'],
  [834, 1194, 'portrait'],
]) {
  await page.setViewportSize({ width, height });
  await page.waitForTimeout(300);
  check(
    `Print stays on screen on an iPad in ${shape}`,
    await page.evaluate(() => {
      const r = document.querySelector('#print').getBoundingClientRect();
      return r.left >= 0 && r.right <= innerWidth;
    }),
    (v) => v === true,
    'true',
  );
  check(
    `the view switches fold into a button in ${shape}`,
    await page.locator('#view-menu-button').isVisible(),
    (v) => v === true,
    'true',
  );
  await page.click('#view-menu-button');
  await page.waitForTimeout(250);
  check(
    `and opening it shows them in ${shape}`,
    await page.evaluate(() => {
      const r = document.querySelector('#opt-welds').getBoundingClientRect();
      return r.width > 0 && r.right <= innerWidth && r.bottom <= innerHeight;
    }),
    (v) => v === true,
    'true',
  );
  // They still do their job from in there.
  check(
    `there are weld numbers to hide in ${shape}`,
    await page.locator('#canvas .weld-no').count(),
    (v) => v > 0,
    'at least one',
  );
  await page.click('#opt-welds');
  await page.waitForTimeout(350);
  check(
    `turning weld numbers off from the menu works in ${shape}`,
    await page.locator('#canvas .weld-no').count(),
    (v) => v === 0,
    '0',
  );
  await page.click('#opt-welds');
  await page.waitForTimeout(350);
  await page.click('#canvas');
  await page.waitForTimeout(200);
  check(
    `and tapping away puts the menu back in ${shape}`,
    await page.locator('#view-menu.open').count(),
    (v) => v === 0,
    '0',
  );
}
await page.setViewportSize({ width: 1500, height: 940 });
await page.waitForTimeout(300);
// "Put all these under View, so the top bar is one row" (2026-09-27).
check(
  'on a wide screen too the switches are in the View menu, and the bar is one row',
  `${await page.locator('#opt-welds').isVisible()} ${Math.round((await page.locator('.toolbar').boundingBox()).height)}`,
  (v) => v.startsWith('false ') && Number(v.split(' ')[1]) < 70,
  'hidden until View is opened; the bar under 70 px',
);
for (const [w, h] of [[1180, 820], [1366, 1024]]) {
  await page.setViewportSize({ width: w, height: h });
  await page.waitForTimeout(250);
  check(`on an iPad ${w} wide the bar is one row, Print on screen`, `${Math.round((await page.locator('.toolbar').boundingBox()).height)} ${await page.evaluate(() => document.querySelector('#print').getBoundingClientRect().right <= innerWidth)}`, (v) => Number(v.split(' ')[0]) < 70 && v.endsWith('true'), 'under 70 px, true');
  await page.click('#view-menu-button');
  await page.waitForTimeout(200);
  check(`and View holds the symbol size too, ${w} wide`, await page.locator('#opt-symbols').isVisible(), (v) => v === true, 'true');
  await page.click('#view-menu-button');
  await page.waitForTimeout(150);
}
await page.setViewportSize({ width: 1500, height: 940 });
await page.waitForTimeout(250);

/* --------------------------------------------- what the drawing is made of */

// Symbols, balloons and lettering belong to the drawing: they zoom with it and
// keep their size against the pipe, and every flange is drawn the same.
await startNewDrawing();
await page.click('#tabs button:has-text("Command")');
await page.waitForTimeout(200);
await page.fill('#command-text', '3"\nSCH40\nORIGIN 0 0 0\nE 1500\n+FLG 700\nN 1200\n+BALL 500\nU 900\n+RED 450\nE 800\nEND FLG');
await page.click('[data-a="run-commands"]');
await page.waitForTimeout(500);
await page.keyboard.press('Escape');
await page.waitForTimeout(200);
const measure = () =>
  page.evaluate(() => {
    const plates = [...document.querySelectorAll('#canvas .node polygon.sym-fill')].map((p) => p.getBBox());
    const text = document.querySelector('#canvas .dim-text');
    const balloon = document.querySelector('#canvas .balloon-ring');
    return {
      plateHeights: plates.map((b) => Math.round(Math.hypot(b.width, b.height) * 10) / 10),
      font: text ? getComputedStyle(text).fontSize : null,
      balloonR: balloon ? balloon.getAttribute('r') : null,
    };
  });
const before6 = await measure();
const anyBox = await page.locator('#canvas circle.hit-dot[data-component]').first().boundingBox();
for (let i = 0; i < 4; i += 1) {
  await page.mouse.move(anyBox.x + anyBox.width / 2, anyBox.y + anyBox.height / 2);
  await page.mouse.wheel(0, -300);
  await page.waitForTimeout(60);
}
await page.waitForTimeout(250);
const after6 = await measure();
check('zooming in changes the view', await page.locator('#canvas').getAttribute('viewBox'), (v) => !/^-?\d+\.\d+ -?\d+\.\d+ 8\d\d/.test(v ?? ''), 'a narrower viewBox');
check('symbols keep their size against the pipe when zoomed', JSON.stringify(after6.plateHeights), (v) => v === JSON.stringify(before6.plateHeights), JSON.stringify(before6.plateHeights));
check('and so does the lettering', after6.font, (v) => v === before6.font, before6.font);
check('and so do the balloons', after6.balloonR, (v) => v === before6.balloonR, before6.balloonR);
// Each flange is a plate and a hub, so two sizes in all, whatever the flanges.
check('every flange is drawn the same', new Set(before6.plateHeights).size, (v) => v <= 2, 'at most 2 distinct sizes');
await page.click('#fit');
await page.waitForTimeout(250);

// A reducer is welded at both ends.
await page.click('#tabs button:has-text("Welds")');
await page.waitForTimeout(250);
const reducerWelds = (await page.locator('#tab-body').innerText().then((t) => t.match(/PIPE \/ CON RED/g) ?? [])).length;
check('a reducer has a weld at each end', reducerWelds, (v) => v === 2, '2');

// Weld numbers can be typed, on the list or against the weld on the drawing.
const firstNo = page.locator('#tab-body [data-weld-no]').first();
await firstNo.fill('W7A');
await firstNo.press('Enter');
await page.waitForTimeout(350);
check(
  'a weld number typed in the list shows on the drawing',
  await page.evaluate(() => [...document.querySelectorAll('#canvas .weld-no')].some((t) => t.textContent === 'W7A')),
  (v) => v === true,
  'true',
);
await page.click('#tabs button:has-text("Route")');
await page.waitForTimeout(200);
const tags = await page.locator('#canvas [data-weld]').all();
await tags[tags.length - 1].click({ force: true });
await page.waitForTimeout(300);
check('tapping a weld number on the drawing opens it', await page.locator('#tab-body [data-editor="weld"]').count(), (v) => v === 1, '1');
await page.fill('#tab-body [data-f="number"]', 'W-END');
await page.press('#tab-body [data-f="number"]', 'Enter');
await page.waitForTimeout(350);
check(
  'and its number can be typed there',
  await page.evaluate(() => [...document.querySelectorAll('#canvas .weld-no')].some((t) => t.textContent === 'W-END')),
  (v) => v === true,
  'true',
);
check(
  'other welds keep their numbers along the route',
  await page.evaluate(() => [...document.querySelectorAll('#canvas .weld-no')].map((t) => t.textContent).filter((t) => /^W\d+$/.test(t)).length),
  (v) => v >= 10,
  'at least 10',
);

// Something put into a drawn line is placed by the length on either side of
// it, and the other side takes up the difference.
await page.keyboard.press('Escape');
await page.waitForTimeout(150);
await page.locator('#canvas circle.hit-dot[data-component]').first().click({ force: true });
await page.waitForTimeout(250);
const fromStart = page.locator('#tab-body [data-f="offset"]');
const toEnd = page.locator('#tab-body [data-f="toend"]');
const total6 = Number(await fromStart.inputValue()) + Number(await toEnd.inputValue());
await toEnd.fill('300');
await toEnd.press('Enter');
await page.waitForTimeout(350);
check('setting the distance to the end moves the valve', Number(await page.locator('#tab-body [data-f="offset"]').inputValue()), (v) => v === total6 - 300, `${total6 - 300}`);
await page.locator('#canvas circle.hit-dot[data-component]').first().click({ force: true });
await page.waitForTimeout(250);
check('and the run keeps its length', Number(await page.locator('#tab-body [data-f="offset"]').inputValue()) + Number(await page.locator('#tab-body [data-f="toend"]').inputValue()), (v) => v === total6, `${total6}`);

// The same for a point in the line — here the flanged joint.
await page.keyboard.press('Escape');
await page.waitForTimeout(150);
let jointHandle = null;
for (const handle of await page.locator('#canvas circle.hit-dot[data-node]').all()) {
  await handle.click({ force: true });
  await page.waitForTimeout(150);
  if (/FLANGED JOINT/.test(await page.locator('#tab-body').innerText())) {
    jointHandle = handle;
    break;
  }
}
check('the joint offers the length either side of it', await page.locator('#tab-body [data-slide]').count(), (v) => v === 2, '2');
const sides = page.locator('#tab-body [data-slide]');
const sideTotal = Number(await sides.nth(0).inputValue()) + Number(await sides.nth(1).inputValue());
await sides.nth(0).fill('400');
await sides.nth(0).press('Enter');
await page.waitForTimeout(350);
if (jointHandle) {
  await jointHandle.click({ force: true }).catch(() => {});
  await page.waitForTimeout(200);
}
const sidesAfter = page.locator('#tab-body [data-slide]');
check('setting one side slides the joint', Number(await sidesAfter.nth(0).inputValue()), (v) => v === 400, '400');
check('and the other side takes up the difference', Number(await sidesAfter.nth(1).inputValue()), (v) => v === sideTotal - 400, `${sideTotal - 400}`);

// An end is moved by dragging it, once it is not the one being drawn from.
await page.keyboard.press('Escape');
await page.waitForTimeout(150);
let endBox = null;
for (const handle of await page.locator('#canvas circle.hit-dot[data-node]').all()) {
  const box = await handle.boundingBox();
  if (box && (!endBox || box.x > endBox.x)) endBox = box;
}
const runsBeforeEndDrag = await page.locator('#tab-body .run-list tbody tr').count();
const lastLenBefore = Number(await page.locator('#tab-body [data-run-len]').last().inputValue());
await page.mouse.move(endBox.x + endBox.width / 2, endBox.y + endBox.height / 2);
await page.mouse.down();
await page.mouse.move(endBox.x + endBox.width / 2 + 70, endBox.y + endBox.height / 2 + 40, { steps: 10 });
await page.mouse.up();
await page.waitForTimeout(400);
check('dragging an end draws no new run', await page.locator('#tab-body .run-list tbody tr').count(), (v) => v === runsBeforeEndDrag, `${runsBeforeEndDrag}`);
check('it moves the end instead', Number(await page.locator('#tab-body [data-run-len]').last().inputValue()), (v) => v > lastLenBefore, `more than ${lastLenBefore}`);

// Deleting needs no keyboard either.
await page.keyboard.press('Escape');
await page.waitForTimeout(150);
await page.locator('#canvas [data-run]').last().click({ force: true });
await page.waitForTimeout(250);
check('a Delete button shows for the selection', await page.locator('#hud-delete').innerText(), (v) => /Delete pipe/.test(v), 'Delete pipe');
await page.click('#hud-delete');
await page.waitForTimeout(350);
check('and it deletes', await page.locator('#tab-body .run-list tbody tr').count(), (v) => v === runsBeforeEndDrag - 1, `${runsBeforeEndDrag - 1}`);
await page.keyboard.press('Escape');
await page.waitForTimeout(200);

/* ------------------------------------------ placing by typing a dimension */

// A tap says how far as well as which way: a tap a little off the axis still
// reaches its distance rather than falling short of it.
await startNewDrawing();
const cb2 = await page.locator('#canvas').boundingBox();
await page.mouse.click(cb2.x + cb2.width * 0.4, cb2.y + cb2.height * 0.6);
await page.waitForTimeout(400);
const o2 = await page.locator('#canvas circle.hit-dot[data-node]').first().boundingBox();
const o2x = o2.x + o2.width / 2;
const o2y = o2.y + o2.height / 2;
// East lies 30° below the horizontal on the screen; tap 20° off it, 260px away.
const offAxis = ((30 + 20) * Math.PI) / 180;
await page.mouse.move(o2x + Math.cos(offAxis) * 260, o2y + Math.sin(offAxis) * 260, { steps: 6 });
await page.waitForTimeout(100);
await page.mouse.click(o2x + Math.cos(offAxis) * 260, o2y + Math.sin(offAxis) * 260);
await page.waitForTimeout(400);
const reached = await page.evaluate(() => {
  const svg = document.querySelector('#canvas');
  const [, , vw] = svg.getAttribute('viewBox').split(' ').map(Number);
  return { paperPerPx: vw / svg.getBoundingClientRect().width };
});
const expectedMm = Math.round((260 * reached.paperPerPx) / 0.06 / 50) * 50;
check('a tap off the axis still reaches its distance', Number(await page.locator('#tab-body [data-run-len]').first().inputValue()), (v) => Math.abs(v - expectedMm) <= 50, `about ${expectedMm}`);

// Inserting a valve opens the length up to it for typing; the rest follows.
await page.keyboard.press('Escape');
await page.waitForTimeout(200);
await page.locator('#canvas [data-run]').first().click({ force: true });
await page.waitForTimeout(200);
const runLen2 = Number(await page.locator('#tab-body [data-f="length"]').inputValue());
await page.click('.tool[data-kind="BALL"]');
await page.waitForTimeout(400);
check('a valve put in opens its dimension for typing', await page.locator('.dim-editor').count(), (v) => v === 1, '1');
await page.fill('.dim-editor', '250');
await page.press('.dim-editor', 'Enter');
await page.waitForTimeout(400);
const dims2 = await page.evaluate(() => [...document.querySelectorAll('#canvas .dim-text')].map((t) => Number(t.textContent)));
check('typing it places the valve', dims2[0], (v) => v === 250, '250');
check('and the far side takes the rest', dims2[0] + dims2[1] + dims2[2], (v) => v === runLen2, `${runLen2}`);

// Any figure on the drawing can be tapped and typed over.
const figures = await page.locator('#canvas [data-dim]').all();
await figures[figures.length - 1].click({ force: true });
await page.waitForTimeout(300);
check('tapping a figure opens it', await page.locator('.dim-editor').count(), (v) => v === 1, '1');
await page.fill('.dim-editor', '900');
await page.press('.dim-editor', 'Enter');
await page.waitForTimeout(400);
const dims3 = await page.evaluate(() => [...document.querySelectorAll('#canvas .dim-text')].map((t) => Number(t.textContent)));
check('typing the last piece moves the end, nothing else', dims3.join(','), (v) => v === `250,203,900`, '250,203,900');
await page.keyboard.press('Escape');
await page.waitForTimeout(200);

// A tee put in opens the length up to it too.
await page.locator('#canvas [data-run]').last().click({ force: true });
await page.waitForTimeout(200);
await page.click('.tool[data-branch="TEE"]');
await page.waitForTimeout(300);
await page.click('.dialog[data-editor="tee"] [data-confirm]');
await page.waitForTimeout(400);
check('a tee put in opens its dimension for typing', await page.locator('.dim-editor').count(), (v) => v === 1, '1');
await page.fill('.dim-editor', '300');
await page.press('.dim-editor', 'Enter');
await page.waitForTimeout(400);
const dims4 = await page.evaluate(() => [...document.querySelectorAll('#canvas .dim-text')].map((t) => Number(t.textContent)));
check('and the tee sits where typed', dims4[dims4.length - 2], (v) => v === 300, '300');
check('the other side taking the rest', dims4.reduce((a, b) => a + b, 0), (v) => v === dims3.reduce((a, b) => a + b, 0), `${dims3.reduce((a, b) => a + b, 0)}`);
await page.keyboard.press('Escape');
await page.waitForTimeout(200);

// Weld numbers sit in rounded boxes, each on a leader to its weld.
check('weld numbers are boxed', await page.locator('#canvas .weld-box').count(), (v) => v > 0, 'at least one');
check(
  'every box has a leader',
  (await page.locator('#canvas .weld-box').count()) === (await page.locator('#canvas .weld-leader').count()),
  (v) => v === true,
  'true',
);

// Nothing is ever drawn on top of a line already there.
await page.locator('#canvas circle.hit-dot[data-node]').first().click({ force: true });
await page.waitForTimeout(200);
await page.click('#tab-body [data-a="draw-from"]');
await page.waitForTimeout(200);
const runsBeforeOverlap = await page.locator('#tab-body .run-list tbody tr').count();
// Short of the valve, on bare pipe.
await page.mouse.move(o2x + Math.cos(Math.PI / 6) * 55, o2y + Math.sin(Math.PI / 6) * 55, { steps: 6 });
await page.waitForTimeout(100);
await page.mouse.click(o2x + Math.cos(Math.PI / 6) * 55, o2y + Math.sin(Math.PI / 6) * 55);
await page.waitForTimeout(400);
check(
  'drawing back along the line splits it rather than doubling it',
  await page.locator('#tab-body .run-list tbody tr').count(),
  (v) => v === runsBeforeOverlap + 1,
  `${runsBeforeOverlap + 1}`,
);
await page.keyboard.press('Escape');
await page.waitForTimeout(200);

/* --------------------------------------------- stretching, tags, flanges */

// A picked run shows a handle at each end; dragging one makes the run longer
// or shorter along its own line.
await startNewDrawing();
await page.click('#tabs button:has-text("Command")');
await page.waitForTimeout(200);
await page.fill('#command-text', '3"\nSCH40\nORIGIN 0 0 0\nE 1000\nN 800');
await page.click('[data-a="run-commands"]');
await page.waitForTimeout(500);
await page.keyboard.press('Escape');
await page.waitForTimeout(200);
await page.click('#tabs button:has-text("Route")');
await page.waitForTimeout(150);
await page.locator('#canvas [data-run]').first().click({ force: true });
await page.waitForTimeout(250);
check('a picked run shows handles at both ends', await page.locator('#canvas [data-run-end]').count(), (v) => v === 2, '2');
const toHandle = await page.locator('#canvas [data-run-end$=":to"]').first().boundingBox();
const lenBefore = Number(await page.locator('#tab-body [data-f="length"]').inputValue());
await page.mouse.move(toHandle.x + toHandle.width / 2, toHandle.y + toHandle.height / 2);
await page.mouse.down();
// Pull along east, and a little off it: the run must not turn.
await page.mouse.move(toHandle.x + toHandle.width / 2 + 90, toHandle.y + toHandle.height / 2 + 40, { steps: 10 });
await page.mouse.up();
await page.waitForTimeout(400);
await page.locator('#canvas [data-run]').first().click({ force: true });
await page.waitForTimeout(250);
check('dragging a handle lengthens the run', Number(await page.locator('#tab-body [data-f="length"]').inputValue()), (v) => v > lenBefore, `more than ${lenBefore}`);
check('and keeps its direction', await page.locator('#tab-body .run-list tbody tr').first().innerText(), (v) => /\tE\t/.test(v), 'still E');
check('and the rest of the route came along', Number(await page.locator('#tab-body [data-run-len]').nth(1).inputValue()), (v) => v === 800, 'the N run still 800');
await page.click('#undo');
await page.waitForTimeout(300);

// Not to scale, a run is drawn to where the pencil put it, and stays there
// when its true length is typed; dragging its end changes only the drawing.
await inViewMenu(() => page.click('#opt-schematic'));
await page.waitForTimeout(400);
await page.keyboard.press('Escape');
await page.waitForTimeout(150);
const nodesS = await page.locator('#canvas circle.hit-dot[data-node]').all();
let topS = null;
for (const h of nodesS) {
  const bb = await h.boundingBox();
  if (bb && (!topS || bb.y < topS.y)) topS = bb;
}
await page.mouse.click(topS.x + topS.width / 2, topS.y + topS.height / 2);
await page.waitForTimeout(200);
await page.click('#tab-body [data-a="draw-from"]');
await page.waitForTimeout(200);
const upX = topS.x + topS.width / 2;
const upY = topS.y + topS.height / 2 - 70;
await page.mouse.move(upX, upY, { steps: 6 });
await page.waitForTimeout(100);
await page.mouse.click(upX, upY);
await page.waitForTimeout(400);
let newEnd = null;
for (const h of await page.locator('#canvas circle.hit-dot[data-node]').all()) {
  const bb = await h.boundingBox();
  if (bb && (!newEnd || bb.y < newEnd.y)) newEnd = bb;
}
check('not to scale, the run ends where it was drawn to', Math.abs(newEnd.y + newEnd.height / 2 - upY), (v) => v < 6, 'within 6px');
await page.keyboard.press('Escape');
await page.waitForTimeout(150);
const figures5 = await page.locator('#canvas [data-dim]').all();
await figures5[figures5.length - 1].click({ force: true });
await page.waitForTimeout(300);
await page.fill('.dim-editor', '2500');
await page.press('.dim-editor', 'Enter');
await page.waitForTimeout(400);
let endAfterType = null;
for (const h of await page.locator('#canvas circle.hit-dot[data-node]').all()) {
  const bb = await h.boundingBox();
  if (bb && (!endAfterType || bb.y < endAfterType.y)) endAfterType = bb;
}
check('typing its true length does not move the drawn end', Math.abs(endAfterType.y - newEnd.y), (v) => v < 2, 'unchanged');
const arcBefore = await page.evaluate(() => document.querySelector('#canvas path.pipe')?.getAttribute('d'));
await page.mouse.move(endAfterType.x + endAfterType.width / 2, endAfterType.y + endAfterType.height / 2);
await page.mouse.down();
await page.mouse.move(endAfterType.x + endAfterType.width / 2, endAfterType.y + endAfterType.height / 2 - 50, { steps: 8 });
await page.mouse.up();
await page.waitForTimeout(400);
let endAfterDrag = null;
for (const h of await page.locator('#canvas circle.hit-dot[data-node]').all()) {
  const bb = await h.boundingBox();
  if (bb && (!endAfterDrag || bb.y < endAfterDrag.y)) endAfterDrag = bb;
}
check('dragging the end moves it on the drawing', endAfterType.y - endAfterDrag.y, (v) => v > 30, 'up by more than 30px');
check('without touching the elbows', await page.evaluate(() => document.querySelector('#canvas path.pipe')?.getAttribute('d')), (v) => v === arcBefore, 'the same arc');
await page.locator('#canvas [data-run]').last().click({ force: true });
await page.waitForTimeout(250);
check('and without changing the true length', Number(await page.locator('#tab-body [data-f="length"]').inputValue()), (v) => v === 2500, '2500');
await inViewMenu(() => page.click('#opt-schematic'));
await page.waitForTimeout(400);

// A weld number tag is dragged to where it reads best; its leader stays put.
await page.keyboard.press('Escape');
await page.waitForTimeout(150);
const tag = await page.locator('#canvas [data-weld-tag]').first().boundingBox();
const leaderBefore = await page.evaluate(() => {
  const l = document.querySelector('#canvas .weld-leader');
  return l && [l.getAttribute('x1'), l.getAttribute('y1')].join(',');
});
await page.mouse.move(tag.x + tag.width / 2, tag.y + tag.height / 2);
await page.mouse.down();
await page.mouse.move(tag.x + tag.width / 2 + 80, tag.y + tag.height / 2 - 60, { steps: 8 });
await page.mouse.up();
await page.waitForTimeout(400);
const tagAfter = await page.locator('#canvas [data-weld-tag]').first().boundingBox();
check('a weld tag can be dragged', Math.hypot(tagAfter.x - tag.x, tagAfter.y - tag.y), (v) => v > 50, 'moved more than 50px');
check(
  'and its leader stays on the weld',
  await page.evaluate(() => {
    const l = document.querySelector('#canvas .weld-leader');
    return l && [l.getAttribute('x1'), l.getAttribute('y1')].join(',');
  }),
  (v) => v === leaderBefore,
  leaderBefore,
);
// Tapped, it opens to be typed over, keyboard and all.
await page.mouse.click(tagAfter.x + tagAfter.width / 2, tagAfter.y + tagAfter.height / 2);
await page.waitForTimeout(300);
check('tapping a weld tag opens it for typing', await page.locator('.dim-editor').count(), (v) => v === 1, '1');
check('with the number in it', await page.locator('.dim-editor').inputValue(), (v) => /^W\d+$/.test(v), 'a weld number');
check('as text, so a name can be typed', await page.locator('.dim-editor').getAttribute('type'), (v) => v === 'text', 'text');
await page.fill('.dim-editor', 'TGU 3.2');
await page.press('.dim-editor', 'Enter');
await page.waitForTimeout(400);
check(
  'and the typed name shows',
  await page.evaluate(() => [...document.querySelectorAll('#canvas .weld-no')].some((t) => t.textContent === 'TGU 3.2')),
  (v) => v === true,
  'true',
);

// Ending with a flange ends the line: the next tap draws nothing from it.
await page.keyboard.press('Escape');
await page.waitForTimeout(150);
let freeEnd = null;
for (const h of await page.locator('#canvas circle.hit-dot[data-node]').all()) {
  const bb = await h.boundingBox();
  if (bb && (!freeEnd || bb.y < freeEnd.y)) freeEnd = bb;
}
await page.mouse.click(freeEnd.x + freeEnd.width / 2, freeEnd.y + freeEnd.height / 2);
await page.waitForTimeout(200);
await page.click('#tab-body [data-a="draw-from"]');
await page.waitForTimeout(200);
await page.click('.tool[data-kind="FLG_WN"]');
await page.waitForTimeout(400);
check('a flange on the end puts the pencil down', await page.locator('#hud-stop').count(), (v) => v === 0, '0');
const runsAtFlange = await page.locator('#tab-body .run-list tbody tr').count();
await page.mouse.click(freeEnd.x + freeEnd.width / 2 + 120, freeEnd.y + freeEnd.height / 2 - 70);
await page.waitForTimeout(400);
check('so the next tap draws nothing from it', await page.locator('#tab-body .run-list tbody tr').count(), (v) => v === runsAtFlange, `${runsAtFlange}`);
check('and no mating flange is drawn', await page.locator('#canvas .node .sym-dashed').count(), (v) => v === 0, '0');

/* ------------------------------------------------------------- crossings */

// Where two lines cross on the paper without meeting, the one further from
// the eye is broken either side of the crossing.
await startNewDrawing();
await page.click('#tabs button:has-text("Command")');
await page.waitForTimeout(200);
await page.fill('#command-text', '3"\nSCH40\nORIGIN 0 0 0\nE 2000\nORIGIN 1000 -500 400\nN 1000');
await page.click('[data-a="run-commands"]');
await page.waitForTimeout(500);
await page.keyboard.press('Escape');
await page.waitForTimeout(200);
check('the rear line is broken where a nearer one crosses it', await page.locator('#canvas line.pipe').count(), (v) => v === 3, '3 pieces for 2 runs');
const crossingPieces = await page.evaluate(() =>
  [...document.querySelectorAll('#canvas line.pipe')].map((l) => Math.hypot(l.x2.baseVal.value - l.x1.baseVal.value, l.y2.baseVal.value - l.y1.baseVal.value)),
);
// The two pieces of the broken run add up to nearly the whole run: the gap is small.
const drawnTotal = crossingPieces.reduce((a, b) => a + b, 0);
const longest = Math.max(...crossingPieces);
check('and the gap is small', drawnTotal > longest * 1.4, (v) => v === true, 'most of the broken run still drawn');

// Symbols are a set size on the printed sheet at the drawing's scale, so
// they do not change as the drawing grows — only when the scale is changed.
const tagBox = () => page.evaluate(() => Number(document.querySelector('#canvas .weld-box')?.getAttribute('height') ?? 0));
await startNewDrawing();
await page.click('#tabs button:has-text("Command")');
await page.waitForTimeout(200);
await page.fill('#command-text', '3"\nSCH40\nORIGIN 0 0 0\nE 2000\nN 1000');
await page.click('[data-a="run-commands"]');
await page.waitForTimeout(500);
const smallSymbol = await tagBox();
check('a drawing has weld tags to measure', smallSymbol, (v) => v > 0, 'more than 0');
await page.click('#print');
await page.waitForTimeout(300);
check('the print dialog offers the drawing scale', await page.locator('#sheet-scale').count(), (v) => v === 1, '1');
check('the print dialog says which build this is', await page.locator('.dialog-backdrop').innerText(), (v) => /App version [0-9a-f]{12} · 20\d\d-/.test(v), 'App version <hash> · <date>');
check('and offers to look for a new one', await page.locator('.dialog-backdrop [data-x="update"]').count(), (v) => v === 1, '1');
// The sheet as a PDF made in the app: the page is the sheet's own size, one
// page, nothing added — what a tablet's printer dialog cannot give.
{
  const [madePdf] = await Promise.all([page.waitForEvent('download', { timeout: 30000 }), page.click('.dialog-backdrop [data-x="pdf"]')]);
  const pdfPath = await madePdf.path();
  const bytes = await readFile(pdfPath);
  const head = bytes.subarray(0, 2000).toString('latin1');
  const pagesIn = (buf) => (buf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) || []).length;
  check('the PDF sheet is a PDF of one page', pagesIn(bytes), (v) => v === 1, '1');
  check('at the sheet\'s own size', /MediaBox \[0 0 1190\.55\d* 841\.89\d*\]/.test(head), (v) => v === true, 'MediaBox 1190.55 x 841.89 pt (A3 landscape)');
  check('drawn losslessly', /\/FlateDecode/.test(head), (v) => v === true, 'FlateDecode');
  check('and it is named after the drawing', madePdf.suggestedFilename(), (v) => /\.pdf$/.test(v), '*.pdf');
  // Making the PDF closed the dialog; the checks that follow read it.
  await page.click('#print');
  await page.waitForTimeout(250);
}
check('at 1:15 to begin with', await page.locator('#sheet-scale').inputValue(), (v) => v === '15', '15');
await page.selectOption('#sheet-scale', '33');
await page.waitForTimeout(400);
const coarser = await tagBox();
check('a coarser scale makes the symbols bigger against the pipe', coarser / smallSymbol, (v) => Math.abs(v - 33 / 15) < 0.05, `${(33 / 15).toFixed(2)}x`);
await page.click('[data-x="preview"]');
await page.waitForTimeout(600);
check('while the sheet is fitted to the page whatever the on-screen scale', await page.locator('.sheet-preview').innerText(), (v) => /SCALE 1:\d+ \(FITTED TO SHEET\)/.test(v) && !/SCALE 1:33 /.test(v), 'SCALE 1:n (FITTED TO SHEET), not 1:33');
await page.click('.dialog [data-close]');
await page.waitForTimeout(200);
await page.click('#print');
await page.waitForTimeout(300);
await page.selectOption('#sheet-scale', '15');
await page.waitForTimeout(300);
await page.click('[data-x="close"]');
await page.waitForTimeout(200);
await page.click('#tabs button:has-text("Command")');
await page.waitForTimeout(200);
await page.fill('#command-text', 'N 9000\nE 12000');
await page.click('[data-a="run-commands"]');
await page.waitForTimeout(500);
check('symbols keep their size as the drawing grows', await tagBox(), (v) => Math.abs(v - smallSymbol) < 0.01, `${smallSymbol}`);

// Weld marks are part of the fitting symbol: an elbow's welds sit a set
// distance from its corner whatever the pipe size, on the ends of its sweep.
const elbowReach = async () =>
  page.evaluate(() => {
    const corners = [...document.querySelectorAll('#canvas .node circle.hit-dot')].map((c) => ({ x: Number(c.getAttribute('cx')), y: Number(c.getAttribute('cy')) }));
    const dots = [...document.querySelectorAll('#canvas .weld .joint-bw')].map((c) => ({ x: Number(c.getAttribute('cx')), y: Number(c.getAttribute('cy')) }));
    const path = document.querySelector('#canvas path.pipe');
    const nearest = corners.map((c) => Math.min(...dots.map((d) => Math.hypot(d.x - c.x, d.y - c.y)))).filter((d) => d > 0.01);
    return { reach: Math.min(...nearest), arcStart: path ? path.getAttribute('d').split(' ').slice(1, 3).map(Number) : null, dots };
  });
await startNewDrawing();
await page.click('#tabs button:has-text("Command")');
await page.waitForTimeout(200);
await page.fill('#command-text', '3"\nSCH40\nORIGIN 0 0 0\nE 1500\nN 1500');
await page.click('[data-a="run-commands"]');
await page.waitForTimeout(500);
const small3 = await elbowReach();
check('the elbow sweep starts on a weld mark', small3.dots.some((d) => Math.hypot(d.x - small3.arcStart[0], d.y - small3.arcStart[1]) < 0.05), (v) => v === true, 'true');
await startNewDrawing();
await page.click('#tabs button:has-text("Command")');
await page.waitForTimeout(200);
await page.fill('#command-text', '8"\nSCH40\nORIGIN 0 0 0\nE 1500\nN 1500');
await page.click('[data-a="run-commands"]');
await page.waitForTimeout(500);
const big8 = await elbowReach();
check('and sits the same distance from the corner on an 8" line as on a 3" one', Math.abs(big8.reach - small3.reach), (v) => v < 0.01, 'the same');

// With the panel folded away, drawing on from a point is a button on the sheet.
await page.keyboard.press('Escape');
await page.waitForTimeout(200);
await page.locator('#canvas circle.hit-dot[data-node]').last().click({ force: true });
await page.waitForTimeout(250);
check('a picked point offers Draw from here on the sheet', await page.locator('#hud-draw-from').count(), (v) => v === 1, '1');
await page.click('#hud-draw-from');
await page.waitForTimeout(250);
check('and pressing it arms the pencil', await page.locator('#hud-stop').count(), (v) => v === 1, '1');
await page.keyboard.press('Escape');
await page.waitForTimeout(200);
await page.keyboard.press('Escape');
await page.waitForTimeout(200);

/* ------------------------------------------- bends, transition, SW marks */

// How a corner is joined is picked from the palette, and the list names it.
await startNewDrawing();
await page.click('#tabs button:has-text("Command")');
await page.waitForTimeout(200);
await page.fill('#command-text', '1"\nSCH40\nORIGIN 0 0 0\nE 1000\nN 800\nEND TRANS');
await page.click('[data-a="run-commands"]');
await page.waitForTimeout(500);
await page.keyboard.press('Escape');
await page.waitForTimeout(200);
await page.click('#tabs button:has-text("Route")');
await page.waitForTimeout(150);
check('the palette carries the PE/CS transition', await page.locator('.tool[data-kind="TRANSITION"]').count(), (v) => v === 1, '1');
let cornerH = null;
for (const h of await page.locator('#canvas circle.hit-dot[data-node]').all()) {
  await h.click({ force: true });
  await page.waitForTimeout(150);
  if (/ELBOW/.test(await page.locator('#tab-body').innerText())) {
    cornerH = h;
    break;
  }
}
check('a corner can be picked', cornerH !== null, (v) => v === true, 'true');
// The joint in the toolbar sets the picked point.
await page.selectOption('#joint', 'SW');
await page.waitForTimeout(400);
check('the drawing default is untouched', await page.evaluate(() => JSON.parse(localStorage.getItem('iso-draw.drawing.v1')).options.joint), (v) => v === 'BW', 'BW');
await page.click('#tabs button:has-text("Items")');
await page.waitForTimeout(250);
check('a socket weld elbow is named so in the list', await page.locator('#tab-body').innerText(), (v) => /90 ELBOW LR SW 3000#/.test(v), 'ELBOW ... SW 3000#');
check('and the transition joint is listed', await page.locator('#tab-body').innerText(), (v) => /TRANSITION JOINT PE\/CS/.test(v), 'TRANSITION JOINT PE/CS');
await page.click('#tabs button:has-text("Welds")');
await page.waitForTimeout(250);
check('the transition is welded on its steel side only', (await page.locator('#tab-body').innerText().then((t) => t.match(/PIPE \/ TRANSITION JOINT/g) ?? [])).length, (v) => v === 1, '1');
check('and the plastic goes on as six dashes', await page.evaluate(() => {
  const end = [...document.querySelectorAll('#canvas .node')].find((g) => g.querySelector('.sym-text'));
  return end ? end.querySelectorAll('line.sym-line').length : 0;
}), (v) => v === 7, '6 dashes and the seam');
check('the elbow welds are socket welds now', (await page.locator('#tab-body').innerText().then((t) => t.match(/\tSW\tPIPE \/ 90 ELBOW/g) ?? [])).length, (v) => v === 2, '2');

// A socket weld mark's lips reach back over the pipe, away from the fitting.
const swMark = await page.evaluate(() => {
  // The elbow's socket marks: three lines each. The bar sits across the pipe;
  // the two lips run along it. Which way they run is what is checked here.
  const groups = [...document.querySelectorAll('#canvas .weld')].filter((g) => g.querySelectorAll('line.sym-line').length === 3);
  const corner = [...document.querySelectorAll('#canvas .node circle.hit-dot')].map((c) => ({ x: Number(c.getAttribute('cx')), y: Number(c.getAttribute('cy')) }))[1];
  return groups.map((g) => {
    const [bar, lipA] = [...g.querySelectorAll('line.sym-line')];
    const barMid = { x: (Number(bar.getAttribute('x1')) + Number(bar.getAttribute('x2'))) / 2, y: (Number(bar.getAttribute('y1')) + Number(bar.getAttribute('y2'))) / 2 };
    const lipEnd = { x: Number(lipA.getAttribute('x2')), y: Number(lipA.getAttribute('y2')) };
    const dBar = Math.hypot(barMid.x - corner.x, barMid.y - corner.y);
    const dLip = Math.hypot(lipEnd.x - corner.x, lipEnd.y - corner.y);
    return dLip > dBar;
  });
});
check('socket lips point away from the fitting, back over the pipe', swMark.length === 2 && swMark.every(Boolean), (v) => v === true, 'both marks');
await page.click('#tabs button:has-text("Route")');
await page.waitForTimeout(200);
await page.keyboard.press('Escape');
await page.waitForTimeout(200);

/* ------------------------- marks, balloons, the keypad, printing in place */

// A support and the AG/UG mark are placed by hand and drawn as the sheets
// draw them; neither is material, so neither is on the list.
await startNewDrawing();
await page.click('#tabs button:has-text("Command")');
await page.waitForTimeout(200);
await page.fill('#command-text', '3"\nSTD\nORIGIN 0 0 0\nEND FLG\nE 2400\n+SUPPORT 800\n+BALL 1600\nU 1500\n+AGUG 700\nEND CONT');
await page.click('[data-a="run-commands"]');
await page.waitForTimeout(500);
await page.keyboard.press('Escape');
await page.keyboard.press('f');
await page.waitForTimeout(300);
await page.click('#tabs button:has-text("Route")');
await page.waitForTimeout(150);
check('a support is drawn with its post and plate', await page.locator('#canvas .component polygon.sym-fill').count(), (v) => v >= 1, 'a base plate');
check('and called out by name', await page.locator('#canvas .callout-text', { hasText: 'SUPPORT' }).count(), (v) => v === 1, '1');
check('the AG/UG mark carries both labels', await page.locator('#canvas .component text.sym-text', { hasText: /^(AG|UG)$/ }).count(), (v) => v === 2, '2');
await page.click('#tabs button:has-text("Welds")');
await page.waitForTimeout(250);
check('neither mark takes a weld', await page.locator('#tab-body').innerText(), (v) => !/SUPPORT|AG\/UG/.test(v), 'no SUPPORT or AG/UG weld');
await page.click('#tabs button:has-text("Items")');
await page.waitForTimeout(250);
check('neither mark is on the material list', await page.locator('#tab-body').innerText(), (v) => !/SUPPORT|AG\/UG/.test(v), 'no SUPPORT or AG/UG line');
await page.click('#tabs button:has-text("Route")');
await page.waitForTimeout(150);
// The support is named in its panel.
await page.locator('#canvas circle.hit-dot[data-component]').first().click({ force: true });
await page.waitForTimeout(250);
await page.locator('#tab-body [data-f="tag"]').fill('B');
await page.locator('#tab-body [data-f="tag"]').dispatchEvent('change');
await page.waitForTimeout(300);
check('the support name is drawn beside it', await page.locator('#canvas .callout-text', { hasText: 'SUPPORT B' }).count(), (v) => v === 1, '1');
await page.keyboard.press('Escape');
await page.waitForTimeout(150);

// An item balloon is dragged to where it reads best, its leader staying put.
const balloon = await page.locator('#canvas [data-balloon]').first().boundingBox();
const balloonLeader = await page.evaluate(() => {
  const l = document.querySelector('#canvas .balloon-leader');
  return l && [l.getAttribute('x1'), l.getAttribute('y1')].join(',');
});
await page.mouse.move(balloon.x + balloon.width / 2, balloon.y + balloon.height / 2);
await page.mouse.down();
await page.mouse.move(balloon.x + balloon.width / 2 + 80, balloon.y + balloon.height / 2 - 60, { steps: 8 });
await page.mouse.up();
await page.waitForTimeout(400);
const balloonAfter = await page.locator('#canvas [data-balloon]').first().boundingBox();
check('an item balloon can be dragged', Math.hypot(balloonAfter.x - balloon.x, balloonAfter.y - balloon.y), (v) => v > 50, 'moved more than 50px');
check(
  'and its leader stays on the item',
  await page.evaluate(() => {
    const l = document.querySelector('#canvas .balloon-leader');
    return l && [l.getAttribute('x1'), l.getAttribute('y1')].join(',');
  }),
  (v) => v === balloonLeader,
  balloonLeader,
);
check('the balloon place is kept with the drawing', await page.evaluate(() => Object.keys(JSON.parse(localStorage.getItem('iso-draw.drawing.v1')).itemOverrides ?? {}).length), (v) => v === 1, '1');

// A dimension opens for typing on the pencil's touch itself, with a keypad
// beside it, and the keypad's keys type into it.
const figure = await page.locator('#canvas [data-dim]').first().boundingBox();
await pen('mousePressed', figure.x + figure.width / 2, figure.y + figure.height / 2);
await page.waitForTimeout(80);
check('the dimension box opens on the touch, not the lift', await page.locator('.dim-editor').count(), (v) => v === 1, '1');
check('and is focused', await page.evaluate(() => document.activeElement?.className), (v) => v === 'dim-editor', 'dim-editor');
check('with a number keypad beside it', await page.locator('.dim-keypad [data-key]').count(), (v) => v === 12, '12');
await pen('mouseReleased', figure.x + figure.width / 2, figure.y + figure.height / 2);
await page.waitForTimeout(150);
check('the box stays open when the pencil lifts', await page.locator('.dim-editor').count(), (v) => v === 1, '1');
for (const k of ['9', '0', '0']) await page.locator(`.dim-keypad [data-key="${k}"]`).dispatchEvent('pointerdown', { bubbles: true });
check('the keypad types over the old figure', await page.locator('.dim-editor').inputValue(), (v) => v === '900', '900');
// "Once I type the dimension I cannot see it, so I don't know if I got it
// right" (2026-09-26): the keypad, taller with its Delete row, covered the
// box. The box is now the keypad's top row, in sight, with the figure clear.
const inSight = await page.evaluate(() => {
  const box = document.querySelector('.dim-editor');
  const r = box.getBoundingClientRect();
  const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  return `${box.parentElement.classList.contains('dim-keypad')} ${top === box}`;
});
check('what is typed shows at the top of the keypad, nothing over it', inSight, (v) => v === 'true true', 'true true');
const padBox = await page.locator('.dim-keypad').boundingBox();
const figureY = figure.y + figure.height / 2;
check('and the keypad leaves the figure being typed in sight', padBox.y + padBox.height < figureY || padBox.y > figureY, (v) => v === true, 'true');
await page.locator('.dim-keypad [data-key="OK"]').dispatchEvent('pointerdown', { bubbles: true });
await page.waitForTimeout(400);
check('and OK sets the dimension', await page.evaluate(() => [...document.querySelectorAll('#canvas .dim-text')].map((t) => t.textContent)), (v) => v.includes('900'), 'a 900 figure');
check('closing the box takes the keypad with it', await page.locator('.dim-keypad').count(), (v) => v === 0, '0');
// A weld number opens the same way, with letters on its keypad.
const markHit = await page.locator('#canvas [data-weld]:not([data-weld-tag])').first().boundingBox();
await penTap(markHit.x + markHit.width / 2, markHit.y + markHit.height / 2);
check('a weld number opens for typing on the touch', await page.locator('.dim-editor').count(), (v) => v === 1, '1');
check('with letters on its keypad', await page.locator('.dim-keypad [data-key="W"]').count(), (v) => v === 1, '1');
// "All the English letters, capitals, with a point and numbers" (2026-09-28).
check('every capital letter, the figures, a point and a space on it', await page.evaluate(() => [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789. -/'].filter((k) => !document.querySelector(`.dim-keypad [data-key="${k}"]`)).join('')), (v) => v === '', 'none missing');
// "The mark right at the end, not over the whole name" (2026-10-01): the
// text opens with nothing selected, the mark after its last letter, and a
// key adds to it.
check('the name opens with the mark at its end, nothing selected', await page.locator('.dim-editor').evaluate((e) => `${e.selectionStart === e.value.length && e.selectionEnd === e.value.length} ${e.value.length > 0}`), (v) => v === 'true true', 'true true');
const weldWas = await page.locator('.dim-editor').inputValue();
await page.locator('.dim-keypad [data-key="A"]').dispatchEvent('pointerdown', { bubbles: true });
check('a key adds to the name rather than replacing it', await page.locator('.dim-editor').inputValue(), (v) => v === `${weldWas}A`, `${weldWas}A`);
for (let i = 0; i <= weldWas.length; i += 1) await page.locator('.dim-keypad [data-key="⌫"]').dispatchEvent('pointerdown', { bubbles: true });
for (const k of ['H', 'Y', 'F', ' ', '1', '/', '2', '.', '1']) await page.locator(`.dim-keypad [data-key="${k}"]`).dispatchEvent('pointerdown', { bubbles: true });
check('and "HYF 1/2.1" typed on it', await page.locator('.dim-editor').inputValue(), (v) => v === 'HYF 1/2.1', 'HYF 1/2.1');
await page.locator('.dim-editor').press('End');
await page.keyboard.type('x');
check('what comes from a keyboard is in capitals too', await page.locator('.dim-editor').inputValue(), (v) => v === 'HYF 1/2.1X', 'HYF 1/2.1X');
await page.keyboard.press('Escape');
// A number typed in small letters elsewhere (his "St 1/2") reads in capitals.
{
  const key = await page.evaluate(() => document.querySelector('#canvas [data-weld]:not([data-weld-tag])').getAttribute('data-weld'));
  await page.evaluate((k) => {
    const d = JSON.parse(localStorage.getItem('iso-draw.drawing.v1'));
    d.weldOverrides[k] = { ...d.weldOverrides[k], number: 'St 1/2' };
    localStorage.setItem('iso-draw.drawing.v1', JSON.stringify(d));
  }, key);
  await page.reload();
  await page.waitForTimeout(600);
  check('a weld number typed in small letters reads in capitals', await page.evaluate(() => [...document.querySelectorAll('#canvas .weld-no')].map((t) => t.textContent).filter((t) => /1\/2/.test(t)).join()), (v) => v === 'ST 1/2', 'ST 1/2');
  await page.evaluate((k) => {
    const d = JSON.parse(localStorage.getItem('iso-draw.drawing.v1'));
    delete d.weldOverrides[k].number;
    localStorage.setItem('iso-draw.drawing.v1', JSON.stringify(d));
  }, key);
  await page.reload();
  await page.waitForTimeout(600);
}
await page.waitForTimeout(150);

// Printing happens from the page itself, at the sheet's size, with nothing
// else on the paper — a hidden frame prints blank on a tablet.
await page.evaluate(() => {
  window.__printed = 0;
  window.print = () => {
    window.__printed += 1;
  };
});
await page.click('#print');
await page.waitForTimeout(250);
await page.selectOption('#sheet-size', 'A4');
await page.click('[data-x="print"]');
await page.waitForTimeout(400);
check('Print prints the page', await page.evaluate(() => window.__printed), (v) => v === 1, '1');
check('the sheet is in the page, ready to print', await page.locator('#print-root svg').count(), (v) => v === 1, '1');
check('at the chosen sheet size', await page.evaluate(() => document.getElementById('print-page')?.textContent), (v) => /A4 landscape/.test(v), '@page size A4 landscape');
await page.emulateMedia({ media: 'print' });
check('on paper the app is hidden', await page.evaluate(() => getComputedStyle(document.getElementById('app')).display), (v) => v === 'none', 'none');
check('and the sheet is shown', await page.evaluate(() => getComputedStyle(document.getElementById('print-root')).display), (v) => v === 'block', 'block');
// Back to no emulation, so page.pdf() prints with the print stylesheet
// again (left on 'screen', every PDF check after this printed the app).
await page.emulateMedia({ media: null });
check('on screen the sheet stays out of the way', await page.evaluate(() => getComputedStyle(document.getElementById('print-root')).display), (v) => v === 'none', 'none');

/* ---------------- numbered supports, the L50 angle, a set-size valve, SW flanges */

await startNewDrawing();
await page.click('#tabs button:has-text("Command")');
await page.waitForTimeout(200);
await page.fill('#command-text', '2"\nSTD\nORIGIN 0 0 0\nEND FLG\nE 3000\n+SUPPORT 600\n+BALL 1500\n+L50 2400\nN 2000\n+SUPPORT 1000\nEND CONT');
await page.click('[data-a="run-commands"]');
await page.waitForTimeout(500);
await page.keyboard.press('Escape');
await page.keyboard.press('f');
await page.waitForTimeout(300);
await page.click('#tabs button:has-text("Route")');
await page.waitForTimeout(150);
check(
  // His ask, 2026-10-01: no "L50" written in unless he types it.
  'supports are numbered along the line, the angle one with no detail by default',
  await page.evaluate(() => [...document.querySelectorAll('#canvas .callout-text')].map((t) => t.textContent).join(' | ')),
  (v) => v === 'SUPPORT 1 | SUPPORT 2 | SUPPORT 3',
  'SUPPORT 1 | SUPPORT 2 | SUPPORT 3',
);
check('the palette carries the L50 support', await page.locator('.tool[data-kind="SUPPORT_L"]').count(), (v) => v === 1, '1');
// A valve is a set size, whatever its true length: at 2" a ball valve is
// 178 mm face to face, which to scale would be longer than the symbol.
const valveBox = await page.locator('#canvas g.component').nth(1).boundingBox();
const supportBox = await page.locator('#canvas g.component').nth(0).boundingBox();
check('a valve is drawn a set size, not stretched to its true length', valveBox.width / supportBox.width, (v) => v < 1.6, 'less than 1.6x a support wide');
// The support's name drags like a balloon.
const calloutHit = await page.locator('#canvas [data-balloon^="sup:"]').first().boundingBox();
const calloutBefore = Number(await page.evaluate(() => document.querySelector('#canvas .callout-text').getAttribute('x')));
await page.mouse.move(calloutHit.x + calloutHit.width / 2, calloutHit.y + calloutHit.height / 2);
await page.mouse.down();
await page.mouse.move(calloutHit.x + calloutHit.width / 2 - 70, calloutHit.y + calloutHit.height / 2 - 60, { steps: 8 });
await page.mouse.up();
await page.waitForTimeout(300);
check('a support name can be dragged', Math.abs(Number(await page.evaluate(() => document.querySelector('#canvas .callout-text').getAttribute('x'))) - calloutBefore), (v) => v > 10, 'moved');
// In socket weld mode a flanged valve bolts between socket weld flanges.
await page.keyboard.press('Escape');
await page.selectOption('#joint', 'SW');
await page.waitForTimeout(400);
await page.click('#tabs button:has-text("Items")');
await page.waitForTimeout(250);
check('a flanged valve on a socket welded line takes socket weld flanges', await page.locator('#tab-body').innerText(), (v) => /SOCKET WELD FLANGE\t2"\tSTD\t2/.test(v), 'SOCKET WELD FLANGE x 2');
await page.click('#tabs button:has-text("Welds")');
await page.waitForTimeout(250);
check('and they are socket welded to the pipe', (await page.locator('#tab-body').innerText().then((t) => t.match(/SW\tPIPE \/ SOCKET WELD FLANGE/g) ?? [])).length, (v) => v === 2, '2');
await page.selectOption('#joint', 'BW');
await page.waitForTimeout(300);

/* ------------------------------ a support name typed on the drawing; one page */

// Tapping a support's name opens it to be typed over, with the letter keypad.
const supHit = await page.locator('#canvas [data-balloon^="sup:"]').first().boundingBox();
await penTap(supHit.x + supHit.width / 2, supHit.y + supHit.height / 2);
check('a support callout opens for typing when tapped', await page.locator('.dim-editor').count(), (v) => v === 1, '1');
await page.locator('.dim-keypad [data-key="B"]').dispatchEvent('pointerdown', { bubbles: true });
await page.locator('.dim-keypad [data-key="OK"]').dispatchEvent('pointerdown', { bubbles: true });
await page.waitForTimeout(300);
check('and what is typed follows the number', await page.evaluate(() => document.querySelector('#canvas .callout-text').textContent), (v) => v === 'SUPPORT 1 B', 'SUPPORT 1 B');

// "Add the supports' names to Tidy" (2026-10-01): laid out with the other
// labels, clear of weld numbers, figures and balloons.
{
  await page.keyboard.press('Escape');
  await page.click('#tidy');
  await page.waitForTimeout(1500);
  const clashes = await page.evaluate(() => {
    const boxes = (sel) => [...document.querySelectorAll(sel)].map((e) => e.getBoundingClientRect());
    const names = boxes('#canvas .callout-text');
    const others = [...boxes('#canvas .weld-box'), ...boxes('#canvas .dim-text'), ...boxes('#canvas .balloon-ring'), ...boxes('#canvas .note')];
    const hit = (a, b) => a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1;
    return `${names.length} ${names.filter((n) => others.some((o) => hit(n, o))).length}`;
  });
  check('Tidy lays the support names out clear of the other lettering', clashes, (v) => v === '3 0', '3 names, none over another label');
  check('Tidy writes them as ordinary drags (centred), so they can still be moved', await page.evaluate(() => Object.entries(JSON.parse(localStorage.getItem('iso-draw.drawing.v1')).itemOverrides ?? {}).filter(([k]) => k.startsWith('sup:')).every(([, v]) => v.centred === true)), (v) => v === true, 'true');
}

// The printed sheet is one page whatever paper the printer has: an iPad
// ignores the @page size, and a 420 mm sheet once ran on to a second page.
await page.evaluate(() => {
  window.print = () => {};
});
await page.click('#print');
await page.waitForTimeout(200);
await page.click('[data-x="print"]');
await page.waitForTimeout(300);
const pdfPages = (buf) => (buf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) || []).length;
check('the sheet prints on one page at its own size', pdfPages(await page.pdf({ preferCSSPageSize: true })), (v) => v === 1, '1');
check('and on one page of A4 portrait', pdfPages(await page.pdf({ format: 'A4' })), (v) => v === 1, '1');
check('and on one page of Letter', pdfPages(await page.pdf({ format: 'Letter', landscape: true })), (v) => v === 1, '1');
// Told the paper is upright — a tablet's default — the sheet is turned to
// lie along the page, and the page asked for is upright too.
await page.click('#print');
await page.waitForTimeout(200);
await page.selectOption('#sheet-paper', 'upright');
await page.click('[data-x="print"]');
await page.waitForTimeout(300);
check('upright paper turns the sheet', await page.evaluate(() => document.querySelector('#print-root svg')?.getAttribute('viewBox')), (v) => v === '0 0 297 420', '0 0 297 420');
check('and asks for an upright page', await page.evaluate(() => document.getElementById('print-page')?.textContent), (v) => /A3 portrait/.test(v), 'A3 portrait');
const upright = await page.pdf({ format: 'A4', margin: { top: '15mm', bottom: '15mm', left: '12mm', right: '12mm' } });
check('and prints on one page of upright A4 with the printer\'s own margins', pdfPages(upright), (v) => v === 1, '1');

// A tablet prints nothing that is pinned to the page, so there the sheet
// is laid out in the flow, at a width that fits inside the tablet's own
// margins and footer. Seen as an iPad, the app prints that way.
{
  const tablet = await browser.newContext({
    viewport: { width: 1180, height: 820 },
    userAgent: 'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
  });
  const tp = await tablet.newPage();
  await tp.goto(`file://${process.cwd()}/dist/index.html`);
  await tp.evaluate(() => localStorage.clear());
  await tp.reload();
  await tp.waitForTimeout(300);
  await tp.click('[data-a="load-sample"]');
  await tp.waitForTimeout(400);
  await tp.evaluate(() => {
    window.print = () => {};
  });
  await tp.click('#print');
  await tp.waitForTimeout(200);
  check('a tablet is offered upright paper first', await tp.locator('#sheet-paper').inputValue(), (v) => v === 'upright', 'upright');
  await tp.click('[data-x="print"]');
  await tp.waitForTimeout(300);
  check('and prints the sheet in the flow, not pinned', await tp.evaluate(() => document.getElementById('print-root').className), (v) => /^tablet\b/.test(v), 'tablet …');
  await tp.evaluate(() => {
    document.getElementById('print-page').textContent = '';
  });
  const tabletPdf = await tp.pdf({ format: 'A4', margin: { top: '17mm', bottom: '20mm', left: '10mm', right: '12mm' } });
  check('on one page inside the tablet\'s own margins', pdfPages(tabletPdf), (v) => v === 1, '1');
  // The tablet's printer decides the paper's orientation itself, so the
  // tablet gets the sheet both ways round and the paper picks: expecting
  // upright but given landscape paper once printed two pages.
  check('a tablet holds the sheet both ways round', await tp.locator('#print-root svg').count(), (v) => v === 2, '2');
  const acrossPdf = await tp.pdf({ width: '420mm', height: '297mm', margin: { top: '17mm', bottom: '18mm', left: '21mm', right: '21mm' } });
  check('and on landscape paper the sheet lies along it, on one page', pdfPages(acrossPdf), (v) => v === 1, '1');
  await tablet.close();
}

/* ---------------------------------------------- projects and their sheets */

// Every drawing is kept on the device by project; a job with more than one
// isometric goes on sheet by sheet, the title block carried over and the
// line marked where it continues.
await page.evaluate(() => localStorage.removeItem('iso-draw.library.v1'));
await startNewDrawing();
await page.click('#tabs button:has-text("Title")');
await page.fill('[data-meta="project"]', 'Alpha Job');
await page.locator('[data-meta="project"]').blur();
await page.waitForTimeout(300);
await page.click('#tabs button:has-text("Command")');
await page.fill('#command-text', '3"\nSTD\nORIGIN 0 0 0\nE 2000\nN 1500');
await page.click('[data-a="run-commands"]');
await page.waitForTimeout(1200);
await page.keyboard.press('Escape');
const libraryNow = () => page.evaluate(() => JSON.parse(localStorage.getItem('iso-draw.library.v1') || '[]').map((e) => `${e.drawing.meta.project}|${e.drawing.meta.sheet}|${e.drawing.runs.length}`));
check('a drawing is kept on the device as it is drawn', await libraryNow(), (v) => v.includes('Alpha Job|1 of 1|2'), 'Alpha Job|1 of 1|2 among them');
await page.click('#tabs button:has-text("Route")');
const libraryEnds = await page.locator('#canvas circle.hit-dot[data-node]').all();
await libraryEnds[libraryEnds.length - 1].click({ force: true });
await page.waitForTimeout(200);
await page.click('#tabs button:has-text("Projects")');
await page.waitForTimeout(200);
check('the Projects tab names the project on screen', await page.locator('#tab-body').innerText(), (v) => /Alpha Job — sheet 1 of 1 is on screen/.test(v), 'Alpha Job — sheet 1 of 1 is on screen');
await page.click('[data-a="new-sheet"]');
await page.waitForTimeout(1200);
check('a new sheet in the project is numbered on', await page.evaluate(() => JSON.parse(localStorage.getItem('iso-draw.drawing.v1')).meta.sheet), (v) => v === '2 of 2', '2 of 2');
check('and the first sheet is renumbered with it', await libraryNow(), (v) => v.includes('Alpha Job|1 of 2|2'), 'Alpha Job|1 of 2|2 kept');
check('the new sheet starts where the line comes in', await page.evaluate(() => { const t = JSON.parse(localStorage.getItem('iso-draw.drawing.v1')).nodes[0]?.terminal; return `${t?.kind} ${t?.note}`; }), (v) => v === 'CONTINUATION CONT. FROM SH.1', 'CONTINUATION CONT. FROM SH.1');
const contOrigin = await page.evaluate(() => { const r = document.querySelector('#canvas circle.hit-dot[data-node]').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
await penTap(contOrigin.x + 200, contOrigin.y + 115);
check('and the pencil draws on from it', await page.evaluate(() => JSON.parse(localStorage.getItem('iso-draw.drawing.v1')).runs.length), (v) => v === 1, '1');
check('with the continuation written at the start', await page.locator('#canvas text.note', { hasText: 'CONT. FROM SH.1' }).count(), (v) => v === 1, '1');
await page.click('#tabs button:has-text("Projects")');
await page.waitForTimeout(200);
await page.locator('[data-open-sheet]').first().click();
await page.waitForTimeout(500);
check('the first sheet opens again from the list', await page.evaluate(() => JSON.parse(localStorage.getItem('iso-draw.drawing.v1')).meta.sheet), (v) => v === '1 of 2', '1 of 2');
check('with its end marked as going on to sheet 2', await page.evaluate(() => JSON.stringify(JSON.parse(localStorage.getItem('iso-draw.drawing.v1')).nodes.map((n) => n.terminal?.note).filter(Boolean))), (v) => v === '["CONT. ON SH.2"]', 'CONT. ON SH.2');
// "Print one sheet of a project, or all its sheets in one PDF" (2026-09-26):
// the Projects tab's PDF button, or the print dialog's Sheets choice.
{
  await page.click('#tabs button:has-text("Projects")');
  await page.waitForTimeout(200);
  await page.click('[data-project-pdf="Alpha Job"]');
  await page.waitForTimeout(300);
  check('the project\'s PDF button opens the print dialog with all its sheets picked', `${await page.inputValue('#sheet-pages')} | ${(await page.locator('#sheet-pages option').allInnerTexts()).join(' / ')}`, (v) => v.startsWith('all | ') && /This sheet — 1 of 2, on screen/.test(v) && /Sheet 2 of 2/.test(v) && /All 2 sheets of Alpha Job/.test(v), 'all; this sheet / Sheet 2 of 2 / All 2 sheets');
  check('the stamp and notes, the sheet on screen\'s, are put away for all sheets', await page.locator('#sheet-stamp').isVisible(), (v) => v === false, 'false');
  const [allPdf] = await Promise.all([page.waitForEvent('download', { timeout: 60000 }), page.click('.dialog-backdrop [data-x="pdf"]')]);
  const allBytes = await readFile(await allPdf.path());
  check('all the project\'s sheets go into one PDF, a page each', `${(allBytes.toString('latin1').match(/\/Type\s*\/Page[^s]/g) || []).length} ${allPdf.suggestedFilename()}`, (v) => v === '2 alpha-job-all-sheets.pdf', '2 alpha-job-all-sheets.pdf');
  await page.click('#print');
  await page.waitForTimeout(250);
  check('from the Print button, the sheet on screen is picked', await page.inputValue('#sheet-pages'), (v) => v === 'here', 'here');
  const second = await page.locator('#sheet-pages option').nth(1).getAttribute('value');
  await page.selectOption('#sheet-pages', second);
  const [onePdf] = await Promise.all([page.waitForEvent('download', { timeout: 60000 }), page.click('.dialog-backdrop [data-x="pdf"]')]);
  check('another sheet of the project alone: one page, named for it', `${((await readFile(await onePdf.path())).toString('latin1').match(/\/Type\s*\/Page[^s]/g) || []).length} ${onePdf.suggestedFilename()}`, (v) => /^1 .*sheet-2\.pdf$/.test(v), '1 …sheet-2.pdf');

  // "One sheet prints neat, the whole set comes out a mess" (2026-09-27):
  // each sheet's style reached every sheet shown with it, so the last
  // sheet's lettering sizes were used on all of them.
  const lettering = () =>
    page.evaluate(() =>
      [...document.querySelectorAll('.sheet-preview svg')].map((svg) => {
        const t = svg.querySelector('.dim-text, .weld-no');
        return t ? `${t.getAttribute('class')}:${getComputedStyle(t).fontSize}` : '';
      }),
    );
  await page.click('#print');
  await page.waitForTimeout(250);
  await page.click('.dialog-backdrop [data-x="preview"]');
  await page.waitForTimeout(400);
  const alone = (await lettering())[0];
  await page.click('.dialog [data-close]');
  await page.waitForTimeout(200);
  await page.click('#print');
  await page.waitForTimeout(250);
  await page.selectOption('#sheet-pages', 'all');
  await page.click('.dialog-backdrop [data-x="preview"]');
  await page.waitForTimeout(600);
  const together = await lettering();
  const ids = await page.evaluate(() => [...document.querySelectorAll('.sheet-preview svg')].map((s) => s.id));
  check('each sheet shown with the others keeps its own style', `${ids.length} ${new Set(ids).size}`, (v) => v === '2 2', '2 2');
  check('the sheet on screen is lettered the same alone and with the set', `${alone} | ${together.join(' | ')}`, (v) => !!alone && v.startsWith(`${alone} | ${alone}`), alone);
  await page.click('.dialog [data-close]');
  await page.waitForTimeout(200);

  // "All the sheets: no print, only share" (2026-10-20): Print with all the
  // project's sheets picked went to the share sheet. It goes to the printer
  // dialog now, a page each.
  await page.evaluate(() => {
    window.__printed = 0;
    window.print = () => { window.__printed++; };
  });
  await page.click('#print');
  await page.waitForTimeout(250);
  await page.selectOption('#sheet-pages', 'all');
  await page.click('.dialog-backdrop [data-x="print"]');
  await page.waitForTimeout(600);
  check('Print with all the sheets goes to the printer dialog, a page each', `${await page.evaluate(() => window.__printed)} ${await page.locator('#print-root .print-page').count()}`, (v) => v === '1 2', '1 2');
  check('and prints on two pages at the sheet\'s own size', pdfPages(await page.pdf({ preferCSSPageSize: true })), (v) => v === 2, '2');
  check('and on two pages of A4', pdfPages(await page.pdf({ format: 'A4', landscape: true })), (v) => v === 2, '2');

  // "A button to print from this view, instead of going back and printing
  // unseen" (his HAM-LET sheets, 2026-11-04): the preview of all the sheets
  // has Print and PDF at its top, in sight however far it is scrolled.
  await page.evaluate(() => { window.__printed = 0; });
  await page.click('#print');
  await page.waitForTimeout(250);
  await page.selectOption('#sheet-pages', 'all');
  await page.click('.dialog-backdrop [data-x="preview"]');
  await page.waitForTimeout(600);
  await page.evaluate(() => { const d = document.querySelector('.dialog.previewing'); d.scrollTop = d.scrollHeight; });
  await page.waitForTimeout(150);
  const bar = await page.evaluate(() => {
    const d = document.querySelector('.dialog.previewing').getBoundingClientRect();
    const b = document.querySelector('.preview-bar [data-preview="print"]').getBoundingClientRect();
    return b.top >= d.top - 1 && b.bottom <= d.bottom;
  });
  check('the preview of the sheets has its Print button in sight, scrolled to the end', bar, (v) => v === true, 'true');
  await page.click('.preview-bar [data-preview="print"]');
  await page.waitForTimeout(600);
  check('and Print there sends the sheets as seen to the printer dialog', `${await page.evaluate(() => window.__printed)} ${await page.locator('#print-root .print-page').count()} ${await page.locator('.dialog-backdrop').count()}`, (v) => v === '1 2 0', '1 2 0');

  // "The preview looks good, the print does not" (same day): the sheet
  // carried the screen's invisible touch targets, whose transparency a
  // Windows printer driver flattened into coarse images over the weld
  // numbers. The sheet has none.
  const targets = await page.evaluate(() => {
    let n = 0;
    for (const el of document.querySelectorAll('#print-root svg *')) {
      const cs = getComputedStyle(el);
      if (el.matches('.hit, .hit-dot, .hit-box, .hits') || /rgba\(0, 0, 0, 0\)|transparent/.test(cs.fill + cs.stroke) || cs.opacity !== '1') n += 1;
    }
    return n;
  });
  check('the printed sheets carry nothing see-through, no touch targets', targets, (v) => v === 0, '0');
}
// "I have 3 sheets, not 4" (2026-09-30): sheets 1, 2 and 4 of 4 were left
// after sheet 3 was removed. The sheets left are numbered 1…n again, the
// one on screen too, and a continuation note follows its sheet.
{
  await page.click('#tabs button:has-text("Projects")');
  await page.waitForTimeout(200);
  await page.click('[data-a="new-sheet"]');
  await page.waitForTimeout(1200);
  const alphaSheets = () => page.evaluate(() => JSON.parse(localStorage.getItem('iso-draw.library.v1')).filter((e) => e.drawing.meta.project === 'Alpha Job').map((e) => e.drawing.meta.sheet).sort().join(', '));
  check('a third sheet: 1, 2 and 3 of 3', await alphaSheets(), (v) => v === '1 of 3, 2 of 3, 3 of 3', '1 of 3, 2 of 3, 3 of 3');
  const alphaLib = await page.evaluate(() => JSON.parse(localStorage.getItem('iso-draw.library.v1')).filter((e) => e.drawing.meta.project === 'Alpha Job'));
  const secondId = alphaLib.find((e) => e.drawing.meta.sheet === '2 of 3').id;
  // The first sheet's end said where the line went on: to what is now sheet 3.
  await page.evaluate((id) => {
    const lib = JSON.parse(localStorage.getItem('iso-draw.library.v1'));
    const first = lib.find((e) => e.drawing.meta.project === 'Alpha Job' && e.drawing.meta.sheet === '1 of 3');
    first.drawing.nodes.find((n) => n.terminal?.note)?.terminal && (first.drawing.nodes.find((n) => n.terminal?.note).terminal.note = 'CONT. ON SH.3');
    localStorage.setItem('iso-draw.library.v1', JSON.stringify(lib));
  }, secondId);
  await page.click(`[data-remove-sheet="${secondId}"]`);
  await page.waitForTimeout(200);
  await page.click('.dialog-backdrop [data-confirm]');
  await page.waitForTimeout(600);
  check('sheet 2 removed: the others are 1 and 2 of 2', await alphaSheets(), (v) => v === '1 of 2, 2 of 2', '1 of 2, 2 of 2');
  check('the sheet on screen reads 2 of 2 too', `${await page.evaluate(() => JSON.parse(localStorage.getItem('iso-draw.drawing.v1')).meta.sheet)} | ${(await page.locator('#tab-body').innerText()).match(/sheet \d+ of \d+ is on screen/)?.[0]}`, (v) => v === '2 of 2 | sheet 2 of 2 is on screen', '2 of 2 | sheet 2 of 2 is on screen');
  check('and the first sheet\'s continuation note follows it: CONT. ON SH.2', await page.evaluate(() => JSON.parse(localStorage.getItem('iso-draw.library.v1')).find((e) => e.drawing.meta.project === 'Alpha Job' && e.drawing.meta.sheet === '1 of 2').drawing.nodes.map((n) => n.terminal?.note).filter(Boolean).join()), (v) => v === 'CONT. ON SH.2', 'CONT. ON SH.2');
}
// Five projects are listed; the rest on request.
for (const name of ['Bravo', 'Charlie', 'Delta', 'Echo', 'Foxtrot']) {
  await startNewDrawing();
  await page.click('#tabs button:has-text("Title")');
  await page.fill('[data-meta="project"]', name);
  await page.locator('[data-meta="project"]').blur();
  await page.waitForTimeout(200);
  await page.click('#tabs button:has-text("Command")');
  await page.fill('#command-text', '2"\nSTD\nORIGIN 0 0 0\nE 1000');
  await page.click('[data-a="run-commands"]');
  await page.waitForTimeout(1000);
  await page.keyboard.press('Escape');
}
await page.click('#tabs button:has-text("Projects")');
await page.waitForTimeout(200);
check('the five most recent projects are listed', await page.locator('#tab-body .project').count(), (v) => v === 5, '5');
await page.click('[data-a="toggle-projects"]');
await page.waitForTimeout(200);
check('and all of them on request', await page.locator('#tab-body .project').count(), (v) => v >= 6, 'at least 6');
await page.evaluate(() => localStorage.removeItem('iso-draw.library.v1'));

/* ------------------- dimensions moved or hidden, fittings touching, no weld */

await startNewDrawing();
await page.click('#tabs button:has-text("Command")');
await page.fill('#command-text', '3"\nSTD\nORIGIN 0 0 0\nE 2000\nN 600\nU 1500');
await page.click('[data-a="run-commands"]');
await page.waitForTimeout(500);
await page.keyboard.press('Escape');
await page.keyboard.press('f');
await page.waitForTimeout(300);
await page.click('#tabs button:has-text("Route")');
await page.waitForTimeout(150);
const drawingNow = () => page.evaluate(() => JSON.parse(localStorage.getItem('iso-draw.drawing.v1')));
// A dimension figure dragged with the pencil moves the whole dimension.
const figure2 = await page.evaluate(() => {
  const r = document.querySelector('#canvas [data-dim]').getBoundingClientRect();
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
});
const dimLineBefore = await page.evaluate(() => document.querySelector('#canvas .dim-line').getAttribute('y1'));
await pen('mousePressed', figure2.x, figure2.y);
await page.waitForTimeout(60);
await pen('mouseMoved', figure2.x + 20, figure2.y + 30);
await pen('mouseMoved', figure2.x + 40, figure2.y + 60);
await page.waitForTimeout(60);
check('dragging a dimension figure closes the typing box', await page.locator('.dim-editor').count(), (v) => v === 0, '0');
await pen('mouseReleased', figure2.x + 40, figure2.y + 60);
await page.waitForTimeout(300);
check('and moves the dimension line', await page.evaluate(() => document.querySelector('#canvas .dim-line').getAttribute('y1')), (v) => v !== dimLineBefore, `not ${dimLineBefore}`);
check('keeping the place with the drawing', Object.keys((await drawingNow()).dimOverrides ?? {}).length, (v) => v === 1, '1');
// Tapped, the keypad offers to hide it; the run's panel shows it again.
const figure3 = await page.evaluate(() => {
  const r = document.querySelector('#canvas [data-dim]').getBoundingClientRect();
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
});
await penTap(figure3.x, figure3.y);
check('the dimension keypad offers to delete it', await page.locator('.dim-keypad [data-extra="0"]').innerText(), (v) => v === 'Delete this dimension', 'Delete this dimension');
await page.locator('.dim-keypad [data-extra="0"]').dispatchEvent('pointerdown', { bubbles: true });
await page.waitForTimeout(300);
check('and hidden it is gone', await page.locator('#canvas .dim').count(), (v) => v === 2, '2');
await page.locator('#tab-body .run-list tbody tr').first().click();
await page.waitForTimeout(200);
await page.selectOption('#tab-body [data-f="nodim"]', 'show');
await page.waitForTimeout(300);
check('the run panel brings it back', await page.locator('#canvas .dim').count(), (v) => v === 3, '3');
await page.keyboard.press('Escape');
await page.waitForTimeout(150);
// The run between two elbows: fittings joined directly, no pipe.
await page.locator('#tab-body .run-list tbody tr').nth(1).click();
await page.waitForTimeout(200);
check('a picked run offers to join its fittings directly', await page.locator('#hud-direct').innerText(), (v) => /fittings touch/.test(v), 'No pipe — fittings touch');
await page.click('#hud-direct');
await page.waitForTimeout(400);
const touching = await drawingNow();
const runN = touching.runs[1];
const nA = touching.nodes.find((n) => n.id === runN.from).pos;
const nB = touching.nodes.find((n) => n.id === runN.to).pos;
check('the run is pulled in to the two take-outs', Math.round(Math.hypot(nB.e - nA.e, nB.n - nA.n, nB.u - nA.u)), (v) => v === 228, '228 (two 3" LR elbows)');
await page.click('#tabs button:has-text("Welds")');
await page.waitForTimeout(200);
check('with one weld, fitting to fitting', await page.locator('#tab-body').innerText(), (v) => /90 ELBOW LR \/ 90 ELBOW LR/.test(v) && /Total 3/.test(v), 'ELBOW / ELBOW and a total of 3');
await page.click('#tabs button:has-text("Items")');
await page.waitForTimeout(200);
check('and no pipe for it on the list', await page.locator('#tab-body').innerText(), (v) => /PIPE, SMLS, 3" x STD\t3"\tSTD\t3\.27/.test(v), '3.27 m — the two runs either side');
await page.click('#tabs button:has-text("Route")');
await page.waitForTimeout(200);
await page.keyboard.press('Escape');
await page.waitForTimeout(150);
// A joint marked as not welded: hollow, unnumbered, off the list, and back again.
const noWeldHit = await page.evaluate(() => {
  const r = document.querySelector('#canvas [data-weld]:not([data-weld-tag])').getBoundingClientRect();
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
});
await penTap(noWeldHit.x, noWeldHit.y);
check('the weld keypad offers no weld here', await page.locator('.dim-keypad [data-extra="0"]').innerText(), (v) => /No weld/.test(v), 'No weld here');
await page.locator('.dim-keypad [data-extra="0"]').dispatchEvent('pointerdown', { bubbles: true });
await page.waitForTimeout(300);
check('the numbers run on past it', await page.evaluate(() => [...document.querySelectorAll('#canvas .weld-no')].map((t) => t.textContent).join(' ')), (v) => v === 'W1 W2', 'W1 W2');
check('and the joint is drawn hollow', await page.locator('#canvas .weld.no-weld').count(), (v) => v === 1, '1');
await page.click('#tabs button:has-text("Welds")');
await page.waitForTimeout(200);
check('the weld list counts it out', await page.locator('#tab-body').innerText(), (v) => /Total 2/.test(v), 'Total 2');
await page.click('[data-restore-weld]');
await page.waitForTimeout(300);
check('and welds it after all on request', await page.locator('#tab-body').innerText(), (v) => /Total 3/.test(v) && !/Not welded/.test(v), 'Total 3, nothing not welded');

/* --------------------------------------------- a butt weld put in the pipe */

// A weld from the palette cuts the picked run in two at a plain point,
// welded pipe to pipe, with the dimension up to it open for typing.
await startNewDrawing();
await page.click('#tabs button:has-text("Command")');
await page.fill('#command-text', '3"\nSTD\nORIGIN 0 0 0\nE 3000\nN 1500');
await page.click('[data-a="run-commands"]');
await page.waitForTimeout(500);
await page.keyboard.press('Escape');
await page.click('#tabs button:has-text("Route")');
await page.waitForTimeout(150);
await page.locator('#tab-body .run-list tbody tr').first().click();
await page.waitForTimeout(200);
const weldsBeforeSplice = await page.evaluate(() => document.querySelectorAll('#canvas .weld .joint-bw').length);
await page.locator('.tool[data-weld="BW"]').click();
await page.waitForTimeout(400);
check('a weld from the palette cuts the run in two', await page.evaluate(() => JSON.parse(localStorage.getItem('iso-draw.drawing.v1')).runs.length), (v) => v === 3, '3');
check('and adds a pipe-to-pipe weld', await page.evaluate(() => document.querySelectorAll('#canvas .weld .joint-bw').length), (v) => v === weldsBeforeSplice + 1, `${weldsBeforeSplice + 1}`);
check('opening the dimension up to it for typing', await page.locator('.dim-editor').count(), (v) => v === 1, '1');
check('with the value of that side', await page.locator('.dim-editor').inputValue(), (v) => v === '1500', '1500');
for (const k of ['⌫', '⌫', '⌫', '⌫', '1', '0', '0', '0']) await page.locator(`.dim-keypad [data-key="${k}"]`).dispatchEvent('pointerdown', { bubbles: true });
await page.locator('.dim-keypad [data-key="OK"]').dispatchEvent('pointerdown', { bubbles: true });
await page.waitForTimeout(400);
check('typing one side moves the weld and the other side follows', await page.evaluate(() => [...document.querySelectorAll('#canvas .dim-text')].map((t) => t.textContent).join(' ')), (v) => /\b1000\b/.test(v) && /\b2000\b/.test(v), '1000 and 2000');
await page.click('#tabs button:has-text("Welds")');
await page.waitForTimeout(200);
check('the weld list has it as pipe to pipe', await page.locator('#tab-body').innerText(), (v) => /PIPE \/ PIPE/.test(v), 'PIPE / PIPE');
await page.click('#tabs button:has-text("Route")');
await page.waitForTimeout(150);

/* ------------------------------------------------ a gap closed again */

// A length taken out of a line, or a corner deleted with its runs, leaves
// two open ends. Drawing from one and touching the other joins them: one
// run when they lie on a line, else round a corner, with the elbows the
// turns make — and the fewest turns of the ways round.
const nodesAt = () => page.evaluate(() => JSON.parse(localStorage.getItem('iso-draw.drawing.v1')).nodes.map((n) => [n.id, n.pos.e, n.pos.n]));
const runCount = () => page.evaluate(() => JSON.parse(localStorage.getItem('iso-draw.drawing.v1')).runs.length);
const tapNode = async (id) => {
  const el = page.locator(`#canvas circle.hit-dot[data-node="${id}"]`);
  // A tab switched just before redraws the canvas; read the point once it is
  // back, and again if the redraw replaced it as it was read.
  let b = null;
  for (let tries = 0; tries < 10 && !b; tries += 1) {
    await el.waitFor({ state: 'visible', timeout: 3000 });
    b = await el.boundingBox();
    if (!b) await page.waitForTimeout(100);
  }
  const at = { bubbles: true, pointerId: 7, pointerType: 'mouse', button: 0, clientX: b.x + b.width / 2, clientY: b.y + b.height / 2, isPrimary: true };
  await el.dispatchEvent('pointerdown', at);
  await page.waitForTimeout(80);
  await el.dispatchEvent('pointerup', at);
  await page.waitForTimeout(300);
};
const penTapNode = async (id) => {
  const b = await page.locator(`#canvas circle.hit-dot[data-node="${id}"]`).boundingBox();
  await penTap(b.x + b.width / 2, b.y + b.height / 2);
};
const routeLine = async (commands) => {
  await startNewDrawing();
  await page.click('#tabs button:has-text("Command")');
  await page.fill('#command-text', commands);
  await page.click('[data-a="run-commands"]');
  await page.waitForTimeout(500);
  await page.keyboard.press('Escape');
  await page.click('#tabs button:has-text("Route")');
  await page.waitForTimeout(150);
};

await routeLine('3"\nSTD\nORIGIN 0 0 0\nE 3000\nN 2000\nE 3000');
await page.locator('#canvas [data-run]').nth(1).click({ force: true });
await page.waitForTimeout(250);
await page.click('#hud-delete');
await page.waitForTimeout(300);
check('taking the middle run out leaves two pieces', await runCount(), (v) => v === 2, '2');
let gapNodes = await nodesAt();
const gapB = gapNodes.find((p) => p[1] === 3000 && p[2] === 0)[0];
const gapC = gapNodes.find((p) => p[1] === 3000 && p[2] === 2000)[0];
await tapNode(gapB);
await page.click('#tab-body [data-a="draw-from"]');
await page.waitForTimeout(250);
await penTapNode(gapC);
check('touching the other open end while drawing joins them', await runCount(), (v) => v === 3, '3');
check('with no point added: the two lay on a line', (await nodesAt()).length, (v) => v === 4, '4');
check('and the elbows back at both ends', await page.locator('#tab-body').innerText(), (v) => /POINT — 90 ELBOW LR/.test(v), 'POINT — 90 ELBOW LR');
check('saying so', await page.locator('#hud').innerText(), (v) => /Joined, with 2 elbows/.test(v), 'Joined, with 2 elbows.');
await penTapNode(gapC);
check('touching it again draws nothing more', await runCount(), (v) => v === 3, '3');
await page.keyboard.press('Escape');
await page.waitForTimeout(150);

await routeLine('3"\nSTD\nORIGIN 0 0 0\nE 3000\nN 2000\nE 3000\nN 1500');
gapNodes = await nodesAt();
await tapNode(gapNodes.find((p) => p[1] === 3000 && p[2] === 2000)[0]);
await page.click('#hud-delete');
await page.waitForTimeout(300);
check('deleting a corner takes its two runs', await runCount(), (v) => v === 2, '2');
gapNodes = await nodesAt();
await tapNode(gapNodes.find((p) => p[1] === 3000 && p[2] === 0)[0]);
await page.click('#tab-body [data-a="draw-from"]');
await page.waitForTimeout(250);
await penTapNode(gapNodes.find((p) => p[1] === 6000 && p[2] === 2000)[0]);
// The legs run straight on into both pieces, so they join through: two
// runs meeting at the one elbow, and no point left where the ends were.
check('ends not on a line are joined round a corner, straight through into both pieces', `${await runCount()} ${(await nodesAt()).length}`, (v) => v === '2 3', '2 runs, 3 points');
check('the corner where the fewest turns put it', (await nodesAt()).some((p) => p[1] === 6000 && p[2] === 0), (v) => v === true, 'a point at 6000, 0');
check('with the one elbow there', await page.locator('#hud').innerText(), (v) => /Joined, with an elbow at the turn/.test(v), 'Joined, with an elbow at the turn.');
check('the joined ends left no joint of their own', await page.locator('#tab-body').innerText(), (v) => !/POINT — JOINT/.test(v), 'no joint point');
await page.keyboard.press('Escape');
await page.waitForTimeout(150);

/* ------------------------------------------- the pipe at each weld, as cut */

// The weld list says how long the pipe at each weld is once it is cut: the
// take-outs off, and a 2.5 mm root gap off for every fitting butt-welded to
// it. Pipe to pipe leaves no gap, and an olet takes nothing off its header.
const pipeNets = async () => {
  await page.click('#tabs button:has-text("Welds")');
  await page.waitForTimeout(200);
  const rows = await page.locator('#tab-body table tbody tr').allInnerTexts();
  return rows.map((r) => r.split('\t').slice(-2).join(' = '));
};
await routeLine('3"\nSTD\nORIGIN 0 0 0\nE 3000\nN 2000\nEND CAP');
check('an elbow takes its take-out and a root gap off the pipe', await pipeNets(), (v) => v[0] === 'PIPE / 90 ELBOW LR = A 2883.5', 'A: 2886 less 2.5');
check('a pipe between an elbow and a cap loses a gap at each', await pipeNets(), (v) => v[1] === 'PIPE / 90 ELBOW LR = B 1881' && v[2] === 'PIPE / CAP = B 1881', 'B: 1886 less 5');
await routeLine('3"\nSTD\nORIGIN 0 0 0\nEND FLG\nE 3000\n+BALL 1500\nN 2000');
check('a valve cuts the run into two pieces, each with its gaps', await pipeNets(), (v) => v[0] === 'PIPE / WELD NECK FLANGE = A 1257.5' && v[2] === 'PIPE / WELD NECK FLANGE = B 1211.5', 'A flange to valve 1257.5, B valve to elbow 1211.5');
check("a flanged valve's welds are to its flanges, not the valve", await pipeNets(), (v) => !v.some((r) => /PIPE \/ BALL VALVE/.test(r)), 'no PIPE / BALL VALVE');
await routeLine('3"\nSTD\nORIGIN 0 0 0\nE 3000\nN 2000');
await page.click('#tabs button:has-text("Route")');
await page.waitForTimeout(150);
await page.locator('#tab-body .run-list tbody tr').first().click();
await page.waitForTimeout(200);
await page.locator('.tool[data-weld="BW"]').click();
await page.waitForTimeout(400);
await page.keyboard.press('Escape');
await page.waitForTimeout(150);
check('pipe to pipe shows the pipe either side, the gap off one of them', await pipeNets(), (v) => v.some((r) => r === 'PIPE / PIPE = A 1497.5 / B 1383.5'), 'A 1497.5 / B 1383.5: the gap off the first, the second less the elbow and its gap');
check('the list copies with the net lengths', await page.evaluate(() => document.querySelector('[data-a="copy-welds"]') !== null), (v) => v === true, 'a Copy list button');
await page.keyboard.press('Escape');
await page.waitForTimeout(150);

/* ------------------------------- an elbow welded straight to a transition */

// His station sheet: the line turns down to a PE/CS transition with no pipe
// between the elbow and it. The one weld there is elbow to transition, and
// the run is pulled in to the elbow's take-out plus the transition's stub.
await routeLine('3"\nSTD\nORIGIN 0 0 0\nE 2000\nD 900\nE 400\nEND TRANSITION');
await page.locator('#tab-body .run-list tbody tr').nth(2).click();
await page.waitForTimeout(200);
await page.click('#hud-direct');
await page.waitForTimeout(400);
const toTransition = await page.evaluate(() => JSON.parse(localStorage.getItem('iso-draw.drawing.v1')));
const tRun = toTransition.runs[2];
const tA = toTransition.nodes.find((n) => n.id === tRun.from).pos;
const tB = toTransition.nodes.find((n) => n.id === tRun.to).pos;
check('the run to a transition pulls in to the elbow and the stub', Math.round(Math.hypot(tB.e - tA.e, tB.n - tA.n, tB.u - tA.u)), (v) => v === 234, '234 (114 elbow + 120 stub)');
check('and its one weld is elbow to transition', await pipeNets(), (v) => v.some((r) => /^90 ELBOW LR \/ TRANSITION JOINT PE\/CS = $/.test(r)), '90 ELBOW LR / TRANSITION JOINT PE/CS, no pipe');
await page.keyboard.press('Escape');
await page.waitForTimeout(150);
// His station sheet again: the run drawn just long enough for the elbow and
// the stub, never marked as touching. One weld all the same, not two on one
// spot with one to strike off by hand.
await routeLine('3"\nSTD\nORIGIN 0 0 0\nE 2000\nD 900\nE 234\nEND TRANSITION');
check('a run with no pipe left in it has one weld, fitting to fitting', await pipeNets(), (v) => v.length === 4 && v.some((r) => /^90 ELBOW LR \/ TRANSITION JOINT PE\/CS = $/.test(r)), '4 welds, the last elbow to transition');
await page.keyboard.press('Escape');
await page.waitForTimeout(150);

/* ------------------------------------------------- sheets kept in Drive */

// The iPad and the office PC share one folder in Google Drive. Google's
// own pages are stood in for here: the sign-in page by a stub, and the
// Drive files API by a small fake, enough to see every sheet move each way.
const drive = fakeDrive(page);
await page.route('https://accounts.google.com/**', (route) => route.fulfill({ status: 200, headers: { 'Content-Type': 'text/html' }, body: '<title>google-signin-stub</title>stub' }));
await routeLine('3"\nSTD\nORIGIN 0 0 0\nE 3000\nN 1000');
await page.click('#tabs button:has-text("Title")');
await page.fill('[data-meta="project"]', 'Drive Test');
await page.dispatchEvent('[data-meta="project"]', 'change');
await page.waitForTimeout(1200);
await page.click('#tabs button:has-text("Projects")');
await page.waitForTimeout(200);
check('the Projects tab offers Google Drive, asking for a client ID first', await page.locator('[data-editor="drive"] [data-f="drive-client"]').count(), (v) => v === 1, '1');
await page.fill('[data-f="drive-client"]', '123.apps.googleusercontent.com');
await page.click('[data-a="drive-connect"]');
await page.waitForURL(/accounts\.google\.com/, { timeout: 5000 });
const signIn = new URL(page.url());
check('signing in goes to Google for a token, back to this page', `${signIn.searchParams.get('client_id')} ${signIn.searchParams.get('response_type')} ${signIn.searchParams.get('scope')}`, (v) => v === '123.apps.googleusercontent.com token https://www.googleapis.com/auth/drive.file', 'client id, token, drive.file');
check('and sends it back to the page itself', signIn.searchParams.get('redirect_uri'), (v) => v === `file://${process.cwd()}/dist/`, 'the app page without index.html');
await page.goto(`${APP}#access_token=tok1&token_type=Bearer&expires_in=3600&state=${signIn.searchParams.get('state')}`);
await page.waitForTimeout(1500);
const keptCount = await page.evaluate(() => JSON.parse(localStorage.getItem('iso-draw.library.v1')).length);
check('back with a token, the address is tidied and every kept sheet goes up', `${page.url().includes('access_token')} ${[...drive.files.values()].filter((f) => f.appProperties?.isoId).length}`, (v) => v === `false ${keptCount}`, `no token in the address, ${keptCount} files in Drive`);
check('in a folder of its own, named for the sheet', [...drive.files.values()].map((f) => f.name).join('|'), (v) => /Isometric Piping/.test(v) && /Drive Test - sheet 1 of 1 \[/.test(v), 'Isometric Piping, Drive Test - sheet 1 of 1 […]');
check('and the tab says so', await page.locator('[data-editor="drive"]').innerText(), (v) => /Signed in/.test(v) && new RegExp(`${keptCount} up, 0 down`).test(v), `Signed in … ${keptCount} up, 0 down`);
const kept = await page.evaluate(() => JSON.parse(localStorage.getItem('iso-draw.library.v1')));
const fromPc = JSON.parse(JSON.stringify(kept[0].drawing));
fromPc.id = 'dother';
fromPc.meta.project = 'From PC';
drive.seed(fromPc, Date.now());
const onScreenNow = await page.evaluate(() => JSON.parse(localStorage.getItem('iso-draw.drawing.v1')).id);
const edited = JSON.parse(JSON.stringify(kept.find((e) => e.id === onScreenNow).drawing));
edited.meta.lineNumber = 'PC-EDIT';
const myFile = [...drive.files.values()].find((f) => f.appProperties?.isoId === edited.id);
myFile.appProperties.savedAt = String(Date.now() + 10000);
myFile.content = JSON.stringify(edited);
await page.click('[data-a="drive-sync"]');
await page.waitForTimeout(1200);
check('a sync brings down a sheet the other device made, and a newer copy of this one', await page.locator('#hud').innerText(), (v) => /Drive: 2 down/.test(v), 'Drive: 2 down.');
check('the other sheet is in the projects list', await page.locator('#tab-body').innerText(), (v) => /From PC/.test(v), 'From PC');
await page.click('#tabs button:has-text("Title")');
check('and the sheet on screen took the newer copy', await page.inputValue('[data-meta="lineNumber"]'), (v) => v === 'PC-EDIT', 'PC-EDIT');
await page.click('#tabs button:has-text("Projects")');
await page.click('[data-remove-sheet="dother"]');
await page.waitForTimeout(200);
check('removing says it goes from Drive too', await page.locator('.dialog-backdrop').innerText(), (v) => /Google Drive/.test(v), 'mentions Google Drive');
await page.click('.dialog-backdrop [data-confirm]');
// "Remove should delete the project's file from Drive" (2026-09-26): at
// once, with no Sync pressed.
await page.waitForTimeout(1200);
check('a sheet removed here goes out of Drive at once, and nothing comes back down', `${[...drive.files.values()].some((f) => f.appProperties?.isoId === 'dother')} ${(await page.locator('#hud').innerText()).match(/Drive:[^\n]*/)?.[0]}`, (v) => v === 'false Drive: 1 removed.', 'dother gone, "Drive: 1 removed."');
// "I delete this drawing and it keeps coming back, in the list and in
// Drive" (2026-09-26): removed is removed for good, on both devices.
const ledgerOf = () => [...drive.files.values()].find((f) => f.appProperties?.isoRemoved);
check('the folder keeps the list of removed sheets', JSON.parse(ledgerOf()?.content ?? '{}').removed?.includes('dother'), (v) => v === true, 'dother on the removed list');
// The PC, not yet told, sends its copy up again: it goes, and stays gone here.
drive.seed(fromPc, Date.now() + 20000);
await page.click('[data-a="drive-sync"]');
await page.waitForTimeout(1200);
check('a copy of a removed sheet sent up again is taken out, not brought back', `${[...drive.files.values()].some((f) => f.appProperties?.isoId === 'dother')} ${await page.evaluate(() => JSON.parse(localStorage.getItem('iso-draw.library.v1')).some((e) => e.id === 'dother'))}`, (v) => v === 'false false', 'not in Drive, not in the list');
// A sheet removed on the other device goes from this one's list too.
const onPc = JSON.parse(JSON.stringify(kept[0].drawing));
onPc.id = 'dpcgone';
onPc.meta.project = 'Removed On PC';
drive.seed(onPc, Date.now());
await page.click('[data-a="drive-sync"]');
await page.waitForTimeout(1200);
const hadIt = await page.evaluate(() => JSON.parse(localStorage.getItem('iso-draw.library.v1')).some((e) => e.id === 'dpcgone'));
for (const [fid, f] of drive.files) if (f.appProperties?.isoId === 'dpcgone') drive.files.delete(fid);
const ledger = ledgerOf();
ledger.content = JSON.stringify({ removed: [...JSON.parse(ledger.content).removed, 'dpcgone'] });
await page.click('[data-a="drive-sync"]');
await page.waitForTimeout(1200);
check('a sheet removed on the other device goes from this list too, and is not sent back', `${hadIt} ${await page.evaluate(() => JSON.parse(localStorage.getItem('iso-draw.library.v1')).some((e) => e.id === 'dpcgone'))} ${[...drive.files.values()].some((f) => f.appProperties?.isoId === 'dpcgone')} ${(await page.locator('#hud').innerText()).match(/Drive:[^\n]*/)?.[0]}`, (v) => v === 'true false false Drive: 1 removed on the other device.', 'had it, then not; not in Drive; "1 removed on the other device"');
// Save, with Drive set up, saves there rather than to a file on this device.
const uploadsBefore = drive.state.calls.filter((c) => /upload/.test(c)).length;
await page.click('#tabs button:has-text("Title")');
await page.fill('[data-meta="lineNumber"]', 'SAVED-1');
await page.dispatchEvent('[data-meta="lineNumber"]', 'change');
await page.waitForTimeout(200);
await page.click('#save');
await page.waitForTimeout(1200);
check('Save puts the sheet in Drive once Drive is set up', `${drive.state.calls.filter((c) => /upload/.test(c)).length > uploadsBefore} ${(await page.locator('#hud').innerText()).includes('Saved to Google Drive')}`, (v) => v === 'true true', 'an upload, and "Saved to Google Drive."');
check('and Drive has the edit', [...drive.files.values()].some((f) => /SAVED-1/.test(f.content ?? '')), (v) => v === true, 'SAVED-1 in a file');
// The sheet on screen removed: it leaves the screen as well, so it is not
// kept again under a new id (it came straight back into the list and Drive).
await page.click('#tabs button:has-text("Projects")');
await page.waitForTimeout(200);
const onScreenId = await page.evaluate(() => JSON.parse(localStorage.getItem('iso-draw.drawing.v1')).id);
await page.click(`[data-remove-sheet="${onScreenId}"]`);
await page.waitForTimeout(200);
await page.click('.dialog-backdrop [data-confirm]');
await page.waitForTimeout(2000);
const driveTestLeft = async () => `${await page.evaluate(() => JSON.parse(localStorage.getItem('iso-draw.library.v1')).filter((e) => e.drawing.meta.project === 'Drive Test').length)} ${[...drive.files.values()].filter((f) => /Drive Test/.test(f.content ?? '')).length} ${await page.locator('#canvas .pipe').count()}`;
check('removing the sheet on screen clears the screen, and it is not kept again', await driveTestLeft(), (v) => v === '0 0 0', 'none in the list, none in Drive, no pipe on screen');
await page.reload();
await page.waitForTimeout(2000);
check('nor after the app is opened again and synced', await driveTestLeft(), (v) => v === '0 0 0', 'none in the list, none in Drive, no pipe on screen');
await page.click('#tabs button:has-text("Projects")');
await page.waitForTimeout(200);
drive.state.deny401 = true;
await page.click('[data-a="drive-sync"]');
await page.waitForTimeout(800);
check('a sign-in that has run out is said so, and offered again', `${(await page.locator('#hud').innerText()).match(/Google Drive[^\n]*/)?.[0]} | ${(await page.locator('[data-editor="drive"] .btn-row').innerText()).replace(/\n/g, ' ')}`, (v) => /asks for a sign-in again/.test(v) && /Sign in and sync/.test(v), 'asks for a sign-in again; Sign in and sync');
drive.state.deny401 = false;
// The 401 was asked for: the browser's own note of it is not an error of ours.
for (let i = consoleErrors.length - 1; i >= 0; i -= 1) if (/401/.test(consoleErrors[i])) consoleErrors.splice(i, 1);
await page.unroute('https://www.googleapis.com/**');
await page.unroute('https://accounts.google.com/**');
await page.evaluate(() => { for (const k of Object.keys(localStorage)) if (k.startsWith('iso-draw.drive.')) localStorage.removeItem(k); });

/* --------------------------------------------- a folder on this computer */

// "Let me connect a local folder too, besides Google Drive" (2026-09-26):
// a file per sheet in a folder he picks (Edge/Chrome's folder access,
// stood in for here by a fake folder in the page).
{
  await page.evaluate(() => {
    const files = new Map();
    let clock = Date.now();
    const tick = () => (clock = Math.max(Date.now(), clock + 1));
    const fileHandle = (name) => ({
      kind: 'file',
      name,
      async getFile() {
        const f = files.get(name);
        return { name, lastModified: f.time, text: async () => f.text };
      },
      async createWritable() {
        let buf = '';
        return { async write(d) { buf += d; }, async close() { files.set(name, { text: buf, time: tick() }); } };
      },
    });
    const dir = {
      kind: 'directory',
      name: 'Piping sheets',
      async *values() { for (const n of [...files.keys()]) yield fileHandle(n); },
      async getFileHandle(name, o) {
        if (!files.has(name)) {
          if (!o?.create) throw new DOMException('not found', 'NotFoundError');
          files.set(name, { text: '', time: tick() });
        }
        return fileHandle(name);
      },
      async removeEntry(name) { files.delete(name); },
      async queryPermission() { return 'granted'; },
      async requestPermission() { return 'granted'; },
    };
    window.__folder = { files, tick };
    window.showDirectoryPicker = async () => dir;
  });
  const folderFiles = () => page.evaluate(() => [...window.__folder.files.entries()].map(([name, f]) => ({ name, text: f.text })));
  await page.click('#tabs button:has-text("Projects")');
  await page.waitForTimeout(200);
  check('the Projects tab offers a folder on this computer', await page.locator('[data-editor="folder"]').innerText(), (v) => /Folder on this computer/i.test(v) && /Choose a folder/.test(v), 'Folder on this computer, Choose a folder');
  await page.click('[data-a="folder-connect"]');
  await page.waitForTimeout(1200);
  const kept = await page.evaluate(() => JSON.parse(localStorage.getItem('iso-draw.library.v1')).length);
  const written = await folderFiles();
  check('connected, every kept sheet is written there, a file each, named as in Drive', `${written.length} ${written.every((f) => /\[[^\]]+\]\.iso\.json$/.test(f.name))} ${await page.locator('[data-editor="folder"]').innerText()}`, (v) => v.startsWith(`${kept} true`) && /Connected to Piping sheets/.test(v), `${kept} files, Connected to Piping sheets`);
  // An edit is written to its file a moment later, with no Save pressed.
  await page.click('#tabs button:has-text("Title")');
  await page.fill('[data-meta="lineNumber"]', 'FOLDER-1');
  await page.dispatchEvent('[data-meta="lineNumber"]', 'change');
  await page.waitForTimeout(4000);
  const screenId = await page.evaluate(() => JSON.parse(localStorage.getItem('iso-draw.drawing.v1')).id);
  check('an edit reaches its file by itself', (await folderFiles()).some((f) => f.name.includes(`[${screenId}]`) && /FOLDER-1/.test(f.text)), (v) => v === true, 'FOLDER-1 in the sheet\'s file');
  // A file changed in the folder (on the other computer, say) comes in.
  const other = (await folderFiles()).find((f) => !f.name.includes(`[${screenId}]`));
  await page.evaluate((name) => {
    const f = window.__folder.files.get(name);
    const d = JSON.parse(f.text);
    d.meta.lineNumber = 'EDITED-IN-FOLDER';
    window.__folder.files.set(name, { text: JSON.stringify(d), time: window.__folder.tick() + 5000 });
  }, other.name);
  await page.click('#tabs button:has-text("Projects")');
  await page.waitForTimeout(200);
  await page.click('[data-a="folder-sync"]');
  await page.waitForTimeout(1200);
  check('a sheet changed in the folder is read in', `${(await page.locator('#hud').innerText()).match(/Folder:[^\n]*/)?.[0]} ${await page.evaluate(() => JSON.parse(localStorage.getItem('iso-draw.library.v1')).some((e) => e.drawing.meta.lineNumber === 'EDITED-IN-FOLDER'))}`, (v) => /1 read in/.test(v) && v.endsWith('true'), 'Folder: 1 read in; in the list');
  // Removed from the list, its file goes from the folder too.
  const otherId = other.name.match(/\[([^\]]+)\]\.iso\.json$/)[1];
  await page.click(`[data-remove-sheet="${otherId}"]`);
  await page.waitForTimeout(200);
  await page.click('.dialog-backdrop [data-confirm]');
  await page.waitForTimeout(1500);
  check('a sheet removed here has its file taken out of the folder', (await folderFiles()).some((f) => f.name.includes(`[${otherId}]`)), (v) => v === false, 'false');
  await page.click('[data-a="folder-forget"]');
  await page.waitForTimeout(400);
  check('disconnected, the folder can be chosen again', await page.locator('[data-editor="folder"]').innerText(), (v) => /Choose a folder/.test(v), 'Choose a folder');
  await page.evaluate(() => { delete window.showDirectoryPicker; });
  await page.click('#tabs button:has-text("Projects")');
  await page.waitForTimeout(200);
  check('a browser that cannot open a folder says so', await page.locator('[data-editor="folder"]').innerText(), (v) => /cannot open a folder/.test(v), 'cannot open a folder');
  await page.click('#tabs button:has-text("Route")');
  await page.waitForTimeout(150);
}

/* -------------------------- the sheet fits, symbols a set size on paper */

// The printed sheet fills its drawing area whatever the on-screen scale, and
// the symbols are the same size on paper for a short line and a long one.
const sheetSymbol = async () => {
  await page.click('#print');
  await page.waitForTimeout(250);
  await page.click('[data-x="preview"]');
  await page.waitForTimeout(600);
  const out = await page.evaluate(() => {
    const svg = document.querySelector('.sheet-preview svg');
    const g = [...svg.querySelectorAll('g[transform]')].find((el) => /scale\(/.test(el.getAttribute('transform')));
    const k = Number(g.getAttribute('transform').match(/scale\(([\d.]+)\)/)[1]);
    const dot = svg.querySelector('circle.joint-bw');
    const note = [...svg.querySelectorAll('text')].map((t) => t.textContent).find((t) => /SCALE/.test(t));
    return { k, r: Number(dot?.getAttribute('r') ?? 0), note };
  });
  await page.click('.dialog [data-close]');
  await page.waitForTimeout(300);
  return out;
};
await routeLine('3"\nSTD\nORIGIN 0 0 0\nE 600\nN 400');
const shortSheet = await sheetSymbol();
await routeLine('3"\nSTD\nORIGIN 0 0 0\nE 30000\nN 12000\nE 20000');
const longSheet = await sheetSymbol();
check('a long line is fitted to the sheet, and says so', longSheet.note, (v) => /FITTED TO SHEET/.test(v), 'SCALE 1:n (FITTED TO SHEET)');
// Since 2026-09-24 the sheet keeps the screen's proportions, within a
// floor and a ceiling on the paper: the long line sits on the floor, the
// short one no bigger than 1.7 times it.
check('and its weld dots are no smaller on paper than a short line\'s', (shortSheet.r * shortSheet.k) / (longSheet.r * longSheet.k), (v) => v >= 0.98 && v <= 1.72, 'between 1 and 1.7 times');
check('though the drawings are at very different scales', shortSheet.k / longSheet.k, (v) => v > 10, 'more than 10×');

/* ----------------------------- a pair of flanges taken out of the line */

// Two flanges bolted in a straight line come out again as a pair, and the
// pipe runs straight through where they were: one run, no joint left.
await routeLine('3"\nSTD\nORIGIN 0 0 0\nE 3000\n+FLG 1200\nN 1000');
const flangedNode = await page.evaluate(() => JSON.parse(localStorage.getItem('iso-draw.drawing.v1')).nodes.find((n) => n.flange)?.id ?? '');
check('a flange put along a run makes a flanged joint', flangedNode !== '', (v) => v === true, 'a point with a flange');
await tapNode(flangedNode);
check('picked, the Delete button offers to remove the flanges', await page.locator('#hud-delete').innerText(), (v) => /Remove flanges/.test(v), 'Remove flanges');
check('and the panel too', await page.locator('#tab-body [data-a="remove-flanges"]').count(), (v) => v === 1, '1');
await page.click('#hud-delete');
await page.waitForTimeout(400);
const afterFlanges = await page.evaluate(() => JSON.parse(localStorage.getItem('iso-draw.drawing.v1')));
check('the pipe runs straight through: two runs, three points, no flange', `${afterFlanges.runs.length} ${afterFlanges.nodes.length} ${afterFlanges.nodes.some((n) => n.flange)}`, (v) => v === '2 3 false', '2 3 false');
check('and the first run is its full length again', await page.locator('#tab-body .run-list input[data-run-len]').first().inputValue(), (v) => v === '3000', '3000');
await page.click('#tabs button:has-text("Welds")');
await page.waitForTimeout(200);
check('with no weld left where they were', await page.locator('#tab-body').innerText(), (v) => !/FLANGE/.test(v) && /Total 2/.test(v), 'no flange welds, Total 2 (the elbow)');
await page.click('#tabs button:has-text("Route")');
await page.keyboard.press('Escape');
await page.waitForTimeout(150);

/* ------------------------------------------ every pipe lettered A, B, C */

// Each length of pipe carries a letter in a box beside it, along the route,
// and the lists name the pipe by that letter.
await routeLine('3"\nSTD\nORIGIN 0 0 0\nEND FLG\nE 3000\n+BALL 1500\nN 2000');
check('every length of pipe has its letter on the drawing', await page.locator('#canvas .pipe-letter-text').evaluateAll((els) => els.map((e) => e.textContent)), (v) => v.join('') === 'ABC', 'A B C');
check('in a box hung beside the pipe, draggable like a balloon', await page.locator('#canvas [data-balloon^="pc:"]').count(), (v) => v === 3, '3');
await page.click('#tabs button:has-text("Welds")');
await page.waitForTimeout(200);
check('the weld list names the pipe at each weld by its letter', await page.locator('#tab-body').innerText(), (v) => /A 1257\.5/.test(v) && /B 1211\.5/.test(v) && /C 1883\.5/.test(v), 'A 1257.5, B 1211.5, C 1883.5');
await page.click('#tabs button:has-text("Items")');
await page.waitForTimeout(200);
check('and the Items tab has a pipe cut list by letter', await page.locator('#tab-body').innerText(), (v) => /pipe cut list/i.test(v) && /\bA\t3"\t/.test(v) && /1257\.5/.test(v), 'Pipe cut list with A … 1257.5');
await page.click('#tabs button:has-text("Route")');
await page.keyboard.press('Escape');
await page.waitForTimeout(150);

/* ------------------------------------------- a reducer asked about first */

// A reducer picked opens a box: its two sizes, a picture of which way round
// it goes with a Flip button, and whether to carry on drawing from it. Named
// by its sizes: CON RED 4" X 2". Both its faces are points of their own, so
// the line can be picked up at either; on an open end its far face sits on
// the end and the line carries on at the new size; along a run the run is
// cut at both faces and the pipe beyond is the new size, on through the
// elbows.
const sizesNow = () => page.evaluate(() => JSON.parse(localStorage.getItem('iso-draw.drawing.v1')).runs.map((r) => r.dn));
await routeLine('4"\nSTD\nORIGIN 0 0 0\nE 3000');
const openEnd = await page.evaluate(() => JSON.parse(localStorage.getItem('iso-draw.drawing.v1')).nodes.find((n) => n.pos.e === 3000).id);
await tapNode(openEnd);
await page.locator('.tool[data-kind="RED_CONC"]').click();
await page.waitForTimeout(300);
check('picking a reducer on an open end asks about it first', await page.locator('.dialog [data-f="red-small"]').count(), (v) => v === 1, '1');
check('offering to carry on drawing from it', await page.locator('.dialog [data-f="red-drawon"]').isChecked(), (v) => v === true, 'checked');
await page.selectOption('.dialog [data-f="red-small"]', 'DN50');
check('and naming it by its sizes as they are picked', await page.locator('.dialog [data-red-name]').innerText(), (v) => v === 'CON RED 4" X 2"', 'CON RED 4" X 2"');
const previewSizes = () => page.locator('.dialog [data-red-preview] text').evaluateAll((els) => els.map((e) => e.textContent).slice(0, 2).join(' '));
check('a picture shows the large end on the line, the small end outward', await previewSizes(), (v) => v === '4" 2"', '4" 2"');
await page.click('.dialog [data-a="red-flip"]');
await page.waitForTimeout(100);
check('and Flip turns it round in the picture', await previewSizes(), (v) => v === '2" 4"', '2" 4"');
await page.click('.dialog [data-a="red-flip"]');
await page.waitForTimeout(100);
await page.click('.dialog [data-confirm]');
await page.waitForTimeout(400);
check('placed, the next runs are drawn at the small size', await page.inputValue('#dn'), (v) => v === 'DN50', 'DN50');
const redEndBox = await page.locator(`#canvas circle.hit-dot[data-node="${openEnd}"]`).boundingBox();
await penTap(redEndBox.x + redEndBox.width / 2 + 180, redEndBox.y + redEndBox.height / 2 + 104);
check('and the line carries on from its far face, straight, at 2"', await sizesNow(), (v) => v.join(',') === 'DN100,DN100,DN50', 'DN100,DN100,DN50');
check('the reducer sits in a run of its own, its near face a point too', (await nodesAt()).length, (v) => v === 4, '4');
await page.click('#tabs button:has-text("Welds")');
await page.waitForTimeout(200);
const reducerList = await page.locator('#tab-body table tbody tr').allInnerTexts();
check('its two welds are named for it, each the size of its own end', reducerList.filter((r) => /CON RED 4" X 2"/.test(r)).map((r) => r.split('\t')[1]).join(','), (v) => v === '4",2"', '4",2"');
check('with no pipe-to-pipe weld on top of its face', reducerList.some((r) => /PIPE \/ PIPE/.test(r)), (v) => v === false, 'none');
check('and the pipe either side cut to it', reducerList.filter((r) => /CON RED/.test(r)).map((r) => r.split('\t').pop()).join(' | '), (v) => /^A [\d.]+ \| B [\d.]+$/.test(v), 'A … | B …');
check('the weld marks sit on its faces, a symbol length from its centre', await page.evaluate(() => {
  const comp = document.querySelector('#canvas circle.hit-dot[data-component]');
  const cx = +comp.getAttribute('cx');
  const cy = +comp.getAttribute('cy');
  return [...document.querySelectorAll('#canvas .joint-bw')].map((el) => {
    const b = el.getBBox();
    return Math.hypot(b.x + b.width / 2 - cx, b.y + b.height / 2 - cy);
  }).filter((d) => d < 6).map((d) => Math.round(d * 10) / 10);
}), (v) => v.length >= 2 && Math.abs(v[0] - v[1]) < 0.3 && v[0] > 1.5, 'two marks, equal distances either side, well out');
await page.click('#tabs button:has-text("Items")');
await page.waitForTimeout(200);
check('the list carries it by that name', await page.locator('#tab-body').innerText(), (v) => /CON RED 4" X 2"/.test(v), 'CON RED 4" X 2"');
check('and no empty pipe line for the run that is all reducer', await page.locator('#tab-body').innerText(), (v) => !/0\.00\s+m/.test(v), 'no 0.00 m line');

// The list's names can be typed over, and go on the sheet as typed.
const typeName = async (text) => {
  await page.click('#tab-body [data-bom-name*="CON RED"]');
  await page.keyboard.press('Control+A');
  await page.keyboard.press('Backspace');
  if (text) await page.keyboard.type(text);
  await page.keyboard.press('Enter');
};
await typeName('con red 4x2 sch40 a234');
await page.waitForTimeout(300);
check('a list name typed over is kept, in capitals', await page.locator('#tab-body').innerText(), (v) => /CON RED 4X2 SCH40 A234/.test(v) && !/CON RED 4" X 2"/.test(v), 'the typed name, not the old one');
await page.click('#print');
await page.waitForTimeout(300);
await page.click('[data-x="preview"]');
await page.waitForTimeout(500);
check('and printed that way', await page.locator('.sheet-preview').innerText(), (v) => /CON RED 4X2 SCH40 A234/.test(v), 'the typed name on the sheet');
await page.click('.dialog [data-close]');
await page.waitForTimeout(200);
await page.click('#tabs button:has-text("Items")');
await page.waitForTimeout(200);
await typeName('');
await page.waitForTimeout(300);
check('cleared, the list has its own name back', await page.locator('#tab-body').innerText(), (v) => /CON RED 4" X 2"/.test(v), 'CON RED 4" X 2"');

await page.click('#tabs button:has-text("Route")');
await page.keyboard.press('Escape');
await page.waitForTimeout(150);
await routeLine('4"\nSTD\nORIGIN 0 0 0\nE 3000\nN 2000');
await page.locator('#canvas [data-run]').first().click({ force: true });
await page.waitForTimeout(200);
await page.locator('.tool[data-kind="RED_ECC"]').click();
await page.waitForTimeout(300);
await page.selectOption('.dialog [data-f="red-small"]', 'DN80');
await page.click('.dialog [data-confirm]');
await page.waitForTimeout(400);
check('along a run, the run is cut at both faces and the line beyond is the small size', await sizesNow(), (v) => v.join(',') === 'DN100,DN100,DN80,DN80', 'DN100,DN100,DN80,DN80');
const compEl = page.locator('#canvas [data-component]').first();
const compBox = await compEl.boundingBox();
await compEl.dispatchEvent('pointerdown', { bubbles: true, pointerId: 9, pointerType: 'mouse', button: 0, clientX: compBox.x + compBox.width / 2, clientY: compBox.y + compBox.height / 2, isPrimary: true });
await page.waitForTimeout(80);
await compEl.dispatchEvent('pointerup', { bubbles: true, pointerId: 9, pointerType: 'mouse', button: 0, isPrimary: true });
await page.waitForTimeout(300);
check('its panel is headed by its name and offers the two ends and a Flip', `${await page.locator('#tab-body h3').first().innerText()} ${await page.locator('#tab-body [data-a="red-flip"]').count()}`, (v) => /ECC RED 4" X 3" 1/i.test(v), 'ECC RED 4" X 3", a Flip button');
await page.click('#tab-body [data-a="red-flip"]');
await page.waitForTimeout(300);
check('turned round, the sizes either side swap', await sizesNow(), (v) => v.join(',') === 'DN80,DN80,DN100,DN100', 'DN80,DN80,DN100,DN100');
await page.keyboard.press('Escape');
await page.waitForTimeout(150);

/* ---------------------------------------- a reducer straight on a flange */

// A reducer put on an end that wears a flange sits against the flange: one
// weld between the two, named for both and the size of the reducer's end,
// and the flange takes that size. The other way round — a flange put on
// the reducer's far face — the point moves out by the flange's length, so
// the flange is welded straight to the reducer, with no pipe between.
await routeLine('4"\nSTD\nORIGIN 0 0 0\nE 1500');
const flgStart = await page.evaluate(() => JSON.parse(localStorage.getItem('iso-draw.drawing.v1')).nodes.find((n) => n.pos.e === 0).id);
await tapNode(flgStart);
await page.locator('.tool[data-kind="FLG_WN"]').click();
await page.waitForTimeout(300);
await tapNode(flgStart);
await page.locator('.tool[data-kind="RED_CONC"]').click();
await page.waitForTimeout(300);
check('against a flange, the box says so and does not offer to draw on', `${await page.locator('.dialog').innerText()} ${await page.locator('.dialog [data-f="red-drawon"]').count()}`, (v) => /WELD NECK FLANGE/.test(v) && / 0$/.test(v), 'names the flange; no draw-on box');
await page.selectOption('.dialog [data-f="red-small"]', 'DN50');
await page.click('.dialog [data-confirm]');
await page.waitForTimeout(400);
await page.click('#tabs button:has-text("Welds")');
await page.waitForTimeout(200);
const onFlange = await page.locator('#tab-body table tbody tr').allInnerTexts();
check('the reducer is welded straight to the flange: one weld, named for both, at the small size', onFlange.filter((r) => /CON RED 4" X 2" \/ WELD NECK FLANGE/.test(r)).map((r) => r.split('\t')[1]).join(','), (v) => v === '2"', '2"');
check('with no pipe weld at the flange and one pipe weld at its far face', `${onFlange.some((r) => /PIPE \/ WELD NECK FLANGE/.test(r))} ${onFlange.filter((r) => /PIPE \/ CON RED/.test(r)).length} ${onFlange.length} [${onFlange.join(' | ')}]`, (v) => v.startsWith('false 1 2 '), 'false 1 2');
check('the weld marks are on the reducer\'s faces, not inside it', await page.evaluate(() => {
  const comp = document.querySelector('#canvas circle.hit-dot[data-component]');
  const cx = +comp.getAttribute('cx');
  const cy = +comp.getAttribute('cy');
  return [...document.querySelectorAll('#canvas .joint-bw')].map((el) => {
    const b = el.getBBox();
    return Math.round(Math.hypot(b.x + b.width / 2 - cx, b.y + b.height / 2 - cy) * 10) / 10;
  }).filter((d) => d < 6).sort();
}), (v) => v.length === 2 && v[0] > 1.5, 'two marks, both well out from the centre');
await page.click('#tabs button:has-text("Items")');
await page.waitForTimeout(200);
check('and the flange on the list is the small size', await page.locator('#tab-body table tbody tr').allInnerTexts().then((rows) => rows.find((r) => /WELD NECK FLANGE/.test(r))?.split('\t')[2]), (v) => v === '2"', '2"');

await page.click('#tabs button:has-text("Route")');
await routeLine('4"\nSTD\nORIGIN 0 0 0\nE 1500');
const redFirst = await page.evaluate(() => JSON.parse(localStorage.getItem('iso-draw.drawing.v1')).nodes.find((n) => n.pos.e === 0).id);
await tapNode(redFirst);
await page.locator('.tool[data-kind="RED_CONC"]').click();
await page.waitForTimeout(300);
await page.selectOption('.dialog [data-f="red-small"]', 'DN50');
await page.locator('.dialog [data-f="red-drawon"]').uncheck();
await page.click('.dialog [data-confirm]');
await page.waitForTimeout(400);
await page.keyboard.press('Escape');
await page.waitForTimeout(150);
await tapNode(redFirst);
check('the reducer\'s far face is a point that can be picked', await page.locator('#tab-body [data-a="draw-from"]').count(), (v) => v === 1, 'Draw from here offered');
await page.locator('.tool[data-kind="FLG_WN"]').click();
await page.waitForTimeout(300);
const movedOut = await page.evaluate(() => Math.min(...JSON.parse(localStorage.getItem('iso-draw.drawing.v1')).nodes.map((n) => n.pos.e)));
check('a flange put on that face moves the point out by the flange\'s length', movedOut, (v) => v < -20 && v > -120, 'a flange length before the origin');
await page.click('#tabs button:has-text("Welds")');
await page.waitForTimeout(200);
const flangeAfter = await page.locator('#tab-body table tbody tr').allInnerTexts();
check('and is welded straight to the reducer', flangeAfter.filter((r) => /CON RED 4" X 2" \/ WELD NECK FLANGE/.test(r)).length + ':' + flangeAfter.length, (v) => v === '1:2', '1:2');
await page.click('#tabs button:has-text("Route")');
await tapNode(redFirst);
await page.selectOption('#tab-body [data-f="terminal"]', 'OPEN');
await page.waitForTimeout(300);
check('taken off again, the point comes back in', await page.evaluate(() => Math.min(...JSON.parse(localStorage.getItem('iso-draw.drawing.v1')).nodes.map((n) => n.pos.e))), (v) => Math.abs(v) < 0.5, '0');
await page.keyboard.press('Escape');
await page.waitForTimeout(150);

/* ------------------------ fittings one after another: a valve bolted on the end flange */

// "I want to put fittings one after another with no pipe: a valve on the
// end flange went on the pipe before the flange instead; for manual and
// actuated valves alike" (2026-09-23). A valve put on an end that wears a
// flange takes that flange as its own and the line grows by the valve;
// a second valve on the end bolts face to face with the first.
{
  await routeLine('3"\nSTD\nORIGIN 0 0 0\nEND FLG\nE 2000\nEND FLG');
  const boltEnd = () => page.evaluate(() => {
    const d = JSON.parse(localStorage.getItem('iso-draw.drawing.v1'));
    return d.nodes.find((n) => n.pos.e > 0).id;
  });
  const listCount = async (name) => {
    await page.click('#tabs button:has-text("Items")');
    await page.waitForTimeout(200);
    const rows = await page.locator('#tab-body table tbody tr').allInnerTexts();
    await page.click('#tabs button:has-text("Route")');
    return rows.find((r) => r.includes(name))?.split('\t')[4] ?? '0';
  };
  const weldCount = async () => {
    await page.click('#tabs button:has-text("Welds")');
    await page.waitForTimeout(200);
    const n = await page.locator('#tab-body table tbody tr').count();
    await page.click('#tabs button:has-text("Route")');
    return n;
  };
  await tapNode(await boltEnd());
  await page.locator('.tool[data-kind="BALL"]').click();
  await page.waitForTimeout(300);
  const afterOne = await page.evaluate(() => JSON.parse(localStorage.getItem('iso-draw.drawing.v1')));
  check('a valve on the end flange bolts on: the flange is its own, the line grows by the valve', `${afterOne.runs.length} ${afterOne.runs[0].inline.length} ${afterOne.nodes.find((n) => n.pos.e > 0).terminal ? 'end flange kept' : 'no end flange'} ${afterOne.nodes.find((n) => n.pos.e > 0).pos.e > 2000}`, (v) => v === '1 1 no end flange true', '1 1 no end flange true');
  // Only the valve goes on: no flange on its far face until one is put there.
  check('only the valve goes on: two flanges and two welds, the pipe unchanged', `${await listCount('WELD NECK FLANGE')} ${await weldCount()} ${await listCount('PIPE, SMLS')}`, (v) => v === '2 2 1.86', '2 flanges, 2 welds, 1.86 m of pipe');
  await page.keyboard.press('Escape');
  await tapNode(await boltEnd());
  await page.locator('.tool[data-kind="BALL_ACT"]').click();
  await page.waitForTimeout(300);
  const afterTwo = await page.evaluate(() => JSON.parse(localStorage.getItem('iso-draw.drawing.v1')).runs[0].inline.map((c) => `${c.kind}:${c.bare}`).join(' '));
  check('an actuated valve on that valve bolts face to face, no flanges between', afterTwo, (v) => v === 'BALL:1 BALL_ACT:0', 'BALL:1 BALL_ACT:0');
  check('still two flanges and two welds, the pipe unchanged', `${await listCount('WELD NECK FLANGE')} ${await weldCount()} ${await listCount('PIPE, SMLS')}`, (v) => v === '2 2 1.86', '2 flanges, 2 welds, 1.86 m of pipe');
  check('the last valve offers its last flange', await page.locator('#tab-body [data-f="last-flange"]').count(), (v) => v === 1, '1');
  await page.keyboard.press('Escape');
  // A flange wanted on the valve's far face is put there by hand.
  await tapNode(await boltEnd());
  await page.locator('.tool[data-kind="FLG_WN"]').click();
  await page.waitForTimeout(300);
  check('a weld neck flange picked on the end goes on the valve face', `${await listCount('WELD NECK FLANGE')} ${await weldCount()} ${await page.evaluate(() => JSON.stringify(JSON.parse(localStorage.getItem('iso-draw.drawing.v1')).nodes.find((n) => n.pos.e > 0).terminal ?? null))}`, (v) => v === '3 3 null', '3 3 null');
  await page.keyboard.press('Escape');
}

/* ---------------- a valve's last flange off or blinded; a note removed; flange to flange */

// "Let me delete the last flange on a manual or actuated valve, and put a
// blind on it; delete the text of the dashed line; check a flange-to-flange
// dimension can be set" (2026-09-23).
{
  await routeLine('3"\nSTD\nORIGIN 0 0 0\nEND FLG\nE 2000');
  const valveEnd = (await nodesAt()).find((p) => p[1] === 2000)[0];
  await tapNode(valveEnd);
  await page.locator('.tool[data-kind="BALL_ACT"]').click();
  await page.waitForTimeout(300);
  const lastFlangeState = () => page.evaluate(() => JSON.parse(localStorage.getItem('iso-draw.drawing.v1')).runs[0].inline[0].lastFlange ?? 'flange');
  // Since 2026-09-27 a valve on an open end goes on past it, the pipe
  // keeping its length: its pipe-side flange (68) starts at the old end
  // (2000), the valve (203) beyond it.
  check('a valve put on the open end goes on past it, its pipe-side flange at the old end', await page.evaluate(() => {
    const d = JSON.parse(localStorage.getItem('iso-draw.drawing.v1'));
    return Math.round(d.runs[0].inline[0].offset);
  }), (v) => v === 2170, '2170 (2000 + 68 + 203 / 2)');
  check('its panel offers the last flange', await page.locator('#tab-body [data-f="last-flange"]').count(), (v) => v === 1, '1');
  await page.selectOption('#tab-body [data-f="last-flange"]', 'none');
  await page.waitForTimeout(300);
  const flangeCount = async () => {
    await page.click('#tabs button:has-text("Items")');
    await page.waitForTimeout(200);
    const rows = await page.locator('#tab-body table tbody tr').allInnerTexts();
    await page.click('#tabs button:has-text("Route")');
    const line = (name) => Number(rows.find((r) => r.includes(name))?.split('\t')[4] ?? 0);
    return `${line('WELD NECK FLANGE')} ${line('BLIND FLANGE')}`;
  };
  check('taken off: one flange fewer, its weld gone, the end on the valve face', `${await lastFlangeState()} ${await flangeCount()} ${await runCount()} ${Math.round(Math.max(...(await nodesAt()).map((p) => p[1])))}`, (v) => v === 'none 2 0 1 2271', 'none 2 0 1 2271');
  await page.click('#tabs button:has-text("Welds")');
  await page.waitForTimeout(200);
  check('two welds left', await page.locator('#tab-body table tbody tr').count(), (v) => v === 2, '2');
  await page.click('#tabs button:has-text("Route")');
  await tapNode(valveEnd);
  await page.locator('.tool[data-kind="FLG_BLIND"]').click();
  await page.waitForTimeout(300);
  check('Blind on the end point bolts a blind on the valve, not a flange on the end', `${await lastFlangeState()} ${await flangeCount()} ${await page.evaluate((id) => JSON.stringify(JSON.parse(localStorage.getItem('iso-draw.drawing.v1')).nodes.find((n) => n.id === id).terminal ?? null), valveEnd)}`, (v) => v === 'blind 2 1 null', 'blind 2 1 null');
  const valveId = await page.evaluate(() => JSON.parse(localStorage.getItem('iso-draw.drawing.v1')).runs[0].inline[0].id);
  await page.locator(`#canvas circle.hit-dot[data-component="${valveId}"]`).dispatchEvent('pointerdown', { bubbles: true, pointerId: 12, pointerType: 'mouse', button: 0, isPrimary: true });
  await page.locator(`#canvas circle.hit-dot[data-component="${valveId}"]`).dispatchEvent('pointerup', { bubbles: true, pointerId: 12, pointerType: 'mouse', button: 0, isPrimary: true });
  await page.waitForTimeout(300);
  await page.selectOption('#tab-body [data-f="last-flange"]', 'flange');
  await page.waitForTimeout(300);
  check('put back, the flange and its weld return and the end goes back out', `${await lastFlangeState()} ${await flangeCount()} ${Math.round(Math.max(...(await nodesAt()).map((p) => p[1])))}`, (v) => v === 'flange 3 0 2339', 'flange 3 0 2339');
  await page.keyboard.press('Escape');

  // The dashed line's text taken off from its own keypad.
  await routeLine('3"\nSTD\nORIGIN 0 0 0\nE 3000');
  const noteRun = await page.evaluate(() => JSON.parse(localStorage.getItem('iso-draw.drawing.v1')).runs[0].id);
  const noteRunEl = page.locator(`#canvas [data-run="${noteRun}"]`).first();
  await noteRunEl.dispatchEvent('pointerdown', { bubbles: true, pointerId: 9, pointerType: 'mouse', button: 0, isPrimary: true });
  await noteRunEl.dispatchEvent('pointerup', { bubbles: true, pointerId: 9, pointerType: 'mouse', button: 0, isPrimary: true });
  await page.waitForTimeout(300);
  await page.click('#hud-dashed');
  await page.waitForTimeout(300);
  const noteHitBox = await page.locator('#canvas [data-balloon^="rn:"]').boundingBox();
  await penTap(noteHitBox.x + noteHitBox.width / 2, noteHitBox.y + noteHitBox.height / 2);
  await page.locator('.dim-keypad button:has-text("Remove this text")').dispatchEvent('pointerdown', { bubbles: true });
  await page.waitForTimeout(300);
  check('the dashed line\'s text comes off from its keypad; the line stays dashed', `${await page.locator('#canvas .run-note').count()} ${await page.locator('#canvas line.pipe.dashed').count()}`, (v) => v === '0 1', '0 1');
  await page.keyboard.press('Escape');

  // Flange to flange: a hand dimension between two flanges typed over.
  await routeLine('3"\nSTD\nORIGIN 0 0 0\nEND FLG\nE 1500\nEND FLG');
  const f1 = (await nodesAt()).find((p) => p[1] === 0 && p[2] === 0)[0];
  const f2 = (await nodesAt()).find((p) => p[1] === 1500 && p[2] === 0)[0];
  await tapNode(f1);
  await page.click('#hud-measure');
  await page.waitForTimeout(200);
  await tapNode(f2);
  const flgMeasure = await page.evaluate(() => JSON.parse(localStorage.getItem('iso-draw.drawing.v1')).measures[0].id);
  const flgFig = page.locator(`#canvas [data-dim="meas:${flgMeasure}"]`).first();
  const ffb = await flgFig.boundingBox();
  const fat = { bubbles: true, pointerId: 11, pointerType: 'mouse', button: 0, clientX: ffb.x + ffb.width / 2, clientY: ffb.y + ffb.height / 2, isPrimary: true };
  await flgFig.dispatchEvent('pointerdown', fat);
  await page.waitForTimeout(100);
  await flgFig.dispatchEvent('pointerup', fat);
  await page.waitForTimeout(300);
  await page.keyboard.press('Control+A');
  await page.keyboard.type('1800');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(400);
  check('a flange-to-flange dimension is typed: the second flange moves, the first stays', `${(await nodesAt()).find((p) => p[0] === f2)[1]} ${(await nodesAt()).find((p) => p[0] === f1)[1]}`, (v) => v === '1800 0', '1800 0');
  await page.keyboard.press('Escape');
}

/* ------------------------------ an olet leaves its header one pipe */

// "An olet still cuts the pipe in the middle; adding it must not touch the
// header, no dimension on placing it, just let me dimension from its base"
// (2026-09-23). The header through an olet is one pipe to pick, list,
// size and delete; placing the olet opens nothing; a hand dimension from
// the olet to a point on its header is typed and moves the olet alone.
{
  await routeLine('3"\nSTD\nORIGIN 0 0 0\nE 4000\nN 2000');
  const headerRun = await page.evaluate(() => JSON.parse(localStorage.getItem('iso-draw.drawing.v1')).runs[0].id);
  const pickRun = async (id) => {
    const el = page.locator(`#canvas [data-run="${id}"]`).first();
    await el.dispatchEvent('pointerdown', { bubbles: true, pointerId: 9, pointerType: 'mouse', button: 0, isPrimary: true });
    await el.dispatchEvent('pointerup', { bubbles: true, pointerId: 9, pointerType: 'mouse', button: 0, isPrimary: true });
    await page.waitForTimeout(300);
  };
  await pickRun(headerRun);
  await page.locator('.tool[data-olet="BW"]').click();
  await page.waitForTimeout(300);
  await page.click('.dialog [data-confirm]');
  await page.waitForTimeout(400);
  check('placing an olet opens no dimension to type', await page.locator('.dim-editor').count(), (v) => v === 0, '0');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(150);
  const firstHalf = await page.evaluate(() => JSON.parse(localStorage.getItem('iso-draw.drawing.v1')).runs[0].id);
  await pickRun(firstHalf);
  check('picking the header lights it end to end, with handles at its two ends only', `${await page.locator('#canvas line.pipe.selected').count()} ${await page.locator('#canvas [data-run-end]').count()}`, (v) => v === '2 2', '2 2');
  check('its panel reads one header of 4000', `${await page.locator('#tab-body [data-f="length"]').inputValue()} ${(await page.locator('#tab-body h3').first().innerText()).toUpperCase()}`, (v) => v.startsWith('4000 HEADER'), '4000 HEADER');
  check('and the runs list has it as one row', await page.locator('#tab-body .run-list tbody tr').count(), (v) => v === 2, '2 rows: header and the N run');
  await page.fill('#tab-body [data-f="length"]', '5000');
  await page.keyboard.press('Tab');
  await page.waitForTimeout(400);
  const oletNode = await page.evaluate(() => JSON.parse(localStorage.getItem('iso-draw.drawing.v1')).nodes.find((n) => n.olets).id);
  check('typing the header length moves its far end, the olet stays', `${(await nodesAt()).find((p) => p[0] === oletNode)[1]} ${Math.max(...(await nodesAt()).map((p) => p[1]))}`, (v) => v === '2000 5000', '2000 5000');
  await page.keyboard.press('Escape');
  await tapNode(oletNode);
  await page.click('#hud-measure');
  await page.waitForTimeout(200);
  const originNode = (await nodesAt()).find((p) => p[1] === 0 && p[2] === 0)[0];
  await tapNode(originNode);
  const measureId = await page.evaluate(() => JSON.parse(localStorage.getItem('iso-draw.drawing.v1')).measures[0].id);
  const fig = page.locator(`#canvas [data-dim="meas:${measureId}"]`).first();
  const fb = await fig.boundingBox();
  const at = { bubbles: true, pointerId: 11, pointerType: 'mouse', button: 0, clientX: fb.x + fb.width / 2, clientY: fb.y + fb.height / 2, isPrimary: true };
  await fig.dispatchEvent('pointerdown', at);
  await page.waitForTimeout(100);
  await fig.dispatchEvent('pointerup', at);
  await page.waitForTimeout(300);
  await page.keyboard.press('Control+A');
  await page.keyboard.type('1200');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(400);
  check('a hand dimension from the olet to the header start is typed, and moves the olet alone', `${(await nodesAt()).find((p) => p[0] === oletNode)[1]} ${Math.max(...(await nodesAt()).map((p) => p[1]))}`, (v) => v === '1200 5000', '1200 5000');
  await page.keyboard.press('Escape');
  await pickRun(await page.evaluate(() => JSON.parse(localStorage.getItem('iso-draw.drawing.v1')).runs[0].id));
  await page.click('#hud-delete');
  await page.waitForTimeout(300);
  check('Delete pipe on the header takes the whole header', `${await runCount()} ${await page.evaluate(() => JSON.parse(localStorage.getItem('iso-draw.drawing.v1')).nodes.some((n) => n.olets?.length))}`, (v) => v === '1 false', '1 false');
}

/* -------------------------- a long run not to scale: drawn short, measured long */

// "Pipe B is about 19 m; the sheet is not to scale, and when I shorten it
// to fit the drawing the dimension changes" (2026-09-23, HILLEL YAFEH).
// Not to scale, a run with no drawn length of its own is drawn at its true
// length capped at the sheet's spacing, never shorter than six symbols; a
// leftover drawn length under that floor counts as none; dragging an end
// changes only how long it is drawn, and the typed length stays.
{
  await routeLine('2"\nSTD\nORIGIN 0 0 0\nE 300\nN 19240');
  await inViewMenu(() => page.check('#opt-schematic'));
  await page.waitForTimeout(400);
  const longRun = await page.evaluate(() => JSON.parse(localStorage.getItem('iso-draw.drawing.v1')).runs[1].id);
  const drawnOf = async (id) => page.evaluate((runId) => {
    const l = document.querySelector(`#canvas line.hit[data-run="${runId}"]`);
    return Math.hypot(l.getAttribute('x2') - l.getAttribute('x1'), l.getAttribute('y2') - l.getAttribute('y1'));
  }, id);
  const shortRun = await page.evaluate(() => JSON.parse(localStorage.getItem('iso-draw.drawing.v1')).runs[0].id);
  const ratio = (await drawnOf(longRun)) / (await drawnOf(shortRun));
  check('a 19 m run with no drawn length is drawn at the sheet spacing, the 300 run as it is', ratio, (v) => v > 4.5 && v < 5.5, '1500 against 300: about 5, not 64');
  await page.evaluate((runId) => {
    const d = JSON.parse(localStorage.getItem('iso-draw.drawing.v1'));
    d.runs.find((r) => r.id === runId).visual = 35;
    localStorage.setItem('iso-draw.drawing.v1', JSON.stringify(d));
  }, longRun);
  await page.reload();
  await page.waitForTimeout(500);
  const ratioLeftover = (await drawnOf(longRun)) / (await drawnOf(shortRun));
  check('a leftover drawn length of 35 mm is not honoured: the run is not a stub', ratioLeftover, (v) => v > 4.5 && v < 5.5, 'still about 5');
  const longEl = page.locator(`#canvas [data-run="${longRun}"]`).first();
  await longEl.dispatchEvent('pointerdown', { bubbles: true, pointerId: 9, pointerType: 'mouse', button: 0, isPrimary: true });
  await longEl.dispatchEvent('pointerup', { bubbles: true, pointerId: 9, pointerType: 'mouse', button: 0, isPrimary: true });
  await page.waitForTimeout(300);
  const farEnd = (await nodesAt()).find((p) => p[2] === 19240)[0];
  const endHandle = await page.locator(`#canvas [data-run-end="${longRun}:to"]`).boundingBox();
  const startHandle = await page.locator(`#canvas [data-run-end="${longRun}:from"]`).boundingBox();
  await page.mouse.move(endHandle.x + endHandle.width / 2, endHandle.y + endHandle.height / 2);
  await page.mouse.down();
  await page.mouse.move((endHandle.x + startHandle.x) / 2 + endHandle.width / 2, (endHandle.y + startHandle.y) / 2 + endHandle.height / 2, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(400);
  const drawnAfterDrag = await drawnOf(longRun);
  check('dragging its end draws it shorter', drawnAfterDrag / (await drawnOf(shortRun)), (v) => v > 2 && v < 3, 'about half: 750 against 300');
  check('and the dimension is still 19240', `${(await nodesAt()).find((p) => p[0] === farEnd)[2]} ${await page.locator('#tab-body [data-f="length"]').inputValue()}`, (v) => v === '19240 19240', '19240 19240');
  await page.fill('#tab-body [data-f="length"]', '18000');
  await page.keyboard.press('Tab');
  await page.waitForTimeout(400);
  check('typing a new length changes the pipe, not how long it is drawn', `${(await nodesAt()).find((p) => p[0] === farEnd)[2]} ${Math.round(await drawnOf(longRun))}`, (v) => v === `18000 ${Math.round(drawnAfterDrag)}`, `18000 ${Math.round(drawnAfterDrag)}`);
  // Equipment stands where its point is drawn, and a piece drawn on from
  // its far side is laid out from where it really is, not from the origin.
  await page.keyboard.press('Escape');
  await tapNode(farEnd);
  await page.locator('.tool[data-equipment]').click();
  await page.waitForTimeout(300);
  const boxAt = await page.locator('#canvas [data-equipment]').boundingBox();
  const endAt = await page.locator(`#canvas circle.hit-dot[data-node="${farEnd}"]`).boundingBox();
  check('not to scale, the equipment box stands on the drawn end of the line', Math.hypot(boxAt.x + boxAt.width / 2 - endAt.x - endAt.width / 2, boxAt.y + boxAt.height / 2 - endAt.y - endAt.height / 2) < boxAt.width * 1.2, (v) => v === true, 'the box next to the end');
  await page.click('#hud-equip-draw');
  await page.waitForTimeout(300);
  const origin = (await nodesAt()).find((p) => p[1] === 0 && p[2] === 0)[0];
  const farSide = (await nodesAt()).find((p) => p[2] === 19500)[0];
  const originAt = await page.locator(`#canvas circle.hit-dot[data-node="${origin}"]`).boundingBox();
  const farSideAt = await page.locator(`#canvas circle.hit-dot[data-node="${farSide}"]`).boundingBox();
  check('and the point on its far side is drawn beyond the box, not back at the origin', Math.hypot(farSideAt.x - originAt.x, farSideAt.y - originAt.y) > 100, (v) => v === true, 'well away from the origin');
  await page.keyboard.press('Escape');
  await inViewMenu(() => page.uncheck('#opt-schematic'));
  await page.waitForTimeout(300);
  // New once kept the last sheet's equipment (Object.assign left optional
  // parts behind); undoing the first box did not take it away either.
  await page.click('#undo');
  await page.waitForTimeout(300);
  await page.click('#undo');
  await page.waitForTimeout(300);
  check('undone, the equipment box is gone', await page.evaluate(() => (JSON.parse(localStorage.getItem('iso-draw.drawing.v1')).equipment ?? []).length), (v) => v === 0, '0');
  await page.click('#redo');
  await page.waitForTimeout(300);
  await startNewDrawing();
  check('a new drawing starts with no equipment', await page.evaluate(() => (JSON.parse(localStorage.getItem('iso-draw.drawing.v1')).equipment ?? []).length), (v) => v === 0, '0');
}

/* ---------------------------- a dashed run carried on to the next sheet */

// "Turn a pipe line dashed, and once it is, write CONT. ON NEXT SHEET
// beside it, editable, and let me move the text" (2026-09-23). A picked
// run's HUD offers Dashed — next sheet: the run is drawn dashed with the
// note beside it, off the list and the cut list, and the note drags and
// is typed over on the drawing or in the panel. A right click while
// drawing puts the pencil down.
{
  await routeLine('3"\nSTD\nORIGIN 0 0 0\nE 3000\nN 2000\nE 2500');
  const lastRun = await page.evaluate(() => JSON.parse(localStorage.getItem('iso-draw.drawing.v1')).runs[2].id);
  const runEl = page.locator(`#canvas [data-run="${lastRun}"]`).first();
  await runEl.dispatchEvent('pointerdown', { bubbles: true, pointerId: 9, pointerType: 'mouse', button: 0, isPrimary: true });
  await runEl.dispatchEvent('pointerup', { bubbles: true, pointerId: 9, pointerType: 'mouse', button: 0, isPrimary: true });
  await page.waitForTimeout(300);
  check('a picked run offers to be drawn dashed', await page.locator('#hud-dashed').innerText(), (v) => v === 'Dashed — next sheet', 'Dashed — next sheet');
  await page.click('#hud-dashed');
  await page.waitForTimeout(300);
  check('made dashed, it is drawn so with the note beside it', `${await page.locator('#canvas line.pipe.dashed').count()} ${await page.locator('#canvas .run-note text').evaluate((e) => e.textContent)}`, (v) => v === '1 CONT. ON NEXT SHEET', '1 CONT. ON NEXT SHEET');
  check('the panel shows it dashed', await page.locator('#tab-body [data-f="dashed"]').inputValue(), (v) => v === 'dashed', 'dashed');
  await page.click('#tabs button:has-text("Items")');
  await page.waitForTimeout(200);
  check('and its pipe is not on this sheet\'s list', await page.locator('#tab-body').innerText(), (v) => /PIPE, SMLS, 3" x STD\t3"\tSTD\t4\.66/.test(v), '4.66 m: the two solid runs only');
  await page.click('#tabs button:has-text("Welds")');
  await page.waitForTimeout(200);
  check('the cut list has no letter for it', (await page.locator('#tab-body table tbody tr').allInnerTexts()).filter((r) => /\t[C-Z] \d/.test(r)).length, (v) => v === 0, 'no piece C');
  await page.click('#tabs button:has-text("Route")');
  await page.click('#fit');
  await page.waitForTimeout(300);
  const noteHit = page.locator('#canvas [data-balloon^="rn:"]');
  const nb = await noteHit.boundingBox();
  await page.mouse.move(nb.x + nb.width / 2, nb.y + nb.height / 2);
  await page.mouse.down();
  await page.mouse.move(nb.x + nb.width / 2 + 60, nb.y + nb.height / 2 - 70, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(300);
  check('the note drags, and gets a leader to the pipe', `${!!(await page.evaluate(() => JSON.parse(localStorage.getItem('iso-draw.drawing.v1')).itemOverrides?.['rn:' + JSON.parse(localStorage.getItem('iso-draw.drawing.v1')).runs[2].id]))} ${await page.locator('#canvas .run-note .balloon-leader').count()}`, (v) => v === 'true 1', 'true 1');
  const nb2 = await noteHit.boundingBox();
  await penTap(nb2.x + nb2.width / 2, nb2.y + nb2.height / 2);
  check('tapped, the note opens for typing', await page.locator('.dim-editor').count(), (v) => v === 1, '1');
  await page.keyboard.press('Control+A');
  await page.keyboard.type('cont. on sh.2');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(300);
  check('and reads as typed, in capitals', await page.evaluate(() => JSON.parse(localStorage.getItem('iso-draw.drawing.v1')).runs[2].note), (v) => v === 'CONT. ON SH.2', 'CONT. ON SH.2');
  await page.click('#print');
  await page.waitForTimeout(250);
  await page.click('[data-x="preview"]');
  await page.waitForTimeout(600);
  const dashedSheet = await page.locator('.sheet-preview').innerHTML();
  check('the printed sheet has the dashed run and the note', `${(dashedSheet.match(/class="pipe dashed"/g) || []).length} ${dashedSheet.includes('CONT. ON SH.2')}`, (v) => v === '1 true', '1 true');
  await page.click('[data-close]');
  await page.waitForTimeout(250);
  // A right click while drawing puts the pencil down.
  const dashStart = (await nodesAt()).find((p) => p[1] === 0 && p[2] === 0)[0];
  await tapNode(dashStart);
  await page.click('#tab-body [data-a="draw-from"]');
  await page.waitForTimeout(200);
  check('drawing from a point', await page.locator('#hud').innerText(), (v) => /drawing/.test(v), 'the drawing prompt');
  const canvasBox = await page.locator('#canvas').boundingBox();
  await page.mouse.click(canvasBox.x + canvasBox.width * 0.5, canvasBox.y + canvasBox.height * 0.12, { button: 'right' });
  await page.waitForTimeout(300);
  check('a right click puts the pencil down without drawing', `${/drawing/.test(await page.locator('#hud').innerText())} ${await runCount()}`, (v) => v === 'false 3', 'false 3');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(150);
}

/* ------------------------------ flange + reducer + flange, joined together */

// "I want to draw a flange at the large size, a reducer, and a flange at the
// small size, the fittings joined together, but the app won't let me"
// (2026-09-23). A reducer against the start flange leaves a stub of pipe
// up to the end flange, with two welds on it. No pipe — fittings touch on
// that stub puts the end flange straight on the reducer's face: the stub
// goes, the face wears the flange, one weld each side of the reducer.
{
  await routeLine('4"\nSTD\nORIGIN 0 0 0\nE 300');
  const first = (await nodesAt()).find((p) => p[1] === 0)[0];
  const last = (await nodesAt()).find((p) => p[1] === 300)[0];
  await tapNode(first);
  await page.locator('.tool[data-kind="FLG_WN"]').click();
  await page.waitForTimeout(300);
  await tapNode(first);
  await page.locator('.tool[data-kind="RED_CONC"]').click();
  await page.waitForTimeout(300);
  await page.selectOption('.dialog [data-f="red-small"]', 'DN50');
  await page.click('.dialog [data-confirm]');
  await page.waitForTimeout(400);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(150);
  await tapNode(last);
  await page.locator('.tool[data-kind="FLG_WN"]').click();
  await page.waitForTimeout(300);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(150);
  const stubRun = await page.evaluate(() => JSON.parse(localStorage.getItem('iso-draw.drawing.v1')).runs.find((r) => r.inline.length === 0).id);
  check('a flange on the end of the reducer\'s run leaves a stub of pipe with two welds', `${await runCount()} ${(await page.locator('#tab-body').innerText()).length > 0}`, (v) => v.startsWith('2 '), '2 runs');
  const stubEl = page.locator(`#canvas [data-run="${stubRun}"]`).first();
  await stubEl.dispatchEvent('pointerdown', { bubbles: true, pointerId: 9, pointerType: 'mouse', button: 0, isPrimary: true });
  await stubEl.dispatchEvent('pointerup', { bubbles: true, pointerId: 9, pointerType: 'mouse', button: 0, isPrimary: true });
  await page.waitForTimeout(300);
  await page.click('#hud-direct');
  await page.waitForTimeout(400);
  // The end flange stays where it was (an equipment nozzle is the datum) and
  // the reducer, with its start flange, comes up to it (his complaint).
  check('fittings touch on the stub takes it out and puts the flange on the reducer\'s face, the flange staying put', `${await runCount()} ${(await nodesAt()).map((p) => p[1]).sort((a, b) => a - b).join(',')}`, (v) => /^1 \d+,300$/.test(v) && Number(v.split(' ')[1].split(',')[0]) > 0, 'one run, ending at 300 still, the start moved up');
  await page.click('#tabs button:has-text("Welds")');
  await page.waitForTimeout(200);
  const sandwich = await page.locator('#tab-body table tbody tr').allInnerTexts();
  check('two welds, the reducer to a flange each side, one at each size', sandwich.filter((r) => /CON RED 4" X 2" \/ WELD NECK FLANGE/.test(r)).map((r) => r.split('\t')[1]).sort().join(','), (v) => v === '2",4"', '2",4"');
  check('and no pipe weld at all', sandwich.length, (v) => v === 2, '2');
  await page.click('#tabs button:has-text("Items")');
  await page.waitForTimeout(200);
  check('the list has a flange at each size', (await page.locator('#tab-body table tbody tr').allInnerTexts()).filter((r) => /WELD NECK FLANGE/.test(r)).map((r) => r.split('\t')[2]).sort().join(','), (v) => v === '2",4"', '2",4"');
  await page.click('#tabs button:has-text("Route")');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(150);
}

/* ------------------------------------------ a plain point removed, the pipe joined */

// A plain point along a line — a weld put in, the face a reducer was drawn
// from — comes out on its own and the pipe runs straight through, as a
// pair of flanges does; it does not take the runs either side with it.
await routeLine('4"\nSTD\nORIGIN 0 0 0\nE 3000');
await page.locator('#canvas [data-run]').first().click({ force: true });
await page.waitForTimeout(200);
await page.locator('.tool[data-weld="BW"]').click();
await page.waitForTimeout(400);
await page.keyboard.press('Escape');
await page.waitForTimeout(150);
check('a weld put in cuts the run in two', await runCount(), (v) => v === 2, '2');
const weldPoint = (await nodesAt()).find((p) => p[1] === 1500)[0];
await tapNode(weldPoint);
check('picked, the HUD offers to remove the point, not the line', await page.locator('#hud-delete').innerText(), (v) => v === 'Remove point', 'Remove point');
await page.click('#hud-delete');
await page.waitForTimeout(300);
check('removed, the pipe runs straight through as one run', `${await runCount()} ${(await nodesAt()).length}`, (v) => v === '1 2', '1 run, 2 points');

await routeLine('4"\nSTD\nORIGIN 0 0 0\nE 3000');
const redOpen = (await nodesAt()).find((p) => p[1] === 3000)[0];
await tapNode(redOpen);
await page.locator('.tool[data-kind="RED_CONC"]').click();
await page.waitForTimeout(300);
await page.selectOption('.dialog [data-f="red-small"]', 'DN50');
await page.locator('.dialog [data-f="red-drawon"]').uncheck();
await page.click('.dialog [data-confirm]');
await page.waitForTimeout(400);
await page.keyboard.press('Escape');
await page.waitForTimeout(150);
const facePoint = (await nodesAt()).find((p) => p[1] > 0 && p[1] < 3000)[0];
await tapNode(facePoint);
await page.click('#tab-body [data-a="delete-node"]');
await page.waitForTimeout(300);
check('the face point of a reducer removed, the reducer stays in the one run', `${await runCount()} ${await page.evaluate(() => JSON.parse(localStorage.getItem('iso-draw.drawing.v1')).runs[0].inline.length)}`, (v) => v === '1 1', '1 run, the reducer in it');
await page.click('#tabs button:has-text("Welds")');
await page.waitForTimeout(200);
check('with both its welds', (await page.locator('#tab-body table tbody tr').allInnerTexts()).filter((r) => /CON RED/.test(r)).length, (v) => v === 2, '2');
await page.click('#tabs button:has-text("Route")');
await page.waitForTimeout(150);

// A corner has nothing to join: deleting it still takes its runs away.
await routeLine('4"\nSTD\nORIGIN 0 0 0\nE 3000\nN 2000');
const corner = (await nodesAt()).find((p) => p[1] === 3000 && p[2] === 0)[0];
await tapNode(corner);
check('a corner is still deleted with its runs', await page.locator('#hud-delete').innerText(), (v) => v === 'Delete point', 'Delete point');

/* ------------------------------------ an item's balloon: where there is room, or as picked */

// One balloon per list line, on the place with most room round it rather
// than always the first along the route; picked by hand in the Items tab
// or on the fitting itself, or taken off and put back where wanted.
await startNewDrawing();
await page.click('[data-a="load-sample"]');
await page.waitForTimeout(500);
const balloonKeys = () => page.locator('#canvas circle.hit-dot[data-balloon]').evaluateAll((els) => els.map((e) => e.getAttribute('data-balloon')).filter((k) => !k.startsWith('pc:')));
const elbowKeys = () => page.evaluate(() => {
  const d = JSON.parse(localStorage.getItem('iso-draw.drawing.v1'));
  const deg = {};
  for (const r of d.runs) { deg[r.from] = (deg[r.from] ?? 0) + 1; deg[r.to] = (deg[r.to] ?? 0) + 1; }
  return d.nodes.filter((n) => deg[n.id] === 2 && !n.flange && !n.fittingOverride).map((n) => `node:${n.id}`);
});
const elbows = await elbowKeys();
check('the sample has two elbows and one balloon for them', `${elbows.length} ${(await balloonKeys()).filter((k) => elbows.includes(k)).length}`, (v) => v === '2 1', '2 1');
await page.click('#tabs button:has-text("Items")');
await page.waitForTimeout(200);
const elbowSelect = page.locator('#tab-body select[data-balloon-at*="ELBOW"]');
check('the Items tab offers each place the elbow is, or none', await elbowSelect.locator('option').count(), (v) => v === 4, 'room / place 1 / place 2 / none');
await elbowSelect.selectOption({ index: 2 });
await page.waitForTimeout(300);
const pickedElbow = await page.evaluate(() => Object.values(JSON.parse(localStorage.getItem('iso-draw.drawing.v1')).balloons)[0].at);
check('picking a place puts the balloon there', (await balloonKeys()).includes(pickedElbow), (v) => v === true, 'balloon on the picked elbow');
await elbowSelect.selectOption('none');
await page.waitForTimeout(300);
check('No balloon takes it off the drawing', (await balloonKeys()).filter((k) => elbows.includes(k)).length, (v) => v === 0, '0');
await page.click('#tabs button:has-text("Route")');
await page.waitForTimeout(200);
await tapNode(elbows[0].slice(5));
check('the picked elbow offers to carry the balloon', await page.locator('#tab-body [data-a="balloon-here"]').innerText(), (v) => /^Balloon \d+ here$/.test(v), 'Balloon n here');
await page.click('#tab-body [data-a="balloon-here"]');
await page.waitForTimeout(300);
check('and then carries it', (await balloonKeys()).includes(elbows[0]), (v) => v === true, 'balloon back, on this elbow');
check('offering to take it off again', await page.locator('#tab-body [data-a="balloon-off"]').count(), (v) => v === 1, '1');

/* ------------------------------- a header through olets: one pipe, one dimension */

// A header running through olets is one length of pipe, dimensioned end to
// end as one, each olet placed by its own dimension from the start. Typing
// an olet's dimension moves the olet alone: the header keeps its length.
// (His complaint: the olet split the pipe into A and E, and the 4000 kept
// changing when the olet was moved.)
await routeLine('4"\nSTD\nORIGIN 0 0 0\nE 4000\nN 2000');
const placeSmallOlet = async () => {
  await page.locator('#canvas [data-run]').first().click({ force: true });
  await page.waitForTimeout(200);
  await page.locator('.tool[data-olet="BW"]').click();
  await page.waitForTimeout(300);
  await page.selectOption('.dialog [data-f="olet-dn"]', 'DN15');
  await page.click('.dialog [data-confirm]');
  await page.waitForTimeout(400);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(150);
};
await placeSmallOlet();
await placeSmallOlet();
const chainDimTexts = () => page.locator('#canvas .dim-text').evaluateAll((els) => els.map((e) => e.textContent).sort());
check('two olets on a header: the header keeps one letter', await page.locator('#canvas .pipe-letter-text').evaluateAll((els) => els.map((e) => e.textContent).join()), (v) => v === 'A,B', 'A for the header, B for the riser');
// "Each piece measured to the centre of the olet" (2026-09-24): the header
// is dimensioned piece by piece to the olets' centres, and whole further out.
check('and is dimensioned piece by piece to the olets\' centres, and whole', await chainDimTexts(), (v) => v.join() === '1000,1000,2000,2000,4000', '1000, 1000, 2000 to the olets, 4000 whole, riser 2000');
await page.click('#tabs button:has-text("Welds")');
await page.waitForTimeout(200);
const chainWelds = await page.locator('#tab-body table tbody tr').allInnerTexts();
check('both header welds name the whole header as cut', chainWelds.filter((r) => /HEADER/.test(r)).map((r) => r.split('\t').pop()).join(), (v) => v === 'A 3845.5,A 3845.5', 'A 3845.5 twice');
await page.click('#tabs button:has-text("Route")');
await page.waitForTimeout(200);
const firstOletDim = page.locator('#canvas circle.hit-dot[data-dim^="hdr:"][data-dim$=":0"]').first();
const fo = await firstOletDim.boundingBox();
await page.mouse.click(fo.x + fo.width / 2, fo.y + fo.height / 2);
await page.waitForTimeout(300);
await page.keyboard.press('Control+A');
await page.keyboard.type('350');
await page.keyboard.press('Enter');
await page.waitForTimeout(400);
check('typing the piece up to an olet moves the olet alone; the header stays 4000', await chainDimTexts(), (v) => v.join() === '1650,2000,2000,350,4000', '350, 1650, 2000, 4000');
const chainDim = page.locator('#canvas circle.hit-dot[data-dim$=":all"]').first();
const cd = await chainDim.boundingBox();
await page.mouse.click(cd.x + cd.width / 2, cd.y + cd.height / 2);
await page.waitForTimeout(300);
await page.keyboard.press('Control+A');
await page.keyboard.type('5000');
await page.keyboard.press('Enter');
await page.waitForTimeout(400);
check('typing the header\'s whole length moves its far end, the olets staying put', await chainDimTexts(), (v) => v.join() === '1650,2000,3000,350,5000', '350, 1650, 3000, 5000');

/* --------------------------------------- two olets on one point; a dimension by hand */

// Two olets can leave one point of the header different ways: the second
// is picked with the olet point selected, and cannot take a way already
// taken. Each has its saddle, its list line and its header weld.
await routeLine('4"\nSTD\nORIGIN 0 0 0\nE 4000\nN 2000');
await page.locator('#canvas [data-run]').first().click({ force: true });
await page.waitForTimeout(200);
await page.locator('.tool[data-olet="BW"]').click();
await page.waitForTimeout(300);
await page.selectOption('.dialog [data-f="olet-dn"]', 'DN15');
await page.click('.dialog [data-confirm]');
await page.waitForTimeout(400);
await page.keyboard.press('Escape');
await page.waitForTimeout(150);
const twinOlet = await page.evaluate(() => JSON.parse(localStorage.getItem('iso-draw.drawing.v1')).nodes.find((n) => n.olets).id);
await tapNode(twinOlet);
await page.locator('.tool[data-olet="BW"]').click();
await page.waitForTimeout(300);
check('a second olet on the point offers the ways left', await page.locator('.dialog [data-f="olet-dir"] option').allInnerTexts().then((v) => v.join(',')), (v) => v === 'North,South,Down', 'North, South, Down (Up is taken)');
await page.selectOption('.dialog [data-f="olet-dn"]', 'DN25');
await page.selectOption('.dialog [data-f="olet-dir"]', 'S');
await page.click('.dialog [data-confirm]');
await page.waitForTimeout(400);
check('placed, the point carries two olets, two saddles, and the header is still two runs', `${await page.locator('#canvas .olet').count()} ${await runCount()}`, (v) => v === '2 3', '2 saddles, 3 runs (two header, one riser)');
await page.click('#tabs button:has-text("Items")');
await page.waitForTimeout(200);
check('both are on the list, each with its own size', await page.locator('#tab-body').innerText(), (v) => /WELDOLET 4" x 1\/2"/.test(v) && /WELDOLET 4" x 1"/.test(v), 'WELDOLET 4" x 1/2" and 4" x 1"');
await page.click('#tabs button:has-text("Welds")');
await page.waitForTimeout(200);
check('and each has its header weld', (await page.locator('#tab-body table tbody tr').allInnerTexts()).filter((r) => /HEADER \/ WELDOLET/.test(r)).length, (v) => v === 2, '2');
await page.click('#tabs button:has-text("Route")');
await page.waitForTimeout(200);
await tapNode(twinOlet);
check('its panel shows both, each with its size and way', await page.locator('#tab-body [data-olet-dn]').count(), (v) => v === 2, '2');

// A dimension by hand: pick a point, Dimension, tap the other point. Its
// figure is the straight distance; tapping it offers to take it off.
const measureEnds = await page.evaluate(() => {
  const d = JSON.parse(localStorage.getItem('iso-draw.drawing.v1'));
  return [d.nodes.find((n) => n.pos.e === 0 && n.pos.n === 0).id, d.nodes.find((n) => n.pos.e === 4000 && n.pos.n === 2000).id];
});
await tapNode(measureEnds[0]);
await page.locator('.tool[data-measure]').click();
await page.waitForTimeout(200);
check('Dimension picked with a point waits for the other', await page.locator('#hud').innerText(), (v) => /tap the other point/.test(v), 'tap the other point');
await tapNode(measureEnds[1]);
check('tapping it puts a dimension between the two, the straight distance', await page.locator('#canvas circle.hit-dot[data-dim^="meas:"]').count() + ' ' + (await page.locator('#canvas .dim-text').evaluateAll((els) => els.map((e) => e.textContent))).includes('4472'), (v) => v === '1 true', '1, reading 4472');
const measureFig = await page.locator('#canvas circle.hit-dot[data-dim^="meas:"]').boundingBox();
await page.mouse.click(measureFig.x + measureFig.width / 2, measureFig.y + measureFig.height / 2);
await page.waitForTimeout(300);
check('its keypad offers to take it off', await page.locator('button:has-text("Remove this dimension")').count(), (v) => v === 1, '1');
await page.click('button:has-text("Remove this dimension")');
await page.waitForTimeout(300);
check('and it goes', await page.locator('#canvas circle.hit-dot[data-dim^="meas:"]').count(), (v) => v === 0, '0');

/* --------------------------------- a length of pipe deleted, the gap closed clean */

// Delete pipe takes one length out; drawing the open end back to the
// other piece joins the line straight through, leaving no point behind.
await routeLine('4"\nSTD\nORIGIN 0 0 0\nE 4000\nN 2000');
await page.locator('#canvas [data-run]').first().click({ force: true });
await page.waitForTimeout(200);
await page.locator('.tool[data-weld="BW"]').click();
await page.waitForTimeout(400);
await page.keyboard.press('Escape');
await page.waitForTimeout(150);
await page.locator('#canvas [data-run]').nth(1).click({ force: true });
await page.waitForTimeout(200);
check('a run picked offers Delete pipe', await page.locator('#hud-delete').innerText(), (v) => v === 'Delete pipe', 'Delete pipe');
await page.click('#hud-delete');
await page.waitForTimeout(300);
check('only that length goes', `${await runCount()} ${(await nodesAt()).length}`, (v) => v === '2 4', '2 runs, 4 points');
const gapP = (await nodesAt()).find((p) => p[1] === 2000 && p[2] === 0)[0];
const gapQ = (await nodesAt()).find((p) => p[1] === 4000 && p[2] === 0)[0];
await tapNode(gapP);
await page.click('#tab-body [data-a="draw-from"]');
await page.waitForTimeout(250);
await penTapNode(gapQ);
check('drawn back to the other piece, the pipe runs straight through with no point left', `${await runCount()} ${(await nodesAt()).length}`, (v) => v === '2 3', '2 runs, 3 points');
check('and the header is one dimension again', await page.locator('#canvas .dim-text').evaluateAll((els) => els.map((e) => e.textContent).sort().join()), (v) => v === '2000,4000', '4000 and 2000');

/* ------------------------------ a figure under a dragged weld tag still opens */

// A weld tag dragged on top of a dimension's figure once made the figure
// impossible to tap (his 468 that "would not let him"). The figure's
{
// target sits above the tags now.
await routeLine('4"\nSTD\nORIGIN 0 0 0\nE 3000\nEND FLG');
const figHit = await page.locator('#canvas circle.hit-dot[data-dim]').first().boundingBox();
const figTag = page.locator('#canvas [data-weld-tag]').first();
const tagBox = await figTag.boundingBox();
await page.mouse.move(tagBox.x + tagBox.width / 2, tagBox.y + tagBox.height / 2);
await page.mouse.down();
await page.mouse.move(figHit.x + figHit.width / 2, figHit.y + figHit.height / 2, { steps: 12 });
await page.mouse.up();
await page.waitForTimeout(300);
const figCovered = await page.locator('#canvas [data-weld-tag]').first().boundingBox();
check('a weld tag dragged onto a dimension figure lands on it', Math.hypot(figCovered.x + figCovered.width / 2 - figHit.x - figHit.width / 2, figCovered.y + figCovered.height / 2 - figHit.y - figHit.height / 2), (v) => v < 12, 'within 12 px');
await page.mouse.click(figHit.x + figHit.width / 2, figHit.y + figHit.height / 2);
await page.waitForTimeout(300);
check('and the figure still opens to be typed over', await page.evaluate(() => document.activeElement?.tagName === 'INPUT' && document.activeElement.value), (v) => v === '3000', '3000 in the editor');
await page.keyboard.press('Escape');
await page.waitForTimeout(150);
}

/* ------------------------------------------ the north arrow turned on its own */

// Rotate turns the whole drawing; the north arrow can be turned alone, a
// tap on it at a time or from the View menu, for a sheet whose north lies
// off the isometric axes.
{
  await routeLine('3"\nSTD\nORIGIN 0 0 0\nE 3000\nN 2000');
  const before = await nodesAt();
  const needle = () => page.locator('#compass .compass-needle').getAttribute('points');
  const needleBefore = await needle();
  // "Choose it on the arrow itself, not in the toolbar" (2026-09-26): a
  // tap on the compass opens a choice of arrows.
  const chooseNorth = async (turn) => {
    await page.click('#compass');
    await page.waitForTimeout(200);
    await page.click(`.north-picker [data-north="${turn}"]`);
    await page.waitForTimeout(300);
  };
  await page.click('#compass');
  await page.waitForTimeout(200);
  check('a tap on the compass opens a choice of eight arrows', await page.locator('.north-picker [data-north]').count(), (v) => v === 8, '8');
  check('the one in use marked', await page.locator('.north-picker .north-choice.on').getAttribute('data-north'), (v) => v === '0', '0');
  await page.click('.north-picker [data-north="45"]');
  await page.waitForTimeout(300);
  check('picking one turns the north arrow to it', await page.evaluate(() => JSON.parse(localStorage.getItem('iso-draw.drawing.v1')).options.northArrow), (v) => v === 45, '45');
  check('and the choice closes', await page.locator('.north-picker').count(), (v) => v === 0, '0');
  check('the arrow points another way', (await needle()) !== needleBefore, (v) => v === true, 'needle moved');
  check('and the drawing itself has not turned', JSON.stringify(await nodesAt()) === JSON.stringify(before), (v) => v === true, 'points unchanged');
  check('the toolbar no longer carries a north arrow select', await page.locator('#opt-north-arrow').count(), (v) => v === 0, '0');
  await chooseNorth(0);
  check('and puts it back with the drawing', (await needle()) === needleBefore, (v) => v === true, 'needle back');
  await page.click('#print');
  await page.waitForTimeout(250);
  await page.click('[data-x="preview"]');
  await page.waitForTimeout(600);
  const sheetNeedle0 = (await page.locator('.sheet-preview').innerHTML()).match(/compass-needle" points="([^"]+)"/)?.[1];
  await page.click('[data-close]');
  await page.waitForTimeout(250);
  await chooseNorth(90);
  await page.click('#print');
  await page.waitForTimeout(250);
  await page.click('[data-x="preview"]');
  await page.waitForTimeout(600);
  const sheetNeedle90 = (await page.locator('.sheet-preview').innerHTML()).match(/compass-needle" points="([^"]+)"/)?.[1];
  check('the printed sheet turns its compass the same way', !!sheetNeedle0 && !!sheetNeedle90 && sheetNeedle0 !== sheetNeedle90, (v) => v === true, 'a different needle on the sheet');
  await page.click('[data-close]');
  await page.waitForTimeout(250);
  await chooseNorth(0);
}

/* ----------------------------------------------- an olet taken off again */

// An olet placed and not drawn from comes off on its own: the two header
// runs join back into one, with no joint left where it sat.
await routeLine('6"\nSTD\nORIGIN 0 0 0\nE 4000');
await page.locator('#canvas [data-run]').first().click({ force: true });
await page.waitForTimeout(200);
await page.locator('.tool[data-olet="SW"]').click();
await page.waitForTimeout(300);
await page.click('.dialog [data-confirm]');
await page.waitForTimeout(400);
await page.keyboard.press('Escape');
await page.waitForTimeout(150);
check('a sockolet placed on its own has one header weld and nothing else', await page.evaluate(() => JSON.parse(localStorage.getItem('iso-draw.drawing.v1')).runs.length), (v) => v === 2, '2 header runs');
const soNode = await page.evaluate(() => JSON.parse(localStorage.getItem('iso-draw.drawing.v1')).nodes.find((n) => n.olets).id);
await tapNode(soNode);
check('the HUD offers to remove the olet, not the point', await page.locator('#hud-delete').innerText(), (v) => v === 'Remove olet', 'Remove olet');
await page.click('#hud-delete');
await page.waitForTimeout(300);
check('removed, the header is one run again', `${await runCount()} ${(await nodesAt()).length}`, (v) => v === '1 2', '1 run, 2 points');

/* ------------------------------------- short leaders on pipe numbers and letters */

// A pipe's number or letter dragged along the pipe keeps a short leader to
// the pipe beside it rather than one stretched back to where it started.
await routeLine('3"\nSTD\nORIGIN 0 0 0\nE 4000\nN 2000');
const letterHit = page.locator('#canvas circle.hit-dot[data-balloon^="pc:"]').first();
const letterBox = await letterHit.boundingBox();
await page.mouse.move(letterBox.x + letterBox.width / 2, letterBox.y + letterBox.height / 2);
await page.mouse.down();
await page.mouse.move(letterBox.x + letterBox.width / 2 + 160, letterBox.y + letterBox.height / 2 + 60, { steps: 10 });
await page.mouse.up();
await page.waitForTimeout(300);
// Close beside the pipe it needs none at all (Tidy slides letters along).
const letterLeader = (await page.locator('#canvas .pipe-letter .balloon-leader').count()) === 0 ? 0 : await page.locator('#canvas .pipe-letter .balloon-leader').first().evaluate((e) => Math.hypot(e.x2.baseVal.value - e.x1.baseVal.value, e.y2.baseVal.value - e.y1.baseVal.value));
const letterSize = await page.locator('#canvas .pipe-letter-box').first().evaluate((e) => e.height.baseVal.value);
check('a pipe letter dragged along the pipe keeps a short leader to the pipe beside it', letterLeader / letterSize, (v) => v < 2.5, 'under two and a half box heights');
const pipeBalloon = page.locator('#canvas circle.hit-dot[data-balloon^="run:"]').first();
const pbBox = await pipeBalloon.boundingBox();
await page.mouse.move(pbBox.x + pbBox.width / 2, pbBox.y + pbBox.height / 2);
await page.mouse.down();
await page.mouse.move(pbBox.x + pbBox.width / 2 - 220, pbBox.y + pbBox.height / 2 - 160, { steps: 10 });
await page.mouse.up();
await page.waitForTimeout(300);
const balloonKey = await pipeBalloon.getAttribute('data-balloon');
const pipeLeader = await page.evaluate((key) => {
  const hit = document.querySelector(`#canvas circle.hit-dot[data-balloon="${key}"]`);
  const cx = +hit.getAttribute('cx');
  const cy = +hit.getAttribute('cy');
  const leaders = [...document.querySelectorAll('#canvas .balloon .balloon-leader')];
  const mine = leaders.map((l) => ({ l, d: Math.hypot(l.x2.baseVal.value - cx, l.y2.baseVal.value - cy) })).sort((a, b) => a.d - b.d)[0].l;
  return {
    len: Math.hypot(mine.x2.baseVal.value - mine.x1.baseVal.value, mine.y2.baseVal.value - mine.y1.baseVal.value),
    fromAnchor: Math.hypot(mine.x1.baseVal.value - +hit.getAttribute('data-ax'), mine.y1.baseVal.value - +hit.getAttribute('data-ay')),
    toMiddle: Math.hypot(cx - +hit.getAttribute('data-ax'), cy - +hit.getAttribute('data-ay')),
  };
}, balloonKey);
// The foot moved along the pipe, and the leader is shorter than one back to
// the middle would be. (The zoom this runs at once depended on equipment
// boxes New had failed to clear, so the numbers are compared, not fixed.)
check('a pipe number dragged along the pipe leads to the pipe beside it, not back to the middle', pipeLeader, (v) => v.fromAnchor > 20 && v.len < v.toMiddle * 0.9, 'foot moved along the pipe, leader shorter than one to the middle');

/* ------------------------------------------------------- an equipment box */

// Equipment: a dashed box with a name, standing on the picked point and
// reaching away from the line; sized in the panel, dragged on the drawing,
// printed on the sheet; nothing on the list.
await routeLine('3"\nSTD\nORIGIN 0 0 0\nE 3000\nEND FLG');
const eqEnd = (await nodesAt()).find((p) => p[1] === 3000)[0];
await tapNode(eqEnd);
await page.locator('.tool[data-equipment]').click();
await page.waitForTimeout(300);
check('an equipment box stands on the picked point, reaching on past the line end', await page.evaluate(() => JSON.parse(localStorage.getItem('iso-draw.drawing.v1')).equipment.map((q) => `${q.at.e} ${q.axis} ${q.length}x${q.width}`).join()), (v) => v === '3000 E 1500x1000', '3000 E 1500x1000');
check('drawn dashed, and picked', `${await page.locator('#canvas .equipment.selected .equip-box').count()} ${await page.locator('#hud-delete').innerText()}`, (v) => v === '1 Delete equipment', '1 Delete equipment');
// The box's touch target sits under the pipe and its points (2026-09-23: "no
// way to carry on drawing after the equipment"), so the point it stands on
// can still be picked.
const eqEndBox = await page.locator(`#canvas circle.hit-dot[data-node="${eqEnd}"]`).boundingBox();
check('the point the box stands on is not under the box', await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.getAttribute('data-equipment') ?? 'not the box', [eqEndBox.x + eqEndBox.width / 2 - 6, eqEndBox.y + eqEndBox.height / 2 + 4]), (v) => v === 'not the box', 'not the box');
await page.fill('#tab-body [data-f="name"]', 'p-101 pump');
await page.keyboard.press('Tab');
await page.fill('#tab-body [data-f="length"]', '2000');
await page.keyboard.press('Tab');
await page.waitForTimeout(300);
check('named and sized in its panel', await page.evaluate(() => JSON.parse(localStorage.getItem('iso-draw.drawing.v1')).equipment.map((q) => `${q.name} ${q.length}`).join()), (v) => v === 'P-101 PUMP 2000', 'P-101 PUMP 2000');
check('the name is in the box', await page.locator('#canvas .equip-text').evaluate((e) => e.textContent), (v) => v === 'P-101 PUMP', 'P-101 PUMP');
const eqBox = await page.locator('#canvas [data-equipment]').boundingBox();
await page.mouse.move(eqBox.x + eqBox.width / 2, eqBox.y + eqBox.height / 2);
await page.mouse.down();
await page.mouse.move(eqBox.x + eqBox.width / 2 + 80, eqBox.y + eqBox.height / 2 + 40, { steps: 8 });
await page.mouse.up();
await page.waitForTimeout(300);
const eqAfter = await page.locator('#canvas [data-equipment]').boundingBox();
check('dragged, it moves with the pointer from where it was', [Math.round(eqAfter.x - eqBox.x), Math.round(eqAfter.y - eqBox.y)], (v) => Math.abs(v[0] - 80) < 6 && Math.abs(v[1] - 40) < 6, 'about 80 right, 40 down');
await page.click('#tabs button:has-text("Items")');
await page.waitForTimeout(200);
check('and it is not material: nothing on the list', await page.locator('#tab-body').innerText(), (v) => !/PUMP|EQUIPMENT/.test(v), 'no list line');
await page.click('#print');
await page.waitForTimeout(300);
await page.click('[data-x="preview"]');
await page.waitForTimeout(500);
check('but it is on the printed sheet', `${await page.locator('.sheet-preview .equip-box').count()} ${(await page.locator('.sheet-preview').innerText()).includes('P-101 PUMP')}`, (v) => v === '1 true', '1 true');
await page.click('.dialog [data-close]');
await page.waitForTimeout(200);
await page.click('#tabs button:has-text("Route")');
await page.waitForTimeout(200);
await page.locator('#canvas [data-equipment]').click({ force: true });
await page.waitForTimeout(200);

// "There is no way to carry on drawing after the equipment" (2026-09-23):
// what goes in one side comes out the other. The box offers a start on its
// far side, and the box's own touch target sits under the pipe and its
// points, so the point it stands on can still be picked.
check('the picked box offers a start on its far side', `${await page.locator('#hud-equip-draw').count()} ${await page.locator('#tab-body [data-a="equip-draw"]').count()}`, (v) => v === '1 1', '1 1');
await page.click('#tab-body [data-a="equip-draw"]');
await page.waitForTimeout(300);
check('a point is put on the far side, and the pencil armed there', `${(await nodesAt()).some((p) => p[1] === 5000 && p[2] === 0)} ${(await page.locator('#hud').innerText()).includes('drawing')}`, (v) => v === 'true true', 'true true');
await page.click('#tabs button:has-text("Command")');
await page.fill('#command-text', 'E 1000');
await page.click('[data-a="run-commands"]');
await page.waitForTimeout(400);
await page.keyboard.press('Escape');
await page.click('#tabs button:has-text("Route")');
await page.waitForTimeout(200);
check('and the pipe drawn from it is a line of its own beyond the box', `${await runCount()} ${(await nodesAt()).some((p) => p[1] === 6000)}`, (v) => v === '2 true', '2 true');
// "The flange after the equipment starts far off and I cannot bring it in"
// (2026-09-24): the line drawn on from the far side goes with the box —
// made shorter, the line comes in with its far face.
await page.locator('#canvas [data-equipment]').click({ force: true });
await page.waitForTimeout(200);
await page.fill('#tab-body [data-f="length"]', '600');
await page.keyboard.press('Tab');
await page.waitForTimeout(300);
check('the box made shorter, the line beyond comes in with it', `${(await nodesAt()).some((p) => p[1] === 3600)} ${(await nodesAt()).some((p) => p[1] === 4600)} ${(await nodesAt()).some((p) => p[1] === 5000 || p[1] === 6000)}`, (v) => v === 'true true false', 'starts at 3600, ends at 4600');
// Still picked from its panel: the line beyond now lies across its middle.
if ((await page.locator('#tab-body [data-a="delete-equipment"]').count()) === 0) {
  await page.locator('#canvas [data-equipment]').click({ force: true });
  await page.waitForTimeout(200);
}
await page.click('#tab-body [data-a="delete-equipment"]');
await page.waitForTimeout(300);
check('deleted from its panel', await page.locator('#canvas .equip-box').count(), (v) => v === 0, '0');

/* ---------------------------------------------------------------- Tidy */

// "A button that arranges the dimension lines, weld numbers and item
// numbers so no line or balloon clashes, neatly, as close to the drawing
// as it can" (2026-09-23). Tidy lays them all out in one step (one undo),
// saved as ordinary drags; pieces of one run keep one row.
{
  await startNewDrawing();
  await page.click('[data-a="load-sample"]');
  await page.waitForTimeout(500);
  await page.click('#fit');
  await page.waitForTimeout(300);
  const clashes = () => page.evaluate(() => {
    const boxes = [...document.querySelectorAll('#canvas .weld-box, #canvas .balloon-ring, #canvas .pipe-letter-box')].map((e) => e.getBoundingClientRect());
    const figures = [...document.querySelectorAll('#canvas .dim-text')].map((e) => e.getBoundingClientRect());
    const over = (a, b) => a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1;
    let n = 0;
    for (let i = 0; i < boxes.length; i += 1) for (let j = i + 1; j < boxes.length; j += 1) if (over(boxes[i], boxes[j])) n += 1;
    for (const f of figures) {
      const c = { x: (f.left + f.right) / 2, y: (f.top + f.bottom) / 2 };
      for (const b of boxes) if (c.x > b.left && c.x < b.right && c.y > b.top && c.y < b.bottom) n += 1;
    }
    return n;
  });
  const beforeTidy = await drawingNow();
  await page.click('#tidy');
  await page.waitForTimeout(400);
  await page.click('#fit');
  await page.waitForTimeout(300);
  const tidied = await drawingNow();
  check('Tidy places every dimension, weld number and balloon', `${Object.keys(tidied.dimOverrides ?? {}).length > 0} ${Object.values(tidied.weldOverrides ?? {}).filter((w) => w.tag).length} ${Object.keys(tidied.balloons ?? {}).length}`, (v) => v === 'true 13 6', 'true 13 6');
  check('and nothing sits on anything else', await clashes(), (v) => v === 0, '0 clashes');
  const firstRun = tidied.runs[0].id;
  const rowOffsets = Object.entries(tidied.dimOverrides).filter(([k]) => k.startsWith(`${firstRun}:`)).map(([, o]) => Math.abs(o.offset).toFixed(3));
  check('the pieces of one run keep one row', `${rowOffsets.length > 1} ${new Set(rowOffsets).size}`, (v) => v === 'true 1', 'true 1');
  await page.click('#undo');
  await page.waitForTimeout(300);
  const undone = await drawingNow();
  check('one Undo puts everything back', JSON.stringify([undone.dimOverrides ?? {}, undone.weldOverrides ?? {}, undone.itemOverrides ?? {}, undone.balloons ?? {}]), (v) => v === JSON.stringify([beforeTidy.dimOverrides ?? {}, beforeTidy.weldOverrides ?? {}, beforeTidy.itemOverrides ?? {}, beforeTidy.balloons ?? {}]), 'as before');
  await page.click('#redo');
  await page.waitForTimeout(300);
  await page.click('#print');
  await page.waitForTimeout(250);
  await page.click('[data-x="preview"]');
  await page.waitForTimeout(600);
  const sheetClashes = await page.evaluate(() => {
    const boxes = [...document.querySelectorAll('.sheet-preview .weld-box, .sheet-preview .balloon-ring, .sheet-preview .pipe-letter-box')].map((e) => e.getBoundingClientRect());
    const over = (a, b) => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
    let n = 0;
    for (let i = 0; i < boxes.length; i += 1) for (let j = i + 1; j < boxes.length; j += 1) if (over(boxes[i], boxes[j])) n += 1;
    return `${boxes.length > 10} ${n}`;
  });
  check('clear of each other on the printed sheet too', sheetClashes, (v) => v === 'true 0', 'true 0');
  await page.click('.dialog [data-close]');
  await page.waitForTimeout(200);
}

/* ------------------------------------ the sheet in the screen's proportions */

// "On screen the drawing looks good, printed the pipe comes out stretched;
// improve it or let me change the pipe's size in the view" (2026-09-24).
// The sheet keeps the screen's symbols-to-pipe proportion, the View menu's
// Symbols sets it for both, and the whole drawing, lettering and all, is
// fitted inside the frame.
{
  await startNewDrawing();
  await page.click('[data-a="load-sample"]');
  await page.waitForTimeout(500);
  await inViewMenu(() => page.selectOption('#opt-symbols', '22'));
  await page.waitForTimeout(300);
  check('View → Symbols sets the drawing\'s symbol size', (await drawingNow()).options.sheetScale, (v) => v === 22, '22 (147%)');
  const proportion = (sel) => page.evaluate((sel) => {
    const root = document.querySelector(sel);
    const box = root.querySelector('.weld-box').getBoundingClientRect();
    const pipes = [...root.querySelectorAll('line.pipe')].map((l) => l.getBoundingClientRect()).map((r) => Math.hypot(r.width, r.height));
    return box.height / Math.max(...pipes);
  }, sel);
  const onScreen = await proportion('#canvas');
  await page.click('#print');
  await page.waitForTimeout(250);
  check('the print dialog shows the same size', await page.locator('#sheet-scale').inputValue(), (v) => v === '22', '22');
  await page.click('[data-x="preview"]');
  await page.waitForTimeout(700);
  const onSheet = await proportion('.sheet-preview');
  check('the sheet has the symbols against the pipe as on screen', onSheet / onScreen, (v) => Math.abs(v - 1) < 0.03, 'within 3%');
  const inFrame = await page.evaluate(() => {
    const svg = document.querySelector('.sheet-preview svg');
    const frame = svg.querySelector('.frame').getBoundingClientRect();
    const divider = [...svg.querySelectorAll('.frame')][1].getBoundingClientRect();
    const labels = [...svg.querySelectorAll('.weld-box, .balloon-ring, .pipe-letter-box, .dim-text, .pipe')].map((e) => e.getBoundingClientRect());
    return labels.filter((r) => r.left < frame.left || r.top < frame.top || r.bottom > frame.bottom || r.right > divider.left).length;
  });
  check('and all of the drawing sits inside the frame', inFrame, (v) => v === 0, '0 outside');
  await page.click('.dialog [data-close]');
  await page.waitForTimeout(200);
  await inViewMenu(() => page.selectOption('#opt-symbols', '15'));
  await page.waitForTimeout(200);
}

/* ------------------------------ moving an item keeps the line's length */

// "Moving the olet along the pipe changes the pipe's length and stretches
// it; I should be able to move it along an existing line, within limits,
// without its length changing — and not only olets, any item put in a line
// or on its end" (2026-09-24). Not to scale, each step of a drag added to
// the drawn line, and putting an olet into a long run drew it twice as
// long. To scale, the point moves between the ends and stops at the items
// either side; items stay where they are.
{
  const dragNodeTo = async (id, toward, share) => {
    const b = await page.locator(`#canvas circle.hit-dot[data-node="${id}"]`).boundingBox();
    const e = await page.locator(`#canvas circle.hit-dot[data-node="${toward}"]`).boundingBox();
    const from = { x: b.x + b.width / 2, y: b.y + b.height / 2 };
    const to = { x: e.x + e.width / 2, y: e.y + e.height / 2 };
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + (to.x - from.x) * share, from.y + (to.y - from.y) * share, { steps: 12 });
    await page.mouse.up();
    await page.waitForTimeout(400);
  };
  const dotAt = (id) => page.evaluate((id) => {
    const c = document.querySelector(`#canvas circle.hit-dot[data-node="${id}"]`);
    return [Math.round(Number(c.getAttribute('cx'))), Math.round(Number(c.getAttribute('cy')))].join(',');
  }, id);
  const addOlet = async () => {
    const runId = (await drawingNow()).runs[0].id;
    const runEl = page.locator(`#canvas [data-run="${runId}"]`).first();
    await runEl.dispatchEvent('pointerdown', { bubbles: true, pointerId: 9, pointerType: 'mouse', button: 0, isPrimary: true });
    await runEl.dispatchEvent('pointerup', { bubbles: true, pointerId: 9, pointerType: 'mouse', button: 0, isPrimary: true });
    await page.waitForTimeout(300);
    await page.locator('.tool[data-olet="BW"]').click();
    await page.waitForTimeout(300);
    await page.click('.dialog [data-confirm]');
    await page.waitForTimeout(400);
    await page.keyboard.press('Escape');
    return (await drawingNow()).nodes.find((n) => n.fittingOverride === 'OLET').id;
  };

  await routeLine('6"\nSTD\nORIGIN 0 0 0\nEND FLG\nE 3000\nEND FLG');
  await inViewMenu(() => page.click('#opt-schematic'));
  await page.waitForTimeout(300);
  const ends = await drawingNow();
  const [startId, endId] = [ends.runs[0].from, ends.runs[0].to];
  const endBefore = await dotAt(endId);
  const olet = await addOlet();
  check('not to scale, an olet put in does not draw the header longer', await dotAt(endId), (v) => v === endBefore, endBefore);
  await dragNodeTo(olet, startId, 0.8);
  const afterDrag = await drawingNow();
  check('dragged along it, the header is drawn no longer', await dotAt(endId), (v) => v === endBefore, endBefore);
  check('its true length stays too', afterDrag.nodes.find((n) => n.id === endId).pos.e, (v) => v === 3000, '3000');
  check('the olet moved on the drawing', await dotAt(olet), (v) => v !== endBefore, 'moved');
  const oletDim = await page.evaluate(([id, startId]) => {
    const hit = document.querySelector('#canvas [data-dim^="hdr:"][data-dim$=":0"]');
    const dot = document.querySelector(`#canvas circle.hit-dot[data-node="${id}"]`);
    const start = document.querySelector(`#canvas circle.hit-dot[data-node="${startId}"]`);
    if (!hit || !dot || !start) return 'missing';
    // The figure, taken along the line, sits half way from the start to the
    // olet as drawn (it stands off the line, so only the part along counts).
    const p = (el) => ({ x: Number(el.getAttribute('cx')), y: Number(el.getAttribute('cy')) });
    const [f, o, a] = [p(hit), p(dot), p(start)];
    const t = ((f.x - a.x) * (o.x - a.x) + (f.y - a.y) * (o.y - a.y)) / ((o.x - a.x) ** 2 + (o.y - a.y) ** 2);
    return Math.abs(t - 0.5) < 0.1 ? 'half way to the olet' : `at ${t.toFixed(2)} of the way`;
  }, [olet, startId]);
  check('and its dimension ends on it where it is drawn', oletDim, (v) => v === 'half way to the olet', 'half way to the olet');
  // "Still stretches, one way, a few times, then stops" (2026-09-24): at
  // its limit the short side came back a hair under the floor and was
  // drawn at its whole length. Pushed to either end again and again, the
  // two sides still add up to what the header was drawn.
  const drawnSum = async () => {
    const dr = await drawingNow();
    return dr.runs.filter((r) => r.from === olet || r.to === olet).reduce((sum, r) => sum + (r.visual ?? 0), 0);
  };
  const sumBefore = await drawnSum();
  for (const toward of [endId, endId, endId, startId, startId, startId, endId]) await dragNodeTo(olet, toward, 0.95);
  check('pushed to either end again and again, it never stretches', Math.round((await drawnSum()) * 10) / 10, (v) => v === Math.round(sumBefore * 10) / 10, `${Math.round(sumBefore * 10) / 10}`);
  // Zoomed out, the handle on the picked header's end lies over an olet
  // beside it: the olet is what the pen meant, not the handle.
  for (let i = 0; i < 12; i += 1) {
    const [o, e] = [await page.locator(`#canvas circle.hit-dot[data-node="${olet}"]`).boundingBox(), await page.locator(`#canvas circle.hit-dot[data-node="${endId}"]`).boundingBox()];
    if (Math.hypot(o.x - e.x, o.y - e.y) < 14) break;
    const c = await page.locator('#canvas').boundingBox();
    await page.mouse.move(e.x + e.width / 2, e.y + e.height / 2);
    await page.mouse.wheel(0, 240);
    // The sheet is drawn afresh once the wheel has stopped (140 ms).
    await page.waitForTimeout(250);
    if (c.width < 0) break;
  }
  const headerRun = (await drawingNow()).runs.find((r) => r.from === olet || r.to === olet).id;
  const headerEl = page.locator(`#canvas [data-run="${headerRun}"]`).first();
  await headerEl.dispatchEvent('pointerdown', { bubbles: true, pointerId: 9, pointerType: 'mouse', button: 0, isPrimary: true });
  await headerEl.dispatchEvent('pointerup', { bubbles: true, pointerId: 9, pointerType: 'mouse', button: 0, isPrimary: true });
  await page.waitForTimeout(300);
  const handles = await page.locator('#canvas circle.hit-dot[data-run-end]').count();
  const sumPicked = await drawnSum();
  await dragNodeTo(olet, startId, 0.5);
  check('with the header picked and its handle over the olet, dragging the olet does not stretch it', `${handles > 0} ${Math.round((await drawnSum()) * 10) / 10}`, (v) => v === `true ${Math.round(sumPicked * 10) / 10}`, `true ${Math.round(sumPicked * 10) / 10}`);
  await page.click('#fit');
  await page.waitForTimeout(300);
  // A header stretched before this was fixed is drawn at its own length
  // again from its panel, the olet keeping its share of it.
  await page.evaluate(([runId]) => {
    const d = JSON.parse(localStorage.getItem('iso-draw.drawing.v1'));
    d.runs.find((r) => r.id === runId).visual = 9000;
    localStorage.setItem('iso-draw.drawing.v1', JSON.stringify(d));
  }, [headerRun]);
  await page.reload();
  await page.waitForTimeout(600);
  const stretched = page.locator(`#canvas [data-run="${headerRun}"]`).first();
  await stretched.dispatchEvent('pointerdown', { bubbles: true, pointerId: 9, pointerType: 'mouse', button: 0, isPrimary: true });
  await stretched.dispatchEvent('pointerup', { bubbles: true, pointerId: 9, pointerType: 'mouse', button: 0, isPrimary: true });
  await page.waitForTimeout(300);
  check('a stretched header offers to be drawn at its own length', await page.locator('#tab-body [data-a="drawn-reset"]').count(), (v) => v === 1, '1');
  await page.click('#tab-body [data-a="drawn-reset"]');
  await page.waitForTimeout(300);
  const reset = await drawingNow();
  check('and is: 3000 drawn 1500, shared as the olet shares the true length', reset.runs.filter((r) => r.from === olet || r.to === olet).map((r) => Math.round(r.visual)).join(' + '), (v) => v === '750 + 750', '750 + 750');
  await inViewMenu(() => page.click('#opt-schematic'));
  await page.waitForTimeout(300);

  await routeLine('6"\nSTD\nORIGIN 0 0 0\nEND FLG\nE 3000\n+BALL 600\n+BALL 2400\nEND FLG');
  const valved = await drawingNow();
  const [vStart, vEnd] = [valved.runs[0].from, valved.runs[0].to];
  const olet2 = await addOlet();
  await page.click('#fit');
  await page.waitForTimeout(300);
  await dragNodeTo(olet2, vStart, 0.9);
  const slid = await drawingNow();
  const oletE = slid.nodes.find((n) => n.id === olet2).pos.e;
  check('to scale, the olet slides but stops at the valve before it', oletE, (v) => v > 600 && v < 1500, 'between the valve at 600 and 1500');
  check('the line keeps its length', slid.nodes.find((n) => n.id === vEnd).pos.e, (v) => v === 3000, '3000');
  const valveAt = slid.runs.flatMap((r) => r.inline.map((c) => (slid.nodes.find((n) => n.id === r.from).pos.e + c.offset))).map((x) => Math.round(x)).sort((a, b) => a - b).join(' ');
  check('and the valves stay where they were', valveAt, (v) => v === '600 2400', '600 2400');

  // A valve slides between its neighbours, never through one.
  await routeLine('6"\nSTD\nORIGIN 0 0 0\nE 3000\n+BALL 1000\n+BALL 2000');
  await page.click('#fit');
  await page.waitForTimeout(300);
  const twoValves = await drawingNow();
  const firstValve = twoValves.runs[0].inline.find((c) => c.offset === 1000).id;
  const vb = await page.locator(`#canvas circle.hit-dot[data-component="${firstValve}"]`).boundingBox();
  const lineEnd = await page.locator(`#canvas circle.hit-dot[data-node="${twoValves.runs[0].to}"]`).boundingBox();
  await page.mouse.move(vb.x + vb.width / 2, vb.y + vb.height / 2);
  await page.mouse.down();
  await page.mouse.move(lineEnd.x + lineEnd.width / 2, lineEnd.y + lineEnd.height / 2, { steps: 12 });
  await page.mouse.up();
  await page.waitForTimeout(400);
  const valvesNow = (await drawingNow()).runs[0].inline.map((c) => c.offset).sort((a, b) => a - b);
  check('a valve dragged past another stops against it', valvesNow, (v) => v.length === 2 && v[0] > 1000 && v[0] < 2000 && v[1] === 2000, 'the first between 1000 and 2000, the second at 2000');
}

/* --------------------------------------------- the stamp on the printed sheet */

// "I want to switch the printed sheet between AS MADE, FOR APPROVAL and
// APPROVED FOR CONSTRUCTION" (2026-09-24). Chosen in the Title tab or the
// print dialog, kept with the drawing, printed in the stamp box.
{
  await startNewDrawing();
  await page.click('[data-a="load-sample"]');
  await page.waitForTimeout(500);
  await page.click('#tabs button:has-text("Title")');
  await page.waitForTimeout(200);
  check('the Title tab offers the three stamps, AS MADE first', await page.locator('#tab-body [data-meta="stamp"] option').allInnerTexts(), (v) => v.join('|') === 'AS MADE|FOR APPROVAL|APPROVED FOR CONSTRUCTION', 'AS MADE | FOR APPROVAL | APPROVED FOR CONSTRUCTION');
  await page.selectOption('#tab-body [data-meta="stamp"]', 'FOR APPROVAL');
  await page.waitForTimeout(300);
  check('picked, it is kept with the drawing', (await drawingNow()).meta.stamp, (v) => v === 'FOR APPROVAL', 'FOR APPROVAL');
  const stampOnSheet = async () => {
    await page.click('[data-x="preview"]');
    await page.waitForTimeout(600);
    const out = await page.evaluate(() => {
      const svg = document.querySelector('.sheet-preview svg');
      const t = svg.querySelector('.stamp-text');
      const box = svg.querySelector('rect.stamp').getBoundingClientRect();
      const r = t.getBoundingClientRect();
      return { text: t.textContent, inside: r.left >= box.left && r.right <= box.right && r.top >= box.top && r.bottom <= box.bottom };
    });
    await page.click('.dialog [data-close]');
    await page.waitForTimeout(250);
    return out;
  };
  await page.click('#print');
  await page.waitForTimeout(250);
  check('the print dialog shows it too', await page.locator('#sheet-stamp').inputValue(), (v) => v === 'FOR APPROVAL', 'FOR APPROVAL');
  const approval = await stampOnSheet();
  check('and the sheet is stamped FOR APPROVAL', approval.text, (v) => v === 'FOR APPROVAL', 'FOR APPROVAL');
  await page.click('#print');
  await page.waitForTimeout(250);
  await page.selectOption('#sheet-stamp', 'APPROVED FOR CONSTRUCTION');
  await page.waitForTimeout(250);
  await page.selectOption('#sheet-size', 'A4');
  const afc = await stampOnSheet();
  check('changed in the print dialog, the A4 sheet reads APPROVED FOR CONSTRUCTION inside its box', `${afc.text} ${afc.inside}`, (v) => v === 'APPROVED FOR CONSTRUCTION true', 'APPROVED FOR CONSTRUCTION true');
  await page.click('#print');
  await page.waitForTimeout(250);
  await page.selectOption('#sheet-stamp', 'AS MADE');
  await page.waitForTimeout(250);
  await page.click('[data-x="close"]');
  await page.waitForTimeout(200);
  check('AS MADE again leaves no stamp stored: the default', (await drawingNow()).meta.stamp, (v) => v === undefined, 'undefined');
  await page.click('#tabs button:has-text("Route")');
  await page.waitForTimeout(150);
}

/* --------------------------------------------- his own notes on the sheet */

// "Move the text away (from the line), and let me write notes into the
// sheet where I marked" (2026-09-26): the notes were set on the column's
// rule and lost their first letter; his notes, typed in the Title tab or
// the print dialog, go above the sheet's own, in capitals, wrapped.
{
  await page.click('#tabs button:has-text("Title")');
  await page.waitForTimeout(200);
  await page.fill('#tab-body [data-meta="notes"]', 'Hydrotest at 15 bar.\nPaint primer and two coats RAL 1023 after pickling and passivation of every stainless weld on the skid.');
  await page.dispatchEvent('#tab-body [data-meta="notes"]', 'change');
  await page.waitForTimeout(300);
  check('typed, the notes are kept with the drawing', (await drawingNow()).meta.notes, (v) => /^Hydrotest at 15 bar\./.test(v ?? ''), 'Hydrotest at 15 bar. …');
  await page.click('#print');
  await page.waitForTimeout(250);
  check('the print dialog shows them too', await page.inputValue('#sheet-notes'), (v) => /^Hydrotest/.test(v), 'Hydrotest …');
  await page.click('[data-x="preview"]');
  await page.waitForTimeout(600);
  const notes = await page.evaluate(() => {
    const svg = document.querySelector('.sheet-preview svg');
    const divider = svg.querySelector('line.frame');
    const dx = Number(divider.getAttribute('x1'));
    const lines = [...svg.querySelectorAll('text.note-text')];
    return { texts: lines.map((t) => t.textContent), clear: lines.every((t) => Number(t.getAttribute('x')) > dx + 0.5) };
  });
  check('on the sheet: his notes first, in capitals, wrapped, then the sheet\'s own', `${notes.texts[0]} | ${notes.texts.length} | ${notes.texts.at(-3)}`, (v) => v.startsWith('HYDROTEST AT 15 BAR. | ') && Number(v.split(' | ')[1]) >= 6 && v.endsWith('| ALL DIMENSIONS IN MILLIMETRES.'), 'HYDROTEST first, 6 lines or more, then ALL DIMENSIONS');
  check('every note clear of the column\'s rule', notes.clear, (v) => v === true, 'true');
  await page.click('.dialog [data-close]');
  await page.waitForTimeout(250);
  await page.click('#tabs button:has-text("Route")');
  await page.waitForTimeout(150);
}

/* ------------------------------ joining two ends of one line; a threaded line */

// "I marked the point but cannot join the two lines" (2026-09-24): the two
// open ends were on one piece (both off the same header), where tapping the
// other end only moved the pencil. Join to another end does it, any piece;
// two ends in the same place become one point. And "the elbow is BW though
// the line is threaded": a line drawn from a threadolet takes its joint,
// and each point's joint can still be set on its own.
{
  const N = (id, e, n, u, extra = {}) => ({ id, pos: { e, n, u }, ...extra });
  const R = (id, from, to, dn) => ({ id, from, to, dn, schedule: 'SCH40', inline: [] });
  const sheet = (endN, up = 430, branchUp = 430) => ({
    version: 1,
    meta: { project: 'JOIN TEST', lineNumber: '', drawingNo: '', sheet: '1 of 1', revision: '0', date: '2026-09-24', drawnBy: '' },
    options: { snap: 10, scale: 0.06, schematic: false, schematicLength: 1500, showDimensions: true, showWelds: true, showItems: true, showNodeLabels: true, showGrid: true, northRotation: 0, joint: 'BW', pipeSchedule: 'SCH40', fittingThickness: 'STD', sheetScale: 15 },
    nodes: [N('A', 0, 0, 0), N('B', 0, 3000, 0), N('O1', 0, 1000, 0, { fittingOverride: 'OLET', joint: 'THD', olets: [{ dir: 'U', dn: 'DN80' }] }), N('O2', 0, 2000, 0, { fittingOverride: 'OLET', joint: 'THD', olets: [{ dir: 'U', dn: 'DN15' }] }), N('T1', 0, 1000, branchUp), N('E1', 0, 2000, up), N('G', 0, endN, up)],
    runs: [R('r1', 'A', 'O1', 'DN80'), R('r2', 'O1', 'O2', 'DN80'), R('r3', 'O2', 'B', 'DN80'), R('rh', 'O1', 'T1', 'DN80'), R('rv', 'O2', 'E1', 'DN15'), R('rg', 'E1', 'G', 'DN15')],
    id: 'djointest',
  });
  const load = async (d) => {
    await page.evaluate((j) => localStorage.setItem('iso-draw.drawing.v1', j), JSON.stringify(d));
    await page.reload();
    await page.waitForTimeout(700);
    await page.click('#fit');
    await page.waitForTimeout(300);
  };
  await load(sheet(1300));
  await tapNode('E1');
  check('the elbow on the threadolet\'s line is threaded, on its own', await page.locator('#tab-body [data-f="joint"] option:checked').innerText(), (v) => /^Automatic — Threaded/.test(v), 'Automatic — Threaded, as its line from the threadolet');
  await page.click('#tabs button:has-text("Welds")');
  await page.waitForTimeout(200);
  check('so it has no weld numbers: only the two header welds are', (await page.locator('#tab-body table tbody tr').allInnerTexts()).filter((r) => /\tBW\t/.test(r)).length, (v) => v === 2, '2');
  await page.click('#tabs button:has-text("Route")');
  await page.waitForTimeout(200);
  await tapNode('E1');
  await page.selectOption('#tab-body [data-f="joint"]', 'BW');
  await page.waitForTimeout(300);
  await page.click('#tabs button:has-text("Welds")');
  await page.waitForTimeout(200);
  check('set on its own, that elbow is butt welded after all', (await page.locator('#tab-body table tbody tr').allInnerTexts()).filter((r) => /90 ELBOW/.test(r)).length, (v) => v === 2, '2 elbow welds');
  await page.click('#tabs button:has-text("Route")');
  await page.waitForTimeout(200);
  await tapNode('G');
  check('an open end offers to be joined to another', `${await page.locator('#hud-join').count()} ${await page.locator('#tab-body [data-a="join-from"]').count()}`, (v) => v === '1 1', '1 1');
  await page.click('#hud-join');
  await page.waitForTimeout(200);
  // The end tapped is merged into the join on the pen going down, so the
  // pen comes up on the canvas.
  const tapGone = async (id) => {
    const el = page.locator(`#canvas circle.hit-dot[data-node="${id}"]`);
    const b = await el.boundingBox();
    const at = { bubbles: true, pointerId: 7, pointerType: 'mouse', button: 0, clientX: b.x + b.width / 2, clientY: b.y + b.height / 2, isPrimary: true };
    await el.dispatchEvent('pointerdown', at);
    await page.waitForTimeout(80);
    await page.locator('#canvas').dispatchEvent('pointerup', at);
    await page.waitForTimeout(300);
  };
  await tapGone('T1');
  const joined = await drawingNow();
  const gJoined = joined.nodes.find((n) => n.id === 'G');
  check('joined to the other end of the same line: carried on to it, one elbow at the corner', `${joined.runs.length} ${joined.nodes.some((n) => n.id === 'T1')} ${gJoined ? [gJoined.pos.n, gJoined.pos.u].join(',') : 'gone'}`, (v) => v === '6 false 1000,430', '6 runs, T1 merged, corner at N 1000 U 430');
  await load(sheet(1000));
  await tapNode('G');
  await page.click('#hud-join');
  await page.waitForTimeout(200);
  await tapNode('G');
  const merged = await drawingNow();
  check('two ends in the same place become one point', `${merged.nodes.length} ${merged.runs.length} ${merged.runs.filter((r) => r.from === 'G' || r.to === 'G').length}`, (v) => v === '6 6 2', '6 points, 6 runs, 2 at the corner');
  // His sheet: the branch up 430, the other line at 440 ending 10 mm past
  // it. Their lines cross; both ends are carried to the crossing and meet
  // in one elbow, with no new pipe.
  await load(sheet(1010, 440, 430));
  await tapNode('G');
  await page.click('#hud-join');
  await page.waitForTimeout(200);
  await tapGone('T1');
  const crossed = await drawingNow();
  const g = crossed.nodes.find((n) => n.id === 'G');
  check('two lines ending short of each other meet at their corner, no new pipe', `${crossed.runs.length} ${crossed.nodes.some((n) => n.id === 'T1')} ${g ? [g.pos.n, g.pos.u].join(',') : 'gone'}`, (v) => v === '6 false 1000,440', '6 runs, T1 merged, corner at N 1000 U 440');
}

/* ----------------------------------------- socket weld and threaded valves */

// "Add two more valves, socket and threaded, behaving like an item of that
// kind" (2026-09-24): Ball SW is socket welded to the pipe, two SW welds;
// Ball Thd is screwed on, marked but no weld; each is named on the list
// the way fittings of that kind are.
{
  await routeLine('2"\nSTD\nORIGIN 0 0 0\nE 3000\nN 1500');
  check('the palette has Ball SW and Ball Thd', await page.locator('.tool[data-ends]').allInnerTexts(), (v) => v.map((t) => t.trim()).join('|') === 'Ball SW|Ball Thd', 'Ball SW | Ball Thd');
  const pickRun = async (i) => {
    const id = (await drawingNow()).runs[i].id;
    const el = page.locator(`#canvas [data-run="${id}"]`).first();
    await el.dispatchEvent('pointerdown', { bubbles: true, pointerId: 9, pointerType: 'mouse', button: 0, isPrimary: true });
    await el.dispatchEvent('pointerup', { bubbles: true, pointerId: 9, pointerType: 'mouse', button: 0, isPrimary: true });
    await page.waitForTimeout(250);
  };
  await pickRun(0);
  await page.click('.tool[data-ends="SW"]');
  await page.waitForTimeout(300);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(150);
  await pickRun(1);
  await page.click('.tool[data-ends="THD"]');
  await page.waitForTimeout(300);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(150);
  check('each goes in with its ends set', (await drawingNow()).runs.map((r) => r.inline.map((c) => `${c.kind}:${c.ends}`).join()).join(' '), (v) => v === 'BALL:SW BALL:THD', 'BALL:SW BALL:THD');
  await page.click('#tabs button:has-text("Items")');
  await page.waitForTimeout(200);
  const itemsText = await page.locator('#tab-body').innerText();
  check('named on the list like fittings of their kind', `${itemsText.includes('BALL VALVE SW 3000#')} ${itemsText.includes("BALL VALVE SCR'D 3000#")}`, (v) => v === 'true true', 'BALL VALVE SW 3000# and BALL VALVE SCR\'D 3000#');
  await page.click('#tabs button:has-text("Welds")');
  await page.waitForTimeout(200);
  const rows = await page.locator('#tab-body table tbody tr').allInnerTexts();
  check('the socket weld valve has two SW welds, the threaded one none', `${rows.filter((r) => /\tSW\t.*BALL VALVE/.test(r)).length} ${rows.filter((r) => /BALL VALVE/.test(r)).length}`, (v) => v === '2 2', '2 2');
  await page.click('#tabs button:has-text("Route")');
  await page.waitForTimeout(150);
}

/* --------------------------------- welds numbered across the whole project */

// "Number every weld on every sheet of the project: three capital letters
// of the project, a space, the size, a point and a running number — HYF
// 1/2.1 is the first 1/2" weld, HYF 3.1 the first 3"" (2026-09-27).
{
  await startNewDrawing();
  await page.click('#tabs button:has-text("Title")');
  await page.fill('[data-meta="project"]', 'HILLEL YAFEH');
  await page.dispatchEvent('[data-meta="project"]', 'change');
  await page.waitForTimeout(200);
  await page.click('#tabs button:has-text("Command")');
  await page.fill('#command-text', '3"\nSTD\nORIGIN 0 0 0\nE 2000\nN 1000\nE 1000');
  await page.click('[data-a="run-commands"]');
  await page.waitForTimeout(600);
  await page.keyboard.press('Escape');
  await page.click('#tabs button:has-text("Welds")');
  await page.waitForTimeout(200);
  check('the Welds tab offers numbering across the project, with a code from its name', await page.locator('[data-f="weld-scheme"] option[value="project"]').innerText(), (v) => /HYF 3\.1, HYF 1\/2\.1/.test(v), 'HYF 3.1, HYF 1/2.1');
  await page.selectOption('[data-f="weld-scheme"]', 'project');
  await page.waitForTimeout(400);
  const numbersNow = async () => (await page.locator('#tab-body [data-weld-no]').evaluateAll((els) => els.map((e) => e.value)));
  check('sheet 1: the code, the size, a count per size', (await numbersNow()).join(' | '), (v) => v === 'HYF 3.1 | HYF 3.2 | HYF 3.3 | HYF 3.4', 'HYF 3.1 … HYF 3.4');
  await page.waitForTimeout(1000);
  await page.click('#tabs button:has-text("Projects")');
  await page.waitForTimeout(200);
  await page.click('[data-a="new-sheet"]');
  await page.waitForTimeout(1000);
  await page.click('#tabs button:has-text("Command")');
  await page.fill('#command-text', '3"\nSTD\nORIGIN 0 3000 0\nE 1000\nN 1000\n1/2"\nSCH80\nORIGIN 5000 3000 0\nE 1000\nN 1000');
  await page.click('[data-a="run-commands"]');
  await page.waitForTimeout(600);
  await page.keyboard.press('Escape');
  await page.click('#tabs button:has-text("Welds")');
  await page.waitForTimeout(300);
  check('the next sheet carries the numbering on', (await drawingNow()).meta.weldCode, (v) => v === 'HYF', 'HYF');
  check('sheet 2: 3" runs on from sheet 1, 1/2" starts at 1', (await numbersNow()).join(' | '), (v) => v === 'HYF 3.5 | HYF 3.6 | HYF 1/2.1 | HYF 1/2.2', 'HYF 3.5, HYF 3.6, HYF 1/2.1, HYF 1/2.2');

  // "I changed a weld number: every weld after it should change to follow,
  // by its size; the ones before it must not change" (2026-09-27).
  const typedNo = page.locator('#tab-body [data-weld-no]').nth(0);
  await typedNo.fill('HYF 3.20');
  await typedNo.dispatchEvent('change');
  await page.waitForTimeout(400);
  check('typed HYF 3.20: the next 3" weld runs on at 3.21, 1/2" untouched', (await numbersNow()).join(' | '), (v) => v === 'HYF 3.20 | HYF 3.21 | HYF 1/2.1 | HYF 1/2.2', 'HYF 3.20 | HYF 3.21 | HYF 1/2.1 | HYF 1/2.2');
  const laterNo = page.locator('#tab-body [data-weld-no]').nth(3);
  await laterNo.fill('HYF 1/2.7');
  await laterNo.dispatchEvent('change');
  await page.waitForTimeout(400);
  check('typed on the last 1/2" weld: the welds before it keep their numbers', (await numbersNow()).join(' | '), (v) => v === 'HYF 3.20 | HYF 3.21 | HYF 1/2.1 | HYF 1/2.7', 'HYF 3.20 | HYF 3.21 | HYF 1/2.1 | HYF 1/2.7');
  await page.waitForTimeout(1000);
  await page.click('#tabs button:has-text("Projects")');
  await page.waitForTimeout(200);
  await page.click('[data-a="new-sheet"]');
  await page.waitForTimeout(1000);
  await page.click('#tabs button:has-text("Command")');
  await page.fill('#command-text', '3"\nSTD\nORIGIN 0 6000 0\nE 1000\nN 1000\n1/2"\nSCH80\nORIGIN 5000 6000 0\nE 1000\nN 1000');
  await page.click('[data-a="run-commands"]');
  await page.waitForTimeout(600);
  await page.keyboard.press('Escape');
  await page.click('#tabs button:has-text("Welds")');
  await page.waitForTimeout(300);
  check('sheet 3 runs on from the numbers typed on sheet 2, size by size', (await numbersNow()).join(' | '), (v) => v === 'HYF 3.22 | HYF 3.23 | HYF 1/2.8 | HYF 1/2.9', 'HYF 3.22 | HYF 3.23 | HYF 1/2.8 | HYF 1/2.9');
  await page.click('#tabs button:has-text("Route")');
  await page.waitForTimeout(150);
}

/* ------------------------------------ a blind keeps its flange's weld */

// "Adding a blind flange takes away the weld between the flange and the
// pipe before it; the blind must not touch the flange's weld" (2026-09-27):
// the blind bolts to the flange already there, which stays, welded.
{
  const pickEnd = async () => {
    const end = (await drawingNow()).nodes.find((n) => n.terminal || (drawingNow && false)) ?? null;
    const d = await drawingNow();
    const id = end?.id ?? d.nodes.find((n) => d.runs.filter((r) => r.from === n.id || r.to === n.id).length === 1 && n.pos.e > 0)?.id;
    const el = page.locator(`#canvas circle.hit-dot[data-node="${id}"]`).first();
    await el.dispatchEvent('pointerdown', { bubbles: true, pointerId: 9, pointerType: 'mouse', button: 0, isPrimary: true });
    await el.dispatchEvent('pointerup', { bubbles: true, pointerId: 9, pointerType: 'mouse', button: 0, isPrimary: true });
    await page.waitForTimeout(250);
  };
  const weldRows = async () => {
    await page.click('#tabs button:has-text("Welds")');
    await page.waitForTimeout(200);
    const rows = (await page.locator('#tab-body table tbody tr').allInnerTexts()).map((r) => r.split('\t').slice(2, 4).join(' ')).join(' | ');
    await page.click('#tabs button:has-text("Items")');
    await page.waitForTimeout(200);
    const items = await page.locator('#tab-body').innerText();
    await page.click('#tabs button:has-text("Route")');
    await page.waitForTimeout(150);
    return `${rows} || ${/BLIND FLANGE/.test(items)} ${/WELD NECK FLANGE/.test(items)} ${/SOCKET WELD FLANGE/.test(items)}`;
  };
  await routeLine('3"\nSTD\nORIGIN 0 0 0\nE 2000\nEND FLG');
  await pickEnd();
  await page.click('.tool[data-kind="FLG_BLIND"]');
  await page.waitForTimeout(300);
  check('a blind on a weld neck end: the flange\'s weld stays, both on the list', await weldRows(), (v) => v === 'BW PIPE / WELD NECK FLANGE || true true false', 'BW PIPE / WELD NECK FLANGE; blind and weld neck listed');
  await routeLine('2"\nSTD\nORIGIN 0 0 0\nE 2000');
  await pickEnd();
  await page.click('.tool[data-kind="FLG_SW"]');
  await page.waitForTimeout(300);
  await pickEnd();
  await page.click('.tool[data-kind="FLG_BLIND"]');
  await page.waitForTimeout(300);
  check('a blind on a socket weld flange: its SW weld stays, the flange drawn and listed as SW', `${await weldRows()} ${(await drawingNow()).nodes.find((n) => n.terminal)?.terminal?.under}`, (v) => v === 'SW PIPE / SOCKET WELD FLANGE || true false true FLG_SW', 'SW PIPE / SOCKET WELD FLANGE; blind and SW flange; under FLG_SW');
}

/* ---------------------------------- the line in 3D, and its picture on the sheet */

// "Is there a way to see the pipe line in 3D? … and take a picture of it
// into the drawing, clearer for the shop" (2026-09-27).
{
  await routeLine('3"\nSTD\nORIGIN 0 0 0\nE 3000\n+BALL 800\n+BALLAIR 2200\nMARK t\nN 1500\nD 1200\nEND FLG\nGOTO t\nS 900\nEND CAP');
  await page.click('#tabs button:has-text("Welds")');
  await page.waitForTimeout(200);
  const welds = await page.locator('#tab-body [data-weld-no]').count();
  await page.click('#tabs button:has-text("Route")');
  await page.click('#view3d');
  await page.waitForTimeout(600);
  const drawn = await page.evaluate(() => {
    const c = document.querySelector('.v3d-canvas');
    return { w: c?.width ?? 0, gl: !!c?.getContext('webgl'), tags: document.querySelectorAll('.v3d-tag').length };
  });
  check('the 3D button opens the line as a model, weld numbers on it', `${drawn.gl} ${drawn.w > 100} ${drawn.tags}`, (v) => v === `true true ${welds}` && welds > 5, `true true ${welds} (every weld numbered)`);
  const firstTag = await page.locator('.v3d-tag').first().getAttribute('style');
  const stage = await page.locator('.v3d-canvas').boundingBox();
  await page.mouse.move(stage.x + 400, stage.y + 300);
  await page.mouse.down();
  await page.mouse.move(stage.x + 520, stage.y + 260, { steps: 6 });
  await page.mouse.up();
  await page.waitForTimeout(250);
  check('a drag turns it (the numbers go with it)', (await page.locator('.v3d-tag').first().getAttribute('style')) !== firstTag, (v) => v === true, 'moved');
  await page.uncheck('[data-f="v3d-welds"]');
  await page.waitForTimeout(150);
  check('the weld numbers can be put away', await page.locator('.v3d-tag').count(), (v) => v === 0, '0');
  await page.check('[data-f="v3d-welds"]');
  await page.click('[data-a="v3d-sheet"]');
  await page.waitForTimeout(250);
  const kept = (await drawingNow()).view3d;
  check('Put on sheet keeps the view with the drawing, turned as seen', `${!!kept} ${kept && Math.round(kept.az) !== -45} ${kept?.welds} ${kept?.size}`, (v) => v === 'true true true M', 'kept, turned, with welds, medium');
  check('and then offers to update it or take it off', `${await page.locator('[data-a="v3d-sheet"]').innerText()} | ${await page.locator('[data-a="v3d-off"]').isVisible()}`, (v) => v === 'Update on sheet | true', 'Update on sheet | true');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
  check('Escape closes the 3D view', await page.locator('.v3d-backdrop').count(), (v) => v === 0, '0');
  await page.click('#print');
  await page.waitForTimeout(250);
  await page.click('.dialog-backdrop [data-x="preview"]');
  await page.waitForTimeout(800);
  const picture = await page.evaluate(() => {
    const svg = document.querySelector('.sheet-preview svg');
    const img = svg?.querySelector('image.view3d-picture');
    if (!img) return null;
    const x = Number(img.getAttribute('x'));
    const y = Number(img.getAttribute('y'));
    const w = Number(img.getAttribute('width'));
    const h = Number(img.getAttribute('height'));
    // Nothing of the drawing under it: every pipe clear of the picture.
    const pipes = [...svg.querySelectorAll('.pipe')].map((p) => {
      const b = p.getBoundingClientRect();
      return b;
    });
    const r = img.getBoundingClientRect();
    const under = pipes.filter((b) => b.right > r.left + 1 && b.left < r.right - 1 && b.bottom > r.top + 1 && b.top < r.bottom - 1).length;
    return { png: (img.getAttribute('href') || '').startsWith('data:image/png'), w, h, x, y, under, caption: svg.textContent.includes('3D VIEW') };
  });
  check('the sheet carries the 3D picture in a box of its own, clear of the drawing', picture && `${picture.png} ${picture.caption} ${picture.w > 60} ${picture.under}`, (v) => v === 'true true true 0', 'true true true 0');
  await page.click('.dialog [data-close]');
  await page.waitForTimeout(200);
  await page.click('#print');
  await page.waitForTimeout(250);
  const [pdf3d] = await Promise.all([page.waitForEvent('download', { timeout: 60000 }), page.click('.dialog-backdrop [data-x="pdf"]')]);
  const pdfBytes = await readFile(await pdf3d.path());
  check('and the PDF sheet is made with it', `${(pdfBytes.toString('latin1').match(/\/Type\s*\/Page[^s]/g) || []).length} ${pdfBytes.length > 20000}`, (v) => v === '1 true', '1 true');
  await page.click('#view3d');
  await page.waitForTimeout(400);
  await page.click('[data-a="v3d-off"]');
  await page.waitForTimeout(200);
  check('Take off sheet takes the picture off', (await drawingNow()).view3d, (v) => v === undefined, 'undefined');
  await page.click('[data-a="v3d-close"]');
  await page.waitForTimeout(150);
}

/* --------------------------- a regulator, a filter and a relief valve */

// "Is there a mark for a regulator? … add it with the sensing line", then
// "find me a mark for a filter too and add it to the palette", "and a
// relief valve" (2026-09-27).
{
  check('the palette has Regulator, Filter and Relief with the valves', await page.locator('.tool[data-kind="REGULATOR"], .tool[data-kind="FILTER"], .tool[data-kind="RELIEF"]').allInnerTexts(), (v) => v.map((t) => t.trim()).join('|') === 'Regulator|Filter|Relief', 'Regulator | Filter | Relief');
  await routeLine('3"\nSTD\nORIGIN 0 0 0\nE 4000\n+FILTER 900\n+REG 2600\nMARK t\nE 1000\nEND FLG\nGOTO t\nU 700');
  const d = await drawingNow();
  const top = d.nodes.find((n) => n.pos.u > 600);
  const pick = async (sel) => {
    const el = page.locator(sel).first();
    await el.dispatchEvent('pointerdown', { bubbles: true, pointerId: 9, pointerType: 'mouse', button: 0, isPrimary: true });
    await el.dispatchEvent('pointerup', { bubbles: true, pointerId: 9, pointerType: 'mouse', button: 0, isPrimary: true });
    await page.waitForTimeout(250);
  };
  await pick(`#canvas circle.hit-dot[data-node="${top.id}"]`);
  await page.click('.tool[data-kind="RELIEF"]');
  await page.waitForTimeout(300);
  await page.keyboard.press('Escape');
  await page.click('#tabs button:has-text("Items")');
  await page.waitForTimeout(200);
  const list = await page.locator('#tab-body table').first().innerText();
  check('each is on the material list by its name', ['FILTER', 'PRESSURE REGULATOR', 'RELIEF VALVE'].map((n) => list.includes(n)).join(' '), (v) => v === 'true true true', 'true true true');
  await page.click('#tabs button:has-text("Welds")');
  await page.waitForTimeout(200);
  const joins = await page.locator('#tab-body table tbody tr').allInnerTexts();
  check('flanged like the valves: two flange welds each, one for the relief valve on the end', `${joins.length} ${joins.filter((r) => /PIPE \/ WELD NECK FLANGE/.test(r)).length}`, (v) => v === '9 6', '9 welds, 6 of them to a weld neck flange');
  const reg = (await drawingNow()).runs.flatMap((r) => r.inline).find((c) => c.kind === 'REGULATOR');
  const tapSide = () =>
    page.evaluate((id) => {
      const g = document.querySelector(`#canvas .component[data-component="${id}"]`);
      const dot = g?.querySelector('.sensing-line circle');
      if (!g || !dot) return 'none';
      const body = g.querySelector('polygon').getBoundingClientRect();
      const tap = dot.getBoundingClientRect();
      return tap.x > body.x + body.width ? 'downstream' : tap.x + tap.width < body.x ? 'upstream' : 'on';
    }, reg.id);
  check('the regulator is drawn with its sensing line to the pipe downstream', await tapSide(), (v) => v === 'downstream', 'downstream');
  await pick(`#canvas .component[data-component="${reg.id}"]`);
  await page.selectOption('#tab-body [data-f="flip"]', 'start');
  await page.waitForTimeout(250);
  check('Flow the other way takes the sensing line to the other side', await tapSide(), (v) => v === 'upstream', 'upstream');
  const filterSym = await page.evaluate(() => {
    const id = JSON.parse(localStorage.getItem('iso-draw.drawing.v1')).runs.flatMap((r) => r.inline).find((c) => c.kind === 'FILTER').id;
    const g = document.querySelector(`#canvas .component[data-component="${id}"]`);
    // The diamond: four corners, two of them on the pipe's line either side.
    const diamond = [...(g?.querySelectorAll('polygon.sym-fill') ?? [])].filter((p) => p.getAttribute('points').trim().split(/\s+/).length === 4).length;
    return `${diamond > 0} ${g?.querySelectorAll('.sym-dashed').length}`;
  });
  check('the filter is a diamond with a dashed line across', filterSym, (v) => v === 'true 1', 'true 1');
  await page.keyboard.press('Escape');
  await page.click('#view3d');
  await page.waitForTimeout(500);
  check('and all three are in the 3D view, their welds numbered', await page.locator('.v3d-tag').count(), (v) => v === 9, '9');
  await page.click('[data-a="v3d-close"]');
  await page.waitForTimeout(150);

  // "I put a 200 relief valve on the 290 pipe and it became 90: it goes on
  // the open end, the pipe keeps its length" (2026-09-27).
  const relief = (await drawingNow()).runs.find((r) => r.inline.some((c) => c.kind === 'RELIEF'));
  const reliefComp = relief.inline.find((c) => c.kind === 'RELIEF');
  // 3" relief: 320 face to face, a 68 weld neck flange on the pipe side.
  check('a flanged valve on an open end goes on past it: the pipe up to its flange is as drawn (700)', Math.round(reliefComp.offset - 160 - 68), (v) => v === 700, '700');
  await routeLine('1"\nSCH40\nORIGIN 0 0 0\nW 290');
  const openEnd = (await drawingNow()).nodes.find((n) => n.pos.e < 0).id;
  await pick(`#canvas circle.hit-dot[data-node="${openEnd}"]`);
  await page.click('.tool[data-kind="RELIEF"]');
  await page.waitForTimeout(300);
  const onEnd = await drawingNow();
  check('his case: a 1" relief (200, threaded) on the end of a 290 pipe — the pipe stays 290, the line grows to 490', `${Math.round(Math.abs(onEnd.nodes.find((n) => n.pos.e < 0).pos.e))} ${onEnd.runs[0].inline[0].offset}`, (v) => v === '490 390', '490 390');
  check('and the dimension up to it reads 290', await page.locator('#canvas .dim-text').evaluateAll((els) => els.map((e) => e.textContent)), (v) => v.includes('290'), '290');
  await page.click('#tabs button:has-text("Route")');
  await page.waitForTimeout(150);
}

/* ------------- both ends drag; a box moves what it holds; an item replaced */

// "Dragging works from one side only: I want to drag either side, the
// other staying where it is until I finish; a dashed box to move a whole
// piece; and a way to replace one item by another" (2026-09-27).
{
  const centreOf = (sel) => page.evaluate((sel) => {
    const e = document.querySelector(sel);
    if (!e) return null;
    const r = e.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }, sel);
  const penLine = async (from, to) => {
    await pen('mousePressed', from.x, from.y);
    for (let i = 1; i <= 12; i += 1) {
      await pen('mouseMoved', from.x + ((to.x - from.x) * i) / 12, from.y + ((to.y - from.y) * i) / 12);
      await page.waitForTimeout(30);
    }
    await pen('mouseReleased', to.x, to.y);
    await page.waitForTimeout(400);
  };
  // Not to scale, a run dragged by either end: that end moves, the other stays.
  await routeLine('3"\nSCH40\nORIGIN 0 0 0\nS 380\nEND FLG');
  if (!(await drawingNow()).options.schematic) await inViewMenu(() => page.click('#opt-schematic'));
  await page.click('#fit');
  await page.waitForTimeout(300);
  const run0 = (await drawingNow()).runs[0];
  const endsNow = async () => [await centreOf(`#canvas circle.hit-dot[data-node="${run0.from}"]`), await centreOf(`#canvas circle.hit-dot[data-node="${run0.to}"]`)];
  let [a0, z0] = await endsNow();
  await pen('mousePressed', (a0.x + z0.x) / 2, (a0.y + z0.y) / 2);
  await pen('mouseReleased', (a0.x + z0.x) / 2, (a0.y + z0.y) / 2);
  await page.waitForTimeout(300);
  // Picking the run changes the bars round the drawing: measured again.
  [a0, z0] = await endsNow();
  const out = (from, other) => {
    const l = Math.hypot(from.x - other.x, from.y - other.y);
    return { x: from.x + ((from.x - other.x) / l) * 70, y: from.y + ((from.y - other.y) / l) * 70 };
  };
  const moved = (p, q) => Math.round(Math.hypot(p.x - q.x, p.y - q.y));
  const hFrom = await centreOf(`#canvas [data-run-end="${run0.id}:from"]`);
  await penLine(hFrom, out(hFrom, z0));
  const [a1, z1] = await endsNow();
  check('not to scale, the start of a run dragged: the start moves, the far end stays', `${moved(a1, a0) > 40} ${moved(z1, z0)}`, (v) => v === 'true 0', 'true 0');
  const hTo = await centreOf(`#canvas [data-run-end="${run0.id}:to"]`);
  await penLine(hTo, out(hTo, a1));
  const [a2, z2] = await endsNow();
  check('and its far end dragged: the far end moves, the start stays', `${moved(z2, z1) > 40} ${moved(a2, a1)}`, (v) => v === 'true 0', 'true 0');
  await penLine(a2, out(a2, z2));
  const [a3, z3] = await endsNow();
  check('the end point itself dragged does the same', `${moved(a3, a2) > 30} ${moved(z3, z2)}`, (v) => v === 'true 0', 'true 0');
  check('and the dimension is the true length still', (await drawingNow()).nodes.map((n) => n.pos.n).sort((x, y) => x - y).join(), (v) => v === '-380,0', '-380,0');
  await inViewMenu(() => page.click('#opt-schematic'));

  // A box round part of a line, moved along the pipe leaving it.
  await routeLine('3"\nSTD\nORIGIN 0 0 0\nE 2000\nN 1500\nE 1500\nEND FLG');
  await page.click('#fit');
  await page.waitForTimeout(300);
  const nodes = (await drawingNow()).nodes;
  const pts = [];
  for (const n of nodes) pts.push(await centreOf(`#canvas circle.hit-dot[data-node="${n.id}"]`));
  await page.click('.tool[data-area]');
  await page.waitForTimeout(150);
  await penLine({ x: Math.min(pts[2].x, pts[3].x) - 30, y: Math.min(pts[2].y, pts[3].y) - 30 }, { x: Math.max(pts[2].x, pts[3].x) + 30, y: Math.max(pts[2].y, pts[3].y) + 30 });
  check('Move area: a dashed box drawn with the pen holds the points in it', `${await page.locator('#canvas .area-box').count()} ${await page.locator('#canvas .area-point').count()}`, (v) => v === '1 2', '1 2');
  const inBox = { x: (pts[2].x + pts[3].x) / 2, y: (pts[2].y + pts[3].y) / 2 };
  const north = { x: pts[2].x - pts[1].x, y: pts[2].y - pts[1].y };
  const nl = Math.hypot(north.x, north.y);
  await penLine(inBox, { x: inBox.x + (north.x / nl) * 60, y: inBox.y + (north.y / nl) * 60 });
  const afterN = (await drawingNow()).nodes.map((n) => `${n.pos.e}/${n.pos.n}`);
  check('dragged inside the box, what it holds moves along the pipe leaving it, that pipe longer', afterN, (v) => v[0] === '0/0' && v[1] === '2000/0' && v[2].startsWith('2000/') && Number(v[2].split('/')[1]) > 1500 && v[3] === `3500/${v[2].split('/')[1]}`, 'the two points further north, the rest in place');
  const boxNow = await centreOf('#canvas .area-box');
  const east = { x: pts[1].x - pts[0].x, y: pts[1].y - pts[0].y };
  const el = Math.hypot(east.x, east.y);
  await penLine(boxNow, { x: boxNow.x + (east.x / el) * 60, y: boxNow.y + (east.y / el) * 60 });
  check('across that pipe it will not go (it would go askew), and says why', `${JSON.stringify((await drawingNow()).nodes.map((n) => `${n.pos.e}/${n.pos.n}`)) === JSON.stringify(afterN)} ${/north or south only/.test(await page.locator('#hud').innerText())}`, (v) => v === 'true true', 'true true');
  await page.click('#hud-area-done');
  await page.waitForTimeout(150);
  check('Done lets go of the box', await page.locator('#canvas .area-box').count(), (v) => v === 0, '0');

  // An item replaced: from its panel, and from the palette.
  await routeLine('3"\nSTD\nORIGIN 0 0 0\nE 3000\n+BALL 1500');
  const ball = (await drawingNow()).runs[0].inline[0];
  const pickComp = async (id) => {
    const el = page.locator(`#canvas .component[data-component="${id}"]`).first();
    await el.dispatchEvent('pointerdown', { bubbles: true, pointerId: 9, pointerType: 'mouse', button: 0, isPrimary: true });
    await el.dispatchEvent('pointerup', { bubbles: true, pointerId: 9, pointerType: 'mouse', button: 0, isPrimary: true });
    await page.waitForTimeout(250);
  };
  await pickComp(ball.id);
  await page.selectOption('#tab-body [data-f="replace"]', 'REGULATOR');
  await page.waitForTimeout(250);
  const reg = (await drawingNow()).runs[0].inline[0];
  // A regulator is longer than the ball valve (241 to 203): its face on the
  // run's start side stays, so its centre moves on by half the difference.
  check('Replace with in the panel: the regulator in the ball valve\'s place, its start face where it was', `${reg.id === ball.id} ${reg.kind} ${reg.offset}`, (v) => v === 'true REGULATOR 1519', 'true REGULATOR 1519');
  await page.click('#hud-replace');
  await page.click('.tool[data-kind="FILTER"]');
  await page.waitForTimeout(250);
  check('Replace… on the drawing, then the palette: the filter goes in', (await drawingNow()).runs[0].inline[0].kind, (v) => v === 'FILTER', 'FILTER');
  await page.click('#tabs button:has-text("Items")');
  await page.waitForTimeout(200);
  const listed = await page.locator('#tab-body table').first().innerText();
  check('and the list follows', `${listed.includes('FILTER')} ${listed.includes('BALL VALVE')} ${listed.includes('REGULATOR')}`, (v) => v === 'true false false', 'true false false');
  await page.click('#tabs button:has-text("Route")');
  await page.waitForTimeout(150);
}

/* ------------------ a dimension up to a pair of valves bolted face to face */

// "Why can I not change this 250?" (2026-09-27): the pipe up to the first
// of two valves bolted face to face. Typed, the first valve moved alone,
// into the second; now the pair goes as one, and a valve is never pushed
// into the next item (it says how far it can go).
{
  await routeLine('3"\nSCH40\nORIGIN 0 0 0\nE 500\nU 250\nN 970\n+BALL 350\n+BALL 550\nEND FLG');
  await page.evaluate(() => {
    const d = JSON.parse(localStorage.getItem('iso-draw.drawing.v1'));
    const run = d.runs[2];
    run.inline = [
      { id: 'pair1', kind: 'BALL', offset: 350, ff: 200, bare: 1 },
      { id: 'pair2', kind: 'BALL', offset: 550, ff: 200, bare: 0 },
    ];
    localStorage.setItem('iso-draw.drawing.v1', JSON.stringify(d));
  });
  await page.reload();
  await page.waitForTimeout(600);
  await page.click('#fit');
  await page.waitForTimeout(300);
  const typeInto = async (key, digits) => {
    const box = await page.locator(`#canvas [data-dim="${key}"]`).first().boundingBox();
    await penTap(box.x + box.width / 2, box.y + box.height / 2);
    for (let i = 0; i < 6; i += 1) await page.locator('.dim-keypad [data-key="⌫"]').dispatchEvent('pointerdown', { bubbles: true });
    for (const k of digits) await page.locator(`.dim-keypad [data-key="${k}"]`).dispatchEvent('pointerdown', { bubbles: true });
    await page.locator('.dim-keypad [data-key="OK"]').dispatchEvent('pointerdown', { bubbles: true });
    await page.waitForTimeout(400);
  };
  const north = (await drawingNow()).runs[2].id;
  await typeInto(`${north}:0`, '300');
  const pair = (await drawingNow()).runs[2].inline.map((c) => `${c.id}@${c.offset}`).join();
  check('the pipe up to a bolted pair typed: both valves move as one', pair, (v) => v === 'pair1@400,pair2@600', 'pair1@400, pair2@600');
  await page.evaluate(() => {
    const d = JSON.parse(localStorage.getItem('iso-draw.drawing.v1'));
    d.runs[2].inline = [
      { id: 'pair1', kind: 'BALL', offset: 350, ff: 200 },
      { id: 'pair2', kind: 'BALL', offset: 700, ff: 200 },
    ];
    localStorage.setItem('iso-draw.drawing.v1', JSON.stringify(d));
  });
  await page.reload();
  await page.waitForTimeout(600);
  await page.click('#fit');
  await page.waitForTimeout(300);
  await typeInto(`${north}:0`, '450');
  // Since 2026-09-30 ("without changing the other dimensions") the valve
  // does not stop at the next one: it and all past it move on, the pipe
  // between them kept.
  check('a valve is not pushed into the next one: both move on, the pipe between kept', `${(await drawingNow()).runs[2].inline.map((c) => c.offset).join()} ${/at most \d+ here/.test(await page.locator('#hud').innerText())}`, (v) => v === '550,900 false', '550,900 false');

  // "The middle one should be 6000 without changing the other dimensions;
  // the ones beside it always change" (HYF sheet, 2026-09-30): three
  // straight 4" pipes welded end to end, the middle one typed.
  await routeLine('4"\nSTD\nORIGIN 0 0 0\nN 6000\nN 2949\nN 3600\nW 700');
  await page.click('#fit');
  await page.waitForTimeout(300);
  const middle = (await drawingNow()).runs[1].id;
  const middleFig = page.locator(`#canvas [data-dim="${middle}:0"]`).first();
  const mb = await middleFig.boundingBox();
  const at = { bubbles: true, pointerId: 3, pointerType: 'pen', button: 0, clientX: mb.x + mb.width / 2, clientY: mb.y + mb.height / 2, isPrimary: true };
  await middleFig.dispatchEvent('pointerdown', at);
  await page.waitForTimeout(100);
  await middleFig.dispatchEvent('pointerup', at);
  await page.waitForTimeout(300);
  for (let i = 0; i < 6; i += 1) await page.locator('.dim-keypad [data-key="⌫"]').dispatchEvent('pointerdown', { bubbles: true });
  for (const k of '6000') await page.locator(`.dim-keypad [data-key="${k}"]`).dispatchEvent('pointerdown', { bubbles: true });
  await page.locator('.dim-keypad [data-key="OK"]').dispatchEvent('pointerdown', { bubbles: true });
  await page.waitForTimeout(400);
  const figures = await page.evaluate(() => [...document.querySelectorAll('#canvas .dim-text')].map((t) => t.textContent).join(' '));
  check('the middle pipe typed 6000: the pipes either side keep 6000 and 3600', figures, (v) => v === '6000 6000 3600 700', '6000 6000 3600 700');
  check('and the line beyond goes on with it', (await drawingNow()).nodes.map((n) => Math.round(n.pos.n)).sort((a, b) => a - b).at(-1), (v) => v === 15600, '15600');
}

/* ------------------------- the dimension between two olets on a header */

// "I cannot change the 173" (Strauss sheet, 2026-09-27): the piece between
// two olets on the existing 6". Typed, the olet moved but its branch stayed
// behind askew, and the next load squared it back, olet and all. The branch
// now goes with the olet.
{
  await routeLine('6"\nSCH40\nORIGIN 0 0 0\nU 100');
  await page.evaluate((part) => {
    const d = JSON.parse(localStorage.getItem('iso-draw.drawing.v1'));
    Object.assign(d, part);
    localStorage.setItem('iso-draw.drawing.v1', JSON.stringify(d));
  }, {"nodes":[{"id":"n8oirg","pos":{"e":0,"n":0,"u":0}},{"id":"n94r5k","pos":{"e":0,"n":0,"u":690}},{"id":"nbfm3n","pos":{"e":0,"n":0,"u":345},"fittingOverride":"OLET","joint":"BW","olets":[{"dir":"N","dn":"DN65"}]},{"id":"njht33","pos":{"e":0,"n":629,"u":345},"fittingOverride":"OLET","joint":"THD","olets":[{"dir":"U","dn":"DN15"}]},{"id":"no8atp","pos":{"e":0,"n":0,"u":517.5},"fittingOverride":"OLET","joint":"BW","olets":[{"dir":"S","dn":"DN80"}]},{"id":"nvppkn","pos":{"e":0,"n":-759.5,"u":517.5},"terminal":{"kind":"FLG_BLIND"}},{"id":"nxpxgy","pos":{"e":0,"n":-619.5,"u":517.5},"fittingOverride":"OLET","joint":"THD","olets":[{"dir":"U","dn":"DN15"}]}],"runs":[{"id":"raoz1a","from":"n8oirg","to":"nbfm3n","dn":"DN150","schedule":"SCH40","inline":[],"visual":380,"dashed":true,"note":"EXISTING 6\""},{"id":"rcaapk","from":"nbfm3n","to":"no8atp","dn":"DN150","schedule":"SCH40","inline":[],"visual":270,"dashed":true},{"id":"rpndwx","from":"no8atp","to":"n94r5k","dn":"DN150","schedule":"SCH40","inline":[],"visual":270,"dashed":true},{"id":"re9wy4","from":"nbfm3n","to":"njht33","dn":"DN50","schedule":"SCH40","inline":[{"id":"c1awnf","kind":"BALL","offset":230},{"id":"cbik0y","kind":"BALL_ACT","offset":540,"lastFlange":"blind"}],"visual":1010},{"id":"rrvq6h","from":"no8atp","to":"nxpxgy","dn":"DN80","schedule":"SCH40","inline":[{"id":"cuphcc","kind":"BALL","offset":310}],"visual":803.5},{"id":"ryp27c","from":"nxpxgy","to":"nvppkn","dn":"DN80","schedule":"SCH40","inline":[],"visual":388.8}]});
  await page.reload();
  await page.waitForTimeout(700);
  await page.click('#fit');
  await page.waitForTimeout(300);
  const between = await page.evaluate(() => [...document.querySelectorAll('#canvas .dim-text')].find((e) => e.textContent === '173')?.closest('[data-dim]')?.getAttribute('data-dim') ?? [...document.querySelectorAll('#canvas [data-dim]')].map((e) => e.getAttribute('data-dim')).find((k) => /^hdr:.*:1$/.test(k)));
  const box = await page.locator(`#canvas [data-dim="${between}"]`).first().boundingBox();
  await penTap(box.x + box.width / 2, box.y + box.height / 2);
  for (let i = 0; i < 6; i += 1) await page.locator('.dim-keypad [data-key="⌫"]').dispatchEvent('pointerdown', { bubbles: true });
  for (const k of ['2', '0', '0']) await page.locator(`.dim-keypad [data-key="${k}"]`).dispatchEvent('pointerdown', { bubbles: true });
  await page.locator('.dim-keypad [data-key="OK"]').dispatchEvent('pointerdown', { bubbles: true });
  await page.waitForTimeout(400);
  const heights = async () => {
    const d = await drawingNow();
    const at = (id) => d.nodes.find((n) => n.id === id)?.pos.u;
    return `${at('no8atp')} ${at('nxpxgy')} ${at('nvppkn')}`;
  };
  check('the 173 between the olets typed as 200: the olet moves up, its 3" branch with it', await heights(), (v) => v === '545 545 545', '545 545 545');
  await page.reload();
  await page.waitForTimeout(700);
  check('and it holds when the sheet is opened again', await heights(), (v) => v === '545 545 545', '545 545 545');

  // "Still only up to 280" (same day): past the end of the existing header
  // the header is carried on, 100 beyond the olet, the branch with it.
  await page.click('#fit');
  await page.waitForTimeout(300);
  const betweenEl = page.locator(`#canvas [data-dim="${between}"]`).first();
  await betweenEl.dispatchEvent('pointerdown', { bubbles: true, pointerId: 7, pointerType: 'pen', button: 0, isPrimary: true });
  await betweenEl.dispatchEvent('pointerup', { bubbles: true, pointerId: 7, pointerType: 'pen', button: 0, isPrimary: true });
  await page.waitForTimeout(300);
  for (let i = 0; i < 6; i += 1) await page.locator('.dim-keypad [data-key="⌫"]').dispatchEvent('pointerdown', { bubbles: true });
  for (const k of ['4', '0', '0']) await page.locator(`.dim-keypad [data-key="${k}"]`).dispatchEvent('pointerdown', { bubbles: true });
  await page.locator('.dim-keypad [data-key="OK"]').dispatchEvent('pointerdown', { bubbles: true });
  await page.waitForTimeout(400);
  const top = (await drawingNow()).nodes.find((n) => n.id === 'n94r5k')?.pos.u;
  check('typed past the header\'s end (400): the olet goes there, the header carried on with the piece beyond it kept', `${await heights()} ${top}`, (v) => v === '745 745 745 890', '745 745 745 890 (the 145 beyond it kept, 2026-09-30)');

  // "The olet's weld is the one I marked, 3.1, not the one you drew" (3D
  // view, same day): its header weld is round its foot on the header's
  // outside, not a ring round the header. Seen from above, the upright
  // header's two olets (one north, one south) have their header welds
  // apart, either side of the header, where they used to share its centre.
  await page.click('#view3d');
  await page.waitForTimeout(500);
  await page.click('[data-view="plan"]');
  await page.waitForTimeout(300);
  const feet = await page.evaluate(() =>
    [...document.querySelectorAll('.v3d-tag')].filter((t) => /^n:(nbfm3n|no8atp):header$/.test(t.dataset.key ?? '')).map((t) => ({ x: parseFloat(t.style.left), y: parseFloat(t.style.top) })),
  );
  check('3D: each olet\'s header weld sits on its foot, on the header\'s outside', feet.length === 2 ? Math.round(Math.hypot(feet[0].x - feet[1].x, feet[0].y - feet[1].y)) : -1, (v) => v > 20, 'the two apart, more than 20 px');
  await page.click('[data-a="v3d-close"]');
  await page.waitForTimeout(150);
}

/* ------------------------------------ couplings, socket weld and threaded */

// "Two more fittings: COUPLING SW, the socket one, and COUPLING NPT"
// (2026-09-26): socket welded (two SW welds) or screwed (thread marks, no
// weld). "A coupling is a fitting, and every fitting splits the pipe it
// goes into in two, except olets" (same day): it is a point of its own.
const couplingsNow = async () => (await drawingNow()).nodes.filter((n) => n.fittingOverride === 'COUPLING');
{
  await routeLine('1"\nSCH80\nORIGIN 0 0 0\nE 1000\nN 800');
  check('the palette has Cplg SW and Cplg NPT', await page.locator('.tool[data-kind^="COUPLING"]').allInnerTexts(), (v) => v.map((t) => t.trim()).join('|') === 'Cplg SW|Cplg NPT', 'Cplg SW | Cplg NPT');
  const pickRun = async (i) => {
    const id = (await drawingNow()).runs[i].id;
    const el = page.locator(`#canvas [data-run="${id}"]`).first();
    await el.dispatchEvent('pointerdown', { bubbles: true, pointerId: 9, pointerType: 'mouse', button: 0, isPrimary: true });
    await el.dispatchEvent('pointerup', { bubbles: true, pointerId: 9, pointerType: 'mouse', button: 0, isPrimary: true });
    await page.waitForTimeout(250);
  };
  await pickRun(0);
  await page.click('.tool[data-kind="COUPLING_SW"]');
  await page.waitForTimeout(300);
  // Placed, the pipe up to its centre is asked for.
  await page.keyboard.press('Control+A');
  await page.keyboard.type('300');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(300);
  check('the coupling splits the pipe it goes into: two runs where there was one', (await drawingNow()).runs.length, (v) => v === 3, '3 runs');
  await pickRun(2);
  await page.click('.tool[data-kind="COUPLING_THD"]');
  await page.waitForTimeout(300);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(150);
  check('each is a point: the socket one where its dimension was typed', (await couplingsNow()).map((n) => `${n.joint}@${Math.round(n.pos.e)},${Math.round(n.pos.n)}`).sort().join(' '), (v) => v === 'SW@300,0 THD@1000,400', 'SW at E300, THD at N400');
  await page.click('#tabs button:has-text("Items")');
  await page.waitForTimeout(200);
  const itemsText = await page.locator('#tab-body').innerText();
  check('named on the list with their class', `${itemsText.includes('COUPLING SW 3000#')} ${itemsText.includes('COUPLING NPT 3000#')}`, (v) => v === 'true true', 'COUPLING SW 3000# and COUPLING NPT 3000#');
  await page.click('#tabs button:has-text("Welds")');
  await page.waitForTimeout(200);
  const rows = await page.locator('#tab-body table tbody tr').allInnerTexts();
  check('the socket coupling has two SW welds, the threaded one none', `${rows.filter((r) => /\tSW\t.*COUPLING SW/.test(r)).length} ${rows.filter((r) => /COUPLING NPT/.test(r)).length}`, (v) => v === '2 0', '2 0');
  // 1" SW coupling: 12.5 between socket bottoms, each pipe set back 1.6.
  check('the pipe into the socket is cut short of its centre by half the coupling and the set-back', rows.find((r) => /COUPLING SW/.test(r))?.split('\t').pop()?.trim(), (v) => v === 'A 292', 'A 292');
  await page.click('#tabs button:has-text("Route")');
  await page.waitForTimeout(150);
  check('both are drawn on their points, with their joint marks', `${await page.locator('#canvas .node polygon.sym-fill').count()} ${await page.locator('#canvas .weld').count()}`, (v) => /^2 /.test(v) && Number(v.split(' ')[1]) >= 6, '2 sleeves, 6 marks or more');
  // Taken off, the pipe runs through as one again.
  const sw = (await couplingsNow()).find((n) => n.joint === 'SW');
  const dot = page.locator(`#canvas circle.hit-dot[data-node="${sw.id}"]`).first();
  await dot.dispatchEvent('pointerdown', { bubbles: true, pointerId: 9, pointerType: 'mouse', button: 0, isPrimary: true });
  await dot.dispatchEvent('pointerup', { bubbles: true, pointerId: 9, pointerType: 'mouse', button: 0, isPrimary: true });
  await page.waitForTimeout(250);
  check('a coupling picked offers Remove coupling', await page.locator('#hud-delete').innerText(), (v) => v === 'Remove coupling', 'Remove coupling');
  await page.click('#hud-delete');
  await page.waitForTimeout(300);
  check('removed, the pipe runs through as one', `${(await drawingNow()).runs.length} ${(await couplingsNow()).length}`, (v) => v === '3 1', '3 runs, 1 coupling left');
}

/* ------------------------------------------------------ a threaded union */

// "Add a threaded union too; show it to me first" (2026-09-30): he picked
// the book symbol and had it corrected: no pipe seen inside it, the threads
// closer to the middle, the middle lines a little longer. A point of its
// own like the coupling, threaded (NPT) both ends.
{
  await page.selectOption('#joint', 'THD');
  await routeLine('1"\nSCH80\nORIGIN 0 0 0\nE 1000\nN 800');
  check('the palette has Union NPT', await page.locator('.tool[data-kind="UNION"]').innerText(), (v) => v.trim() === 'Union NPT', 'Union NPT');
  const firstRun = (await drawingNow()).runs[0].id;
  const pipeEl = page.locator(`#canvas [data-run="${firstRun}"]`).first();
  await pipeEl.dispatchEvent('pointerdown', { bubbles: true, pointerId: 9, pointerType: 'mouse', button: 0, isPrimary: true });
  await pipeEl.dispatchEvent('pointerup', { bubbles: true, pointerId: 9, pointerType: 'mouse', button: 0, isPrimary: true });
  await page.waitForTimeout(250);
  await page.click('.tool[data-kind="UNION"]');
  await page.waitForTimeout(300);
  check('a union put in the pipe opens the dimension up to it', await page.locator('.dim-editor').count(), (v) => v === 1, '1');
  await page.keyboard.press('Control+A');
  await page.keyboard.type('400');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(300);
  const unions = async () => (await drawingNow()).nodes.filter((n) => n.union).map((n) => `${n.joint}@${Math.round(n.pos.e)},${Math.round(n.pos.n)}`).join(' ');
  check('it is a threaded point of its own where typed, the pipe split in two', `${await unions()} ${(await drawingNow()).runs.length}`, (v) => v === 'THD@400,0 3', 'THD@400,0 3 runs');
  await page.click('#tabs button:has-text("Items")');
  await page.waitForTimeout(200);
  check('named UNION NPT 3000# on the list', (await page.locator('#tab-body').innerText()).includes('UNION NPT 3000#'), (v) => v === true, 'UNION NPT 3000#');
  await page.click('#tabs button:has-text("Route")');
  await page.waitForTimeout(150);
  check('drawn with no pipe inside it, its threads either side, the double line across', `${await page.locator('#canvas .node polygon.sym-gap').count()} ${await page.locator('#canvas .node line.sym-line').count()}`, (v) => v === '1 2', '1 gap, 2 lines');
  const unionId = (await drawingNow()).nodes.find((n) => n.union).id;
  const udot = page.locator(`#canvas circle.hit-dot[data-node="${unionId}"]`).first();
  await udot.dispatchEvent('pointerdown', { bubbles: true, pointerId: 9, pointerType: 'mouse', button: 0, isPrimary: true });
  await udot.dispatchEvent('pointerup', { bubbles: true, pointerId: 9, pointerType: 'mouse', button: 0, isPrimary: true });
  await page.waitForTimeout(250);
  check('a union picked offers Remove union', await page.locator('#hud-delete').innerText(), (v) => v === 'Remove union', 'Remove union');
  await page.click('#hud-delete');
  await page.waitForTimeout(300);
  check('removed, the pipe runs through as one', `${(await drawingNow()).runs.length} ${await unions()}`, (v) => v === '2 ', '2 runs, no union');
  // Typed as a command it goes on a point too.
  await routeLine('1"\nSCH80\nORIGIN 0 0 0\nE 1000\n+UNION 600\nN 800');
  check('+UNION in the Command tab puts a union on a point', await unions(), (v) => v === 'THD@600,0', 'THD@600,0');
  await page.selectOption('#joint', 'BW');
}

/* ------------------------------ a half coupling, and the end note typed */

// "Add a half coupling that behaves exactly like a threadolet, and let me
// change this text" (2026-09-30, the "CONT. FROM SH.2" on his sheet).
{
  await page.selectOption('#joint', 'THD');
  await routeLine('2"\nSCH80\nORIGIN 0 0 0\nE 1200\nEND CONT');
  const header = (await drawingNow()).runs[0].id;
  const headerEl = page.locator(`#canvas [data-run="${header}"]`).first();
  await headerEl.dispatchEvent('pointerdown', { bubbles: true, pointerId: 9, pointerType: 'mouse', button: 0, isPrimary: true });
  await headerEl.dispatchEvent('pointerup', { bubbles: true, pointerId: 9, pointerType: 'mouse', button: 0, isPrimary: true });
  await page.waitForTimeout(250);
  check('the palette has Half cplg among the branches', await page.locator('.tool[data-half]').innerText(), (v) => v.trim() === 'Half cplg', 'Half cplg');
  await page.click('.tool[data-half]');
  await page.waitForTimeout(300);
  check('it asks like an olet: branch size and way', `${await page.locator('.dialog h3').innerText()} ${await page.locator('.dialog [data-f="olet-dir"]').count()}`, (v) => v === 'Half coupling on 2" 1', 'Half coupling on 2" 1');
  await page.selectOption('.dialog [data-f="olet-dn"]', 'DN15');
  await page.click('.dialog [data-confirm]');
  await page.waitForTimeout(400);
  const half = (await drawingNow()).nodes.find((n) => n.halfCoupling);
  check('it rides on the header, threaded, the header one pipe', `${half?.fittingOverride} ${half?.joint} ${(await drawingNow()).runs.length}`, (v) => v === 'OLET THD 2', 'OLET THD 2 runs');
  check('drawn as a sleeve standing on the header', await page.locator('#canvas .olet polygon.sym-fill').count(), (v) => v === 1, '1');
  await page.click('#tabs button:has-text("Items")');
  await page.waitForTimeout(200);
  const halfLine = (await page.locator('#tab-body').innerText()).split('\n').find((l) => /HALF COUPLING/.test(l)) ?? '';
  check('on the list as HALF COUPLING NPT 3000#, by the branch size', halfLine.split('\t').slice(1, 3).join(' '), (v) => v === 'HALF COUPLING NPT 3000# 1/2"', 'HALF COUPLING NPT 3000# 1/2"');
  await page.click('#tabs button:has-text("Welds")');
  await page.waitForTimeout(200);
  check('welded to the header like an olet', (await page.locator('#tab-body table tbody tr').allInnerTexts()).some((r) => /BW\tHEADER \/ HALF COUPLING NPT 3000#/.test(r)), (v) => v === true, 'BW HEADER / HALF COUPLING NPT 3000#');
  await page.click('#tabs button:has-text("Route")');
  await page.waitForTimeout(150);
  const hdot = page.locator(`#canvas circle.hit-dot[data-node="${half.id}"]`).first();
  await hdot.dispatchEvent('pointerdown', { bubbles: true, pointerId: 9, pointerType: 'mouse', button: 0, isPrimary: true });
  await hdot.dispatchEvent('pointerup', { bubbles: true, pointerId: 9, pointerType: 'mouse', button: 0, isPrimary: true });
  await page.waitForTimeout(250);
  check('picked, it offers Remove half coupling', await page.locator('#hud-delete').innerText(), (v) => v === 'Remove half coupling', 'Remove half coupling');
  await page.click('#hud-delete');
  await page.waitForTimeout(300);
  check('removed, the header is whole again', `${(await drawingNow()).runs.length} ${(await drawingNow()).nodes.some((n) => n.halfCoupling)}`, (v) => v === '1 false', '1 false');

  // The end note, typed over on the touch; the size kept on the end stays.
  await page.evaluate(() => {
    const d = JSON.parse(localStorage.getItem('iso-draw.drawing.v1'));
    const n = d.nodes.find((x) => x.terminal?.kind === 'CONTINUATION');
    n.terminal.note = 'CONT. FROM SH.2';
    n.terminal.dn = 'DN50';
    // A sheet of no project: opening again renumbers a project's sheets
    // and their CONT. notes with them.
    d.meta.project = '';
    localStorage.setItem('iso-draw.drawing.v1', JSON.stringify(d));
  });
  await page.reload();
  await page.waitForTimeout(600);
  await page.click('#fit');
  await page.waitForTimeout(300);
  const noteBox = await page.locator('#canvas [data-balloon^="en:"]').boundingBox();
  await penTap(noteBox.x + noteBox.width / 2, noteBox.y + noteBox.height / 2);
  check('a touch on the end note opens it for typing, as it reads', await page.locator('.dim-editor').inputValue(), (v) => v === 'CONT. FROM SH.2', 'CONT. FROM SH.2');
  for (let i = 0; i < 20; i += 1) await page.locator('.dim-keypad [data-key="⌫"]').dispatchEvent('pointerdown', { bubbles: true });
  for (const k of 'TO V-101') await page.locator(`.dim-keypad [data-key="${k}"]`).dispatchEvent('pointerdown', { bubbles: true });
  await page.locator('.dim-keypad [data-key="OK"]').dispatchEvent('pointerdown', { bubbles: true });
  await page.waitForTimeout(300);
  check('typed, the note reads so and the end keeps its size', await page.evaluate(() => { const t = JSON.parse(localStorage.getItem('iso-draw.drawing.v1')).nodes.find((x) => x.terminal?.kind === 'CONTINUATION').terminal; return `${t.note} ${t.dn}`; }), (v) => v === 'TO V-101 DN50', 'TO V-101 DN50');
  await page.selectOption('#joint', 'BW');
}

/* ------------------------------------ olets put together on one point */

// "I cannot move these half couplings at all, and I want them at exactly
// the same point on the header" (HYF sheet 1, 2026-09-30): not to scale,
// every piece of his header was drawn at its least, so a drag had no room.
// Typed onto another's place, or let go over it, an olet joins it there.
{
  await routeLine('4"\nSCH40\nORIGIN 0 0 0\nN 3000');
  await page.evaluate(() => {
    const d = JSON.parse(localStorage.getItem('iso-draw.drawing.v1'));
    const hc = (id, n, dir) => ({ id, pos: { e: 0, n, u: 0 }, fittingOverride: 'OLET', joint: 'THD', halfCoupling: true, olets: [{ dir, dn: 'DN15' }] });
    d.nodes = [{ id: 'ha', pos: { e: 0, n: 0, u: 0 } }, hc('h1', 1000, 'U'), hc('h2', 1500, 'E'), hc('h3', 2000, 'W'), { id: 'hb', pos: { e: 0, n: 3000, u: 0 } }];
    const run = (id, from, to) => ({ id, from, to, dn: 'DN100', schedule: 'SCH40', inline: [] });
    d.runs = [run('hr1', 'ha', 'h1'), run('hr2', 'h1', 'h2'), run('hr3', 'h2', 'h3'), run('hr4', 'h3', 'hb')];
    d.weldOverrides = { 'n:h1:header': { number: 'HYF 1/2.7' }, 'n:h3:header': { number: 'HYF 1/2.9' } };
    d.options.schematic = true;
    localStorage.setItem('iso-draw.drawing.v1', JSON.stringify(d));
  });
  await page.reload();
  await page.waitForTimeout(700);
  await page.click('#fit');
  await page.waitForTimeout(300);
  const pickPoint = async (id) => {
    const el = page.locator(`#canvas circle.hit-dot[data-node="${id}"]`).first();
    await el.dispatchEvent('pointerdown', { bubbles: true, pointerId: 9, pointerType: 'mouse', button: 0, isPrimary: true });
    await el.dispatchEvent('pointerup', { bubbles: true, pointerId: 9, pointerType: 'mouse', button: 0, isPrimary: true });
    await page.waitForTimeout(250);
  };
  const marks = async () => (await drawingNow()).nodes.filter((n) => n.olets?.length).map((n) => `${n.id}:${n.olets.map((o) => o.dir).join('')}`).join(' ');
  await pickPoint('h2');
  const at2 = await page.locator('#tab-body [data-f="olet-along"]').inputValue();
  await pickPoint('h3');
  await page.fill('#tab-body [data-f="olet-along"]', at2);
  await page.dispatchEvent('#tab-body [data-f="olet-along"]', 'change');
  await page.waitForTimeout(400);
  check('typed onto another half coupling\'s place, it joins it on that point', `${await marks()} ${(await drawingNow()).runs.length}`, (v) => v === 'h1:U h2:EW 3', 'h1:U h2:EW, 3 runs');
  check('its weld number goes with it', JSON.stringify((await drawingNow()).weldOverrides), (v) => /"n:h2:header:W":\{"number":"HYF 1\/2.9"\}/.test(v), 'HYF 1/2.9 on the W one of h2');
  // Dragged with the pen and let go over the other: the same.
  const dot = async (id) => { const b = await page.locator(`#canvas circle.hit-dot[data-node="${id}"]`).first().boundingBox(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; };
  const p1 = await dot('h1');
  const p2 = await dot('h2');
  await pen('mousePressed', p1.x, p1.y);
  for (let i = 1; i <= 8; i += 1) {
    await pen('mouseMoved', p1.x + ((p2.x - p1.x) * i) / 8, p1.y + ((p2.y - p1.y) * i) / 8);
    await page.waitForTimeout(30);
  }
  await pen('mouseReleased', p2.x, p2.y);
  await page.waitForTimeout(400);
  check('let go over the other, the dragged one joins it: three on one point', `${await marks()} ${(await drawingNow()).runs.length}`, (v) => v === 'h2:EWU 2', 'h2:EWU, 2 runs');
  check('each keeps its own weld number, by the way it leaves', JSON.stringify((await drawingNow()).weldOverrides), (v) => /"n:h2:header:U":\{"number":"HYF 1\/2.7"\}/.test(v) && /"n:h2:header:W":\{"number":"HYF 1\/2.9"\}/.test(v), 'HYF 1/2.7 on U, HYF 1/2.9 on W');
  await page.click('#tabs button:has-text("Items")');
  await page.waitForTimeout(200);
  const hcLine = (await page.locator('#tab-body').innerText()).split('\n').find((l) => /HALF COUPLING/.test(l)) ?? '';
  check('the list still counts three half couplings', hcLine.split('\t')[4], (v) => v === '3', '3');
  await page.click('#tabs button:has-text("Route")');
  await page.waitForTimeout(150);
  // Back to scale: a new drawing keeps the last one's options.
  await page.evaluate(() => {
    const d = JSON.parse(localStorage.getItem('iso-draw.drawing.v1'));
    d.options.schematic = false;
    localStorage.setItem('iso-draw.drawing.v1', JSON.stringify(d));
  });
  await page.reload();
  await page.waitForTimeout(600);
}

/* ------------------------------- a coupling every 6 m on small-bore pipe */

// "Pipe 1 1/2 and under needs a coupling added automatically every 6 m"
// (2026-09-26): pipe comes in 6 m lengths; each is cut 6000 to a coupling.
{
  const autoOf = async () => (await couplingsNow()).filter((n) => n.autoCoupling).map((n) => `${n.joint}@${Math.round(n.pos.e)}`).sort().join(',');
  await routeLine('1"\nSCH80\nORIGIN 0 0 0\nE 15000\nN 800');
  check('a 15 m 1" pipe gets a socket weld coupling at each 6 m, the short leg none', await autoOf(), (v) => v === 'SW@12024,SW@6008', 'two couplings on the 15 m leg');
  check('each splits the pipe: four runs', (await drawingNow()).runs.length, (v) => v === 4, '4');
  await page.click('#tabs button:has-text("Welds")');
  await page.waitForTimeout(200);
  const nets = (await page.locator('#tab-body table tbody tr').allInnerTexts()).map((r) => r.split('\t').pop().trim());
  check('each full length is cut 6000', [...new Set(nets)].join(' '), (v) => v.startsWith('A 6000 B 6000 C '), 'A 6000, B 6000, then the rest');
  await page.click('#tabs button:has-text("Route")');
  await page.waitForTimeout(150);
  // Dragged along the pipe by hand it is his, and the next goes 6 m on from it.
  {
    await page.click('#fit');
    await page.waitForTimeout(250);
    const firstCpl = (await couplingsNow()).filter((n) => n.autoCoupling).sort((a, b) => a.pos.e - b.pos.e)[0];
    const b0 = await page.locator(`#canvas circle.hit-dot[data-node="${firstCpl.id}"]`).boundingBox();
    for (let i = 0; i < 6; i += 1) {
      await page.mouse.move(b0.x + 4, b0.y + 4);
      await page.mouse.wheel(0, -300);
      await page.waitForTimeout(80);
    }
    await page.waitForTimeout(250);
    const b1 = await page.locator(`#canvas circle.hit-dot[data-node="${firstCpl.id}"]`).boundingBox();
    const x = b1.x + b1.width / 2;
    const y = b1.y + b1.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    for (let i = 1; i <= 10; i += 1) {
      await page.mouse.move(x - i * 6, y - i * 3.5);
      await page.waitForTimeout(30);
    }
    await page.mouse.up();
    await page.waitForTimeout(400);
    const placed = (await couplingsNow()).sort((a, b) => a.pos.e - b.pos.e).map((n) => ({ e: Math.round(n.pos.e), auto: !!n.autoCoupling }));
    check('a coupling dragged by hand stays where it is put, the next 6 m on from it', JSON.stringify(placed), (v) => {
      const [p, q] = JSON.parse(v);
      return p && q && !p.auto && q.auto && p.e < 6008 && Math.abs(q.e - (p.e + 6000 + 15.7)) <= 1;
    }, 'the dragged one his, the next 6000 + its length on');
  }
  // Under 6 m, or over 1 1/2", none.
  await routeLine('1"\nSCH80\nORIGIN 0 0 0\nE 5000');
  check('a pipe under 6 m gets none', await autoOf(), (v) => v === '', 'none');
  await routeLine('2"\nSTD\nORIGIN 0 0 0\nE 15000');
  check('2" pipe is welded, not coupled: none', await autoOf(), (v) => v === '', 'none');
  // "On 2" only the option to put one in by hand" (same day): no choice
  // in the panel, the palette's coupling goes in and stays.
  {
    const id = (await drawingNow()).runs[0].id;
    const el = page.locator(`#canvas [data-run="${id}"]`).first();
    await el.dispatchEvent('pointerdown', { bubbles: true, pointerId: 9, pointerType: 'mouse', button: 0, isPrimary: true });
    await el.dispatchEvent('pointerup', { bubbles: true, pointerId: 9, pointerType: 'mouse', button: 0, isPrimary: true });
    await page.waitForTimeout(250);
    check('a 2" pipe\'s panel has no automatic couplings', await page.locator('#tab-body [data-f="autocpl"]').count(), (v) => v === 0, '0');
    await page.click('.tool[data-kind="COUPLING_SW"]');
    await page.waitForTimeout(300);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(150);
    check('a coupling put in by hand on 2" pipe stays, and no others come', (await couplingsNow()).map((n) => `${n.joint}${n.autoCoupling ? '*' : ''}`).join(), (v) => v === 'SW', 'SW');
  }
  await routeLine('1 1/2"\nSCH80\nORIGIN 0 0 0\nE 7000');
  const cpl = (await couplingsNow()).find((n) => n.autoCoupling);
  const el = page.locator(`#canvas circle.hit-dot[data-node="${cpl?.id}"]`).first();
  await el.dispatchEvent('pointerdown', { bubbles: true, pointerId: 9, pointerType: 'mouse', button: 0, isPrimary: true });
  await el.dispatchEvent('pointerup', { bubbles: true, pointerId: 9, pointerType: 'mouse', button: 0, isPrimary: true });
  await page.waitForTimeout(250);
  await page.click('#hud-delete');
  await page.waitForTimeout(300);
  const after = await drawingNow();
  check('one taken out by hand stays out, that pipe marked to have none', `${after.runs.length} ${(await couplingsNow()).length} ${after.runs[0].noAutoCoupling}`, (v) => v === '1 0 true', '1 run, 0 couplings, true');
}

/* -------------------------- a short spool between two valves, not to scale */

// "Look how spool 8 is drawn, and I can't change its length — the print
// is fine" / "piece C, the same" (2026-09-24): not to scale with big
// symbols, two valves on a short run were drawn over each other and the
// pipe between them vanished. Each item now takes its symbol's width and
// each piece of pipe at least a couple of symbols; the run's handles
// lengthen the pipe pieces, not the valves.
{
  await routeLine('3"\nSTD\nORIGIN 0 0 0\nE 1400\n+BALL 300\n+BALLAIR 1000\nEND BLIND');
  await inViewMenu(() => page.check('#opt-schematic'));
  await inViewMenu(() => page.selectOption('#opt-symbols', '22'));
  await page.waitForTimeout(200);
  // Drawn short by the pencil: under what its two valves need.
  await page.evaluate(() => {
    const d = JSON.parse(localStorage.getItem('iso-draw.drawing.v1'));
    d.runs[0].visual = 400;
    localStorage.setItem('iso-draw.drawing.v1', JSON.stringify(d));
  });
  await page.reload();
  await page.waitForTimeout(600);
  await page.click('#fit');
  await page.waitForTimeout(300);
  const valves = () => page.evaluate(() => [...document.querySelectorAll('#canvas .component[data-component]')].map((g) => {
    const r = g.getBoundingClientRect();
    return { left: r.left, right: r.right };
  }).sort((a, b) => a.left - b.left));
  const [v1, v2] = await valves();
  const scale = await page.evaluate(() => {
    const t = document.querySelector('#canvas .dim-text');
    return t ? t.getBoundingClientRect().height : 10;
  });
  check('the two valves are drawn clear of each other', v2.left - v1.right, (v) => v > scale, `a gap of pipe between (> ${scale.toFixed(0)} px)`);
  const d = await drawingNow();
  const run = d.runs[0];
  const figure = page.locator(`#canvas [data-dim="${run.id}:2"]`);
  check('the spool between them keeps its own dimension to tap', await figure.count(), (v) => v >= 1, 'present');
  // Stretching the run gives the room to the pipe, the valves keep their size.
  await page.evaluate(() => {
    const d = JSON.parse(localStorage.getItem('iso-draw.drawing.v1'));
    d.runs[0].visual = 3000;
    localStorage.setItem('iso-draw.drawing.v1', JSON.stringify(d));
  });
  await page.reload();
  await page.waitForTimeout(600);
  await page.click('#fit');
  await page.waitForTimeout(300);
  const [w1, w2] = await valves();
  const pipe = await page.evaluate(() => [...document.querySelectorAll('#canvas line.pipe')].map((l) => l.getBoundingClientRect().width).reduce((a, b) => a + b, 0));
  check('drawn longer, the spool between the valves grows', (w2.left - w1.right) / pipe, (v) => v > 0.1, 'more than a tenth of the pipe drawn');
  await inViewMenu(() => page.uncheck('#opt-schematic'));
  await inViewMenu(() => page.selectOption('#opt-symbols', '15'));
  await page.waitForTimeout(200);
}

/* ------------------------------------- a valve's own dimension, typed over */

// "Dimensions from the fittings' centres, but a valve is dimensioned to its
// flange and the valve on its own, never to its centre; and the valve's
// dimension typed over too" (2026-09-24). Typed, the valve's face-to-face
// is its own; the face on the start side stays, the pipe after it gives.
{
  await routeLine('3"\nSTD\nORIGIN 0 0 0\nE 2000\n+BALL 800');
  const run = (await drawingNow()).runs[0];
  const figs = async () => page.evaluate(() => [...document.querySelectorAll('#canvas .dim-text')].map((t) => Number(t.textContent)));
  const before = await figs();
  check('a valve is dimensioned to its faces and on its own: three pieces', before.length, (v) => v === 3, '3');
  const fig = page.locator(`#canvas [data-dim="${run.id}:1"]`).first();
  const box = await fig.boundingBox();
  const at = { bubbles: true, pointerId: 12, pointerType: 'mouse', button: 0, clientX: box.x + box.width / 2, clientY: box.y + box.height / 2, isPrimary: true };
  await fig.dispatchEvent('pointerdown', at);
  await page.waitForTimeout(100);
  await fig.dispatchEvent('pointerup', at);
  await page.waitForTimeout(300);
  check('the valve\'s figure opens for typing', await page.locator('.dim-editor').count(), (v) => v === 1, '1');
  await page.keyboard.press('Control+A');
  await page.keyboard.type('250');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(400);
  const after = await figs();
  check('typed, the valve is that long, the pipe before it unchanged, after it shorter', after.join(' '), (v) => v === `${before[0]} 250 ${before[0] + before[1] + before[2] - before[0] - 250}`, `${before[0]} 250 ${before[2] - (250 - before[1])}`);
  check('and kept with the valve', (await drawingNow()).runs[0].inline[0].ff, (v) => v === 250, '250');
}

/* ------------------- a valve across a point; an olet into the pipe tapped */

// "A dimension to the centre of the valve" and "I can't pick pipe A between
// the two valves to put an olet on it" (2026-09-24): on older sheets a valve
// put on an end sat centred on it and the line was drawn on from there. The
// point is moved out to the valve's face and joined through, so the valve is
// dimensioned to its faces and the pipe after it is there to pick; an olet
// goes in the middle of the pipe tapped, never into a valve.
{
  await routeLine('2"\nSTD\nORIGIN 0 0 0\nN 150\nN 328');
  await page.evaluate(() => {
    const d = JSON.parse(localStorage.getItem('iso-draw.drawing.v1'));
    d.runs[0].inline = [{ id: 'cold1', kind: 'BALL', offset: 150 }];
    d.runs[1].inline = [{ id: 'cold2', kind: 'BALL_ACT', offset: 239, lastFlange: 'blind' }];
    d.measures = [{ id: 'mold', a: d.runs[0].from, b: d.runs[0].to }];
    localStorage.setItem('iso-draw.drawing.v1', JSON.stringify(d));
  });
  await page.reload();
  await page.waitForTimeout(600);
  await page.click('#fit');
  await page.waitForTimeout(300);
  const texts = await page.locator('#canvas .dim-text').evaluateAll((els) => els.map((e) => e.textContent).sort());
  check('a valve that lay across a point: faces, the valve, the pipe to the next valve — no dimension to its centre', texts.join(), (v) => v === '178,178,212,61', '61, 178, 212, 178');
  // Tap the pipe between the two valves, then put an olet on it.
  const mid = await page.evaluate(() => {
    const boxes = ['cold1', 'cold2'].map((id) => document.querySelector(`#canvas .component[data-component="${id}"]`).getBoundingClientRect());
    const c = boxes.map((r) => ({ x: r.left + r.width / 2, y: r.top + r.height / 2 }));
    return { x: (c[0].x + c[1].x) / 2, y: (c[0].y + c[1].y) / 2 };
  });
  const runId = (await drawingNow()).runs[0]?.id;
  const runEl = page.locator(`#canvas line.hit[data-run]`).first();
  const at = { bubbles: true, pointerId: 13, pointerType: 'mouse', button: 0, clientX: mid.x, clientY: mid.y, isPrimary: true };
  await runEl.dispatchEvent('pointerdown', at);
  await page.waitForTimeout(80);
  await runEl.dispatchEvent('pointerup', at);
  await page.waitForTimeout(300);
  await page.locator('.tool[data-olet="BW"]').click();
  await page.waitForTimeout(300);
  await page.selectOption('.dialog [data-f="olet-dn"]', 'DN15');
  await page.click('.dialog [data-confirm]');
  await page.waitForTimeout(400);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(150);
  const after = await drawingNow();
  const olet = after.nodes.find((n) => n.fittingOverride === 'OLET');
  check('the olet goes in the middle of the pipe between the valves', olet ? Math.round(olet.pos.n) : 'none', (v) => v === 345, `345 (runs ${runId ? 'as one' : '?'})`);
  check('and the hand dimension to the valve\'s centre is gone', (after.measures ?? []).length, (v) => v === 0, '0');
}

/* ------------------------------ a line never shortened past its valve */

// Typed shorter than where a valve stands, a line used to leave the valve
// across its end; now it says no.
{
  await routeLine('3"\nSTD\nORIGIN 0 0 0\nEND FLG\nE 2000\n+BALL 1500\nEND FLG');
  const g1 = (await nodesAt()).find((p) => p[1] === 0 && p[2] === 0)[0];
  const g2 = (await nodesAt()).find((p) => p[1] === 2000 && p[2] === 0)[0];
  await tapNode(g1);
  await page.click('#hud-measure');
  await page.waitForTimeout(200);
  await tapNode(g2);
  const mId = (await drawingNow()).measures[0].id;
  const fig = page.locator(`#canvas [data-dim="meas:${mId}"]`).first();
  const fb = await fig.boundingBox();
  const fat = { bubbles: true, pointerId: 14, pointerType: 'mouse', button: 0, clientX: fb.x + fb.width / 2, clientY: fb.y + fb.height / 2, isPrimary: true };
  await fig.dispatchEvent('pointerdown', fat);
  await page.waitForTimeout(100);
  await fig.dispatchEvent('pointerup', fat);
  await page.waitForTimeout(300);
  await page.keyboard.press('Control+A');
  await page.keyboard.type('1000');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(400);
  check('a line typed shorter than where its valve stands is refused', (await nodesAt()).find((p) => p[0] === g2)[1], (v) => v === 2000, '2000');
}

/* ------------------------- dragging a valve not to scale, no flicking */

// "I still can't drag the manual valve where I want; something blocks it
// and it only jumps between two points" (2026-09-24): not to scale, the
// pen was read through a layout that changed as the valve moved. Dragged
// towards the next valve, it now moves steadily and stops at its flange.
{
  await routeLine('2"\nSTD\nORIGIN 0 0 0\nN 629');
  await inViewMenu(() => page.check('#opt-schematic'));
  await inViewMenu(() => page.selectOption('#opt-symbols', '27'));
  await page.evaluate(() => {
    const d = JSON.parse(localStorage.getItem('iso-draw.drawing.v1'));
    d.runs[0].inline = [{ id: 'cman', kind: 'BALL', offset: 151 }, { id: 'cact', kind: 'BALL_ACT', offset: 540, lastFlange: 'blind' }];
    localStorage.setItem('iso-draw.drawing.v1', JSON.stringify(d));
  });
  await page.reload();
  await page.waitForTimeout(600);
  await page.click('#fit');
  await page.waitForTimeout(300);
  const centre = (id) => page.evaluate((id) => {
    const r = document.querySelector(`#canvas .component[data-component="${id}"]`).getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }, id);
  const c = await centre('cman');
  const o = await centre('cact');
  await pen('mousePressed', c.x, c.y);
  const seen = [];
  for (let i = 1; i <= 24; i += 1) {
    const t = (i / 24) * 0.8;
    await pen('mouseMoved', c.x + (o.x - c.x) * t, c.y + (o.y - c.y) * t);
    await page.waitForTimeout(40);
    const m = (await page.locator('#hud').innerText()).match(/(\d+) mm along/);
    if (m) seen.push(Number(m[1]));
  }
  await pen('mouseReleased', c.x + (o.x - c.x) * 0.8, c.y + (o.y - c.y) * 0.8);
  await page.waitForTimeout(300);
  const backwards = seen.filter((v, i) => i > 0 && v < seen[i - 1]).length;
  check('dragged towards the next valve, the valve moves steadily, never back', `${backwards} ${seen.length > 5}`, (v) => v === '0 true', '0 true');
  check('taken hold of, it does not jump: it starts from where it stood', seen[0], (v) => Math.abs(v - 151) <= 20, 'within 20 mm of 151');
  check('and stops against the next valve\'s flange', (await drawingNow()).runs[0].inline.find((c) => c.id === 'cman').offset, (v) => Math.abs(v - 238) <= 1, '238');
  await inViewMenu(() => page.uncheck('#opt-schematic'));
  await inViewMenu(() => page.selectOption('#opt-symbols', '15'));
  await page.waitForTimeout(200);
}

/* ------------------------------- a reducer slides along its line like a tee */

// "Does a reducer behave like a tee — put in a line, dragged, the pipe split
// in two, straight on a flange; the special thing is it changes the sizes"
// (2026-09-25). It went in, split and changed the sizes, but could not be
// dragged: it sits in a run of its own. Now dragging it, or either of its
// face points, moves it as one piece; the line keeps its length.
{
  await routeLine('4"\nSTD\nORIGIN 0 0 0\nEND FLG\nE 3000\nEND FLG');
  const runHit = page.locator('#canvas line.hit[data-run]').first();
  await runHit.dispatchEvent('pointerdown', { bubbles: true, pointerId: 9, pointerType: 'mouse', button: 0, isPrimary: true });
  await runHit.dispatchEvent('pointerup', { bubbles: true, pointerId: 9, pointerType: 'mouse', button: 0, isPrimary: true });
  await page.waitForTimeout(300);
  await page.locator('.tool[data-kind="RED_CONC"]').click();
  await page.waitForTimeout(300);
  await page.click('.dialog [data-confirm]');
  await page.waitForTimeout(400);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
  const faces = async () => {
    const d = await drawingNow();
    const red = d.runs.find((r) => r.inline.some((c) => c.kind === 'RED_CONC'));
    const at = (id) => d.nodes.find((n) => n.id === id).pos.e;
    return { red, a: at(red.from), b: at(red.to), sizes: d.runs.map((r) => r.dn).join() };
  };
  const before = await faces();
  check('a reducer in a line splits it, the far side takes the small size', before.sizes, (v) => v === 'DN100,DN100,DN80', 'DN100, DN100 (the reducer), DN80');
  const centre = async (sel) => page.evaluate((sel) => {
    const r = document.querySelector(sel).getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }, sel);
  const endNode = (await drawingNow()).nodes.reduce((a, n) => (n.pos.e > a.pos.e ? n : a)).id;
  const penDrag = async (from, to, frac) => {
    await pen('mousePressed', from.x, from.y);
    for (let i = 1; i <= 10; i += 1) {
      await pen('mouseMoved', from.x + (to.x - from.x) * frac * (i / 10), from.y + (to.y - from.y) * frac * (i / 10));
      await page.waitForTimeout(40);
    }
    await pen('mouseReleased', from.x + (to.x - from.x) * frac, from.y + (to.y - from.y) * frac);
    await page.waitForTimeout(400);
  };
  await penDrag(await centre(`#canvas .component[data-component="${before.red.inline[0].id}"]`), await centre(`#canvas circle.hit-dot[data-node="${endNode}"]`), 0.5);
  const moved = await faces();
  check('dragged, the reducer moves along the line as one piece', `${moved.a > before.a + 100} ${Math.round(moved.b - moved.a)} ${Math.round(before.b - before.a)}`, (v) => v.split(' ')[0] === 'true' && v.split(' ')[1] === v.split(' ')[2], 'moved on, the same length');
  check('and the line keeps its length', (await drawingNow()).nodes.find((n) => n.id === endNode).pos.e, (v) => v === 3000, '3000');
  // By a face point, back towards the start.
  await penDrag(await centre(`#canvas circle.hit-dot[data-node="${moved.red.from}"]`), await centre(`#canvas circle.hit-dot[data-node="${(await drawingNow()).runs[0].from}"]`), 0.4);
  const back = await faces();
  check('dragged by a face point, the reducer moves too, still one piece', `${back.a < moved.a - 100} ${Math.round(back.b - back.a) === Math.round(before.b - before.a)}`, (v) => v === 'true true', 'true true');
  // A flange straight on its far face, in the middle of the line: welded to
  // the reducer, the pipe beyond gives the length, nothing else moves.
  await tapNode(back.red.to);
  await page.locator('.tool[data-kind="FLG_WN"]').click();
  await page.waitForTimeout(400);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
  await page.click('#tabs button:has-text("Welds")');
  await page.waitForTimeout(200);
  const weldRows = await page.locator('#tab-body table tbody tr').allInnerTexts();
  await page.click('#tabs button:has-text("Route")');
  await page.waitForTimeout(200);
  check('a flange on the reducer\'s face is welded straight to it, at its small size', weldRows.filter((r) => /3"\tBW\tCON RED 4" X 3" \/ WELD NECK FLANGE/.test(r)).length, (v) => v === 1, '1 weld 3" CON RED 4" X 3" / WELD NECK FLANGE');
  check('no pipe is left between them, and the line keeps its length', `${weldRows.filter((r) => /PIPE \/ CON RED/.test(r)).length} ${(await drawingNow()).nodes.find((n) => n.id === endNode).pos.e} ${await page.locator('#hud').innerText().then((t) => /shorter than/.test(t))}`, (v) => v === '1 3000 false', '1 3000 false');
  const withFlange = await faces();
  await penDrag(await centre(`#canvas .component[data-component="${before.red.inline[0].id}"]`), await centre(`#canvas circle.hit-dot[data-node="${endNode}"]`), 0.3);
  const after = await faces();
  check('with its flange on, the reducer still drags as one piece', `${after.a > withFlange.a + 50} ${Math.round(after.b - after.a) === Math.round(withFlange.b - withFlange.a)}`, (v) => v === 'true true', 'true true');
}

/* ------------------- a valve's flange welded straight to a reducer, no pipe */

// "I still cannot draw the flange welded to the reducer" (his DESHANIM sheet,
// 2026-10-20): reducer 3"x2", the regulator's flange on its face, the
// regulator, and a reducer 2"x3" on its other flange, with no pipe between.
{
  await routeLine('3"\nSTD\nORIGIN 0 0 0\nEND FLG\nE 3000\nEND FLG');
  await page.click('#fit');
  await page.waitForTimeout(200);
  const firstRun = (await drawingNow()).runs[0].id;
  const runHit = page.locator(`#canvas line.hit[data-run="${firstRun}"]`).first();
  await runHit.dispatchEvent('pointerdown', { bubbles: true, pointerId: 9, pointerType: 'mouse', button: 0, isPrimary: true });
  await runHit.dispatchEvent('pointerup', { bubbles: true, pointerId: 9, pointerType: 'mouse', button: 0, isPrimary: true });
  await page.waitForTimeout(300);
  await page.locator('.tool[data-kind="RED_CONC"]').click();
  await page.waitForTimeout(300);
  await page.selectOption('.dialog [data-f="red-small"]', 'DN50');
  await page.click('.dialog [data-confirm]');
  await page.waitForTimeout(400);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
  const redRun = (await drawingNow()).runs.find((r) => r.inline.some((c) => c.kind === 'RED_CONC'));
  await tapNode(redRun.to);
  await page.locator('.tool[data-kind="REGULATOR"]').click();
  await page.waitForTimeout(400);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
  const weldRows = async () => {
    await page.click('#tabs button:has-text("Welds")');
    await page.waitForTimeout(200);
    const rows = await page.locator('#tab-body table tbody tr').allInnerTexts();
    await page.click('#tabs button:has-text("Route")');
    await page.waitForTimeout(200);
    return rows;
  };
  let rows = await weldRows();
  check('a regulator picked on the reducer\'s face is welded straight to it: one weld, no pipe', `${rows.filter((r) => /2"\tBW\tCON RED 3" X 2" \/ WELD NECK FLANGE/.test(r)).length} ${rows.filter((r) => /PIPE \/ CON RED 3" X 2"/.test(r)).length} ${rows.length}`, (v) => v === '1 1 5', '1 weld CON RED / WELD NECK FLANGE, the reducer\'s other weld to the pipe, 5 in all');
  const reg = (await drawingNow()).runs.flatMap((r) => r.inline).find((c) => c.kind === 'REGULATOR');
  await page.locator(`#canvas .component[data-component="${reg.id}"]`).first().click({ force: true });
  await page.waitForTimeout(250);
  await page.locator('.tool[data-kind="RED_CONC"]').click();
  await page.waitForTimeout(300);
  check('a reducer picked with the valve asks with the valve on one side and its small end there', `${await page.locator('.dialog .red-preview').evaluate((e) => e.textContent.replace(/\s+/g, ' ').trim())}`, (v) => /PRESSURE REGULATOR/.test(v) && /LINE/.test(v), 'PRESSURE REGULATOR … LINE');
  await page.selectOption('.dialog [data-f="red-large"]', 'DN80');
  await page.click('.dialog [data-confirm]');
  await page.waitForTimeout(400);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
  rows = await weldRows();
  check('and the reducer goes straight on the regulator\'s other flange: reducer, regulator, reducer, no pipe', `${rows.filter((r) => /2"\tBW\tCON RED 3" X 2" \/ WELD NECK FLANGE/.test(r)).length} ${rows.filter((r) => /PIPE \/ WELD NECK FLANGE/.test(r) && /\t2"\t/.test(r)).length}`, (v) => v === '2 0', '2 welds CON RED / WELD NECK FLANGE, no 2" pipe weld');
  const d = await drawingNow();
  check('the line keeps its ends; the pipe after it is 3" again', `${Math.max(...d.nodes.map((n) => n.pos.e))} ${d.runs[d.runs.length - 1].dn}`, (v) => v === '3000 DN80', '3000 DN80');
}

/* ------------------- one length of pipe picked in a run with valves, deleted */

// "This marked pipe should be only between W2 and W3, not through the valve
// and the filter, and I should be able to delete it so the reducer is
// welded straight to the flange" (his DESHANIM sheet, 2026-10-21).
{
  await routeLine('3"\nSTD\nORIGIN 0 0 0\nEND FLG\nE 3000\nEND FLG');
  await page.click('#fit');
  await page.waitForTimeout(200);
  const firstRun = (await drawingNow()).runs[0].id;
  const runHit = page.locator(`#canvas line.hit[data-run="${firstRun}"]`).first();
  await runHit.dispatchEvent('pointerdown', { bubbles: true, pointerId: 9, pointerType: 'mouse', button: 0, isPrimary: true });
  await runHit.dispatchEvent('pointerup', { bubbles: true, pointerId: 9, pointerType: 'mouse', button: 0, isPrimary: true });
  await page.waitForTimeout(300);
  await page.locator('.tool[data-kind="RED_CONC"]').click();
  await page.waitForTimeout(300);
  await page.selectOption('.dialog [data-f="red-small"]', 'DN50');
  await page.click('.dialog [data-confirm]');
  await page.waitForTimeout(400);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
  // A regulator along the 2" pipe, with pipe either side of it.
  const small = (await drawingNow()).runs.find((r) => r.dn === 'DN50' && r.inline.length === 0);
  const smallHit = page.locator(`#canvas line.hit[data-run="${small.id}"]`).first();
  await smallHit.dispatchEvent('pointerdown', { bubbles: true, pointerId: 9, pointerType: 'mouse', button: 0, isPrimary: true });
  await smallHit.dispatchEvent('pointerup', { bubbles: true, pointerId: 9, pointerType: 'mouse', button: 0, isPrimary: true });
  await page.waitForTimeout(300);
  await page.locator('.tool[data-kind="REGULATOR"]').click();
  await page.waitForTimeout(400);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
  // Tap the pipe a little way in from the reducer.
  const ends = await page.evaluate((id) => {
    const l = document.querySelector(`#canvas line.hit[data-run="${id}"]`);
    const m = l.getScreenCTM();
    const pt = (x, y) => new DOMPoint(x, y).matrixTransform(m);
    return [pt(+l.getAttribute('x1'), +l.getAttribute('y1')), pt(+l.getAttribute('x2'), +l.getAttribute('y2'))].map((q) => ({ x: q.x, y: q.y }));
  }, small.id);
  const tapAt = { x: ends[0].x + (ends[1].x - ends[0].x) * 0.12, y: ends[0].y + (ends[1].y - ends[0].y) * 0.12 };
  const ev = { bubbles: true, pointerId: 9, pointerType: 'mouse', button: 0, isPrimary: true, clientX: tapAt.x, clientY: tapAt.y };
  await smallHit.dispatchEvent('pointerdown', ev);
  await smallHit.dispatchEvent('pointerup', ev);
  await page.waitForTimeout(300);
  const picked = await page.evaluate(() => [...document.querySelectorAll('#canvas .pipe.selected')].map((l) => Math.hypot(l.x2.baseVal.value - l.x1.baseVal.value, l.y2.baseVal.value - l.y1.baseVal.value)));
  const whole = Math.hypot(ends[1].x - ends[0].x, ends[1].y - ends[0].y);
  check('in a run with a valve only the length of pipe tapped is picked', `${picked.length} ${picked[0] < whole * 0.7}`, (v) => v === '1 true', '1 true');
  const endBefore = Math.max(...(await drawingNow()).nodes.map((n) => n.pos.e));
  await page.click('#hud-delete');
  await page.waitForTimeout(400);
  const d = await drawingNow();
  await page.click('#tabs button:has-text("Welds")');
  await page.waitForTimeout(200);
  const rows = await page.locator('#tab-body table tbody tr').allInnerTexts();
  await page.click('#tabs button:has-text("Route")');
  await page.waitForTimeout(200);
  check('Delete pipe takes that length out: the regulator is welded straight to the reducer', `${rows.filter((r) => /CON RED 3" X 2" \/ WELD NECK FLANGE/.test(r)).length} ${d.runs.flatMap((r) => r.inline).filter((c) => c.kind === 'REGULATOR').length}`, (v) => v === '1 1', '1 weld, the regulator still there');
  check('and what lies beyond comes back by that length', Math.max(...d.nodes.map((n) => n.pos.e)) < endBefore - 100, (v) => v === true, 'the far end nearer');
}

/* ------------------------------ a flange on the end picked, its size changed */

// "Let me pick the flange so I can change its diameter" (his DESHANIM sheet,
// 2026-10-21): the end's panel has its size; alone it is its pipe's size,
// welded to a reducer it is that end of the reducer.
{
  await routeLine('3"\nSTD\nORIGIN 0 0 0\nEND FLG\nE 2000\nEND FLG');
  await page.click('#fit');
  await page.waitForTimeout(200);
  const startId = (await drawingNow()).runs[0].from;
  await tapNode(startId);
  check('a flange end\'s panel names the flange and offers its size', `${await page.locator('#tab-body h3').first().innerText()} ${await page.inputValue('#tab-body [data-f="end-dn"]')}`, (v) => /WELD NECK FLANGE/.test(v) && v.endsWith('DN80'), 'POINT — LINE END — WELD NECK FLANGE DN80');
  await page.selectOption('#tab-body [data-f="end-dn"]', 'DN100');
  await page.waitForTimeout(400);
  check('alone, the flange and its pipe take the new size', (await drawingNow()).runs.map((r) => r.dn).join(), (v) => v === 'DN100', 'DN100');
  await page.locator('.tool[data-kind="RED_CONC"]').click();
  await page.waitForTimeout(300);
  await page.click('.dialog [data-confirm]');
  await page.waitForTimeout(400);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
  await tapNode(startId);
  await page.selectOption('#tab-body [data-f="end-dn"]', 'DN150');
  await page.waitForTimeout(400);
  await page.click('#tabs button:has-text("Welds")');
  await page.waitForTimeout(200);
  const rows = await page.locator('#tab-body table tbody tr').allInnerTexts();
  await page.click('#tabs button:has-text("Route")');
  await page.waitForTimeout(200);
  check('welded to a reducer, the reducer\'s end takes the flange\'s new size', rows.filter((r) => /6"\tBW\tCON RED 6" X 4" \/ WELD NECK FLANGE/.test(r)).length, (v) => v === 1, '1 weld 6" CON RED 6" X 4" / WELD NECK FLANGE');
}

/* --------------- a figure under a support's touch target; a free piece with no pipe */

// "I cannot change the 161 or the 120" (his DESHANIM sheet, 2026-10-21):
// each figure lay under a support's touch target, and a dimension deleted
// after the regulator (a free piece with no pipe in it to give) refused
// every other figure on the line. A tap on a figure is the figure's, and
// with no pipe to give the figure is typed the usual way, the total going
// with it — never by shrinking a run its fittings already overrun.
{
  const desh = {"version":1,"meta":{"project":"DESH TEST","sheet":"1 of 1"},"options":{"snap":10,"scale":0.06,"schematic":true,"schematicLength":1500,"showDimensions":true,"showWelds":true,"showItems":true,"showNodeLabels":true,"showGrid":true,"northRotation":2,"joint":"BW","pipeSchedule":"SCH40","fittingThickness":"STD","sheetScale":10,"northArrow":135},"nodes":[{"id":"n2kpsn","pos":{"e":-407,"n":0,"u":0},"terminal":{"kind":"FLG_WN"}},{"id":"n3jgmg","pos":{"e":332,"n":0,"u":0}},{"id":"n6rbyu","pos":{"e":-180,"n":0,"u":0}},{"id":"neixdg","pos":{"e":953,"n":0,"u":0}},{"id":"nhxpva","pos":{"e":493,"n":0,"u":0}},{"id":"nldg8r","pos":{"e":1073,"n":0,"u":0}},{"id":"nnw6aw","pos":{"e":1073,"n":350,"u":0}},{"id":"np8s6i","pos":{"e":1073,"n":350,"u":2240}},{"id":"n1arnfm","pos":{"e":8873,"n":350,"u":2240},"terminal":{"kind":"CONTINUATION","note":"CONT. ON SH.2","dn":"DN80","schedule":"SCH40"}}],"runs":[{"id":"r49tym","from":"n2kpsn","to":"n6rbyu","dn":"DN80","schedule":"SCH40","inline":[{"id":"c5dksf","kind":"RED_CONC","offset":157,"dn":"DN150","dn2":"DN80"}],"visual":144},{"id":"r7pio6","from":"n6rbyu","to":"n3jgmg","dn":"DN80","schedule":"SCH40","inline":[{"id":"c9vy4s","kind":"BALL","offset":169.5,"bare":1},{"id":"cdzkgu","kind":"FILTER","offset":391.5,"bare":0,"lastFlange":"none"}],"visual":220},{"id":"rfiatp","from":"n3jgmg","to":"nhxpva","dn":"DN80","schedule":"SCH40","inline":[{"id":"c139xua","kind":"SUPPORT","offset":80.5}],"visual":248},{"id":"ri7d1r","from":"nhxpva","to":"neixdg","dn":"DN80","schedule":"SCH40","inline":[{"id":"cgacah","kind":"RED_CONC","offset":44.5,"dn":"DN80","dn2":"DN50"},{"id":"ckr4s3","kind":"REGULATOR","offset":271.5}],"visual":144},{"id":"rmcdr2","from":"neixdg","to":"nldg8r","dn":"DN80","schedule":"SCH40","inline":[{"id":"c14r5s5","kind":"SUPPORT","offset":70}],"visual":280},{"id":"roeg4x","from":"nldg8r","to":"nnw6aw","dn":"DN80","schedule":"SCH40","inline":[],"visual":350},{"id":"rqinem","from":"nnw6aw","to":"np8s6i","dn":"DN80","schedule":"SCH40","inline":[],"visual":590},{"id":"rsrrb3","from":"np8s6i","to":"n1arnfm","dn":"DN80","schedule":"SCH40","inline":[],"visual":650}],"dimOverrides":{"ri7d1r:2":{"hidden":true}},"measures":[{"id":"m1a0ub","a":"n2kpsn","b":"nldg8r"}]};
  const loadDesh = async () => {
    await page.evaluate((d) => localStorage.setItem('iso-draw.drawing.v1', JSON.stringify(d)), desh);
    await page.reload();
    await page.waitForTimeout(700);
    await page.click('#fit');
    await page.waitForTimeout(300);
  };
  const figures = () => page.evaluate(() => [...document.querySelectorAll('#canvas text.dim-text')].map((e) => e.textContent).join(' '));
  const typeOn = async (key, digits) => {
    const box = await page.locator(`#canvas [data-dim="${key}"]`).first().boundingBox();
    const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    const under = await page.evaluate(({ x, y }) => document.elementsFromPoint(x, y).map((e) => e.getAttribute('data-component') ?? '').filter(Boolean).join(), at);
    await penTap(at.x, at.y);
    const opened = await page.locator('.dim-editor').count();
    if (opened) {
      for (const k of digits) await page.locator(`.dim-keypad [data-key="${k}"]`).dispatchEvent('pointerdown', { bubbles: true });
      await page.locator('.dim-keypad [data-key="OK"]').dispatchEvent('pointerdown', { bubbles: true });
      await page.waitForTimeout(500);
    }
    return `${opened} ${under ? 'under ' + under : 'clear'}`;
  };
  await loadDesh();
  check('his sheet reads 161 and 120 to begin with', await figures(), (v) => / 161 /.test(v) && / 120 /.test(v), '161, 120');
  // The total by hand, flange to the elbow, as it reads before.
  const total = async () => Number((await figures()).split(' ').pop());
  const totalBefore = await total();
  const regEnd = (await drawingNow()).nodes.find((n) => n.id === 'neixdg').pos.e;
  const tapped161 = await typeOn('rfiatp:0', '200');
  check('the 161 opens (under the support or not) and takes 200, the total going with it', `${tapped161.split(' ')[0]} ${/ 200 /.test(await figures())} ${(await total()) - totalBefore}`, (v) => v === '1 true 39', '1 true 39');
  await loadDesh();
  await typeOn('rmcdr2:0', '150');
  const d = await drawingNow();
  check('the 120 takes 150: what lies beyond goes on, the regulator\'s run is not shrunk', `${/ 150 /.test(await figures())} ${(await total()) - totalBefore} ${d.nodes.find((n) => n.id === 'neixdg').pos.e === regEnd}`, (v) => v === 'true 30 true', 'true 30 true');
}

/* ------------- a reducer on his old regulator: no stray pipe, no stray weld */

// "I cannot put a reducer straight on the flange, and it adds a W7 I do not
// understand" (his DESHANIM sheet, 2026-10-21): the regulator, drawn in the
// same run as the 3" x 2" reducer before reducers had runs of their own,
// was sized 3"; resized to 2" by the new reducer it shrank and left pipe
// and welds either side. Now it is 2" from the start, against the reducer,
// and the new reducer goes straight on its far flange.
{
  await page.evaluate((d) => localStorage.setItem('iso-draw.drawing.v1', JSON.stringify(d)), {"version":1,"meta":{"project":"DESH TEST 2","sheet":"1 of 1"},"options":{"snap":10,"scale":0.06,"schematic":true,"schematicLength":1500,"showDimensions":true,"showWelds":true,"showItems":true,"showNodeLabels":true,"showGrid":true,"northRotation":2,"joint":"BW","pipeSchedule":"SCH40","fittingThickness":"STD","sheetScale":10,"northArrow":135},"nodes":[{"id":"n2kpsn","pos":{"e":-407,"n":0,"u":0},"terminal":{"kind":"FLG_WN"}},{"id":"n3jgmg","pos":{"e":332,"n":0,"u":0}},{"id":"n6rbyu","pos":{"e":-180,"n":0,"u":0}},{"id":"neixdg","pos":{"e":953,"n":0,"u":0}},{"id":"nhxpva","pos":{"e":493,"n":0,"u":0}},{"id":"nldg8r","pos":{"e":1073,"n":0,"u":0}},{"id":"nnw6aw","pos":{"e":1073,"n":350,"u":0}},{"id":"np8s6i","pos":{"e":1073,"n":350,"u":2240}},{"id":"n1arnfm","pos":{"e":8873,"n":350,"u":2240},"terminal":{"kind":"CONTINUATION","note":"CONT. ON SH.2","dn":"DN80","schedule":"SCH40"}}],"runs":[{"id":"r49tym","from":"n2kpsn","to":"n6rbyu","dn":"DN80","schedule":"SCH40","inline":[{"id":"c5dksf","kind":"RED_CONC","offset":157,"dn":"DN150","dn2":"DN80"}],"visual":144},{"id":"r7pio6","from":"n6rbyu","to":"n3jgmg","dn":"DN80","schedule":"SCH40","inline":[{"id":"c9vy4s","kind":"BALL","offset":169.5,"bare":1},{"id":"cdzkgu","kind":"FILTER","offset":391.5,"bare":0,"lastFlange":"none"}],"visual":220},{"id":"rfiatp","from":"n3jgmg","to":"nhxpva","dn":"DN80","schedule":"SCH40","inline":[{"id":"c139xua","kind":"SUPPORT","offset":80.5}],"visual":248},{"id":"ri7d1r","from":"nhxpva","to":"neixdg","dn":"DN80","schedule":"SCH40","inline":[{"id":"cgacah","kind":"RED_CONC","offset":44.5,"dn":"DN80","dn2":"DN50"},{"id":"ckr4s3","kind":"REGULATOR","offset":271.5}],"visual":144},{"id":"rmcdr2","from":"neixdg","to":"nldg8r","dn":"DN80","schedule":"SCH40","inline":[{"id":"c14r5s5","kind":"SUPPORT","offset":70}],"visual":280},{"id":"roeg4x","from":"nldg8r","to":"nnw6aw","dn":"DN80","schedule":"SCH40","inline":[],"visual":350},{"id":"rqinem","from":"nnw6aw","to":"np8s6i","dn":"DN80","schedule":"SCH40","inline":[],"visual":590},{"id":"rsrrb3","from":"np8s6i","to":"n1arnfm","dn":"DN80","schedule":"SCH40","inline":[],"visual":650}],"dimOverrides":{"ri7d1r:2":{"hidden":true}},"measures":[{"id":"m1a0ub","a":"n2kpsn","b":"nldg8r"}]});
  await page.reload();
  await page.waitForTimeout(700);
  await page.click('#fit');
  await page.waitForTimeout(300);
  const reg = (await drawingNow()).runs.flatMap((r) => r.inline).find((c) => c.kind === 'REGULATOR');
  check('the old regulator after the 3" x 2" reducer is 2"', reg.dn, (v) => v === 'DN50', 'DN50');
  await page.locator(`#canvas .component[data-component="${reg.id}"]`).first().click({ force: true });
  await page.waitForTimeout(300);
  await page.locator('.tool[data-kind="RED_CONC"]').click();
  await page.waitForTimeout(300);
  await page.selectOption('.dialog [data-f="red-large"]', 'DN80');
  await page.selectOption('.dialog [data-f="red-small"]', 'DN50');
  await page.click('.dialog [data-confirm]');
  await page.waitForTimeout(400);
  await page.keyboard.press('Escape');
  await page.click('#tabs button:has-text("Welds")');
  await page.waitForTimeout(250);
  const rows = await page.locator('#tab-body table tbody tr').allInnerTexts();
  await page.click('#tabs button:has-text("Route")');
  await page.waitForTimeout(200);
  check('reducer, regulator, reducer: welded straight, no 2" pipe and no extra weld', `${rows.filter((r) => /2"\tBW\tCON RED 3" X 2" \/ WELD NECK FLANGE/.test(r)).length} ${rows.filter((r) => /\t2"\tBW\tPIPE \//.test(r)).length}`, (v) => v === '2 0', '2 0');
  check('and the reducer straight on the elbow beyond is one weld', rows.filter((r) => /CON RED 3" X 2" \/ 90 ELBOW LR/.test(r)).length, (v) => v === 1, '1');
}

/* ------- pipe, a point and pipe between the regulator and the reducer */

// "Tried, still not fixed" (his DESHANIM sheet, 2026-10-21): a reducer put
// along the pipe after the regulator before it could go on its flange left
// pipe, a point welded pipe to pipe and more pipe between them. The pipe
// tapped is picked on through the point, and Delete pipe takes it all out:
// the reducer welded straight to the flange, no pipe-to-pipe weld left.
{
  await page.evaluate((d) => localStorage.setItem('iso-draw.drawing.v1', JSON.stringify(d)), {"version":1,"meta":{"project":"DESH TEST 3","sheet":"1 of 1"},"options":{"snap":10,"scale":0.06,"schematic":true,"schematicLength":1500,"showDimensions":true,"showWelds":true,"showItems":true,"showNodeLabels":true,"showGrid":true,"northRotation":2,"joint":"BW","pipeSchedule":"SCH40","fittingThickness":"STD","sheetScale":10,"northArrow":135},"nodes":[{"id":"n2kpsn","pos":{"e":-407,"n":0,"u":0},"terminal":{"kind":"FLG_WN"}},{"id":"n3jgmg","pos":{"e":332,"n":0,"u":0}},{"id":"n6rbyu","pos":{"e":-180,"n":0,"u":0}},{"id":"neixdg","pos":{"e":953,"n":0,"u":0}},{"id":"nhxpva","pos":{"e":493,"n":0,"u":0}},{"id":"nldg8r","pos":{"e":1073,"n":0,"u":0}},{"id":"nnw6aw","pos":{"e":1073,"n":350,"u":0}},{"id":"np8s6i","pos":{"e":1073,"n":350,"u":2240}},{"id":"n1arnfm","pos":{"e":8873,"n":350,"u":2240},"terminal":{"kind":"CONTINUATION","note":"CONT. ON SH.2","dn":"DN80","schedule":"SCH40"}},{"id":"n3zlk2","pos":{"e":1057.5,"n":0,"u":0}},{"id":"n5ln2s","pos":{"e":968.5,"n":0,"u":0}}],"runs":[{"id":"r49tym","from":"n2kpsn","to":"n6rbyu","dn":"DN80","schedule":"SCH40","inline":[{"id":"c5dksf","kind":"RED_CONC","offset":157,"dn":"DN150","dn2":"DN80"}],"visual":144},{"id":"r7pio6","from":"n6rbyu","to":"n3jgmg","dn":"DN80","schedule":"SCH40","inline":[{"id":"c9vy4s","kind":"BALL","offset":169.5,"bare":1},{"id":"cdzkgu","kind":"FILTER","offset":391.5,"bare":0,"lastFlange":"none"}],"visual":220},{"id":"rfiatp","from":"n3jgmg","to":"nhxpva","dn":"DN80","schedule":"SCH40","inline":[{"id":"c139xua","kind":"SUPPORT","offset":80.5}],"visual":248},{"id":"ri7d1r","from":"nhxpva","to":"neixdg","dn":"DN50","schedule":"SCH40","inline":[{"id":"cgacah","kind":"RED_CONC","offset":44.5,"dn":"DN80","dn2":"DN50"},{"id":"ckr4s3","kind":"REGULATOR","offset":271.5}],"visual":144},{"id":"rmcdr2","from":"neixdg","to":"n5ln2s","dn":"DN50","schedule":"SCH40","inline":[],"visual":144},{"id":"r6t8sg","from":"n5ln2s","to":"n3zlk2","dn":"DN50","schedule":"SCH40","inline":[{"id":"c29p67","kind":"RED_CONC","offset":44.5,"dn":"DN80","dn2":"DN50","flip":true},{"id":"c14r5s5","kind":"SUPPORT","offset":54.5}],"visual":144},{"id":"r4i7p4","from":"n3zlk2","to":"nldg8r","dn":"DN80","schedule":"SCH40","inline":[],"visual":144},{"id":"roeg4x","from":"nldg8r","to":"nnw6aw","dn":"DN80","schedule":"SCH40","inline":[],"visual":350},{"id":"rqinem","from":"nnw6aw","to":"np8s6i","dn":"DN80","schedule":"SCH40","inline":[],"visual":590},{"id":"rsrrb3","from":"np8s6i","to":"n1arnfm","dn":"DN80","schedule":"SCH40","inline":[],"visual":650}],"weldOverrides":{},"dimOverrides":{"ri7d1r:2":{"hidden":true}},"measures":[{"id":"m1a0ub","a":"n2kpsn","b":"nldg8r"}],"id":"d1basa"});
  await page.reload();
  await page.waitForTimeout(700);
  await page.click('#fit');
  await page.waitForTimeout(300);
  const dot = await page.locator('circle.hit-dot[data-node="neixdg"]').boundingBox();
  for (let i = 0; i < 4; i++) {
    await page.mouse.move(dot.x + dot.width / 2, dot.y + dot.height / 2);
    await page.mouse.wheel(0, -300);
    await page.waitForTimeout(300);
  }
  await page.waitForTimeout(300);
  const ends = await page.evaluate(() => {
    const l = document.querySelector('#canvas line.hit[data-run="rmcdr2"]');
    const m = l.getScreenCTM();
    const p = (x, y) => { const q = new DOMPoint(x, y).matrixTransform(m); return [q.x, q.y]; };
    return [p(+l.getAttribute('x1'), +l.getAttribute('y1')), p(+l.getAttribute('x2'), +l.getAttribute('y2'))];
  });
  await page.mouse.click((ends[0][0] + ends[1][0]) / 2, (ends[0][1] + ends[1][1]) / 2);
  await page.waitForTimeout(300);
  check('the pipe tapped is picked on through the point welded pipe to pipe', await page.locator('#canvas .pipe.selected').count(), (v) => v === 2, '2 lengths');
  await page.click('#hud-delete');
  await page.waitForTimeout(400);
  const d = await drawingNow();
  await page.click('#tabs button:has-text("Welds")');
  await page.waitForTimeout(250);
  const rows = await page.locator('#tab-body table tbody tr').allInnerTexts();
  await page.click('#tabs button:has-text("Route")');
  await page.waitForTimeout(200);
  check('Delete pipe: the reducer welded straight to the regulator\'s flange, the point and its weld gone', `${rows.filter((r) => /2"\tBW\tCON RED 3" X 2" \/ WELD NECK FLANGE/.test(r)).length} ${rows.filter((r) => /\t2"\tBW\tPIPE \/ PIPE/.test(r)).length} ${d.nodes.some((n) => n.id === 'neixdg')} ${d.runs.length}`, (v) => v === '1 0 false 9', '1 0 false 9');
}

// "Still not working" (same sheet, after): the pipe between the valve's
// flange and the reducer was a run of its own, face to face, and taking it
// out would have left a run of no length, so nothing happened. It is joined
// on to the reducer's run and comes out; the panel's Delete pipe does the
// same as the HUD's (it used to delete the run and cut the line in two).
{
  await page.evaluate((d) => localStorage.setItem('iso-draw.drawing.v1', JSON.stringify(d)), {"version":1,"meta":{"project":"GAP TEST","sheet":"1 of 1"},"options":{"snap":10,"scale":0.06,"schematic":true,"schematicLength":1500,"showDimensions":true,"showWelds":true,"showItems":true,"showNodeLabels":true,"showGrid":true,"northRotation":2,"joint":"BW","pipeSchedule":"SCH40","fittingThickness":"STD","sheetScale":10,"northArrow":135},"nodes":[{"id":"na","pos":{"e":0,"n":0,"u":0},"terminal":{"kind":"FLG_WN"}},{"id":"nb","pos":{"e":400,"n":0,"u":0}},{"id":"nc","pos":{"e":500,"n":0,"u":0}},{"id":"nd","pos":{"e":589,"n":0,"u":0}},{"id":"ne","pos":{"e":1500,"n":0,"u":0}}],"runs":[{"id":"r1","from":"na","to":"nb","dn":"DN50","schedule":"SCH40","inline":[{"id":"cv","kind":"BALL","offset":249}]},{"id":"r2","from":"nb","to":"nc","dn":"DN50","schedule":"SCH40","inline":[]},{"id":"r3","from":"nc","to":"nd","dn":"DN50","schedule":"SCH40","inline":[{"id":"cr","kind":"RED_CONC","offset":44.5,"dn":"DN80","dn2":"DN50","flip":true}]},{"id":"r4","from":"nd","to":"ne","dn":"DN80","schedule":"SCH40","inline":[]}]});
  await page.reload();
  await page.waitForTimeout(700);
  await page.click('#fit');
  await page.waitForTimeout(300);
  const ends = await page.evaluate(() => {
    const l = document.querySelector('#canvas line.hit[data-run="r2"]');
    const m = l.getScreenCTM();
    const p = (x, y) => { const q = new DOMPoint(x, y).matrixTransform(m); return [q.x, q.y]; };
    return [p(+l.getAttribute('x1'), +l.getAttribute('y1')), p(+l.getAttribute('x2'), +l.getAttribute('y2'))];
  });
  await page.mouse.click((ends[0][0] + ends[1][0]) / 2, (ends[0][1] + ends[1][1]) / 2);
  await page.waitForTimeout(300);
  await page.click('#tab-body [data-a="delete-run"]');
  await page.waitForTimeout(400);
  const d = await drawingNow();
  await page.click('#tabs button:has-text("Welds")');
  await page.waitForTimeout(250);
  const rows = await page.locator('#tab-body table tbody tr').allInnerTexts();
  await page.click('#tabs button:has-text("Route")');
  await page.waitForTimeout(200);
  check('a whole run of pipe between a valve\'s flange and a reducer comes out: one weld, the line whole', `${rows.filter((r) => /2"\tBW\tCON RED 3" X 2" \/ WELD NECK FLANGE/.test(r)).length} ${rows.length} ${d.runs.length} ${d.nodes.find((n) => n.id === 'ne')?.pos.e}`, (v) => v === '1 4 3 1400', '1 4 3 1400');
}

/* -------------------- Tidy keeps clear of the symbols and the figures */

// "Tidy is not doing the job well" (his DESHANIM sheet, 2026-10-21): the
// dimension row ran through the support's base and the valves (Tidy knew
// each item only as a circle round its centre), a balloon sat on a figure,
// and short pieces' figures ran together. Now the symbols are traced, a
// label over a figure is the worst place there is, and the pieces along
// the line keep to one or two rows with their figures apart.
{
  await page.evaluate((d) => localStorage.setItem('iso-draw.drawing.v1', JSON.stringify(d)), {"version":1,"meta":{"project":"TIDY TEST","sheet":"1 of 1"},"options":{"snap":10,"scale":0.06,"schematic":true,"schematicLength":1500,"showDimensions":true,"showWelds":true,"showItems":true,"showNodeLabels":true,"showGrid":true,"northRotation":2,"joint":"BW","pipeSchedule":"SCH40","fittingThickness":"STD","sheetScale":10,"northArrow":135},"nodes":[{"id":"n2kpsn","pos":{"e":-407,"n":0,"u":0},"terminal":{"kind":"FLG_WN"}},{"id":"n3jgmg","pos":{"e":332,"n":0,"u":0}},{"id":"n6rbyu","pos":{"e":-180,"n":0,"u":0}},{"id":"neixdg","pos":{"e":909,"n":0,"u":0}},{"id":"nhxpva","pos":{"e":493,"n":0,"u":0}},{"id":"nldg8r","pos":{"e":1112,"n":0,"u":0}},{"id":"nnw6aw","pos":{"e":1112,"n":350,"u":0}},{"id":"np8s6i","pos":{"e":1112,"n":350,"u":2240}},{"id":"n1arnfm","pos":{"e":8912,"n":350,"u":2240},"terminal":{"kind":"CONTINUATION","note":"CONT. ON SH.2","dn":"DN80","schedule":"SCH40"}},{"id":"n6zrei","pos":{"e":998,"n":0,"u":0}}],"runs":[{"id":"r49tym","from":"n2kpsn","to":"n6rbyu","dn":"DN80","schedule":"SCH40","inline":[{"id":"c5dksf","kind":"RED_CONC","offset":157,"dn":"DN150","dn2":"DN80"}],"visual":144},{"id":"r7pio6","from":"n6rbyu","to":"n3jgmg","dn":"DN80","schedule":"SCH40","inline":[{"id":"c9vy4s","kind":"BALL","offset":169.5,"bare":1},{"id":"cdzkgu","kind":"FILTER","offset":391.5,"bare":0,"lastFlange":"none"}],"visual":220},{"id":"rfiatp","from":"n3jgmg","to":"nhxpva","dn":"DN80","schedule":"SCH40","inline":[{"id":"c139xua","kind":"SUPPORT","offset":80.5}],"visual":248},{"id":"ri7d1r","from":"nhxpva","to":"neixdg","dn":"DN50","schedule":"SCH40","inline":[{"id":"cgacah","kind":"RED_CONC","offset":44.5,"dn":"DN80","dn2":"DN50"},{"id":"ckr4s3","kind":"REGULATOR","offset":252.5,"dn":"DN50"}],"visual":144},{"id":"rmcdr2","from":"neixdg","to":"n6zrei","dn":"DN50","schedule":"SCH40","inline":[{"id":"c5mwf2","kind":"RED_CONC","offset":44.5,"dn":"DN80","dn2":"DN50","flip":true}],"visual":144},{"id":"r7h1pv","from":"n6zrei","to":"nldg8r","dn":"DN80","schedule":"SCH40","inline":[{"id":"c14r5s5","kind":"SUPPORT","offset":64}],"visual":144},{"id":"roeg4x","from":"nldg8r","to":"nnw6aw","dn":"DN80","schedule":"SCH40","inline":[],"visual":350},{"id":"rqinem","from":"nnw6aw","to":"np8s6i","dn":"DN80","schedule":"SCH40","inline":[],"visual":590},{"id":"rsrrb3","from":"np8s6i","to":"n1arnfm","dn":"DN80","schedule":"SCH40","inline":[],"visual":650}],"weldOverrides":{},"dimOverrides":{"ri7d1r:2":{"hidden":true}},"measures":[{"id":"m1a0ub","a":"n2kpsn","b":"nldg8r"}],"id":"d16mk1"});
  await page.reload();
  await page.waitForTimeout(700);
  await page.click('#fit');
  await page.waitForTimeout(300);
  await page.click('#tidy');
  await page.waitForTimeout(1200);
  const d = await drawingNow();
  const off = (k) => Math.round((d.dimOverrides?.[k]?.offset ?? NaN) * 100);
  check('Tidy: the pieces along the valves lie in one or two rows, not a staircase', new Set(['r7pio6:0', 'r7pio6:1', 'r7pio6:3', 'rfiatp:0', 'ri7d1r:0', 'ri7d1r:1'].map(off)).size, (v) => v <= 2, 'at most 2 offsets');
  const tidyClear = await page.evaluate(() => {
    // Each shape as its four corners on the screen: a figure is turned
    // along its line, and its upright box would take in far too much.
    const quad = (e) => {
      const b = e.getBBox();
      const m = e.getScreenCTM();
      return [[b.x, b.y], [b.x + b.width, b.y], [b.x + b.width, b.y + b.height], [b.x, b.y + b.height]].map(([x, y]) => new DOMPoint(x, y).matrixTransform(m));
    };
    const figs = [...document.querySelectorAll('#canvas .dim-text')].map(quad);
    const labels = [...document.querySelectorAll('#canvas .balloon-ring, #canvas .weld-box, #canvas .pipe-letter-box')].map(quad);
    // Separating axes: two convex shapes meet unless one edge's normal parts them.
    const meet = (P, Q) => {
      for (const S of [P, Q]) {
        for (let i = 0; i < 4; i += 1) {
          const a = S[i];
          const b = S[(i + 1) % 4];
          const nx = b.y - a.y;
          const ny = a.x - b.x;
          const len = Math.hypot(nx, ny) || 1;
          const pr = (R) => R.map((p) => (p.x * nx + p.y * ny) / len);
          const p = pr(P);
          const q = pr(Q);
          if (Math.max(...p) < Math.min(...q) + 1 || Math.max(...q) < Math.min(...p) + 1) return false;
        }
      }
      return true;
    };
    let onFigure = 0;
    for (const f of figs) for (const l of labels) if (meet(f, l)) onFigure += 1;
    let figures = 0;
    for (let i = 0; i < figs.length; i += 1) for (let j = i + 1; j < figs.length; j += 1) if (meet(figs[i], figs[j])) figures += 1;
    // The supports' bases against the dimension lines.
    let base = 0;
    const lines = [...document.querySelectorAll('#canvas .dim-line')].map((l) => {
      const lm = l.getScreenCTM();
      return [new DOMPoint(+l.getAttribute('x1'), +l.getAttribute('y1')).matrixTransform(lm), new DOMPoint(+l.getAttribute('x2'), +l.getAttribute('y2')).matrixTransform(lm)];
    });
    for (const poly of document.querySelectorAll('#canvas g.component polygon')) {
      const pts = poly.points;
      const m = poly.getScreenCTM();
      const P = [...Array(pts.numberOfItems).keys()].map((i) => pts.getItem(i).matrixTransform(m));
      for (const [a, b] of lines) {
        for (let i = 0; i < P.length; i += 1) {
          const p = P[i];
          const q = P[(i + 1) % P.length];
          const d1 = (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
          const d2 = (b.x - a.x) * (q.y - a.y) - (b.y - a.y) * (q.x - a.x);
          const d3 = (q.x - p.x) * (a.y - p.y) - (q.y - p.y) * (a.x - p.x);
          const d4 = (q.x - p.x) * (b.y - p.y) - (q.y - p.y) * (b.x - p.x);
          if (d1 * d2 < 0 && d3 * d4 < 0) base += 1;
        }
      }
    }
    return `${onFigure} ${figures} ${base}`;
  });
  check('Tidy: no label on a figure, no two figures together, no dimension line across a symbol', tidyClear, (v) => v === '0 0 0', '0 0 0');
}

/* ------------------------------ the printed drawing keeps off the compass */

// "I try to print, and see how it comes out touching the north mark,
// though there is room below" (his DESHANIM sheet, 2026-10-22): the
// drawing was fitted to the whole area and its top left corner ran onto
// the compass. It is moved down or across as little as clears it.
{
  await page.evaluate((d) => localStorage.setItem('iso-draw.drawing.v1', JSON.stringify(d)), {"version":1,"meta":{"project":"TIDY TEST","sheet":"1 of 1"},"options":{"snap":10,"scale":0.06,"schematic":true,"schematicLength":1500,"showDimensions":true,"showWelds":true,"showItems":true,"showNodeLabels":true,"showGrid":true,"northRotation":2,"joint":"BW","pipeSchedule":"SCH40","fittingThickness":"STD","sheetScale":10,"northArrow":135},"nodes":[{"id":"n2kpsn","pos":{"e":-407,"n":0,"u":0},"terminal":{"kind":"FLG_WN"}},{"id":"n3jgmg","pos":{"e":332,"n":0,"u":0}},{"id":"n6rbyu","pos":{"e":-180,"n":0,"u":0}},{"id":"neixdg","pos":{"e":909,"n":0,"u":0}},{"id":"nhxpva","pos":{"e":493,"n":0,"u":0}},{"id":"nldg8r","pos":{"e":1112,"n":0,"u":0}},{"id":"nnw6aw","pos":{"e":1112,"n":350,"u":0}},{"id":"np8s6i","pos":{"e":1112,"n":350,"u":2240}},{"id":"n1arnfm","pos":{"e":8912,"n":350,"u":2240},"terminal":{"kind":"CONTINUATION","note":"CONT. ON SH.2","dn":"DN80","schedule":"SCH40"}},{"id":"n6zrei","pos":{"e":998,"n":0,"u":0}}],"runs":[{"id":"r49tym","from":"n2kpsn","to":"n6rbyu","dn":"DN80","schedule":"SCH40","inline":[{"id":"c5dksf","kind":"RED_CONC","offset":157,"dn":"DN150","dn2":"DN80"}],"visual":144},{"id":"r7pio6","from":"n6rbyu","to":"n3jgmg","dn":"DN80","schedule":"SCH40","inline":[{"id":"c9vy4s","kind":"BALL","offset":169.5,"bare":1},{"id":"cdzkgu","kind":"FILTER","offset":391.5,"bare":0,"lastFlange":"none"}],"visual":220},{"id":"rfiatp","from":"n3jgmg","to":"nhxpva","dn":"DN80","schedule":"SCH40","inline":[{"id":"c139xua","kind":"SUPPORT","offset":80.5}],"visual":248},{"id":"ri7d1r","from":"nhxpva","to":"neixdg","dn":"DN50","schedule":"SCH40","inline":[{"id":"cgacah","kind":"RED_CONC","offset":44.5,"dn":"DN80","dn2":"DN50"},{"id":"ckr4s3","kind":"REGULATOR","offset":252.5,"dn":"DN50"}],"visual":144},{"id":"rmcdr2","from":"neixdg","to":"n6zrei","dn":"DN50","schedule":"SCH40","inline":[{"id":"c5mwf2","kind":"RED_CONC","offset":44.5,"dn":"DN80","dn2":"DN50","flip":true}],"visual":144},{"id":"r7h1pv","from":"n6zrei","to":"nldg8r","dn":"DN80","schedule":"SCH40","inline":[{"id":"c14r5s5","kind":"SUPPORT","offset":64}],"visual":144},{"id":"roeg4x","from":"nldg8r","to":"nnw6aw","dn":"DN80","schedule":"SCH40","inline":[],"visual":350},{"id":"rqinem","from":"nnw6aw","to":"np8s6i","dn":"DN80","schedule":"SCH40","inline":[],"visual":590},{"id":"rsrrb3","from":"np8s6i","to":"n1arnfm","dn":"DN80","schedule":"SCH40","inline":[],"visual":650}],"weldOverrides":{},"dimOverrides":{"ri7d1r:2":{"hidden":true}},"measures":[{"id":"m1a0ub","a":"n2kpsn","b":"nldg8r"}],"id":"d16mk1","view3d":{"az":-45,"el":30,"welds":false,"size":"M"}});
  await page.reload();
  await page.waitForTimeout(700);
  await page.click('#tidy');
  await page.waitForTimeout(1200);
  await page.evaluate(() => {
    window.print = () => {};
  });
  await page.click('#print');
  await page.waitForTimeout(300);
  await page.click('[data-x="print"]');
  await page.waitForTimeout(800);
  const gap = await page.evaluate(() => {
    const box = document.createElement('div');
    box.style.cssText = 'position:absolute;left:0;top:0;width:1587px;height:1123px';
    box.innerHTML = document.querySelector('#print-root svg').outerHTML.replace(/width="[^"]*mm" height="[^"]*mm"/, 'width="1587" height="1123"');
    document.body.appendChild(box);
    const svg = box.querySelector('svg');
    const ring = svg.querySelector('.compass-ring');
    const cx = +ring.getAttribute('cx');
    const cy = +ring.getAttribute('cy');
    const g = [...svg.children].find((e) => e.tagName === 'g' && /scale/.test(e.getAttribute('transform') || ''));
    const toSheet = svg.getScreenCTM().inverse();
    let best = Infinity;
    for (const el of g.querySelectorAll('line, path, polygon, polyline, circle, rect, text')) {
      const m = toSheet.multiply(el.getScreenCTM());
      if (el.tagName === 'text') {
        const b = el.getBBox();
        for (const [x, y] of [[b.x, b.y], [b.x + b.width, b.y], [b.x, b.y + b.height], [b.x + b.width, b.y + b.height]]) {
          const q = new DOMPoint(x, y).matrixTransform(m);
          best = Math.min(best, Math.hypot(q.x - cx, q.y - cy));
        }
        continue;
      }
      const len = el.getTotalLength();
      const n = Math.max(1, Math.ceil(len * 2));
      for (let i = 0; i <= n; i += 1) {
        const p = el.getPointAtLength((len * i) / n);
        const q = new DOMPoint(p.x, p.y).matrixTransform(m);
        best = Math.min(best, Math.hypot(q.x - cx, q.y - cy));
      }
    }
    box.remove();
    return Math.round(best * 10) / 10;
  });
  check('the printed drawing keeps clear of the north arrow and its N', gap, (v) => v >= 13.5, 'at least 13.5 mm from its middle');
  await page.keyboard.press('Escape');
}

/* ----------------------------------------- a butt weld every 6 m, at once */

// "A button that adds a weld every 6 m on BW pipe running longer than 6 m,
// on every piece of the drawing at once" (his ask, 2026-10-26).
{
  await startNewDrawing();
  await page.click('#tabs button:has-text("Command")');
  await page.fill('#command-text', '3"\nSCH40\nORIGIN 0 0 0\nE 15000\nN 8000\nEND FLG');
  await page.click('[data-a="run-commands"]');
  await page.waitForTimeout(800);
  await page.keyboard.press('Escape');
  await page.click('#tabs button:has-text("Welds")');
  await page.waitForTimeout(200);
  await page.click('[data-a="stock-welds"]');
  await page.waitForTimeout(500);
  await page.click('#tabs button:has-text("Route")');
  await page.click('#tabs button:has-text("Welds")');
  await page.waitForTimeout(200);
  const rows = await page.locator('#tab-body table tbody tr').allInnerTexts();
  const nets = (await drawingNow()) && rows.flatMap((r) => [...r.matchAll(/[A-Z] (\d+(?:\.\d+)?)/g)].map((m) => Number(m[1])));
  check('Weld every 6 m: the 15 m and 8 m pipes are cut, no length over 6 m', `${rows.filter((r) => /PIPE \/ PIPE/.test(r)).length} ${Math.max(...nets) <= 6000}`, (v) => v === '3 true', '3 true');
  await page.click('[data-a="stock-welds"]');
  await page.waitForTimeout(400);
  const again = await page.locator('#tab-body table tbody tr').count();
  check('and pressed again it adds none', again, (v) => v === rows.length, String(rows.length));
  await page.click('#tabs button:has-text("Route")');
}

/* -------------------------------- divided into as few sheets as read well */

// "A button that divides the drawings into sheets so each sheet is seen
// clearly, as few sheets as possible, and a way back if the division does
// not suit me" (his ask, 2026-10-26). A line of 40 lengths, its weld list
// too long for one sheet's column, goes on two, and Undo division puts the
// one sheet back.
{
  await startNewDrawing();
  await page.click('#tabs button:has-text("Title")');
  await page.fill('[data-meta="project"]', 'DIV TEST');
  await page.locator('[data-meta="project"]').blur();
  await page.waitForTimeout(300);
  const legs = Array.from({ length: 40 }, (_, i) => (i % 2 ? 'N 1000' : 'E 1000')).join('\n');
  await page.click('#tabs button:has-text("Command")');
  await page.fill('#command-text', `3"\nSCH40\nORIGIN 0 0 0\n${legs}\nEND FLG`);
  await page.click('[data-a="run-commands"]');
  await page.waitForTimeout(1500);
  await page.keyboard.press('Escape');
  await page.click('#tabs button:has-text("Projects")');
  await page.waitForTimeout(200);
  await page.click('[data-a="divide-sheets"]');
  await page.waitForFunction(() => /Divided into/.test(document.body.innerText), null, { timeout: 60000 }).catch(() => {});
  const sheetsOf = () =>
    page.evaluate(() =>
      JSON.parse(localStorage.getItem('iso-draw.library.v1') || '[]')
        .filter((e) => e.drawing.meta.project === 'DIV TEST')
        .map((e) => `${e.drawing.meta.sheet}|${e.drawing.runs.length}|${e.drawing.nodes.map((n) => n.terminal?.note ?? '').filter(Boolean).join('/')}`)
        .sort(),
    );
  const divided = await sheetsOf();
  check('Divide into sheets: two sheets, the first ending CONT. ON SH.2, the second carrying on from SH.1', divided.map((x) => x.replace(/\|\d+\|/, '|')).join(' '), (v) => v === '1 of 2|CONT. ON SH.2 2 of 2|CONT. FROM SH.1', '1 of 2|CONT. ON SH.2 2 of 2|CONT. FROM SH.1');
  check('and the sheet on screen is the first', await page.evaluate(() => JSON.parse(localStorage.getItem('iso-draw.drawing.v1')).meta.sheet), (v) => v === '1 of 2', '1 of 2');
  await page.click('#tabs button:has-text("Route")');
  await page.click('#tabs button:has-text("Projects")');
  await page.waitForTimeout(200);
  await page.click('[data-a="undo-divide"]');
  await page.waitForTimeout(300);
  await page.click('.dialog-backdrop [data-confirm]');
  await page.waitForTimeout(600);
  check('Undo division puts the one sheet back, all 40 lengths on it', `${(await sheetsOf()).join(' ')} ${(await drawingNow()).runs.length}`, (v) => v === '1 of 1|40| 40', '1 of 1|40| 40');
  await page.click('#tabs button:has-text("Route")');
}

/* ------------------------------ weld numbers along the flow of the gas */

// "A button that puts the weld numbers in order with the flow of the gas;
// I mark where it starts, weld 1 is the one nearest it, and on from there"
// (his ask, 2026-10-26). A tee line: marked at the far flange, W1 is that
// flange's weld, then the elbow, the tee, and the branch last.
{
  await startNewDrawing();
  await page.click('#tabs button:has-text("Command")');
  await page.fill('#command-text', '3"\nSCH40\nORIGIN 0 0 0\nEND FLG\nE 2000\nMARK t\nE 2000\nN 1500\nEND FLG\nGOTO t\nU 1000\nEND FLG');
  await page.click('[data-a="run-commands"]');
  await page.waitForTimeout(1000);
  await page.keyboard.press('Escape');
  const order = async () => {
    await page.click('#tabs button:has-text("Welds")');
    await page.waitForTimeout(200);
    const rows = await page.locator('#tab-body table tbody tr').allInnerTexts();
    return rows.map((r) => r.split('\t')[3]?.replace('PIPE / ', '')).join(', ');
  };
  const own = await order();
  // A number typed by hand, which numbering along the flow takes afresh.
  await page.evaluate(() => {
    const d = JSON.parse(localStorage.getItem('iso-draw.drawing.v1'));
    const key = Object.keys(d.weldOverrides ?? {})[0];
    d.weldOverrides = { ...d.weldOverrides, [key ?? 'x']: { ...(d.weldOverrides?.[key] ?? {}), number: 'X9' } };
    localStorage.setItem('iso-draw.drawing.v1', JSON.stringify(d));
  });
  await page.reload();
  await page.waitForTimeout(700);
  const d = await drawingNow();
  const far = d.nodes.filter((n) => n.terminal).sort((a, b) => b.pos.n - a.pos.n)[0];
  const dot = page.locator(`#canvas circle.hit-dot[data-node="${far.id}"]`);
  await dot.dispatchEvent('pointerdown', { bubbles: true, pointerId: 9, pointerType: 'mouse', button: 0, isPrimary: true });
  await dot.dispatchEvent('pointerup', { bubbles: true, pointerId: 9, pointerType: 'mouse', button: 0, isPrimary: true });
  await page.waitForTimeout(300);
  await page.click('#tabs button:has-text("Route")');
  await page.waitForTimeout(200);
  await page.click('#tab-body [data-a="route-start"]');
  await page.waitForTimeout(300);
  await page.click('.dialog-backdrop [data-confirm]');
  await page.waitForTimeout(500);
  const flow = await order();
  check('Weld 1 starts here: W1 at the flange marked, then its elbow, the tees, the far end and the branch last', flow, (v) => v === 'WELD NECK FLANGE, 90 ELBOW LR, 90 ELBOW LR, EQUAL TEE, EQUAL TEE, WELD NECK FLANGE, EQUAL TEE, WELD NECK FLANGE', 'flange, elbow, elbow, tee, tee, flange, tee, flange');
  const numbers = await page.locator('#tab-body table tbody tr td:first-child input').evaluateAll((es) => es.map((e) => e.value).join(' '));
  check('and numbered afresh, the one typed by hand too', numbers, (v) => v === 'W1 W2 W3 W4 W5 W6 W7 W8', 'W1 … W8');
  await page.click('#tabs button:has-text("Route")');
  await page.waitForTimeout(200);
  check('the start is marked on screen', await page.locator('#canvas .flow-start').count(), (v) => v === 1, '1');
  await page.keyboard.press('Escape');
  await page.click('#tabs button:has-text("Welds")');
  await page.waitForTimeout(200);
  await page.click('#tab-body [data-a="flow-reset"]');
  await page.waitForTimeout(400);
  check('Back to the line\'s own start: the order it had', await order(), (v) => v === own, own);
  await page.click('#tabs button:has-text("Route")');
}

/* ------------------------------ a tee's branch turned, like an olet's way */

// "As I can change an olet's direction, I want the same for a tee — and
// elbows too; these outlets to the other side, 2.58 and 2.56" (his ask,
// 2026-10-26): a header with a tee near one end, its branch south, and an
// elbow at the other end going north. Branch goes: North, and the elbow's
// line after it: South — each flipped, every length and weld kept.
{
  await startNewDrawing();
  await page.click('#tabs button:has-text("Command")');
  await page.fill('#command-text', '2"\nSCH40\nORIGIN 0 0 0\nEND FLG\nE 500\nMARK t\nE 1840\nN 250\nEND FLG\nGOTO t\nS 250\nEND FLG');
  await page.click('[data-a="run-commands"]');
  await page.waitForTimeout(1000);
  await page.keyboard.press('Escape');
  await page.click('#tabs button:has-text("Route")');
  const weldsBefore = await (async () => {
    await page.click('#tabs button:has-text("Welds")');
    await page.waitForTimeout(200);
    const r = await page.locator('#tab-body table tbody tr').allInnerTexts();
    await page.click('#tabs button:has-text("Route")');
    return r.map((x) => x.split('\t').slice(3).join(' ')).join(' | ');
  })();
  const pickPoint = async (id) => {
    const dot = page.locator(`#canvas circle.hit-dot[data-node="${id}"]`);
    await dot.dispatchEvent('pointerdown', { bubbles: true, pointerId: 9, pointerType: 'mouse', button: 0, isPrimary: true });
    await dot.dispatchEvent('pointerup', { bubbles: true, pointerId: 9, pointerType: 'mouse', button: 0, isPrimary: true });
    await page.waitForTimeout(300);
  };
  let d = await drawingNow();
  const tee = d.nodes.find((n) => n.pos.e === 500 && n.pos.n === 0);
  const elbow = d.nodes.find((n) => n.pos.e === 2340 && n.pos.n === 0);
  await pickPoint(tee.id);
  check('a tee offers which way its branch goes', `${await page.locator('#tab-body .row:has([data-f="elbow-turn"]) label').innerText()} ${await page.locator('[data-f="elbow-turn"] option').count()}`, (v) => v === 'Branch goes 8', 'Branch goes 8');
  await page.selectOption('[data-f="elbow-turn"]', { label: 'North' });
  await page.waitForTimeout(400);
  await pickPoint(elbow.id);
  await page.selectOption('[data-f="elbow-turn"]', { label: 'South' });
  await page.waitForTimeout(400);
  d = await drawingNow();
  const ends = d.nodes.filter((n) => n.terminal && n.pos.e !== 0).map((n) => `${n.pos.e},${n.pos.n}`).sort().join(' ');
  check('the branch and the elbow\'s leg go to the other side', ends, (v) => v === '2340,-250 500,250', '2340,-250 500,250');
  await page.click('#tabs button:has-text("Welds")');
  await page.waitForTimeout(200);
  const after = (await page.locator('#tab-body table tbody tr').allInnerTexts()).map((x) => x.split('\t').slice(3).join(' ')).join(' | ');
  check('with every weld and cut length as it was', after, (v) => v === weldsBefore, weldsBefore);
  await page.click('#tabs button:has-text("Route")');
}

/* ------------------------------ a pipe deleted between an elbow and a reducer */

// "I try to delete pipe I but a piece of pipe always stays; I want it gone
// and the reducer straight on the elbow" (his HAM-LET sheet 1, 2026-11-04):
// not to scale a run with no pipe left was still drawn six symbols long.
{
  await routeLine('3"\nSTD\nORIGIN 0 0 0\nS 1500\nE 2000');
  await inViewMenu(() => page.check('#opt-schematic'));
  await page.click('#fit');
  await page.waitForTimeout(200);
  const east = (await drawingNow()).runs[1];
  const eastHit = page.locator(`#canvas line.hit[data-run="${east.id}"]`).first();
  const tap = { bubbles: true, pointerId: 9, pointerType: 'mouse', button: 0, isPrimary: true };
  await eastHit.dispatchEvent('pointerdown', tap);
  await eastHit.dispatchEvent('pointerup', tap);
  await page.waitForTimeout(300);
  await page.locator('.tool[data-kind="RED_CONC"]').click();
  await page.waitForTimeout(300);
  await page.selectOption('.dialog [data-f="red-small"]', 'DN50');
  await page.click('.dialog [data-confirm]');
  await page.waitForTimeout(400);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
  // The pipe between the elbow and the reducer.
  const before = await drawingNow();
  const corner = before.nodes.find((n) => n.pos.e === 0 && n.pos.n === -1500).id;
  const pipeI = before.runs.find((r) => (r.from === corner || r.to === corner) && r.inline.length === 0 && r.id !== before.runs[0].id);
  const iHit = page.locator(`#canvas line.hit[data-run="${pipeI.id}"]`).first();
  const mid = await page.evaluate((id) => {
    const l = document.querySelector(`#canvas line.hit[data-run="${id}"]`);
    const q = new DOMPoint((+l.getAttribute('x1') + +l.getAttribute('x2')) / 2, (+l.getAttribute('y1') + +l.getAttribute('y2')) / 2).matrixTransform(l.getScreenCTM());
    return { clientX: q.x, clientY: q.y };
  }, pipeI.id);
  await iHit.dispatchEvent('pointerdown', { ...tap, ...mid });
  await iHit.dispatchEvent('pointerup', { ...tap, ...mid });
  await page.waitForTimeout(300);
  await page.click('#hud-delete');
  await page.waitForTimeout(400);
  const d = await drawingNow();
  const left = d.runs.find((r) => (r.from === corner || r.to === corner) && r.inline.length === 0 && r.id !== d.runs[0].id);
  const face = left.from === corner ? left.to : left.from;
  // The elbow's sweep ends on the reducer's face: no pipe drawn between.
  const gap = await page.evaluate(([c, f]) => {
    const dot = (id) => { const e = document.querySelector(`#canvas circle.hit-dot[data-node="${id}"]`); return { x: +e.getAttribute('cx'), y: +e.getAttribute('cy') }; };
    const at = dot(f);
    const ends = [...document.querySelectorAll('#canvas path.pipe')].flatMap((p) => {
      const m = p.getAttribute('d').match(/M ([-\d.]+) ([-\d.]+) Q [-\d.]+ [-\d.]+ ([-\d.]+) ([-\d.]+)/);
      return m ? [{ x: +m[1], y: +m[2] }, { x: +m[3], y: +m[4] }] : [];
    });
    return Math.min(...ends.map((e) => Math.hypot(e.x - at.x, e.y - at.y)));
  }, [corner, face]);
  check('pipe I deleted: the elbow sweeps right up to the reducer, no pipe drawn between', gap < 0.5, (v) => v === true, 'the arc ends on the face');
  await page.click('#tabs button:has-text("Welds")');
  await page.waitForTimeout(200);
  const rows = await page.locator('#tab-body table tbody tr').allInnerTexts();
  await page.click('#tabs button:has-text("Route")');
  await page.waitForTimeout(200);
  check('and one weld, the elbow welded straight to the reducer', rows.filter((r) => /90 ELBOW LR \/ CON RED 3" X 2"/.test(r)).length, (v) => v === 1, '1');
  await inViewMenu(() => page.uncheck('#opt-schematic'));
}

/* ------------------------------ the DESHANIM sheets printed */

// "I try to print the DESHANIM sheets and it does not come out well"
// (2026-11-11): sheet 1, with View → Weld nos off, printed a weld list of
// DSH numbers and none on the drawing; and at Symbols 67% the sheet still
// printed its symbols at the 100% least, 1.7 times as big against the pipe
// as on screen, figures and tags on top of each other.
{
  await routeLine('3"\nSTD\nORIGIN 0 0 0\nE 3000\nN 3000\nE 3000\nN 3000\nE 3000\nN 3000\nE 3000\nN 3000');
  const lettering = async () => {
    await page.click('#print');
    await page.waitForTimeout(250);
    await page.click('.dialog-backdrop [data-x="preview"]');
    await page.waitForTimeout(500);
    const got = await page.evaluate(() => {
      const svg = document.querySelector('.sheet-preview svg');
      const t = svg.querySelector('.dim-text');
      return { font: t ? parseFloat(getComputedStyle(t).fontSize) : 0, welds: svg.querySelectorAll('.weld-no').length };
    });
    await page.click('.dialog [data-close]');
    await page.waitForTimeout(200);
    return got;
  };
  // Whatever the sheet before left set: through another size, so 100% takes.
  await inViewMenu(() => page.selectOption('#opt-symbols', '18'));
  await inViewMenu(() => page.selectOption('#opt-symbols', '15'));
  const standard = await lettering();
  check('the sheet is at Symbols 100% to begin with', (await drawingNow()).options.sheetScale, (v) => v === 15, '15');
  await inViewMenu(() => page.selectOption('#opt-symbols', '10'));
  await inViewMenu(() => page.uncheck('#opt-welds'));
  const smaller = await lettering();
  check('weld numbers are printed with View → Weld nos off', smaller.welds, (v) => v >= 7, 'the weld numbers');
  check('symbols set at 67% print smaller than at 100% on a long line', `${smaller.font.toFixed(2)} < ${standard.font.toFixed(2)}`, () => smaller.font > 0 && smaller.font < standard.font * 0.8, 'about two thirds');
  await inViewMenu(() => page.check('#opt-welds'));
  await inViewMenu(() => page.selectOption('#opt-symbols', '15'));
}

/* ------------------------------ ASA or DIN flanges */

// "I have a lot of DIN flanges — let me choose ASA or DIN" (2026-11-15): a
// switch under Flanges sets the sheet's, each flange's panel its own. A
// DIN PN16 weld neck is shorter (3": 50 against 68), so the pipe is cut
// longer, and the list names it.
{
  await routeLine('3"\nSTD\nORIGIN 0 0 0\nEND FLG\nE 3000\n+BALL 1500\nEND FLG');
  const welds = async () => {
    await page.click('#tabs button:has-text("Welds")');
    await page.waitForTimeout(200);
    const rows = (await page.locator('#tab-body table tbody tr').allInnerTexts()).map((x) => x.replace(/\s+/g, ' ').trim());
    await page.click('#tabs button:has-text("Route")');
    await page.waitForTimeout(150);
    return rows;
  };
  const listNames = async () => {
    await page.click('#tabs button:has-text("Items")');
    await page.waitForTimeout(200);
    const rows = (await page.locator('#tab-body table').first().locator('tbody tr').allInnerTexts()).map((x) => x.replace(/\s+/g, ' ').trim());
    await page.click('#tabs button:has-text("Route")');
    await page.waitForTimeout(150);
    return rows;
  };
  const asa = await welds();
  check('ASA to begin with: 3" pipe cut 1257.5 between flange and valve', asa[0], (v) => /A 1257\.5/.test(v), 'A 1257.5');
  await page.click('[data-flange-std="DIN"]');
  await page.waitForTimeout(400);
  const din = await welds();
  check('the sheet set to DIN: each flange 18 mm shorter, the pipe 36 longer', din[0], (v) => /A 1293\.5/.test(v), 'A 1293.5');
  check('and the list names the flange DIN PN16', (await listNames()).find((r) => /WELD NECK FLANGE/.test(r)), (v) => /WELD NECK FLANGE DIN PN16 3"/.test(v ?? ''), 'WELD NECK FLANGE DIN PN16');
  // The first end's flange set back to ASA in its own panel.
  const first = (await drawingNow()).nodes.find((n) => n.pos.e === 0).id;
  const dot = page.locator(`#canvas circle.hit-dot[data-node="${first}"]`).first();
  await dot.dispatchEvent('pointerdown', { bubbles: true, pointerId: 7, pointerType: 'mouse', button: 0, isPrimary: true });
  await dot.dispatchEvent('pointerup', { bubbles: true, pointerId: 7, pointerType: 'mouse', button: 0, isPrimary: true });
  await page.waitForTimeout(300);
  await page.selectOption('#tab-body [data-f="flange-std"]', 'ASA');
  await page.waitForTimeout(400);
  const mixed = await welds();
  check('one end set back to ASA: its piece 18 mm shorter again', mixed[0], (v) => /A 1275\.5/.test(v), 'A 1275.5');
  const names = (await listNames()).filter((r) => /WELD NECK FLANGE/.test(r));
  check('and the list carries both kinds', names.length, (v) => v === 2, '2 lines');
  // A flanged valve's panel offers it too.
  const valve = (await drawingNow()).runs.flatMap((r) => r.inline).find((c) => c.kind === 'BALL').id;
  const vdot = page.locator(`#canvas [data-component="${valve}"]`).first();
  await vdot.dispatchEvent('pointerdown', { bubbles: true, pointerId: 7, pointerType: 'mouse', button: 0, isPrimary: true });
  await vdot.dispatchEvent('pointerup', { bubbles: true, pointerId: 7, pointerType: 'mouse', button: 0, isPrimary: true });
  await page.waitForTimeout(300);
  check('a flanged valve\'s panel has the Standard too', await page.locator('#tab-body [data-f="flange-std"]').count(), (v) => v === 1, '1');
  await page.keyboard.press('Escape');

  // A reducer welded straight to an end flange stays welded to it.
  await page.click('[data-flange-std="ASA"]');
  await page.waitForTimeout(300);
  await routeLine('4"\nSTD\nORIGIN 0 0 0\nE 2000\nEND FLG');
  check('a new sheet keeps the last one\'s flanges: ASA', await page.locator('[data-flange-std="ASA"].on').count(), (v) => v === 1, '1');
  const end = (await drawingNow()).nodes.find((n) => n.pos.e === 2000).id;
  const edot = page.locator(`#canvas circle.hit-dot[data-node="${end}"]`).first();
  await edot.dispatchEvent('pointerdown', { bubbles: true, pointerId: 7, pointerType: 'mouse', button: 0, isPrimary: true });
  await edot.dispatchEvent('pointerup', { bubbles: true, pointerId: 7, pointerType: 'mouse', button: 0, isPrimary: true });
  await page.waitForTimeout(300);
  await page.locator('.tool[data-kind="RED_CONC"]').click();
  await page.waitForTimeout(300);
  await page.selectOption('.dialog [data-f="red-small"]', 'DN80');
  await page.click('.dialog [data-confirm]');
  await page.waitForTimeout(400);
  await page.keyboard.press('Escape');
  const onFlange = (rows) => rows.filter((r) => /CON RED 4" X 3" \/ WELD NECK FLANGE/.test(r)).length;
  check('a reducer put on the flanged end is welded straight to it', onFlange(await welds()), (v) => v === 1, '1');
  await page.click('[data-flange-std="DIN"]');
  await page.waitForTimeout(400);
  check('the sheet made DIN: still welded straight to it, one weld', onFlange(await welds()), (v) => v === 1, '1');
  check('the flanged end comes in by 18 mm (68 to 50)', (await drawingNow()).nodes.find((n) => n.id === end).pos.e, (v) => Math.abs(v - 1982) < 0.6, '1982');
  await page.click('[data-flange-std="ASA"]');
  await page.waitForTimeout(300);
}

// Pipe supports built of steel sections (his ask, 2026-11-15: "draw pipe
// supports from standard profiles such as U and RHS, with a U-bolt and
// plates with holes"): a support type made in the Supports tab, given to
// supports on the line, its name on the callout, a detail sheet of its own
// with its parts, and the support steel as a list of its own.
await routeLine('3"\nSTD\nORIGIN 0 0 0\nE 4000\n+SUP 1000\n+SUP 3000\nN 1500');
await page.click('#tabs button:has-text("Supports")');
await page.waitForTimeout(200);
check('supports: the Supports tab says how many supports have no type', await page.locator('#tab-body').innerText(), (t) => /2 supports on the line, 2 with no type/.test(t), '2 with no type');
await page.selectOption('#tab-body [data-f="support-new"]', 'POST_T');
await page.waitForTimeout(250);
check('supports: a new type opens its editor with a picture', await page.locator('[data-editor="support-type"] .st-picture svg path').count(), (v) => v > 5, 'a drawn support');
await page.selectOption('[data-editor="support-type"] [data-st="post"]', 'UPN 120');
await page.waitForTimeout(150);
await page.fill('[data-editor="support-type"] [data-st="height"]', '900');
await page.locator('[data-editor="support-type"] [data-st="height"]').dispatchEvent('input');
await page.fill('[data-editor="support-type"] [data-st="basePlate.hole"]', '22');
await page.locator('[data-editor="support-type"] [data-st="basePlate.hole"]').dispatchEvent('input');
await page.click('[data-editor="support-type"] [data-confirm]');
await page.waitForTimeout(300);
let supD = await drawingNow();
const supType = supD.supportTypes?.[0];
check('supports: the type is kept with the sheet', supType && [supType.name, supType.shape, supType.post, supType.height, supType.basePlate.hole].join(' '), (v) => v === 'PS-1 POST_T UPN 120 900 22', 'PS-1 POST_T UPN 120 900 22');
// Give it to the first support from the support's own panel.
const supComp = supD.runs.flatMap((r) => r.inline).find((c) => c.kind === 'SUPPORT');
await page.locator(`#canvas circle.hit-dot[data-component="${supComp.id}"]`).click({ force: true });
await page.waitForTimeout(250);
await page.selectOption('#tab-body [data-f="support-type"]', supType.id);
await page.waitForTimeout(300);
supD = await drawingNow();
check('supports: a support given the type', supD.runs.flatMap((r) => r.inline).filter((c) => c.supportType === supType.id).length, (v) => v === 1, '1');
check('supports: its callout carries the type', await page.evaluate(() => [...document.querySelectorAll('#canvas text')].map((t) => t.textContent).filter((t) => /SUPPORT/.test(t ?? '')).join('|')), (t) => /SUPPORT 1 PS-1/.test(t), 'SUPPORT 1 PS-1');
// A second type made from the other support: an arm from the wall, braced.
const supComp2 = supD.runs.flatMap((r) => r.inline).filter((c) => c.kind === 'SUPPORT')[1];
await page.locator(`#canvas circle.hit-dot[data-component="${supComp2.id}"]`).click({ force: true });
await page.waitForTimeout(250);
await page.selectOption('#tab-body [data-f="support-type"]', 'new');
await page.waitForTimeout(250);
await page.selectOption('[data-editor="support-type"] [data-st="shape"]', 'BRACKET_BRACED');
await page.waitForTimeout(200);
check('supports: a braced arm has a brace and a wall plate to set', await page.locator('[data-editor="support-type"] [data-st="brace"], [data-editor="support-type"] [data-st="wallPlate.w"]').count(), (v) => v === 2, '2');
await page.click('[data-editor="support-type"] [data-confirm]');
await page.waitForTimeout(300);
supD = await drawingNow();
check('supports: made for a support, the support has it', supD.supportTypes?.length === 2 && supD.runs.flatMap((r) => r.inline).find((c) => c.id === supComp2.id)?.supportType === supD.supportTypes[1].id, (v) => v === true, 'true');
await page.click('#tabs button:has-text("Supports")');
await page.waitForTimeout(200);
const supText = await page.locator('#tab-body').innerText();
check('supports: the support material is listed on its own', supText, (t) => /UPN 120/.test(t) && /L 50x50x5/.test(t) && /U-BOLT M12/.test(t) && /Steel/.test(t), 'UPN 120, L 50x50x5, U-bolt, steel total');
// The detail sheets, from the Supports tab through the print dialog.
await page.click('#tab-body [data-a="print-supports"]');
await page.waitForTimeout(250);
check('supports: the print dialog has the support details picked', await page.locator('#sheet-pages').inputValue(), (v) => v === 'supports', 'supports');
await page.click('.dialog [data-x="preview"]');
await page.waitForTimeout(600);
const supSheets = await page.evaluate(() => [...document.querySelectorAll('.sheet-preview svg')].map((s) => s.textContent));
check('supports: a detail sheet for each type', supSheets.length, (v) => v === 2, '2');
check('supports: the sheet has its parts, plates with holes and the U-bolt', supSheets[0] ?? '', (t) => /PARTS LIST — PS-1/.test(t) && /POST UPN 120/.test(t) && /L=790/.test(t) && /BEAM UPN 100/.test(t) && /4 HOLES Ø22/.test(t) && /U-BOLT M12 DIN 3570/.test(t) && /1 OFF · 16.9 KG EACH · 16.9 KG IN ALL/.test(t), 'parts of PS-1');
check('supports: the braced arm\'s sheet has its brace and wall plate', supSheets[1] ?? '', (t) => /BRACE L 50x50x5/.test(t) && /WALL PLATE/.test(t) && /SUPPORT PS-2/.test(t), 'brace, wall plate');
await page.click('.dialog [data-close]');
await page.waitForTimeout(200);

// His second round on the supports (2026-11-16): no plate where it is
// welded to steel already there, a plate set where he chooses, several
// supports on one detail sheet with lines between them, which supports on
// the line a type is for by their names, and the detail arranged by hand —
// the plate's drawing, the dimensions and the balloons dragged.
await page.click('#tabs button:has-text("Supports")');
await page.waitForTimeout(200);
await page.locator('#tab-body [data-support-type]').first().click();
await page.waitForTimeout(250);
await page.selectOption('[data-editor="support-type"] [data-st-plate="basePlate"]', '0');
await page.waitForTimeout(200);
check('supports 2: no base plate leaves no plate fields', await page.locator('[data-editor="support-type"] [data-st="basePlate.w"]').count(), (v) => v === 0, '0');
check('supports 2: both supports on the line are offered by name', await page.locator('[data-editor="support-type"] [data-st-mark]').count(), (v) => v === 2, '2');
await page.locator('[data-editor="support-type"] [data-st-mark]').nth(1).check();
await page.click('[data-editor="support-type"] [data-confirm]');
await page.waitForTimeout(300);
supD = await drawingNow();
check('supports 2: the type has no base plate', supD.supportTypes[0].basePlate === undefined, (v) => v === true, 'true');
check('supports 2: ticked, the second support takes the type', supD.runs.flatMap((r) => r.inline).filter((c) => c.supportType === supD.supportTypes[0].id).length, (v) => v === 2, '2');
// The braced arm's wall plate set 50 up.
await page.locator('#tab-body [data-support-type]').nth(1).click();
await page.waitForTimeout(250);
await page.fill('[data-editor="support-type"] [data-st="wallPlate.shift"]', '50');
await page.locator('[data-editor="support-type"] [data-st="wallPlate.shift"]').dispatchEvent('input');
await page.click('[data-editor="support-type"] [data-confirm]');
await page.waitForTimeout(300);
supD = await drawingNow();
check('supports 2: the wall plate is set where typed', supD.supportTypes[1].wallPlate?.shift, (v) => v === 50, '50');
check('supports 2: unticked there, the support is no longer the braced arm', supD.runs.flatMap((r) => r.inline).filter((c) => c.supportType === supD.supportTypes[1].id).length, (v) => v === 0, '0');
await page.click('#tab-body [data-a="supports-one-sheet"]');
await page.waitForTimeout(300);
await page.click('#tab-body [data-a="print-supports"]');
await page.waitForTimeout(250);
await page.click('.dialog [data-x="preview"]');
await page.waitForTimeout(600);
const oneSheet = await page.evaluate(() => [...document.querySelectorAll('.sheet-preview svg')].map((s) => ({ text: s.textContent, rules: s.querySelectorAll('.cell-rule').length })));
check('supports 2: all on one sheet, with a line between them', oneSheet.length === 1 && oneSheet[0].rules >= 1, (v) => v === true, 'one sheet, a dividing line');
check('supports 2: the sheet names the supports each is for and the steel already there', oneSheet[0]?.text ?? '', (t) => /PS-1 — 2 OFF/.test(t) && /FOR SUPPORTS 1, 2/.test(t) && /PS-2 — 1 OFF/.test(t) && /EXISTING STEEL/.test(t) && /SUPPORTS 1 OF 1/.test(t), 'PS-1 for 1, 2; existing steel');
await page.click('.dialog [data-close]');
await page.waitForTimeout(200);
// Arranged by hand: a balloon and a plate's own drawing dragged, and the
// wall plate slid along the wall on the support itself.
await page.click('#tab-body [data-a="arrange-supports"]');
await page.waitForTimeout(500);
const dragOn = async (sel, dx, dy) => {
  const b = await page.locator(sel).first().boundingBox();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2 + dx / 2, b.y + b.height / 2 + dy / 2, { steps: 3 });
  await page.mouse.move(b.x + b.width / 2 + dx, b.y + b.height / 2 + dy, { steps: 3 });
  await page.mouse.up();
  await page.waitForTimeout(400);
};
const ps1 = supD.supportTypes[0].id;
const ps2 = supD.supportTypes[1].id;
await dragOn(`.arrange-sheet g[data-sd="${ps1}|b:1"] circle.sd-balloon`, 40, -30);
await dragOn(`.arrange-sheet g[data-sd="${ps2}|pv:wall"] path.sd-steel`, -30, 20);
await dragOn(`.arrange-sheet g[data-sd="${ps1}|dim:height"] text`, -25, 0);
await dragOn(`.arrange-sheet g[data-sd="${ps2}|ps:wallPlate"] path.sd-steel`, 0, -40);
supD = await drawingNow();
const lay1 = supD.supportTypes[0].layout ?? {};
const lay2 = supD.supportTypes[1].layout ?? {};
check('supports 2: a balloon dragged on the detail stays there', lay1['2x1|b:1'] && lay1['2x1|b:1'].dx > 3 && lay1['2x1|b:1'].dy < -2, (v) => v === true, 'moved right and up');
check('supports 2: a plate\'s drawing dragged stays there', lay2['2x1|pv:wall'] && lay2['2x1|pv:wall'].dx < -2, (v) => v === true, 'moved left');
check('supports 2: a dimension dragged out stays there', lay1['2x1|dim:height'] && lay1['2x1|dim:height'].dx < -2, (v) => v === true, 'moved left');
check('supports 2: the wall plate slid up the wall on the support', supD.supportTypes[1].wallPlate?.shift, (v) => v > 50 && v % 5 === 0, 'over 50, to 5 mm');
check('supports 2: the arranged sheet draws them there', await page.evaluate((id) => document.querySelector(`.arrange-sheet g[data-sd="${id}|pv:wall"]`)?.getAttribute('transform') ?? '', ps2), (v) => /translate\(-/.test(v), 'translate(-…)');
await page.click('[data-editor="support-arrange"] [data-ar="reset"]');
await page.waitForTimeout(300);
supD = await drawingNow();
check('supports 2: put back as drawn', !supD.supportTypes[0].layout && !supD.supportTypes[1].layout, (v) => v === true, 'true');
await page.click('[data-editor="support-arrange"] [data-ar="close"]');
await page.waitForTimeout(200);

// A quantity per support type (his ask, 2026-11-16: "more than one of the
// same shape — let me enter a quantity and count it in the total weight"):
// typed, it stands for the supports on the line in every weight.
await page.click('#tabs button:has-text("Supports")');
await page.waitForTimeout(200);
supD = await drawingNow();
const qtyId = supD.supportTypes[0].id;
const qtyKgEach = Number((await page.locator(`#tab-body [data-support-type="${qtyId}"] .sheet-sub`).innerText()).match(/([\d.]+) kg each/)[1]);
const totalBefore = Number((await page.locator('#tab-body table.support-material tr.total td').last().innerText()));
await page.fill(`#tab-body [data-support-qty="${qtyId}"]`, '5');
await page.locator(`#tab-body [data-support-qty="${qtyId}"]`).dispatchEvent('change');
await page.waitForTimeout(300);
supD = await drawingNow();
check('support quantity: kept with the type', supD.supportTypes[0].qty, (v) => v === 5, '5');
const totalAfter = Number((await page.locator('#tab-body table.support-material tr.total td').last().innerText()));
check('support quantity: the total weight counts 5 of it, not the 2 on the line', Math.round((totalAfter - totalBefore) * 10) / 10, (v) => Math.abs(v - qtyKgEach * 3) < 0.25, `${(qtyKgEach * 3).toFixed(1)}`);
check('support quantity: the row says what 5 weigh', await page.locator(`#tab-body [data-support-type="${qtyId}"] .support-qty`).innerText(), (t) => t.includes((qtyKgEach * 5).toFixed(1)), `${(qtyKgEach * 5).toFixed(1)} kg`);
await page.locator(`#tab-body [data-support-type="${qtyId}"] .sheet-main`).click();
await page.waitForTimeout(250);
check('support quantity: the editor shows it and the weight of all', [await page.locator('[data-editor="support-type"] [data-st="qty"]').inputValue(), await page.locator('[data-editor="support-type"] .st-picture').innerText()].join(' | '), (t) => t.startsWith('5 |') && /5 off =/.test(t), '5, 5 off = …');
await page.click('[data-editor="support-type"] [data-cancel]');
await page.waitForTimeout(200);
await page.click('#tab-body [data-a="print-supports"]');
await page.waitForTimeout(250);
await page.click('.dialog [data-x="preview"]');
await page.waitForTimeout(600);
check('support quantity: the detail sheet counts 5 off', await page.locator('.sheet-preview svg').first().textContent(), (t) => /PS-1 — 5 OFF/.test(t), 'PS-1 — 5 OFF');
await page.click('.dialog [data-close]');
await page.waitForTimeout(200);
await page.fill(`#tab-body [data-support-qty="${qtyId}"]`, '');
await page.locator(`#tab-body [data-support-qty="${qtyId}"]`).dispatchEvent('change');
await page.waitForTimeout(300);
check('support quantity: cleared, as many as on the line again', (await drawingNow()).supportTypes[0].qty, (v) => v === undefined, 'undefined');

// A hanger (his ask, 2026-11-16: "a profile coming down, fixed to the
// steel above or a plate bolted to the roof, a profile out of it to the
// side, the pipe on it with a U-bolt"), and a type given to no support on
// the line counted as one (his DESHANIM sheet: two types, none ticked on a
// support, and the weight came out nothing).
await page.click('#tabs button:has-text("Supports")');
await page.waitForTimeout(200);
await page.selectOption('#tab-body [data-f="support-new"]', 'HANGER_ARM');
await page.waitForTimeout(250);
check('hanger: its plate is a roof plate, bolted, or none on the steel above', await page.locator('[data-editor="support-type"]').innerText(), (t) => /Roof plate \(bolted\)/.test(t) && /Roof to pipe bottom/.test(t), 'roof plate, roof to pipe bottom');
await page.locator('[data-editor="support-type"] [data-st-mark]').evaluateAll((els) => els.forEach((el) => { if (el.checked) el.click(); }));
await page.click('[data-editor="support-type"] [data-confirm]');
await page.waitForTimeout(300);
supD = await drawingNow();
const hanger = supD.supportTypes.find((t) => t.shape === 'HANGER_ARM');
check('hanger: made, given to no support', hanger && supD.runs.flatMap((r) => r.inline).every((c) => c.supportType !== hanger.id), (v) => v === true, 'true');
check('hanger: not on the line, counted as one', await page.locator(`#tab-body [data-support-type="${hanger.id}"]`).innerText(), (t) => /counted as 1/.test(t) && !/= 0\.0 kg/.test(t), 'counted as 1, its weight');
check('hanger: its roof plate and anchor bolts are on the support material', await page.locator('#tab-body table.support-material').innerText(), (t) => /ANCHOR BOLT M16/.test(t), 'ANCHOR BOLT M16');
await page.click('#tab-body [data-a="print-supports"]');
await page.waitForTimeout(250);
await page.click('.dialog [data-x="preview"]');
await page.waitForTimeout(600);
const hangerSheet = (await page.evaluate(() => [...document.querySelectorAll('.sheet-preview svg')].map((s) => s.textContent))).find((t) => /— HANGER WITH ARM/.test(t)) ?? '';
check('hanger: its detail has the roof plate, the post down to the arm and one off', hangerSheet, (t) => /ROOF PLATE PL 10 4 HOLES Ø18/.test(t) && /POST RHS 100x100x5/.test(t) && /L=660/.test(t) && /ARM L 70x70x7/.test(t) && /1 OFF/.test(t), 'roof plate, post L=660, arm, 1 off');
await page.click('.dialog [data-close]');
await page.waitForTimeout(200);

// His DESHANIM sheet of supports (2026-11-16: "see how the plates are
// scattered at random"): plates dragged on a sheet of their own sat on the
// lines between the boxes and off the frame once the supports shared a
// sheet. An arrangement belongs to the layout it was made on, and a plate's
// drawing stays wholly inside its support's box however far it is dragged.
await page.click('#tabs button:has-text("Supports")');
await page.waitForTimeout(200);
await page.click('#tab-body [data-a="arrange-supports"]');
await page.waitForTimeout(500);
supD = await drawingNow();
const wallId = supD.supportTypes.find((t) => t.shape === 'BRACKET_BRACED').id;
const wallSel = `.arrange-sheet g[data-sd="${wallId}|pv:wall"]`;
{
  const b = await page.locator(`${wallSel} path.sd-steel`).first().boundingBox();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2 + 400, b.y + b.height / 2 + 600, { steps: 5 });
  await page.mouse.up();
  await page.waitForTimeout(400);
}
const inBox = await page.evaluate((sel) => {
  const g = document.querySelector(sel).getBoundingClientRect();
  const svg = document.querySelector('.arrange-sheet svg');
  const frame = svg.querySelector('rect.frame').getBoundingClientRect();
  const rule = [...svg.querySelectorAll('line.cell-rule')].map((l) => l.getBoundingClientRect()).find((r) => r.height > r.width);
  const column = [...svg.querySelectorAll('line.frame')].map((l) => l.getBoundingClientRect()).find((r) => r.height > r.width && r.left > frame.left + 10);
  return { grid: svg.dataset.grid, inside: g.left >= rule.left - 0.5 && g.right <= column.left + 0.5 && g.bottom <= frame.bottom + 0.5 && g.top >= frame.top - 0.5 };
}, wallSel);
check('support plates: dragged far, a plate\'s drawing stays inside its support\'s box', inBox, (v) => v.grid === '2x1' && v.inside, '2x1, inside');
supD = await drawingNow();
check('support plates: the arrangement is kept for the layout it was made on', Object.keys(supD.supportTypes.find((t) => t.id === wallId).layout ?? {}), (v) => v.includes('2x1|pv:wall') && !v.includes('pv:wall'), "'2x1|pv:wall'");
await page.click('[data-editor="support-arrange"] [data-ar="close"]');
await page.waitForTimeout(200);
// On a sheet of its own the grid's arrangement does not apply.
await page.click('#tab-body [data-a="supports-each-sheet"]');
await page.waitForTimeout(300);
await page.click('#tab-body [data-a="arrange-supports"]');
await page.waitForTimeout(500);
for (let i = 0; i < 4 && !(await page.locator(wallSel).count()); i += 1) {
  await page.click('[data-editor="support-arrange"] [data-ar="next"]');
  await page.waitForTimeout(300);
}
check('support plates: a grid\'s arrangement leaves the sheet of its own as drawn', await page.locator(wallSel).getAttribute('transform'), (v) => !v, 'no move');
await page.click('[data-editor="support-arrange"] [data-ar="close"]');
await page.waitForTimeout(200);

// His billing rule (2026-11-16): "a support may weigh under 5 kg on its own,
// but in the total I bill by every support counts at least 5 kg"; the
// quantities of every support on the sheet of all of them; and a
// triangular rib (gusset) between two members.
await page.click('#tabs button:has-text("Supports")');
await page.waitForTimeout(200);
await page.selectOption('#tab-body [data-f="support-new"]', 'BRACKET_L');
await page.waitForTimeout(250);
// Welded straight to the steel there, no wall plate: an arm and a rib, under 5 kg.
await page.selectOption('[data-editor="support-type"] [data-st-plate="wallPlate"]', '0');
await page.waitForTimeout(200);
await page.selectOption('[data-editor="support-type"] [data-st-gusset]', '1');
await page.waitForTimeout(200);
check('rib: a gusset offered and set, its leg and thickness', await page.locator('[data-editor="support-type"] [data-st="gusset.leg"], [data-editor="support-type"] [data-st="gusset.t"]').count(), (v) => v === 2, '2');
await page.locator('[data-editor="support-type"] [data-st-mark]').evaluateAll((els) => els.forEach((el) => { if (el.checked) el.click(); }));
await page.fill('[data-editor="support-type"] [data-st="qty"]', '3');
await page.locator('[data-editor="support-type"] [data-st="qty"]').dispatchEvent('input');
await page.click('[data-editor="support-type"] [data-confirm]');
await page.waitForTimeout(300);
supD = await drawingNow();
const light = supD.supportTypes.find((t) => t.shape === 'BRACKET_L');
check('rib: kept with the type', light?.gusset, (v) => v && v.leg === 100 && v.t === 8, '{leg 100, t 8}');
const lightRow = await page.locator(`#tab-body [data-support-type="${light.id}"] .support-qty`).innerText();
check('billing: a support under 5 kg counts 5 kg each, 3 off = 15 kg', lightRow, (t) => /15\.0 kg/.test(t) && /5 kg each at least/.test(t), '15.0 kg, 5 kg each at least');
check('billing: the tab gives the steel and the billed weight', await page.locator('#tab-body table.support-material').innerText(), (t) => /Steel/.test(t) && /Billed — \d+ supports, 5 kg each at least/.test(t), 'Steel, Billed');
await page.click('#tab-body [data-a="supports-one-sheet"]');
await page.waitForTimeout(300);
await page.click('#tab-body [data-a="print-supports"]');
await page.waitForTimeout(250);
await page.click('.dialog [data-x="preview"]');
await page.waitForTimeout(700);
const allSheet = (await page.locator('.sheet-preview svg').first().textContent()) ?? '';
const lightName = light.name;
check('quantities: the sheet of all the supports has the schedule, each with its quantity', allSheet, (t) => /SUPPORT SCHEDULE — QUANTITIES/.test(t) && new RegExp(`${lightName}ARM FROM WALL3[\\d.]+15\\.0 \\(MIN\\)`).test(t) && /BILLED [\d.]+ KG \(MIN 5 KG EACH\)/.test(t) && /QTY X 3/.test(t), `${lightName} QTY X 3, 15.0 (MIN), billed total`);
check('rib: on the parts list, a triangle', allSheet, (t) => /GUSSET PL 8 TRIANGLE100x100/.test(t), 'GUSSET PL 8 TRIANGLE 100x100');
await page.click('.dialog [data-close]');
await page.waitForTimeout(200);

// A pipe-to-pipe weld on a straight line taken out (his INBAR sheet,
// 2026-11-24: "an unnecessary weld 2.9 — a straight piece of 200 from the
// half coupling to the flange; trying to delete the weld deletes the whole
// line"): the weld's keypad and the HUD offer Remove weld, the point goes
// and the pipe runs on as one; the line stays.
await routeLine('2"\nSCH40\nORIGIN 0 0 0\nE 1000\nE 200\nN 600');
await page.waitForTimeout(200);
let pw = await drawingNow();
const plainWeldNode = pw.nodes.find((n) => n.pos.e === 1000 && n.pos.n === 0 && n.pos.u === 0)?.id;
const runsBefore = pw.runs.length;
const weldKeys = () => page.evaluate(() => new Set([...document.querySelectorAll('#canvas [data-weld]')].map((e) => e.dataset.weld)).size);
const weldsBefore = await weldKeys();
const plainHit = await page.evaluate((id) => {
  const r = document.querySelector(`#canvas [data-weld="n:${id}"]`).getBoundingClientRect();
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
}, plainWeldNode);
await penTap(plainHit.x, plainHit.y);
check('remove weld: a pipe-to-pipe weld\'s keypad offers to remove it', await page.locator('.dim-keypad [data-extra="2"]').innerText(), (v) => /Remove this weld/.test(v), 'Remove this weld — one pipe');
await page.locator('.dim-keypad [data-extra="2"]').dispatchEvent('pointerdown', { bubbles: true });
await page.waitForTimeout(400);
pw = await drawingNow();
check('remove weld: the point goes, the pipe is one, the line stays', [pw.runs.length, pw.nodes.some((n) => n.id === plainWeldNode), Math.max(...pw.nodes.map((n) => n.pos.e)), Math.max(...pw.nodes.map((n) => n.pos.n))].join(' '), (v) => v === `${runsBefore - 1} false 1200 600`, `${runsBefore - 1} false 1200 600`);
check('remove weld: one weld fewer on the drawing', await weldKeys(), (v) => v === weldsBefore - 1, `${weldsBefore - 1}`);
// An elbow's weld is no such weld: its keypad has no Remove.
const elbowHit = await page.evaluate(() => {
  const r = document.querySelector('#canvas [data-weld*=":r"]').getBoundingClientRect();
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
});
await penTap(elbowHit.x, elbowHit.y);
check('remove weld: not offered on an elbow\'s weld', await page.locator('.dim-keypad [data-extra="2"]').count(), (v) => v === 0, '0');
await page.keyboard.press('Escape');
await page.waitForTimeout(200);

// The same, where the weld's point is the first point of a piece drawn
// shifted (his INBAR sheet: weld 2.9 was that point, and removing it threw
// the whole line out of sight — "the whole line is deleted").
await routeLine('2"\nSCH40\nORIGIN 0 0 0\nE 200\nE 1000\nN 600');
await page.waitForTimeout(200);
{
  const d = await drawingNow();
  const weldPoint = d.nodes.find((n) => n.pos.e === 200 && n.pos.n === 0).id;
  d.nodes = [d.nodes.find((n) => n.id === weldPoint), ...d.nodes.filter((n) => n.id !== weldPoint)];
  d.pieceShift = { [weldPoint]: { e: 5000, n: 2000, u: 0 } };
  await page.evaluate((json) => localStorage.setItem('iso-draw.drawing.v1', json), JSON.stringify(d));
  await page.reload();
  await page.waitForTimeout(900);
  const corner = d.nodes.find((n) => n.pos.e === 1200 && n.pos.n === 0).id;
  const at = () => page.evaluate((id) => { const r = document.querySelector(`#canvas circle.hit-dot[data-node="${id}"]`)?.getBoundingClientRect(); return r ? [Math.round(r.x + r.width / 2), Math.round(r.y + r.height / 2)] : null; }, corner);
  const was = await at();
  const hit = await page.evaluate((id) => { const r = document.querySelector(`#canvas [data-weld="n:${id}"]`).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }, weldPoint);
  await penTap(hit.x, hit.y);
  await page.locator('.dim-keypad [data-extra="2"]').dispatchEvent('pointerdown', { bubbles: true });
  await page.waitForTimeout(400);
  const now = await at();
  const after = await drawingNow();
  check('remove weld: a shifted piece\'s first point removed, the line stays where it is drawn', was && now && Math.hypot(now[0] - was[0], now[1] - was[1]) < 2 && !after.nodes.some((n) => n.id === weldPoint), (v) => v === true, 'the corner drawn where it was, the point gone');
}

// A removed sheet opened again from its file goes back in its place (his
// INBAR sheet 1, 2026-11-24: removed by mistake, the sheets after it
// renumbered 1…3; opened again it must be sheet 1 again, the others 2…4,
// their CONT. notes as they were).
{
  const base = await drawingNow();
  const ends = (d) => d.nodes.slice(0, 3).map((n) => n.id);
  const sheet = (id, k, notes) => {
    const d = JSON.parse(JSON.stringify(base));
    d.id = id;
    d.meta = { ...d.meta, project: 'PUT BACK', sheet: `${k} of 4` };
    const ids = ends(d);
    notes.forEach((note, i) => { const n = d.nodes.find((x) => x.id === ids[i]); n.terminal = { kind: 'CONTINUATION', note }; });
    return d;
  };
  const sheets = [sheet('dpb1', 1, ['CONT. ON SH.2']), sheet('dpb2', 2, ['CONT. FROM SH.1', 'CONT. ON SH.3', 'CONT. ON SH.4']), sheet('dpb3', 3, ['CONT. FROM SH.2']), sheet('dpb4', 4, ['CONT. FROM SH.2'])];
  await page.evaluate((list) => {
    const lib = JSON.parse(localStorage.getItem('iso-draw.library.v1') || '[]').filter((e) => e.drawing.meta.project !== 'PUT BACK');
    localStorage.setItem('iso-draw.library.v1', JSON.stringify([...list.map((d, i) => ({ id: d.id, savedAt: Date.now() + i * 1000, drawing: d })), ...lib]));
    localStorage.setItem('iso-draw.drawing.v1', JSON.stringify(list[0]));
  }, sheets);
  await page.reload();
  await page.waitForTimeout(900);
  const putBack = () => page.evaluate(() => JSON.parse(localStorage.getItem('iso-draw.library.v1')).filter((e) => e.drawing.meta.project === 'PUT BACK').map((e) => `${e.drawing.meta.sheet}:${e.drawing.nodes.map((n) => n.terminal?.note).filter(Boolean).join('|')}`).sort().join(' / '));
  await page.click('#tabs button:has-text("Projects")');
  await page.waitForTimeout(250);
  await page.click('[data-remove-sheet="dpb1"]');
  await page.waitForTimeout(200);
  await page.click('.dialog-backdrop [data-confirm]');
  await page.waitForTimeout(600);
  check('put back: sheet 1 removed, the others are 1…3', await putBack(), (v) => /^1 of 3:CONT\. FROM SH\.1\|CONT\. ON SH\.2\|CONT\. ON SH\.3 \/ 2 of 3:CONT\. FROM SH\.1 \/ 3 of 3:CONT\. FROM SH\.1$/.test(v), 'three sheets, renumbered');
  const { writeFile: writeSheet } = await import('node:fs/promises');
  const file = join(out, 'put-back.iso.json');
  await writeSheet(file, JSON.stringify(sheets[0]));
  await page.setInputFiles('#file-input', file);
  await page.waitForTimeout(900);
  check('put back: the removed sheet opened from its file is sheet 1 again, the others 2…4 with their notes', await putBack(), (v) => v === '1 of 4:CONT. ON SH.2 / 2 of 4:CONT. FROM SH.1|CONT. ON SH.3|CONT. ON SH.4 / 3 of 4:CONT. FROM SH.2 / 4 of 4:CONT. FROM SH.2', 'as before the removal');
  check('put back: said so', (await page.locator('#hud').innerText()).includes('back in its place as sheet 1'), (v) => v === true, '"back in its place as sheet 1"');
  await page.reload();
  await page.waitForTimeout(900);
  check('put back: and so after the app is opened again', await putBack(), (v) => v === '1 of 4:CONT. ON SH.2 / 2 of 4:CONT. FROM SH.1|CONT. ON SH.3|CONT. ON SH.4 / 3 of 4:CONT. FROM SH.2 / 4 of 4:CONT. FROM SH.2', 'as before the removal');
}

// Copy area and Paste, on this sheet or another (his ask, 2026-11-25: "a
// box like Move area that copies, then paste even on another sheet").
{
  const centreOf = (sel) => page.evaluate((sel) => {
    const e = document.querySelector(sel);
    if (!e) return null;
    const r = e.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }, sel);
  const penLine = async (from, to) => {
    await pen('mousePressed', from.x, from.y);
    for (let i = 1; i <= 12; i += 1) {
      await pen('mouseMoved', from.x + ((to.x - from.x) * i) / 12, from.y + ((to.y - from.y) * i) / 12);
      await page.waitForTimeout(30);
    }
    await pen('mouseReleased', to.x, to.y);
    await page.waitForTimeout(400);
  };
  const pickNode = async (id) => {
    const el = page.locator(`#canvas circle.hit-dot[data-node="${id}"]`).first();
    await el.dispatchEvent('pointerdown', { bubbles: true, pointerId: 9, pointerType: 'mouse', button: 0, isPrimary: true });
    await el.dispatchEvent('pointerup', { bubbles: true, pointerId: 9, pointerType: 'mouse', button: 0, isPrimary: true });
    await page.waitForTimeout(250);
  };
  await routeLine('3"\nSTD\nORIGIN 0 0 0\nE 2000\nN 1500\n+BALL 700\nE 1500\nEND FLG');
  await page.click('#fit');
  await page.waitForTimeout(300);
  const nodes = (await drawingNow()).nodes;
  const pts = [];
  for (const n of nodes) pts.push(await centreOf(`#canvas circle.hit-dot[data-node="${n.id}"]`));
  check('copy area: Paste waits until something is copied', await page.locator('.tool[data-paste]').isDisabled(), (v) => v === true, 'disabled');
  await page.click('.tool[data-copy-area]');
  await page.waitForTimeout(150);
  const xs = pts.slice(1).map((p) => p.x);
  const ys = pts.slice(1).map((p) => p.y);
  await penLine({ x: Math.min(...xs) - 30, y: Math.min(...ys) - 30 }, { x: Math.max(...xs) + 30, y: Math.max(...ys) + 30 });
  const clip = await page.evaluate(() => JSON.parse(localStorage.getItem('iso-draw.clipboard.v1') || 'null'));
  check('copy area: the box copies the pipes wholly in it, their items and end', clip && `${clip.runs.length} ${clip.runs.flatMap((r) => r.inline.map((c) => c.kind)).join()} ${clip.nodes.some((n) => n.terminal?.kind === 'FLG_WN')}`, (v) => v === '2 BALL true', '2 BALL true');
  check('copy area: the drawing itself is left as it was', (await drawingNow()).runs.length, (v) => v === 3, '3');
  // On another sheet: a pipe, its open end picked, Paste joins the copy on.
  await routeLine('3"\nSTD\nORIGIN 0 0 0\nE 1000');
  const end = (await drawingNow()).nodes.find((n) => n.pos.e === 1000);
  await pickNode(end.id);
  check('copy area: Paste here offered on an open end', await page.locator('#hud-paste').count(), (v) => v === 1, '1');
  await page.click('#hud-paste');
  await page.waitForTimeout(400);
  const after = await drawingNow();
  check('copy area: pasted on another sheet onto the picked end, joined there', `${after.runs.length} ${after.nodes.length} ${after.nodes.map((n) => `${n.pos.e}/${n.pos.n}`).sort().join(' ')} ${after.runs.flatMap((r) => r.inline.map((c) => c.kind)).join()}`, (v) => v === '3 4 0/0 1000/0 1000/1500 2500/1500 BALL', '3 runs, the corner on the end, the ball and the flange end');
  check('copy area: one point at the join (an elbow), held in a box to move', `${after.nodes.filter((n) => n.pos.e === 1000 && n.pos.n === 0).length} ${await page.locator('#canvas .area-box').count()}`, (v) => v === '1 1', '1 1');
  const welds = (await page.evaluate(() => [...document.querySelectorAll('#canvas [data-weld]')].map((e) => e.getAttribute('data-weld')))).length;
  check('copy area: the copy is welded like any line (elbow legs, valve flanges, end flange)', welds >= 5, (v) => v === true, 'five welds or more');
  await page.click('#hud-area-done');
  await page.waitForTimeout(150);
  // Nothing picked: beside the drawing, clear of it.
  await page.click('.tool[data-paste]');
  await page.waitForTimeout(400);
  const beside = await drawingNow();
  check('copy area: Paste with nothing picked puts it beside the drawing, held to drag', `${beside.runs.length} ${Math.min(...beside.nodes.slice(4).map((n) => n.pos.e)) > 2500} ${await page.locator('#canvas .area-box').count()}`, (v) => v === '5 true 1', '5 true 1');
  await page.keyboard.press('Control+z');
  await page.waitForTimeout(300);
  check('copy area: a paste is one undo step', (await drawingNow()).runs.length, (v) => v === 3, '3');
  await page.click('#hud-area-done').catch(() => {});
}

// Undo remove (his ask, 2026-11-25, after his INBAR sheet 1 was removed
// by mistake): right after, from the HUD, and later from Removed lately.
{
  const base = await drawingNow();
  const sheet = (id, k, notes) => {
    const d = JSON.parse(JSON.stringify(base));
    d.id = id;
    d.meta = { ...d.meta, project: 'UNDO REMOVE', sheet: `${k} of 3` };
    notes.forEach((note, i) => { d.nodes[i].terminal = { kind: 'CONTINUATION', note }; });
    return d;
  };
  const sheets = [sheet('dur1', 1, ['CONT. ON SH.2']), sheet('dur2', 2, ['CONT. FROM SH.1', 'CONT. ON SH.3']), sheet('dur3', 3, ['CONT. FROM SH.2'])];
  await page.evaluate((list) => {
    const lib = JSON.parse(localStorage.getItem('iso-draw.library.v1') || '[]').filter((e) => e.drawing.meta.project !== 'UNDO REMOVE');
    localStorage.setItem('iso-draw.library.v1', JSON.stringify([...list.map((d, i) => ({ id: d.id, savedAt: Date.now() + i * 1000, drawing: d })), ...lib]));
    localStorage.setItem('iso-draw.drawing.v1', JSON.stringify(list[1]));
  }, sheets);
  await page.reload();
  await page.waitForTimeout(900);
  const listed = () => page.evaluate(() => JSON.parse(localStorage.getItem('iso-draw.library.v1')).filter((e) => e.drawing.meta.project === 'UNDO REMOVE').map((e) => `${e.drawing.meta.sheet}:${e.drawing.nodes.map((n) => n.terminal?.note).filter(Boolean).join('|')}`).sort().join(' / '));
  const whole = '1 of 3:CONT. ON SH.2 / 2 of 3:CONT. FROM SH.1|CONT. ON SH.3 / 3 of 3:CONT. FROM SH.2';
  await page.click('#tabs button:has-text("Projects")');
  await page.waitForTimeout(250);
  await page.click('[data-remove-sheet="dur1"]');
  await page.waitForTimeout(200);
  await page.click('.dialog-backdrop [data-confirm]');
  await page.waitForTimeout(500);
  check('undo remove: offered on the HUD right after a removal', `${await page.locator('#hud-undo-remove').count()} ${(await listed()).split(' / ').length}`, (v) => v === '1 2', '1, two sheets left');
  await page.click('#hud-undo-remove');
  await page.waitForTimeout(700);
  check('undo remove: the sheet is back in its place, the others and their notes as before', await listed(), (v) => v === whole, whole);
  check('undo remove: under a new id (the old one stays removed for Drive)', await page.evaluate(() => { const lib = JSON.parse(localStorage.getItem('iso-draw.library.v1')); const removed = JSON.parse(localStorage.getItem('iso-draw.library.removed') || '[]'); return `${lib.some((e) => e.id === 'dur1')} ${removed.includes('dur1')} ${lib.some((e) => e.drawing.meta.project === 'UNDO REMOVE' && e.drawing.meta.sheet === '1 of 3')}`; }), (v) => v === 'false true true', 'false true true');
  // Later, after the app was opened again: Removed lately in the Projects tab.
  const thirdId = await page.evaluate(() => JSON.parse(localStorage.getItem('iso-draw.library.v1')).find((e) => e.drawing.meta.project === 'UNDO REMOVE' && e.drawing.meta.sheet.startsWith('3 ')).id);
  await page.click('#tabs button:has-text("Projects")');
  await page.waitForTimeout(250);
  await page.click(`[data-remove-sheet="${thirdId}"]`);
  await page.waitForTimeout(200);
  await page.click('.dialog-backdrop [data-confirm]');
  await page.waitForTimeout(500);
  await page.reload();
  await page.waitForTimeout(900);
  await page.click('#tabs button:has-text("Projects")');
  await page.waitForTimeout(250);
  check('undo remove: the sheet is under Removed lately after the app is opened again', await page.locator(`[data-put-back="${thirdId}"]`).count(), (v) => v === 1, '1');
  await page.click(`[data-put-back="${thirdId}"]`);
  await page.waitForTimeout(700);
  check('undo remove: Put back brings it back as sheet 3, and it leaves the list', `${await listed()} | ${await page.evaluate((id) => JSON.parse(localStorage.getItem('iso-draw.library.bin') || '[]').some((e) => e.id === id), thirdId)}`, (v) => v === `${whole} | false`, `${whole} | false`);
  await page.click('#tabs button:has-text("Route")');
  await page.waitForTimeout(150);
}

// A hand sketch read into a drawing (his ask, 2026-12-28): the photo goes to
// Claude, the route comes back in the Command tab's language and is drawn
// on a new sheet. Claude is stood in for here.
{
  const reading = {
    commands: '6"\nSTD\nORIGIN 0 0 0\nEND FLG\nS 900\nW 750\nU 1080\nN 8000\n+SUP 500 H=2620\n+SUP 3500 H=2555\nD 1205\nE 840\n+SUP H=1000\nEND FLG',
    project: 'Cham', lineNumber: '6" CHAM', weldCode: 'cham',
    notes: ['FW = FIELD WELD: CHAM 6.5 AND CHAM 6.11', 'riser 1080 + 10 mm field allowance'],
    stockWelds: true,
    assumptions: ['Schedule taken as STD: none written.', 'Support 3 put in the middle of the 840.'],
  };
  // A scan of two sketches comes back as two sheets of one project.
  const second = {
    commands: '2"\nSTD\nORIGIN 0 0 0\nEND CONT\nE 1500\nN 600\nEND CAP',
    project: 'Rama', lineNumber: '2" RAMA', weldCode: '', notes: [], stockWelds: false,
    assumptions: ['The cap at the end read from a small mark.'],
  };
  let sent = null;
  await page.route('https://api.anthropic.com/**', async (route) => {
    sent = { url: route.request().url(), headers: await route.request().allHeaders(), body: JSON.parse(route.request().postData() || '{}') };
    const pdfAsked = sent.body.messages?.[0]?.content?.[0]?.type === 'document';
    const answer = { sheets: pdfAsked ? [{ ...reading, project: 'Rama' }, second] : [reading] };
    const ev = (type, data) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
    await route.fulfill({
      status: 200,
      contentType: 'text/event-stream',
      body:
        ev('message_start', { message: { id: 'msg_test', type: 'message', role: 'assistant', model: 'claude-opus-5-6', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } } }) +
        ev('content_block_start', { index: 0, content_block: { type: 'text', text: '' } }) +
        ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text: JSON.stringify(answer) } }) +
        ev('content_block_stop', { index: 0 }) +
        ev('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 10 } }) +
        ev('message_stop', {}),
    });
  });
  await startNewDrawing();
  await page.click('#tabs button:has-text("Command")');
  await page.waitForTimeout(200);
  check('the Command tab offers a photo of a hand sketch', await page.locator('#tab-body [data-f="sketch-file"]').count(), (v) => v === 1, '1');
  check('Draw it waits for a photo', await page.locator('#tab-body [data-a="sketch-draw"]').isDisabled(), (v) => v === true, 'disabled');
  const photo = await page.screenshot({ clip: { x: 0, y: 0, width: 400, height: 300 } });
  await page.setInputFiles('#tab-body [data-f="sketch-file"]', { name: 'sketch.png', mimeType: 'image/png', buffer: photo });
  await page.waitForSelector('#tab-body img.sketch-thumb', { timeout: 4000 });
  check('the photo is shown', await page.locator('#tab-body img.sketch-thumb').count(), (v) => v === 1, '1');
  await page.fill('#tab-body [data-f="claude-key"]', 'sk-ant-test');
  await page.dispatchEvent('#tab-body [data-f="claude-key"]', 'change');
  await page.waitForTimeout(150);
  await page.click('#tab-body [data-a="sketch-draw"]');
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('iso-draw.drawing.v1') ?? '{"runs":[]}').runs.length >= 6, null, { timeout: 15000 });
  await page.waitForTimeout(800);
  check('the key goes with the request', sent?.headers['authorization'] ?? sent?.headers['x-api-key'], (v) => /sk-ant-test$/.test(v ?? ''), 'sk-ant-test');
  check('the sketch is read by Opus 5.6 with fallbacks, streamed', `${sent?.body.model} ${sent?.body.fallbacks} ${sent?.body.stream}`, (v) => v === 'claude-opus-5-6 default true', 'claude-opus-5-6 default true');
  check('the photo goes as a JPEG image', sent?.body.messages?.[0]?.content?.[0]?.source?.media_type, (v) => v === 'image/jpeg', 'image/jpeg');
  const dsk = await drawingNow();
  const ends = dsk.nodes.filter((n) => n.terminal?.kind === 'FLG_WN').length;
  check('both ends of the sketch get their WN flange', ends, (v) => v === 2, '2');
  const sups = dsk.runs.flatMap((r) => r.inline).filter((c) => c.kind === 'SUPPORT').map((c) => c.note);
  check('the supports carry their heights', sups.join(','), (v) => v === 'H=2620,H=2555,H=1000', 'H=2620,H=2555,H=1000');
  check('a weld every 6 m cut the 8000, which keeps its length by hand', `${dsk.runs.length} ${dsk.measures?.length}`, (v) => v === '7 1', '7 runs, 1 measure');
  check('the title block and notes come from the sketch', `${dsk.meta.project}|${dsk.meta.weldCode}|${dsk.meta.notes}`, (v) => v === 'CHAM|CHAM|FW = FIELD WELD: CHAM 6.5 AND CHAM 6.11\nRISER 1080 + 10 MM FIELD ALLOWANCE', 'CHAM, CHAM, notes in capitals');
  check('the toolbar takes the sketch\'s size', await page.inputValue('#dn'), (v) => v === 'DN150', 'DN150');
  check('drawn not to scale', dsk.options.schematic, (v) => v === true, 'true');
  await page.click('#tabs button:has-text("Welds")');
  await page.waitForTimeout(250);
  const skWelds = await page.locator('#tab-body table tbody tr input').evaluateAll((els) => els.map((e) => e.value));
  check('the welds are numbered as on the sketch', `${skWelds[0]}…${skWelds[skWelds.length - 1]} (${skWelds.length})`, (v) => v === 'CHAM 6.1…CHAM 6.13 (13)', 'CHAM 6.1…CHAM 6.13 (13)');
  await page.click('#tabs button:has-text("Command")');
  await page.waitForTimeout(200);
  check('the route read is left to correct', (await page.inputValue('#command-text')).startsWith('6"\nSTD\nORIGIN'), (v) => v === true, 'the commands');
  check('what was guessed is listed', await page.locator('#tab-body .sketch-guesses li').count(), (v) => v === 2, '2');
  // A scanned PDF (his ask, 2026-12-31): sent as it is, as a document.
  const pdf = Buffer.from('%PDF-1.4\n1 0 obj<</Type /Catalog /Pages 2 0 R>>endobj\n2 0 obj<</Type /Pages /Kids [3 0 R] /Count 1>>endobj\n3 0 obj<</Type /Page /Parent 2 0 R /MediaBox [0 0 595 842]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n');
  await page.setInputFiles('#tab-body [data-f="sketch-pdf"]', { name: 'cham-scan.pdf', mimeType: 'application/pdf', buffer: pdf });
  await page.waitForSelector('#tab-body .sketch-pdf', { timeout: 4000 });
  check('a scanned PDF is shown by its name and pages', await page.locator('#tab-body .sketch-pdf').innerText(), (v) => /cham-scan\.pdf · 1 page$/.test(v.replace(/\s+/g, ' ').trim()), 'cham-scan.pdf · 1 page');
  sent = null;
  await page.fill('#tab-body [data-f="sketch-hint"]', 'the ends are WN flanges');
  await page.click('#tab-body [data-a="sketch-draw"]');
  await page.waitForSelector('.dialog [data-confirm]', { timeout: 4000 });
  await page.click('.dialog [data-confirm]');
  await page.waitForFunction(() => document.querySelector('#tab-body [data-a="sketch-draw"]')?.textContent === 'Draw it', null, { timeout: 15000 });
  const sentDoc = sent?.body.messages?.[0]?.content ?? [];
  check('the PDF goes to Claude as a PDF document', `${sentDoc[0]?.type} ${sentDoc[0]?.source?.media_type} ${sentDoc[0]?.source?.data?.slice(0, 8)}`, (v) => v === 'document application/pdf JVBERi0x', 'document application/pdf %PDF');
  check('the hint goes with the PDF', sentDoc[1]?.text ?? '', (v) => /scanned sketch \(PDF\)[\s\S]*the ends are WN flanges/.test(v), 'scanned sketch (PDF) … hint');
  check('the scanned PDF is drawn too', (await drawingNow()).nodes.filter((n) => n.terminal?.kind === 'FLG_WN').length, (v) => v === 2, '2');
  // Every sketch in the scan, a sheet each (his ask, same day: "what about the rest?").
  const rama = await page.evaluate(() =>
    JSON.parse(localStorage.getItem('iso-draw.library.v1') ?? '[]')
      .filter((e) => e.drawing.meta.project === 'RAMA')
      .map((e) => `${e.drawing.meta.sheet}:${e.drawing.runs.length}:${e.drawing.meta.lineNumber}`)
      .sort(),
  );
  check('each sketch in the scan is a sheet of its own', rama.join(' | '), (v) => /^1 of 2:7:6" CHAM \| 2 of 2:2:2" RAMA$/.test(v), '1 of 2 (7 runs), 2 of 2 (2 runs)');
  check('the first sheet is left on screen, at its size', `${(await drawingNow()).meta.sheet} ${await page.inputValue('#dn')}`, (v) => v === '1 of 2 DN150', '1 of 2 DN150');
  check('the guesses say which sheet they are from', await page.locator('#tab-body .sketch-guesses li').allInnerTexts(), (v) => v.length === 3 && v[2].startsWith('Sheet 2:'), 'Sheet 1: …, Sheet 2: …');
  check('it says how many sheets were drawn', await page.locator('#tab-body .sketch-msg').innerText(), (v) => v.startsWith('Drawn 2 sheets of RAMA'), 'Drawn 2 sheets of RAMA');
  await page.setInputFiles('#tab-body [data-f="sketch-pdf"]', { name: 'not.pdf', mimeType: 'application/pdf', buffer: Buffer.from('hello') });
  await page.waitForTimeout(400);
  check('a file that is not a PDF is refused', await page.locator('#tab-body .sketch-pdf').innerText(), (v) => v.includes('cham-scan.pdf'), 'the scan stays');
  await page.unroute('https://api.anthropic.com/**');
  await page.evaluate(() => localStorage.removeItem('iso-draw.claude.key'));
}

// A reducer put along a pipe over a support: the support goes to the pipe
// beside it, not inside the reducer (it was left there on the same sheet).
{
  await page.evaluate((d) => localStorage.setItem('iso-draw.drawing.v1', JSON.stringify(d)), {"version":1,"meta":{"project":"DESH TEST 2","sheet":"1 of 1"},"options":{"snap":10,"scale":0.06,"schematic":true,"schematicLength":1500,"showDimensions":true,"showWelds":true,"showItems":true,"showNodeLabels":true,"showGrid":true,"northRotation":2,"joint":"BW","pipeSchedule":"SCH40","fittingThickness":"STD","sheetScale":10,"northArrow":135},"nodes":[{"id":"n2kpsn","pos":{"e":-407,"n":0,"u":0},"terminal":{"kind":"FLG_WN"}},{"id":"n3jgmg","pos":{"e":332,"n":0,"u":0}},{"id":"n6rbyu","pos":{"e":-180,"n":0,"u":0}},{"id":"neixdg","pos":{"e":953,"n":0,"u":0}},{"id":"nhxpva","pos":{"e":493,"n":0,"u":0}},{"id":"nldg8r","pos":{"e":1073,"n":0,"u":0}},{"id":"nnw6aw","pos":{"e":1073,"n":350,"u":0}},{"id":"np8s6i","pos":{"e":1073,"n":350,"u":2240}},{"id":"n1arnfm","pos":{"e":8873,"n":350,"u":2240},"terminal":{"kind":"CONTINUATION","note":"CONT. ON SH.2","dn":"DN80","schedule":"SCH40"}}],"runs":[{"id":"r49tym","from":"n2kpsn","to":"n6rbyu","dn":"DN80","schedule":"SCH40","inline":[{"id":"c5dksf","kind":"RED_CONC","offset":157,"dn":"DN150","dn2":"DN80"}],"visual":144},{"id":"r7pio6","from":"n6rbyu","to":"n3jgmg","dn":"DN80","schedule":"SCH40","inline":[{"id":"c9vy4s","kind":"BALL","offset":169.5,"bare":1},{"id":"cdzkgu","kind":"FILTER","offset":391.5,"bare":0,"lastFlange":"none"}],"visual":220},{"id":"rfiatp","from":"n3jgmg","to":"nhxpva","dn":"DN80","schedule":"SCH40","inline":[{"id":"c139xua","kind":"SUPPORT","offset":80.5}],"visual":248},{"id":"ri7d1r","from":"nhxpva","to":"neixdg","dn":"DN80","schedule":"SCH40","inline":[{"id":"cgacah","kind":"RED_CONC","offset":44.5,"dn":"DN80","dn2":"DN50"},{"id":"ckr4s3","kind":"REGULATOR","offset":271.5}],"visual":144},{"id":"rmcdr2","from":"neixdg","to":"nldg8r","dn":"DN80","schedule":"SCH40","inline":[{"id":"c14r5s5","kind":"SUPPORT","offset":70}],"visual":280},{"id":"roeg4x","from":"nldg8r","to":"nnw6aw","dn":"DN80","schedule":"SCH40","inline":[],"visual":350},{"id":"rqinem","from":"nnw6aw","to":"np8s6i","dn":"DN80","schedule":"SCH40","inline":[],"visual":590},{"id":"rsrrb3","from":"np8s6i","to":"n1arnfm","dn":"DN80","schedule":"SCH40","inline":[],"visual":650}],"dimOverrides":{"ri7d1r:2":{"hidden":true}},"measures":[{"id":"m1a0ub","a":"n2kpsn","b":"nldg8r"}]});
  await page.reload();
  await page.waitForTimeout(700);
  await page.click('#fit');
  await page.waitForTimeout(300);
  const ends = await page.evaluate(() => {
    const l = document.querySelector('#canvas line.hit[data-run="rmcdr2"]');
    const m = l.getScreenCTM();
    const p = (x, y) => { const q = new DOMPoint(x, y).matrixTransform(m); return [q.x, q.y]; };
    return [p(+l.getAttribute('x1'), +l.getAttribute('y1')), p(+l.getAttribute('x2'), +l.getAttribute('y2'))];
  });
  await page.mouse.click(ends[0][0] + (ends[1][0] - ends[0][0]) * 0.3, ends[0][1] + (ends[1][1] - ends[0][1]) * 0.3);
  await page.waitForTimeout(300);
  await page.locator('.tool[data-kind="RED_CONC"]').click();
  await page.waitForTimeout(300);
  await page.click('.dialog [data-confirm]');
  await page.waitForTimeout(400);
  await page.keyboard.press('Escape');
  const d = await drawingNow();
  const redRun = d.runs.find((r) => r.inline.some((c) => c.kind === 'RED_CONC' && c.id !== 'c5dksf' && c.id !== 'cgacah'));
  const supRun = d.runs.find((r) => r.inline.some((c) => c.id === 'c14r5s5'));
  check('a reducer put over a support leaves the support on the pipe beside it', `${!!redRun} ${redRun?.inline.length} ${!!supRun && supRun !== redRun}`, (v) => v === 'true 1 true', 'true 1 true');
}

/* ------------- flange, reducer, flange with no pipe; weld numbers run on */

// "W10 and W12: I try to draw flange, reducer, flange joined with no pipe
// and cannot" and "weld numbers consecutive — renamed TAR 4.8, the next is
// TAR 4.9 and so on" (2026-09-25). On a run holding a reducer between two
// flanges, No pipe — fittings touch closes both flanges up on its faces.
{
  await routeLine('4"\nSTD\nORIGIN 0 0 0\nEND FLG\nE 400\nEND FLG');
  await page.evaluate(() => {
    const d = JSON.parse(localStorage.getItem('iso-draw.drawing.v1'));
    d.runs[0].inline = [{ id: 'cred', kind: 'RED_CONC', offset: 200, dn: 'DN100', dn2: 'DN80' }];
    localStorage.setItem('iso-draw.drawing.v1', JSON.stringify(d));
  });
  await page.reload();
  await page.waitForTimeout(600);
  await page.click('#fit');
  await page.waitForTimeout(300);
  const runHit = page.locator('#canvas line.hit[data-run]').first();
  await runHit.dispatchEvent('pointerdown', { bubbles: true, pointerId: 9, pointerType: 'mouse', button: 0, isPrimary: true });
  await runHit.dispatchEvent('pointerup', { bubbles: true, pointerId: 9, pointerType: 'mouse', button: 0, isPrimary: true });
  await page.waitForTimeout(300);
  await page.click('#hud-direct');
  await page.waitForTimeout(400);
  await page.keyboard.press('Escape');
  await page.click('#tabs button:has-text("Welds")');
  await page.waitForTimeout(200);
  const rows = await page.locator('#tab-body table tbody tr').allInnerTexts();
  check('fittings touch: both flanges welded straight to the reducer, no pipe', `${rows.filter((r) => /CON RED 4" X 3" \/ WELD NECK FLANGE/.test(r)).length} ${rows.filter((r) => /PIPE \//.test(r)).length}`, (v) => v === '2 0', '2 0');
  const closed = await drawingNow();
  check('the start stays, the run is the two flanges and the reducer', closed.nodes.map((n) => Math.round(n.pos.e)).sort((a, b) => a - b)[0], (v) => v === 0, '0');

  // Weld numbers run on from the one typed over (a 4" line: since
  // 2026-10-01 a number naming another size than its weld's is checked).
  await routeLine('4"\nSTD\nORIGIN 0 0 0\nE 1000\nN 1000\nE 1000\nN 1000\nEND FLG');
  await page.click('#tabs button:has-text("Welds")');
  await page.waitForTimeout(200);
  const numbers = () => page.locator('#tab-body [data-weld-no]').evaluateAll((els) => els.map((e) => e.value).join(' '));
  const second = page.locator('#tab-body [data-weld-no]').nth(1);
  await second.fill('TAR 4.8');
  await second.dispatchEvent('change');
  await page.waitForTimeout(300);
  check('renamed TAR 4.8, the welds after it run on TAR 4.9, TAR 4.10…', await numbers(), (v) => v.startsWith('W1 TAR 4.8 TAR 4.9 TAR 4.10'), 'W1 TAR 4.8 TAR 4.9 TAR 4.10 …');
  const third = page.locator('#tab-body [data-weld-no]').nth(2);
  await third.fill('-');
  await third.dispatchEvent('change');
  await page.waitForTimeout(300);
  check('a weld named without a number takes none: the others stay consecutive', await numbers(), (v) => v.startsWith('W1 TAR 4.8 - TAR 4.9'), 'W1 TAR 4.8 - TAR 4.9 …');
  await page.click('#tabs button:has-text("Route")');
  await page.waitForTimeout(150);
}

/* ---------------------- weld numbers: by size, one alone, size checked */

// His four asks, 2026-10-01: the next sheet starts where the sheet it
// carries on from ended; the running number is the size's own, the other
// sizes' numbers untouched; a change of one without changing the rest; and
// the size before the point checked against the weld's pipe ("TAR 5.1" is
// the first weld on 5" pipe, "ST 1/2.6" the sixth on 1/2").
{
  await routeLine('4"\nSTD\nORIGIN 0 0 0\nE 1000\nN 1000\nE 1000\n1/2"\nSCH80\nORIGIN 5000 0 0\nE 1000\nN 1000');
  await page.click('#tabs button:has-text("Welds")');
  await page.waitForTimeout(200);
  const nums = () => page.locator('#tab-body [data-weld-no]').evaluateAll((els) => els.map((e) => e.value).join(' '));
  check('a 4" line and a 1/2" one, numbered W1…', await nums(), (v) => v === 'W1 W2 W3 W4 W5 W6', 'W1 … W6');
  // One alone, from the keypad on the drawing: the second weld on the list.
  const secondKey = await page.locator('#tab-body [data-weld-no]').nth(1).getAttribute('data-weld-no');
  await page.click('#tabs button:has-text("Route")');
  await page.waitForTimeout(150);
  const tagBox = await page.locator(`#canvas [data-weld-tag][data-weld="${secondKey}"]`).boundingBox();
  await penTap(tagBox.x + tagBox.width / 2, tagBox.y + tagBox.height / 2);
  for (let i = 0; i < 8; i += 1) await page.locator('.dim-keypad [data-key="⌫"]').dispatchEvent('pointerdown', { bubbles: true });
  for (const k of 'TAR 4.40') await page.locator(`.dim-keypad [data-key="${k}"]`).dispatchEvent('pointerdown', { bubbles: true });
  check('the weld keypad offers Change this one only', await page.locator('.dim-keypad button:has-text("Change this one only")').count(), (v) => v === 1, '1');
  await page.locator('.dim-keypad button:has-text("Change this one only")').dispatchEvent('pointerdown', { bubbles: true });
  await page.waitForTimeout(400);
  await page.click('#tabs button:has-text("Welds")');
  await page.waitForTimeout(200);
  const order = await page.evaluate(() => [...document.querySelectorAll('#tab-body [data-weld-no]')].map((e) => e.getAttribute('data-weld-no')));
  const at = order.indexOf(secondKey);
  const listed = await page.locator('#tab-body [data-weld-no]').evaluateAll((els) => els.map((e) => e.value));
  check('changed alone: it reads so, and every other weld keeps its number', `${listed[at]} ${listed.filter((_, i) => i !== at).join(' ')}`, (v) => v === 'TAR 4.40 W1 W3 W4 W5 W6', 'TAR 4.40, the rest W1 W3 W4 W5 W6');
  // Typed to run on: the 4" welds after it follow, the 1/2" ones do not.
  const third = page.locator('#tab-body [data-weld-no]').nth(2);
  await third.fill('TAR 4.8');
  await third.dispatchEvent('change');
  await page.waitForTimeout(400);
  check('typed TAR 4.8 on a 4" weld: the 4" after it run on, the 1/2" keep theirs', await nums(), (v) => v === 'W1 TAR 4.40 TAR 4.8 TAR 4.9 W3 W4', 'W1 TAR 4.40 TAR 4.8 TAR 4.9 W3 W4');
  // A number naming another size: said so, and it moves no count.
  const fourth = page.locator('#tab-body [data-weld-no]').nth(3);
  await fourth.fill('TAR 3.5');
  await fourth.dispatchEvent('change');
  await page.waitForTimeout(400);
  check('TAR 3.5 typed on a 4" weld is marked as the wrong size, and moves no count', `${await nums()} ${await page.locator('#tab-body [data-weld-no]').nth(3).evaluate((e) => e.classList.contains('size-mismatch'))}`, (v) => v === 'W1 TAR 4.40 TAR 4.8 TAR 3.5 W3 W4 true', 'W1 TAR 4.40 TAR 4.8 TAR 3.5 W3 W4, marked');
  check('and the HUD says which size it reads', await page.locator('#hud').innerText(), (v) => /TAR 3\.5 reads 3" but its pipe is 4"/.test(v), 'Weld TAR 3.5 reads 3" but its pipe is 4"');
  await page.click('#tabs button:has-text("Route")');
  await page.waitForTimeout(150);

  // The sheets taken in the order they carry on: sheet 3 from sheet 1,
  // sheet 2 from sheet 3 — so sheet 2 starts where sheet 3 ended.
  await page.evaluate(() => {
    const sheet = (id, no, note) => ({
      version: 1,
      id,
      meta: { project: 'ORDER TEST', lineNumber: '', drawingNo: '', sheet: `${no} of 3`, revision: '0', date: '', drawnBy: '', weldCode: 'ORD' },
      options: { snap: 10, scale: 0.06, schematic: false, schematicLength: 1500, showDimensions: true, showWelds: true, showItems: true, showNodeLabels: true, showGrid: true, northRotation: 0, joint: 'BW', pipeSchedule: 'SCH40', fittingThickness: 'STD' },
      nodes: [
        { id: `${id}a`, pos: { e: 0, n: 0, u: 0 }, ...(note ? { terminal: { kind: 'CONTINUATION', note } } : {}) },
        { id: `${id}b`, pos: { e: 1000, n: 0, u: 0 } },
        { id: `${id}c`, pos: { e: 1000, n: 1000, u: 0 } },
      ],
      runs: [
        { id: `${id}r1`, from: `${id}a`, to: `${id}b`, dn: 'DN50', schedule: 'SCH40', inline: [] },
        { id: `${id}r2`, from: `${id}b`, to: `${id}c`, dn: 'DN50', schedule: 'SCH40', inline: [] },
      ],
      weldOverrides: {},
    });
    const s1 = sheet('ot1', 1, null);
    const s2 = sheet('ot2', 2, 'CONT. FROM SH.3');
    const s3 = sheet('ot3', 3, 'CONT. FROM SH.1');
    const lib = JSON.parse(localStorage.getItem('iso-draw.library.v1') || '[]').filter((e) => e.drawing.meta.project !== 'ORDER TEST');
    const now = Date.now();
    lib.unshift({ id: 'ot1', savedAt: now - 3000, drawing: s1 }, { id: 'ot3', savedAt: now - 2000, drawing: s3 }, { id: 'ot2', savedAt: now - 1000, drawing: s2 });
    localStorage.setItem('iso-draw.library.v1', JSON.stringify(lib));
    localStorage.setItem('iso-draw.drawing.v1', JSON.stringify(s2));
  });
  await page.reload();
  await page.waitForTimeout(800);
  await page.click('#tabs button:has-text("Welds")');
  await page.waitForTimeout(300);
  check('sheet 2, carrying on from sheet 3 (itself from sheet 1), starts where sheet 3 ended', await nums(), (v) => v === 'ORD 2.5 ORD 2.6', 'ORD 2.5 ORD 2.6');
  await page.click('#tabs button:has-text("Route")');
  await page.waitForTimeout(150);
}

/* ------ after equipment: a flange, draw on, flange-reducer-flange; no page zoom */

// "Zoom only the drawing, not the bars round it"; "flange, reducer, flange
// with no pipe still not solved"; "after the regulator it won't let me put
// a flange and carry on" (2026-09-26). The box's dashed outline lay over
// the point on its far face and took the pen, so that point could not be
// dragged from or picked.
{
  const zoom = await page.evaluate(() => ({
    meta: document.querySelector('meta[name="viewport"]').getAttribute('content'),
    touch: getComputedStyle(document.documentElement).touchAction,
  }));
  check('the page itself never zooms: only the drawing does', `${/user-scalable=no/.test(zoom.meta)} ${zoom.touch}`, (v) => v === 'true pan-x pan-y', 'true pan-x pan-y');

  await routeLine('2"\nSTD\nORIGIN 0 0 0\nEND FLG\nN 400');
  const stand = (await drawingNow()).nodes.find((n) => n.pos.n === 400).id;
  await tapNode(stand);
  await page.click('.tool[data-equipment]');
  await page.waitForTimeout(300);
  await page.click('#hud-equip-draw');
  await page.waitForTimeout(300);
  await page.locator('.tool[data-kind="FLG_WN"]').click();
  await page.waitForTimeout(300);
  await page.click('#fit');
  await page.waitForTimeout(300);
  const farId = (await drawingNow()).nodes.find((n) => n.pos.n > 400).id;
  const onTop = await page.evaluate((id) => {
    const r = document.querySelector(`#canvas circle.hit-dot[data-node="${id}"]`).getBoundingClientRect();
    const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return top?.getAttribute('data-node') ?? top?.getAttribute('class');
  }, farId);
  check('the point on the equipment\'s far face takes the pen, not the box outline', onTop, (v) => v === farId, farId);
  const dot = await page.locator(`#canvas circle.hit-dot[data-node="${farId}"]`).boundingBox();
  const p0 = { x: dot.x + dot.width / 2, y: dot.y + dot.height / 2 };
  await pen('mousePressed', p0.x, p0.y);
  for (let i = 1; i <= 10; i += 1) {
    await pen('mouseMoved', p0.x + i * 12, p0.y - i * 7);
    await page.waitForTimeout(30);
  }
  await pen('mouseReleased', p0.x + 120, p0.y - 70);
  await page.waitForTimeout(400);
  await page.keyboard.press('Escape');
  check('drawn on from the flange on the far side', (await drawingNow()).runs.filter((r) => r.from === farId || r.to === farId).length, (v) => v === 1, '1 run');
  // A reducer on its end, a flange on the reducer, then no pipe between.
  await page.click('#fit');
  await page.waitForTimeout(300);
  const tipOf = async () => (await drawingNow()).nodes.reduce((a, n) => (n.pos.n > a.pos.n ? n : a)).id;
  await tapNode(await tipOf());
  await page.locator('.tool[data-kind="RED_CONC"]').click();
  await page.waitForTimeout(300);
  await page.click('.dialog [data-confirm]');
  await page.waitForTimeout(400);
  await page.keyboard.press('Escape');
  await page.click('#fit');
  await page.waitForTimeout(300);
  await tapNode(await tipOf());
  await page.locator('.tool[data-kind="FLG_WN"]').click();
  await page.waitForTimeout(300);
  const before = await drawingNow();
  const pipeRun = before.runs.find((r) => r.from === farId || r.to === farId);
  await page.click('#fit');
  await page.waitForTimeout(300);
  const runEl = page.locator(`#canvas line.hit[data-run="${pipeRun.id}"]`).first();
  await runEl.dispatchEvent('pointerdown', { bubbles: true, pointerId: 9, pointerType: 'mouse', button: 0, isPrimary: true });
  await runEl.dispatchEvent('pointerup', { bubbles: true, pointerId: 9, pointerType: 'mouse', button: 0, isPrimary: true });
  await page.waitForTimeout(300);
  await page.click('#hud-direct');
  await page.waitForTimeout(400);
  await page.keyboard.press('Escape');
  await page.click('#tabs button:has-text("Welds")');
  await page.waitForTimeout(200);
  const rows = await page.locator('#tab-body table tbody tr').allInnerTexts();
  await page.click('#tabs button:has-text("Route")');
  await page.waitForTimeout(150);
  check('flange, reducer, flange after the equipment: welded straight, no pipe', rows.filter((r) => /CON RED .* \/ WELD NECK FLANGE/.test(r)).length, (v) => v === 2, '2');
  // Drawn so too: the reducer fills the room between the two flange hubs,
  // no pipe showing at either (his marked-up screenshot, 2026-09-26).
  const drawnGap = await page.evaluate(() => {
    const d = JSON.parse(localStorage.getItem('iso-draw.drawing.v1'));
    const run = d.runs.find((r) => r.inline.some((c) => c.kind === 'RED_CONC'));
    const at = (sel) => {
      const r = document.querySelector(sel).getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    };
    const a = at(`#canvas circle.hit-dot[data-node="${run.from}"]`);
    const b = at(`#canvas circle.hit-dot[data-node="${run.to}"]`);
    const c = at(`#canvas .component[data-component="${run.inline[0].id}"]`);
    return Math.round(Math.hypot(c.x - (a.x + b.x) / 2, c.y - (a.y + b.y) / 2));
  });
  check('and drawn so: the reducer sits between the two flanges, not against one with pipe at the other', drawnGap, (v) => v <= 3, 'centred within 3 px');
  const after = await drawingNow();
  check('and the box still carries the line drawn on from it', after.equipment[0].next && after.nodes.some((n) => n.id === after.equipment[0].next), (v) => v === true, 'true');
}

/* ---------------- flange, reducer, flange not to scale: no pipe drawn */

// His marked-up iPad screenshot (2026-09-26, after the FILTER: "unwanted
// pipe — want this to be like this"): not to scale a closed-up flange,
// reducer, flange run was drawn at its true or pencilled length with the
// reducer at a set size in the middle and pipe drawn either side. It is
// now drawn as compact as its symbols, the reducer's body reaching both
// flanges.
{
  // 3" flange 68 + 3" x 2" reducer 89 + 2" flange 62, closed up.
  await routeLine('3"\nSTD\nORIGIN 0 0 0\nEND FLG\nN 219\nEND FLG');
  await page.evaluate(() => {
    const d = JSON.parse(localStorage.getItem('iso-draw.drawing.v1'));
    d.options.schematic = true;
    d.options.sheetScale = 10;
    d.runs[0].visual = 900;
    d.runs[0].inline = [{ id: 'cfr', kind: 'RED_CONC', offset: 112.5, dn: 'DN80', dn2: 'DN50' }];
    localStorage.setItem('iso-draw.drawing.v1', JSON.stringify(d));
  });
  await page.reload();
  await page.waitForTimeout(600);
  await page.click('#fit');
  await page.waitForTimeout(300);
  const fill = await page.evaluate(() => {
    const d = JSON.parse(localStorage.getItem('iso-draw.drawing.v1'));
    const run = d.runs[0];
    const at = (sel) => {
      const r = document.querySelector(sel).getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width };
    };
    const a = at(`#canvas circle.hit-dot[data-node="${run.from}"]`);
    const b = at(`#canvas circle.hit-dot[data-node="${run.to}"]`);
    const c = at('#canvas .component[data-component="cfr"]');
    return c.w / Math.abs(b.x - a.x);
  });
  check('not to scale, the reducer between two flanges fills the room: no pipe drawn beside it', Math.round(fill * 100) / 100, (v) => v > 0.5, 'reducer wider than half the room between the flanges');
  await page.evaluate(() => {
    const d = JSON.parse(localStorage.getItem('iso-draw.drawing.v1'));
    d.options.schematic = false;
    d.options.sheetScale = 15;
    localStorage.setItem('iso-draw.drawing.v1', JSON.stringify(d));
  });
}

/* ------ the reducer too stretched; out of the regulator and on forward */

// "The reducer's shape is too stretched" and "after the regulator I drew,
// but from the other side; I should come out of the regulator and carry
// on forward" (HILLEL YAFEH sheet, 2026-09-25). A flange, reducer, flange
// run with no pipe was drawn at the six-symbol floor, the reducer filling
// it half as long again as anywhere else; two of his reducers were stored
// small end first and measured 76 mm for 102; and the REGULATUR box had
// lost the point it stood on and floated off the line, the pipe after it
// with it.
{
  const base = {
    version: 1,
    meta: {},
    options: { snap: 10, scale: 0.06, schematic: true, schematicLength: 1500, showDimensions: true, showWelds: true, showItems: true, showNodeLabels: true, showGrid: true, joint: 'BW', pipeSchedule: 'SCH40', fittingThickness: 'STD', sheetScale: 10 },
    id: 'dstretch',
  };
  const node = (id, n, e = 0, terminal) => ({ id, pos: { e, n, u: 0 }, ...(terminal ? { terminal: { kind: terminal } } : {}) });
  const drawing = {
    ...base,
    nodes: [node('ra', 0, 0, 'FLG_WN'), node('rb', 213, 0, 'FLG_WN'), node('pa', 0, 1500), node('pb', 1500, 1500)],
    runs: [
      // Small end first, as his were: large 2", small 4".
      { id: 'rr', from: 'ra', to: 'rb', dn: 'DN100', schedule: 'SCH40', inline: [{ id: 'cr', kind: 'RED_CONC', offset: 70, dn: 'DN50', dn2: 'DN100', flip: true }] },
      { id: 'rp', from: 'pa', to: 'pb', dn: 'DN100', schedule: 'SCH40', inline: [{ id: 'cp', kind: 'RED_CONC', offset: 750, dn: 'DN100', dn2: 'DN50' }] },
    ],
  };
  await page.evaluate((d) => localStorage.setItem('iso-draw.drawing.v1', JSON.stringify(d)), drawing);
  await page.reload();
  await page.waitForTimeout(600);
  const sorted = (await drawingNow()).runs[0].inline[0];
  check('a reducer picked small end first is kept large end first, turned about', `${sorted.dn} ${sorted.dn2} ${sorted.flip}`, (v) => v === 'DN100 DN50 undefined', 'DN100 DN50 undefined');
  await page.click('#fit');
  await page.waitForTimeout(300);
  const runHit = page.locator('#canvas line.hit[data-run="rr"]').first();
  await runHit.dispatchEvent('pointerdown', { bubbles: true, pointerId: 9, pointerType: 'mouse', button: 0, isPrimary: true });
  await runHit.dispatchEvent('pointerup', { bubbles: true, pointerId: 9, pointerType: 'mouse', button: 0, isPrimary: true });
  await page.waitForTimeout(300);
  await page.click('#hud-direct');
  await page.waitForTimeout(400);
  await page.keyboard.press('Escape');
  const closed = await drawingNow();
  const len = Math.round(closed.nodes.find((n) => n.id === 'rb').pos.n - closed.nodes.find((n) => n.id === 'ra').pos.n);
  check('closed up, the run is 4" flange + 4" x 2" reducer (102) + 2" flange', len, (v) => v === 75 + 102 + 62, String(75 + 102 + 62));
  const widths = await page.evaluate(() => ['cr', 'cp'].map((id) => document.querySelector(`#canvas .component[data-component="${id}"]`).getBoundingClientRect().width));
  check('the reducer between two flanges is drawn its usual size, not stretched', Math.round((widths[0] / widths[1]) * 100) / 100, (v) => v < 1.15 && v > 0.85, 'about as wide as a reducer in a pipe');

  // The box that lost its point: back on the line's end, the pipe after it
  // coming out of its far side, and the piece further on with it.
  const boxed = {
    ...base,
    id: 'dregul',
    nodes: [node('la', 0), node('lb', 500, 0, 'FLG_WN'), node('na', 950, 0, 'FLG_WN'), node('nb', 1250), node('ma', 1266), node('mb', 1600)],
    runs: [
      { id: 'l1', from: 'la', to: 'lb', dn: 'DN80', schedule: 'SCH40', inline: [] },
      { id: 'n1', from: 'na', to: 'nb', dn: 'DN80', schedule: 'SCH40', inline: [] },
      // Drawn from its far end, its reducer's large (3") end towards the box.
      { id: 'm1', from: 'mb', to: 'ma', dn: 'DN50', schedule: 'SCH40', inline: [{ id: 'cm', kind: 'RED_CONC', offset: 234, dn: 'DN80', dn2: 'DN50', flip: true }] },
    ],
    equipment: [{ id: 'qreg', at: { e: 0, n: 800, u: 0 }, axis: 'N', across: 'E', length: 150, width: 150, name: 'REGULATOR', next: 'na' }],
  };
  await page.evaluate((d) => localStorage.setItem('iso-draw.drawing.v1', JSON.stringify(d)), boxed);
  await page.reload();
  await page.waitForTimeout(600);
  const seated = await drawingNow();
  const at = (id) => seated.nodes.find((n) => n.id === id).pos.n;
  check('a box that lost its point stands again on the end of the line coming up to it', `${seated.equipment[0].stand} ${seated.equipment[0].at.n}`, (v) => v === 'lb 500', 'lb 500');
  check('and the pipe after it comes out of its far side, the piece further on with it', `${at('na')} ${at('ma')}`, (v) => v === '650 966', '650 966');
  const drawnOk = await page.evaluate(() => {
    const c = (id) => {
      const r = document.querySelector(`#canvas circle.hit-dot[data-node="${id}"]`).getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    };
    const [lb, na] = [c('lb'), c('na')];
    return Math.round(Math.hypot(na.x - lb.x, na.y - lb.y));
  });
  check('drawn so: the line after the box starts across the box from the line before it', drawnOk, (v) => v > 5 && v < 120, 'close, one box apart');
  // Joined to the piece before it, the run with the reducer is turned
  // round: the reducer's large end stays where it was.
  const tapNode = async (id) => {
    const dot = page.locator(`#canvas circle.hit-dot[data-node="${id}"]`).first();
    await dot.dispatchEvent('pointerdown', { bubbles: true, pointerId: 9, pointerType: 'mouse', button: 0, isPrimary: true });
    // The join can take the tapped point away on the press: the lift then
    // goes to the canvas, as the real one does (it holds the pointer).
    await dot
      .dispatchEvent('pointerup', { bubbles: true, pointerId: 9, pointerType: 'mouse', button: 0, isPrimary: true }, { timeout: 1000 })
      .catch(() => page.locator('#canvas').dispatchEvent('pointerup', { bubbles: true, pointerId: 9, pointerType: 'mouse', button: 0, isPrimary: true }));
    await page.waitForTimeout(300);
  };
  await tapNode('nb');
  await page.click('#hud-join');
  await tapNode('ma');
  await page.keyboard.press('Escape');
  const joined = await drawingNow();
  const red = joined.runs.find((r) => r.inline.some((c) => c.id === 'cm'));
  const comp = red.inline.find((c) => c.id === 'cm');
  const pos = (id) => joined.nodes.find((n) => n.id === id).pos.n;
  const largeAt = comp.flip ? pos(red.to) : pos(red.from);
  const smallAt = comp.flip ? pos(red.from) : pos(red.to);
  check('joined, one line out of the box, the reducer\'s 3" end still towards the box', `${joined.runs.length} ${largeAt < smallAt}`, (v) => v === '2 true', '2 true');
}

/* ------ a new sheet set up first: the start point vanished, no drawing */

// "If I start drawing straight away on a new sheet it works, but if I set
// the page up or fill in the details first, the start of the drawing
// disappears and I cannot start drawing" (2026-09-26). The first point
// put down, then the pencil put away (Escape, Stop drawing, the app
// reopened), left a lone point that was not drawn and a sheet a touch no
// longer started. Now it is shown and a touch draws on from it.
{
  await startNewDrawing();
  const box = await page.locator('#canvas').boundingBox();
  const cx = box.x + box.width * 0.45;
  const cy = box.y + box.height * 0.5;
  await penTap(cx, cy);
  const placed = await drawingNow();
  check('the first touch puts the start point down', `${placed.nodes.length} ${placed.runs.length}`, (v) => v === '1 0', '1 0');
  await page.keyboard.press('Escape');
  await page.click('#tabs button:has-text("Title")');
  await page.waitForTimeout(200);
  const project = page.locator('#tab-body input[data-meta="project"]');
  await project.fill('START TEST');
  await project.dispatchEvent('change');
  await page.reload();
  await page.waitForTimeout(600);
  check('a start point with no pipe is shown on the sheet', await page.locator('#canvas .node-mark.start').count(), (v) => v === 1, '1');
  check('and the sheet says to touch it to start', await page.locator('#empty-hint').isVisible(), (v) => v === true, 'true');
  await penTap(cx, cy);
  await penTap(cx + 160, cy);
  const drawn = await drawingNow();
  check('a touch then draws on from that point: one pipe, no second start', `${drawn.nodes.length} ${drawn.runs.length} ${drawn.meta.project}`, (v) => v === '2 1 START TEST', '2 1 START TEST');
  await page.keyboard.press('Escape');
  await page.click('#tabs button:has-text("Route")');
  await page.waitForTimeout(150);
}

/* ------------- an elbow does not change the size; the next sheet goes on */

// "An elbow does not change the size: both sides the same, change one and
// the other follows. And the next sheet keeps the size the line left the
// sheet before at" (2026-09-26).
{
  await routeLine('3"\nSTD\nORIGIN 0 0 0\nE 1000\nMARK t\nN 1000\nE 800\nGOTO t\nE 900');
  const before = await drawingNow();
  const first = before.runs[0].id;
  const hit = page.locator(`#canvas line.hit[data-run="${first}"]`).first();
  await hit.dispatchEvent('pointerdown', { bubbles: true, pointerId: 9, pointerType: 'mouse', button: 0, isPrimary: true });
  await hit.dispatchEvent('pointerup', { bubbles: true, pointerId: 9, pointerType: 'mouse', button: 0, isPrimary: true });
  await page.waitForTimeout(300);
  await page.selectOption('#tab-body [data-f="dn"]', 'DN100');
  await page.waitForTimeout(300);
  const after = await drawingNow();
  const sizes = after.runs.map((r) => r.dn).join(' ');
  check('a size changed on one side of the tee: that pipe only (a branch has its own)', sizes, (v) => v === 'DN100 DN80 DN80 DN80', 'DN100 DN80 DN80 DN80');
  const second = after.runs[1].id;
  const hit2 = page.locator(`#canvas line.hit[data-run="${second}"]`).first();
  await hit2.dispatchEvent('pointerdown', { bubbles: true, pointerId: 9, pointerType: 'mouse', button: 0, isPrimary: true });
  await hit2.dispatchEvent('pointerup', { bubbles: true, pointerId: 9, pointerType: 'mouse', button: 0, isPrimary: true });
  await page.waitForTimeout(300);
  await page.selectOption('#tab-body [data-f="dn"]', 'DN50');
  await page.waitForTimeout(300);
  const bent = await drawingNow();
  check('changed before an elbow, the pipe after it follows: an elbow is one size', bent.runs.map((r) => r.dn).join(' '), (v) => v === 'DN100 DN50 DN50 DN80', 'DN100 DN50 DN50 DN80');
  await page.keyboard.press('Escape');

  // The next sheet: picked on a 2" end, reopened (the toolbar back at 3"),
  // the line drawn on is 2".
  await routeLine('2"\nSTD\nORIGIN 0 0 0\nE 1000');
  await page.click('#tabs button:has-text("Title")');
  await page.fill('[data-meta="project"]', 'Size Job');
  await page.locator('[data-meta="project"]').blur();
  await page.waitForTimeout(300);
  await page.click('#tabs button:has-text("Route")');
  const two = await drawingNow();
  const endId = two.runs[0].to;
  const endDot = page.locator(`#canvas circle.hit-dot[data-node="${endId}"]`).first();
  await endDot.dispatchEvent('pointerdown', { bubbles: true, pointerId: 9, pointerType: 'mouse', button: 0, isPrimary: true });
  await endDot.dispatchEvent('pointerup', { bubbles: true, pointerId: 9, pointerType: 'mouse', button: 0, isPrimary: true });
  await page.waitForTimeout(200);
  await page.click('#tabs button:has-text("Projects")');
  await page.waitForTimeout(200);
  await page.click('[data-a="new-sheet"]');
  await page.waitForTimeout(800);
  check('the next sheet starts at the size the line left the sheet before at', await page.locator('#dn').inputValue(), (v) => v === 'DN50', 'DN50');
  await page.reload();
  await page.waitForTimeout(600);
  const box = await page.locator('#canvas').boundingBox();
  await penTap(box.x + box.width * 0.3, box.y + box.height * 0.3);
  await penTap(box.x + box.width * 0.3 + 160, box.y + box.height * 0.3);
  const next = await drawingNow();
  check('and still so when the app is reopened before drawing on', next.runs.map((r) => r.dn).join(' '), (v) => v === 'DN50', 'DN50');
  await page.keyboard.press('Escape');
  await page.click('#tabs button:has-text("Route")');
  await page.waitForTimeout(150);
}

/* ---- a dimension to an elbow's centre; the tee's note; branches gone skew */

// "I can't put a dimension from the centre of the elbow to the pipe", "the
// 4"X3" NS must not sit on or cut the drawing", and two branches drawn
// SKEW after a dimension along the header was typed (HILLEL sheet 4,
// 2026-09-26): the tee slid along the header and its branch stayed put.
{
  await routeLine('3"\nSTD\nORIGIN 0 0 0\nN 600\nE 1000\nMARK t\nE 1000\nGOTO t\nDN50\nU 420');
  const d0 = await drawingNow();
  const pos = (d, id) => d.nodes.find((n) => n.id === id).pos;
  const header = d0.runs[1];
  const tee = header.to;
  const branch = d0.runs.find((r) => r.from === tee && r.dn === 'DN50');
  // The first header piece typed longer: the tee slides, its branch with it.
  const fig = await page.locator(`#canvas circle.hit-dot[data-dim="${header.id}:0"]`).boundingBox();
  await penTap(fig.x + fig.width / 2, fig.y + fig.height / 2);
  await page.fill('.dim-editor', '1300');
  await page.press('.dim-editor', 'Enter');
  await page.waitForTimeout(400);
  const d1 = await drawingNow();
  const t1 = pos(d1, tee);
  const b1 = pos(d1, branch.to);
  check('a dimension typed along the header slides the tee and its branch with it', `${Math.round(t1.e)} ${Math.round(b1.e)} ${Math.round(b1.u - t1.u)}`, (v) => v === '1300 1300 420', '1300 1300 420');
  // A sheet saved askew before this is squared up on opening.
  await page.evaluate(([id]) => {
    const d = JSON.parse(localStorage.getItem('iso-draw.drawing.v1'));
    d.nodes.find((n) => n.id === id).pos.e -= 700;
    localStorage.setItem('iso-draw.drawing.v1', JSON.stringify(d));
  }, [branch.to]);
  await page.reload();
  await page.waitForTimeout(600);
  const d2 = await drawingNow();
  check('a branch left askew off its tee is squared up on opening', `${Math.round(pos(d2, branch.to).e)} ${Math.round(pos(d2, branch.to).u - pos(d2, tee).u)}`, (v) => v === '1300 420', '1300 420');
  // The tee's note clear of the header line.
  const clear = await page.evaluate(([a, b]) => {
    const note = document.querySelector('#canvas text.branch-note');
    if (!note) return 'no note';
    const r = note.getBoundingClientRect();
    const c = (id) => {
      const q = document.querySelector(`#canvas circle.hit-dot[data-node="${id}"]`).getBoundingClientRect();
      return { x: q.x + q.width / 2, y: q.y + q.height / 2 };
    };
    const p = c(a);
    const q = c(b);
    for (let k = 0; k <= 200; k += 1) {
      const x = p.x + ((q.x - p.x) * k) / 200;
      const y = p.y + ((q.y - p.y) * k) / 200;
      if (x > r.left && x < r.right && y > r.top && y < r.bottom) return 'crosses';
    }
    return 'clear';
  }, [header.from, d2.runs[2].to]);
  check('the reducing tee\'s note sits clear of the header, not across it', clear, (v) => v === 'clear', 'clear');
  // A dimension by hand from the elbow ends on the tee when its branch
  // pipe is tapped: the point under the welds is hard to hit.
  const elbow = header.from;
  const dot = page.locator(`#canvas circle.hit-dot[data-node="${elbow}"]`).first();
  await dot.dispatchEvent('pointerdown', { bubbles: true, pointerId: 9, pointerType: 'mouse', button: 0, isPrimary: true });
  await dot.dispatchEvent('pointerup', { bubbles: true, pointerId: 9, pointerType: 'mouse', button: 0, isPrimary: true });
  await page.waitForTimeout(250);
  await page.click('#hud-measure');
  const pipe = page.locator(`#canvas line.hit[data-run="${branch.id}"]`).first();
  await pipe.dispatchEvent('pointerdown', { bubbles: true, pointerId: 9, pointerType: 'mouse', button: 0, isPrimary: true });
  await pipe.dispatchEvent('pointerup', { bubbles: true, pointerId: 9, pointerType: 'mouse', button: 0, isPrimary: true });
  await page.waitForTimeout(300);
  const d3 = await drawingNow();
  check('a dimension from the elbow, the branch pipe tapped: it ends on the tee', JSON.stringify((d3.measures ?? []).map((m) => `${m.a === elbow} ${m.b === tee}`)), (v) => v === '["true true"]', '["true true"]');
  await page.keyboard.press('Escape');
}

/* --------------------------- Tidy: as far as possible, no lines crossing */

// "Improve Tidy: see how lines cross and lie on each other; try as far as
// possible that the lines do not cut" (HILLEL sheet 4, 2026-09-26): a
// header with reducing tees and short branches, not to scale. After Tidy
// no leader crosses a dimension line or a pipe, and no label sits on
// another.
{
  await startNewDrawing();
  await page.click('#tabs button:has-text("Command")');
  await page.fill('#command-text', '4"\nSTD\nORIGIN 0 0 0\nW 4500\nMARK a\nW 4500\nMARK b\nW 4500\nMARK c\nW 1000\nEND BLIND\nGOTO a\n3"\nU 420\nEND FLG\nGOTO b\n3"\nU 420\nEND FLG\nGOTO c\n2"\nU 420\nEND FLG');
  await page.click('[data-a="run-commands"]');
  await page.waitForTimeout(600);
  await page.keyboard.press('Escape');
  await page.click('#tabs button:has-text("Route")');
  await inViewMenu(() => page.check('#opt-schematic'));
  await page.waitForTimeout(300);
  await page.click('#fit');
  await page.click('#tidy');
  await page.waitForTimeout(500);
  const tidied = await page.evaluate(() => {
    const seg = (sel) => [...document.querySelectorAll(`#canvas ${sel}`)].map((l) => [{ x: +l.getAttribute('x1'), y: +l.getAttribute('y1') }, { x: +l.getAttribute('x2'), y: +l.getAttribute('y2') }]);
    const cross = ([p, p2], [q, q2]) => {
      const d = (p2.x - p.x) * (q2.y - q.y) - (p2.y - p.y) * (q2.x - q.x);
      if (Math.abs(d) < 1e-9) return false;
      const t = ((q.x - p.x) * (q2.y - q.y) - (q.y - p.y) * (q2.x - q.x)) / d;
      const u = ((q.x - p.x) * (p2.y - p.y) - (q.y - p.y) * (p2.x - p.x)) / d;
      return t > 0.02 && t < 0.98 && u > 0.02 && u < 0.98;
    };
    const leaders = [...seg('.weld-leader'), ...seg('.balloon-leader')];
    let dim = 0;
    let pipe = 0;
    for (const l of leaders) {
      for (const x of seg('.dim-line')) if (cross(l, x)) dim += 1;
      for (const x of seg('line.pipe')) if (cross(l, x)) pipe += 1;
    }
    const boxes = [...document.querySelectorAll('#canvas .weld-box, #canvas .balloon-ring, #canvas .pipe-letter rect')].map((e) => e.getBoundingClientRect());
    let over = 0;
    for (let i = 0; i < boxes.length; i += 1) {
      for (let j = i + 1; j < boxes.length; j += 1) {
        const a = boxes[i];
        const b = boxes[j];
        if (a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1) over += 1;
      }
    }
    return `${dim} ${pipe} ${over}`;
  });
  check('after Tidy no leader crosses a dimension line or a pipe, no label on another', tidied, (v) => v === '0 0 0', '0 0 0');
  await inViewMenu(() => page.uncheck('#opt-schematic'));
  await page.waitForTimeout(200);
}

/* --------------------------------- moving the "CONT. FROM SH.1" text */

// "I want to move the text of sheet 1 and cannot; and put it in Tidy too,
// clear of the lines" (2026-09-26).
{
  await startNewDrawing();
  await page.evaluate(() => {
    const d = JSON.parse(localStorage.getItem('iso-draw.drawing.v1'));
    d.nodes = [
      { id: 'ca', pos: { e: 0, n: 0, u: 0 }, terminal: { kind: 'CONTINUATION', note: 'CONT. FROM SH.1' } },
      { id: 'cb', pos: { e: -200, n: 0, u: 0 } },
      { id: 'cc', pos: { e: -200, n: 0, u: -1500 } },
      { id: 'cd', pos: { e: -3000, n: 0, u: -1500 } },
    ];
    d.runs = [
      { id: 'c1', from: 'ca', to: 'cb', dn: 'DN100', schedule: 'SCH40', inline: [] },
      { id: 'c2', from: 'cb', to: 'cc', dn: 'DN100', schedule: 'SCH40', inline: [] },
      { id: 'c3', from: 'cc', to: 'cd', dn: 'DN100', schedule: 'SCH40', inline: [] },
    ];
    d.options.schematic = true;
    localStorage.setItem('iso-draw.drawing.v1', JSON.stringify(d));
  });
  await page.reload();
  await page.waitForTimeout(600);
  await page.click('#fit');
  await page.waitForTimeout(200);
  const noteHit = await page.locator('#canvas circle.hit-dot[data-balloon="en:ca"]').boundingBox();
  const nx = noteHit.x + noteHit.width / 2;
  const ny = noteHit.y + noteHit.height / 2;
  await pen('mousePressed', nx, ny);
  for (let k = 1; k <= 8; k += 1) {
    await pen('mouseMoved', nx - k * 6, ny - k * 6);
    await page.waitForTimeout(20);
  }
  await pen('mouseReleased', nx - 48, ny - 48);
  await page.waitForTimeout(300);
  const movedNote = (await drawingNow()).itemOverrides?.['en:ca'];
  check('the line-end note is dragged where it is put', !!movedNote, (v) => v === true, 'true');
  await page.click('#tidy');
  await page.waitForTimeout(400);
  const noteClear = await page.evaluate(() => {
    const r = document.querySelector('#canvas text.note').getBoundingClientRect();
    let lines = 0;
    for (const l of document.querySelectorAll('#canvas line.pipe')) {
      lines += 1;
      const m = l.getScreenCTM();
      const p = (x, y) => ({ x: m.a * x + m.c * y + m.e, y: m.b * x + m.d * y + m.f });
      const p1 = p(+l.getAttribute('x1'), +l.getAttribute('y1'));
      const p2 = p(+l.getAttribute('x2'), +l.getAttribute('y2'));
      for (let k = 0; k <= 50; k += 1) {
        const x = p1.x + ((p2.x - p1.x) * k) / 50;
        const y = p1.y + ((p2.y - p1.y) * k) / 50;
        if (x > r.left && x < r.right && y > r.top && y < r.bottom) return 'on the pipe';
      }
    }
    if (lines === 0) return 'no pipe drawn';
    return 'clear';
  });
  check('Tidy sets the line-end note clear of the pipe', noteClear, (v) => v === 'clear', 'clear');
}

/* ------------------ a second toolbar row: nothing dragged into view */

// "Take these to a second row of the top bar: I don't want to drag the
// bar to reach what I need" (2026-09-26): at iPad widths the toolbar wraps,
// never scrolls sideways, and Print is on screen.
for (const [w, h] of [[1366, 1024], [1180, 820]]) {
  await page.setViewportSize({ width: w, height: h });
  await page.waitForTimeout(250);
  const bar = await page.evaluate(() => {
    const t = document.querySelector('.toolbar');
    const p = document.querySelector('#print').getBoundingClientRect();
    return `${t.scrollWidth <= t.clientWidth} ${p.right <= window.innerWidth && p.left >= 0}`;
  });
  check(`at ${w} px the toolbar fits without scrolling, Print in view`, bar, (v) => v === 'true true', 'true true');
}
await page.setViewportSize({ width: 1500, height: 940 });
await page.waitForTimeout(250);

/* -------------------------------- a weld number's box as tight as it reads */

// "Make the text's rectangle as small as it can be" (2026-09-26): the box
// hugs the number, a few points of padding either side.
{
  await routeLine('3"\nSTD\nORIGIN 0 0 0\nE 1000\nN 1000');
  const tagFit = await page.evaluate(() => {
    const g = document.querySelector('#canvas .weld-box').parentElement;
    const box = g.querySelector('.weld-box').getBoundingClientRect();
    const text = g.querySelector('.weld-no').getBoundingClientRect();
    return { spare: (box.width - text.width) / text.height, fits: box.width >= text.width && box.height >= text.height * 0.9 };
  });
  check('the weld number fits its box', tagFit.fits, (v) => v === true, 'true');
  check('with little to spare either side', Math.round(tagFit.spare * 100) / 100, (v) => v < 1.0, 'under one letter height in all');
}

/* --------------------------------- a deleted dimension leaves its piece free */

// "When I delete a dimension, not only its display: all of it goes, and the
// piece is free, with no fixed dimension, until I dimension it again"
// (2026-09-28). A free piece takes up what a dimension typed beside it on
// the line changes; what lies past it stays put.
{
  await routeLine('3"\nSTD\nORIGIN 0 0 0\nE 3000\n+BALL 800\n+BALL 2000\nN 1000');
  const run = (await drawingNow()).runs[0];
  const tapDim = async (key) => {
    const fig = page.locator(`#canvas [data-dim="${key}"]`).first();
    const box = await fig.boundingBox();
    const at = { bubbles: true, pointerId: 13, pointerType: 'mouse', button: 0, clientX: box.x + box.width / 2, clientY: box.y + box.height / 2, isPrimary: true };
    await fig.dispatchEvent('pointerdown', at);
    await page.waitForTimeout(100);
    await fig.dispatchEvent('pointerup', at);
    await page.waitForTimeout(300);
  };
  const typeDim = async (key, value) => {
    await tapDim(key);
    await page.keyboard.press('Control+A');
    await page.keyboard.type(String(value));
    await page.keyboard.press('Enter');
    await page.waitForTimeout(400);
  };
  const figures = async () =>
    page.evaluate((id) => [0, 1, 2, 3, 4].map((i) => document.querySelector(`#canvas .dim-text[data-dim="${id}:${i}"], #canvas [data-dim="${id}:${i}"] .dim-text`)?.textContent ?? '-'), run.id);
  const state = async () => {
    const d = await drawingNow();
    const r = d.runs.find((x) => x.id === run.id);
    const end = d.nodes.find((n) => n.id === r.to);
    return { offsets: r.inline.map((c) => Math.round(c.offset)).join(' '), end: Math.round(end.pos.e), far: Math.round(d.nodes.find((n) => n.id === d.runs[1].to).pos.e) };
  };
  // Delete the last piece's dimension: the keypad's Delete.
  await tapDim(`${run.id}:4`);
  await page.click('.dim-editor-extra button:has-text("Delete this dimension")').catch(() => page.click('button:has-text("Delete this dimension")'));
  await page.waitForTimeout(400);
  const over = (await drawingNow()).dimOverrides?.[`${run.id}:4`];
  check('deleted, the dimension is gone and nothing else of it is kept', JSON.stringify(over), (v) => v === '{"hidden":true}', '{"hidden":true}');
  // The first piece typed: both valves go with its end, the free last piece
  // gives, the elbow and all past it stay.
  const before = await state();
  await typeDim(`${run.id}:0`, 900);
  const after = await state();
  check('typed beside a free piece, what lies between moves as one', after.offsets, (v) => {
    const [a, b] = before.offsets.split(' ').map(Number);
    const [c, e] = v.split(' ').map(Number);
    return c - a === e - b && c !== a;
  }, 'both valves moved by as much');
  check('and the free piece gives: the elbow and the line after it stay put', `${after.end} ${after.far}`, (v) => v === `${before.end} ${before.far}`, `${before.end} ${before.far}`);
  // With the free piece before it, the last piece typed moves the valves
  // back; the end stays.
  await page.click('#undo');
  await page.waitForTimeout(300);
  await page.click('#undo');
  await page.waitForTimeout(300);
  await tapDim(`${run.id}:0`);
  await page.click('button:has-text("Delete this dimension")');
  await page.waitForTimeout(400);
  const before2 = await state();
  await typeDim(`${run.id}:4`, 700);
  const after2 = await state();
  check('the last piece typed with the first one free: the end stays, the valves come up to it', `${after2.end} ${after2.offsets}`, (v) => {
    const [a, b] = before2.offsets.split(' ').map(Number);
    const [end, c, e] = v.split(' ').map(Number);
    return end === before2.end && c - a === e - b && c > a;
  }, `the end at ${before2.end}, both valves moved by as much toward it`);
  check('and the last piece is what was typed', await page.evaluate((id) => document.querySelector(`#canvas [data-dim="${id}:4"]`)?.closest('g')?.querySelector('.dim-text')?.textContent ?? [...document.querySelectorAll('#canvas .dim-text')].map((t) => t.textContent).join(), run.id), (v) => /700/.test(v), '700');
  // The pipe's panel lists the free piece and dimensions it again.
  await page.locator(`#canvas [data-run="${run.id}"]`).first().click({ force: true });
  await page.waitForTimeout(300);
  check('the pipe\'s panel shows the free piece', await page.locator('#tab-body [data-a="dim-again"]').count(), (v) => v === 1, '1');
  await page.click('#tab-body [data-a="dim-again"]');
  await page.waitForTimeout(300);
  check('dimensioned again, its figure is back to type', await page.locator(`#canvas [data-dim="${run.id}:0"]`).count(), (v) => v >= 1, 'present');
  const before3 = await state();
  await typeDim(`${run.id}:4`, 800);
  check('fixed again, a typed last piece moves the end once more', (await state()).end, (v) => v !== before3.end, `not ${before3.end}`);
}

// On a header through olets the same: the first piece typed with the last
// free, both olets go with it, the piece between them keeps its 1000.
{
  await routeLine('4"\nSTD\nORIGIN 0 0 0\nE 4000\nN 2000');
  await placeSmallOlet();
  await placeSmallOlet();
  const hdr = await page.evaluate(() => [...new Set([...document.querySelectorAll('#canvas [data-dim^="hdr:"]')].map((e) => e.dataset.dim))]);
  const base = hdr.find((k) => k.endsWith(':0')).slice(0, -2);
  const texts = () => page.locator('#canvas .dim-text').evaluateAll((els) => els.map((e) => e.textContent).sort((a, b) => a - b).join());
  const fig = page.locator(`#canvas [data-dim="${base}:2"]`).first();
  const box = await fig.boundingBox();
  const at = { bubbles: true, pointerId: 14, pointerType: 'mouse', button: 0, clientX: box.x + box.width / 2, clientY: box.y + box.height / 2, isPrimary: true };
  await fig.dispatchEvent('pointerdown', at);
  await page.waitForTimeout(100);
  await fig.dispatchEvent('pointerup', at);
  await page.waitForTimeout(300);
  await page.click('button:has-text("Delete this dimension")');
  await page.waitForTimeout(400);
  const fig0 = page.locator(`#canvas [data-dim="${base}:0"]`).first();
  const box0 = await fig0.boundingBox();
  const at0 = { ...at, clientX: box0.x + box0.width / 2, clientY: box0.y + box0.height / 2 };
  await fig0.dispatchEvent('pointerdown', at0);
  await page.waitForTimeout(100);
  await fig0.dispatchEvent('pointerup', at0);
  await page.waitForTimeout(300);
  await page.keyboard.press('Control+A');
  await page.keyboard.type('1200');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(400);
  check('a header with its last piece free: both olets go, the piece between keeps its length, the header its 4000', await texts(), (v) => v === '1000,1200,2000,4000', '1200 and 1000 to the olets, riser 2000, header 4000');
}

/* ------------- three hand dimensions on a header, each typed on its own */

// "Why can I not change these three? It lets me change two and the third
// sets itself, though I deleted all the dimensions and it should be free"
// (Strauss sheet, 2026-09-28): 100, 250 and 749 by hand along the existing
// 6", its own dimensions deleted. Typed, a dimension from an olet moved the
// olet alone and the next one gave. Now the side that keeps the other
// dimensions moves: each stays as typed, the header's ends give.
{
  await routeLine('6"\nSCH40\nORIGIN 0 0 0\nU 100');
  await page.evaluate((part) => {
    const d = JSON.parse(localStorage.getItem('iso-draw.drawing.v1'));
    Object.assign(d, part);
    localStorage.setItem('iso-draw.drawing.v1', JSON.stringify(d));
  }, {"nodes": [{"id": "n8oirg", "pos": {"e": 0, "n": 0, "u": 35}}, {"id": "n94r5k", "pos": {"e": 0, "n": 0, "u": 1134}}, {"id": "nbfm3n", "pos": {"e": 0, "n": 0, "u": 135}, "fittingOverride": "OLET", "joint": "BW", "olets": [{"dir": "N", "dn": "DN65"}]}, {"id": "njht33", "pos": {"e": 0, "n": 950, "u": 135}, "fittingOverride": "OLET", "joint": "THD", "olets": [{"dir": "U", "dn": "DN15"}]}, {"id": "no8atp", "pos": {"e": 0, "n": 0, "u": 385}, "fittingOverride": "OLET", "joint": "BW", "olets": [{"dir": "S", "dn": "DN80"}]}, {"id": "nxpxgy", "pos": {"e": 0, "n": -619.5, "u": 385}, "fittingOverride": "OLET", "joint": "THD", "olets": [{"dir": "U", "dn": "DN15"}]}, {"id": "n1y7u2", "pos": {"e": 0, "n": -689.5, "u": 385}, "joint": "BW", "terminal": {"kind": "FLG_WN"}}, {"id": "n1bmso", "pos": {"e": 0, "n": 549, "u": 135}, "fittingOverride": "OLET", "joint": "THD", "olets": [{"dir": "U", "dn": "DN15"}]}], "runs": [{"id": "raoz1a", "from": "n8oirg", "to": "nbfm3n", "dn": "DN150", "schedule": "SCH40", "inline": [], "visual": 650, "dashed": true, "note": "EXISTING 6\""}, {"id": "rcaapk", "from": "nbfm3n", "to": "no8atp", "dn": "DN150", "schedule": "SCH40", "inline": [], "visual": 460, "dashed": true}, {"id": "rpndwx", "from": "no8atp", "to": "n94r5k", "dn": "DN150", "schedule": "SCH40", "inline": [], "visual": 388.79999999999995, "dashed": true}, {"id": "re9wy4", "from": "nbfm3n", "to": "n1bmso", "dn": "DN50", "schedule": "SCH40", "inline": [{"id": "c1awnf", "kind": "BALL", "offset": 340}], "visual": 803.5}, {"id": "r2zwwe", "from": "n1bmso", "to": "njht33", "dn": "DN50", "schedule": "SCH40", "inline": [{"id": "cbik0y", "kind": "BALL_ACT", "offset": 250, "lastFlange": "blind"}], "visual": 479.5}, {"id": "rrvq6h", "from": "no8atp", "to": "nxpxgy", "dn": "DN80", "schedule": "SCH40", "inline": [{"id": "cuphcc", "kind": "BALL", "offset": 310}], "visual": 940}, {"id": "ryp27c", "from": "nxpxgy", "to": "n1y7u2", "dn": "DN80", "schedule": "SCH40", "inline": [], "visual": 388.8}], "dimOverrides": {"raoz1a:0": {"hidden": true}, "olet:nbfm3n": {"hidden": true}, "chain:raoz1a:0": {"hidden": true}, "olet:njht33": {"hidden": true}, "olet:nxpxgy": {"hidden": true}, "olet:no8atp": {"hidden": true}, "hdr:re9wy4:all": {"hidden": true}, "hdr:re9wy4:5": {"hidden": true}}, "measures": [{"id": "m29scv", "a": "nbfm3n", "b": "n8oirg"}, {"id": "m21gmt", "a": "no8atp", "b": "nbfm3n"}, {"id": "m3g2j7", "a": "no8atp", "b": "n94r5k"}]});
  await page.reload();
  await page.waitForTimeout(700);
  await page.click('#fit');
  await page.waitForTimeout(300);
  const heightsNow = () => page.evaluate(() => {
    const d = JSON.parse(localStorage.getItem('iso-draw.drawing.v1'));
    const u = (id) => d.nodes.find((n) => n.id === id).pos.u;
    return `${u('nbfm3n') - u('n8oirg')} ${u('no8atp') - u('nbfm3n')} ${u('n94r5k') - u('no8atp')}`;
  });
  const typeMeasure = async (id, value) => {
    const fig = page.locator(`#canvas [data-dim="meas:${id}"]`).first();
    const box = await fig.boundingBox();
    const at = { bubbles: true, pointerId: 15, pointerType: 'mouse', button: 0, clientX: box.x + box.width / 2, clientY: box.y + box.height / 2, isPrimary: true };
    await fig.dispatchEvent('pointerdown', at);
    await page.waitForTimeout(100);
    await fig.dispatchEvent('pointerup', at);
    await page.waitForTimeout(300);
    await page.keyboard.press('Control+A');
    await page.keyboard.type(String(value));
    await page.keyboard.press('Enter');
    await page.waitForTimeout(400);
  };
  check('his three hand dimensions on the header', await heightsNow(), (v) => v === '100 250 749', '100 250 749');
  await typeMeasure('m29scv', 120);
  await typeMeasure('m21gmt', 300);
  await typeMeasure('m3g2j7', 700);
  check('each typed on its own, the other two stay', await heightsNow(), (v) => v === '120 300 700', '120 300 700');
  await typeMeasure('m21gmt', 200);
  check('and again, the one between the olets', await heightsNow(), (v) => v === '120 200 700', '120 200 700');

  // Same sheet, same day: "no way to change a dimension" on the 3" line off
  // the header — an old olet location hidden on its own took all its
  // dimensions off — and the 120 before the 2" line's threadolet would not
  // take a bigger figure: the 62 of the valve's flange and blind after it,
  // deleted, was a free piece with no pipe to give. Now the open end goes.
  check('the 3" line off the header has its dimensions', await page.locator('#canvas [data-dim^="hdr:rrvq6h:"]').count(), (v) => v >= 4, 'four or more');
  // Each figure is the text nearest its tap target.
  const figs = () => page.evaluate(() => {
    const texts = [...document.querySelectorAll('#canvas .dim-text')].map((t) => {
      const r = t.getBoundingClientRect();
      return { text: t.textContent, x: r.x + r.width / 2, y: r.y + r.height / 2 };
    });
    return ['0', '1', '2', '3', '4'].map((i) => {
      const hit = document.querySelector(`#canvas [data-dim="hdr:re9wy4:${i}"]`);
      if (!hit) return '-';
      const r = hit.getBoundingClientRect();
      const cx = r.x + r.width / 2;
      const cy = r.y + r.height / 2;
      return texts.reduce((best, t) => (Math.hypot(t.x - cx, t.y - cy) < Math.hypot(best.x - cx, best.y - cy) ? t : best)).text;
    }).join(' ');
  });
  const pieces = await figs();
  const fig = page.locator('#canvas [data-dim="hdr:re9wy4:2"]').first();
  const box = await fig.boundingBox();
  const at = { bubbles: true, pointerId: 16, pointerType: 'mouse', button: 0, clientX: box.x + box.width / 2, clientY: box.y + box.height / 2, isPrimary: true };
  await fig.dispatchEvent('pointerdown', at);
  await page.waitForTimeout(100);
  await fig.dispatchEvent('pointerup', at);
  await page.waitForTimeout(300);
  await page.keyboard.press('Control+A');
  await page.keyboard.type('200');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(400);
  const [a, b, , d, e] = pieces.split(' ');
  check('the 120 up to the threadolet takes 200, the pieces after it stay', await figs(), (v) => v === `${a} ${b} 200 ${d} ${e}`, `${a} ${b} 200 ${d} ${e}`);

  // Then the 161 after the threadolet made 150 (same day): the valve came
  // back 11 mm, pipe opened between it and its blind, and the blind turned
  // into a flange with a pipe after it. The end goes with the valve now.
  const letters = () => page.locator('#canvas .pipe-letter-text').count();
  const lettersBefore = await letters();
  const fig3 = page.locator('#canvas [data-dim="hdr:re9wy4:3"]').first();
  const box3 = await fig3.boundingBox();
  const at3 = { ...at, clientX: box3.x + box3.width / 2, clientY: box3.y + box3.height / 2 };
  await fig3.dispatchEvent('pointerdown', at3);
  await page.waitForTimeout(100);
  await fig3.dispatchEvent('pointerup', at3);
  await page.waitForTimeout(300);
  await page.keyboard.press('Control+A');
  await page.keyboard.type('150');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(400);
  check('the 161 after it takes 150, the valve keeps its blind on the end', `${await figs()} ${await letters()}`, (v) => v === `${a} ${b} 200 150 ${e} ${lettersBefore}`, `${a} ${b} 200 150 ${e} ${lettersBefore}`);
  // A sheet already left so is put right on opening: the end comes back.
  const endN = () => page.evaluate(() => JSON.parse(localStorage.getItem('iso-draw.drawing.v1')).nodes.find((n) => n.id === 'njht33').pos.n);
  const home = await endN();
  await page.evaluate(() => {
    const d = JSON.parse(localStorage.getItem('iso-draw.drawing.v1'));
    d.nodes.find((n) => n.id === 'njht33').pos.n += 11;
    localStorage.setItem('iso-draw.drawing.v1', JSON.stringify(d));
  });
  await page.reload();
  await page.waitForTimeout(700);
  check('a valve left 11 mm short of its blind end has the end back on it', await endN(), (v) => Math.abs(v - home) < 0.01, String(home));

  // "Can the 3" branch go under the 2" one? If not, do it for me" (same
  // sheet, same evening): an olet's panel takes its place on the header,
  // and it may pass another olet, its branch with it.
  const ups = () => page.evaluate(() => {
    const d = JSON.parse(localStorage.getItem('iso-draw.drawing.v1'));
    const u = (id) => d.nodes.find((n) => n.id === id).pos.u;
    return { start: u('n8oirg'), two: u('nbfm3n'), three: u('no8atp'), threeBranch: u('nxpxgy'), runs: d.runs.length };
  });
  const was = await ups();
  await tapNode('no8atp');
  const along = was.two - was.start - 50;
  await page.fill('#tab-body [data-f="olet-along"]', String(along));
  await page.keyboard.press('Tab');
  await page.waitForTimeout(500);
  const now = await ups();
  check('the 3" olet typed below the 2" one goes there, its branch with it', `${now.three - now.start} ${now.threeBranch === now.three} ${now.three < now.two} ${now.runs}`, (v) => v === `${along} true true ${was.runs}`, `${along} true true ${was.runs}`);
  check('and the header keeps its note once', await page.locator('#canvas .run-note').evaluateAll((els) => els.filter((e) => /EXISTING/.test(e.textContent)).length), (v) => v === 1, '1');

  // "Improve Tidy: the marked lines cross each other, and that is not
  // good" (same sheet, same evening): the weld tags and balloons round
  // the 2" branch's valve had their leaders across each other and across
  // the dimension line. Laid out all together now, with two leaders from
  // one point (an olet's weld and its balloon) no longer counted as
  // crossing, no leader crosses another.
  await page.keyboard.press('Escape');
  await page.click('#tidy');
  await page.waitForTimeout(2500);
  const crossings = await page.evaluate(() => {
    const seg = (sel) => [...document.querySelectorAll(`#canvas ${sel}`)].map((l) => [{ x: +l.getAttribute('x1'), y: +l.getAttribute('y1') }, { x: +l.getAttribute('x2'), y: +l.getAttribute('y2') }]);
    const cross = ([p, p2], [q, q2]) => {
      const d = (p2.x - p.x) * (q2.y - q.y) - (p2.y - p.y) * (q2.x - q.x);
      if (Math.abs(d) < 1e-9) return false;
      const t = ((q.x - p.x) * (q2.y - q.y) - (q.y - p.y) * (q2.x - q.x)) / d;
      const u = ((q.x - p.x) * (p2.y - p.y) - (q.y - p.y) * (p2.x - p.x)) / d;
      return t > 0.05 && t < 0.98 && u > 0.05 && u < 0.98;
    };
    const leaders = [...seg('.weld-leader'), ...seg('.balloon-leader')];
    let each = 0;
    let dim = 0;
    for (let i = 0; i < leaders.length; i += 1) {
      for (let j = i + 1; j < leaders.length; j += 1) if (cross(leaders[i], leaders[j])) each += 1;
      for (const x of seg('.dim-line')) if (cross(leaders[i], x)) dim += 1;
    }
    return `${each} ${dim}`;
  });
  check('Tidy on his Strauss sheet: no leader crosses another, at most one a dimension line', crossings, (v) => {
    const [each, dim] = v.split(' ').map(Number);
    return each === 0 && dim <= 1;
  }, '0 and at most 1');
}

/* ------------- an olet's weld by its size; its line's sheet; circle notes */

// His HYF sheet, 2026-10-01: "why are the welds marked red" — HYF 1/2.5 on
// a 1/2" threadolet's header weld read as the wrong size for the 4" header.
// "Add at the olet's line 'continue on sheet no.', the number mine to
// change", and "a circle round an object, with a comment on a line to it".
{
  await routeLine('4"\nSTD\nORIGIN 0 0 0\nE 4000');
  await placeSmallOlet();
  await page.click('#tabs button:has-text("Welds")');
  await page.waitForTimeout(200);
  const headerRow = page.locator('#tab-body table tbody tr', { hasText: 'HEADER' }).first();
  const headerNo = headerRow.locator('[data-weld-no]');
  await headerNo.fill('HYF 1/2.5');
  await headerNo.dispatchEvent('change');
  await page.waitForTimeout(400);
  check('HYF 1/2.5 on a 1/2" olet\'s header weld (4" header) is not marked as a wrong size', `${await page.locator('#tab-body table tbody tr', { hasText: 'HEADER' }).first().locator('[data-weld-no]').evaluate((e) => e.classList.contains('size-mismatch'))} ${/reads/.test(await page.locator('#hud').innerText())}`, (v) => v === 'false false', 'false false');
  check('nor red on the drawing', await page.locator('#canvas .weld.size-mismatch').count(), (v) => v === 0, '0');
  // The olet's line goes on to another sheet: its panel's sheet number.
  await page.click('#tabs button:has-text("Route")');
  await page.waitForTimeout(150);
  const oletId = (await drawingNow()).nodes.find((n) => n.olets?.length).id;
  await tapNode(oletId);
  check('the olet\'s panel offers the sheet its line goes on to', await page.locator('#tab-body [data-olet-sheet]').count(), (v) => v === 1, '1');
  await page.fill('#tab-body [data-olet-sheet]', '2');
  await page.locator('#tab-body [data-olet-sheet]').dispatchEvent('change');
  await page.waitForTimeout(300);
  const oletNote = async () => (await drawingNow()).nodes.find((n) => n.id === oletId).olets[0].note ?? '';
  check('it writes CONT. ON SH.2 at the olet\'s line', `${await oletNote()} ${await page.locator('#canvas text.note', { hasText: 'CONT. ON SH.2' }).count()}`, (v) => v === 'CONT. ON SH.2 1', 'CONT. ON SH.2, drawn');
  await page.fill('#tab-body [data-olet-sheet]', '3');
  await page.locator('#tab-body [data-olet-sheet]').dispatchEvent('change');
  await page.waitForTimeout(300);
  check('the sheet number changed, the note follows', await oletNote(), (v) => v === 'CONT. ON SH.3', 'CONT. ON SH.3');
  const onBox = await page.locator('#canvas [data-balloon^="on:"]').boundingBox();
  await penTap(onBox.x + onBox.width / 2, onBox.y + onBox.height / 2);
  check('a touch on it opens it for typing, as it reads', await page.locator('.dim-editor').inputValue(), (v) => v === 'CONT. ON SH.3', 'CONT. ON SH.3');
  for (let i = 0; i < 20; i += 1) await page.locator('.dim-keypad [data-key="⌫"]').dispatchEvent('pointerdown', { bubbles: true });
  for (const k of 'TO SH.4') await page.locator(`.dim-keypad [data-key="${k}"]`).dispatchEvent('pointerdown', { bubbles: true });
  await page.locator('.dim-keypad [data-key="OK"]').dispatchEvent('pointerdown', { bubbles: true });
  await page.waitForTimeout(300);
  check('typed over on the drawing', await oletNote(), (v) => v === 'TO SH.4', 'TO SH.4');
  // A circle round something, with its note.
  await page.keyboard.press('Escape');
  await page.click('.tool[data-circle]');
  await page.waitForTimeout(200);
  check('Circle note asks for the circle', await page.locator('#hud').innerText(), (v) => /circle/i.test(v), 'circle — draw it');
  const oletAt = await page.locator(`#canvas circle.hit-dot[data-node="${oletId}"]`).boundingBox();
  const cx = oletAt.x + oletAt.width / 2;
  const cy = oletAt.y + oletAt.height / 2;
  await pen('mousePressed', cx, cy);
  for (let i = 1; i <= 6; i += 1) {
    await pen('mouseMoved', cx + i * 8, cy);
    await page.waitForTimeout(40);
  }
  await pen('mouseReleased', cx + 48, cy);
  await page.waitForTimeout(400);
  check('drawn, it asks for the note at once', await page.locator('.dim-keypad').count(), (v) => v === 1, '1');
  for (const k of 'CHECK') await page.locator(`.dim-keypad [data-key="${k}"]`).dispatchEvent('pointerdown', { bubbles: true });
  await page.locator('.dim-keypad [data-key="OK"]').dispatchEvent('pointerdown', { bubbles: true });
  await page.waitForTimeout(300);
  const ring = (await drawingNow()).circles?.[0];
  check('the circle is kept round the olet, with its note', `${ring?.node} ${ring?.text} ${await page.locator('#canvas .circle-note').count()} ${await page.locator('#canvas text.note', { hasText: 'CHECK' }).count()}`, (v) => v === `${oletId} CHECK 1 1`, `${oletId} CHECK 1 1`);
  check('its note is on a leader from the circle', await page.evaluate(() => {
    const c = document.querySelector('#canvas .circle-note');
    const cx = Number(c.getAttribute('cx'));
    const cy = Number(c.getAttribute('cy'));
    const r = Number(c.getAttribute('r'));
    return [...document.querySelectorAll('#canvas .balloon-leader')].some((l) => Math.abs(Math.hypot(Number(l.getAttribute('x1')) - cx, Number(l.getAttribute('y1')) - cy) - r) < 0.01);
  }), (v) => v === true, 'a leader starting on the circle');
  // "I still want to edit the circle, its size and place, after putting it
  // in" (same day): its ring picks it and drags it; the handle on its edge
  // sizes it; the panel has Bigger / Smaller.
  const ringNow = async () => (await drawingNow()).circles[0];
  const ringAt = async (fx, fy) =>
    page.evaluate(([fx, fy]) => {
      const c = document.querySelector('#canvas .circle-note');
      const m = c.getScreenCTM();
      const x = Number(c.getAttribute('cx')) + fx * Number(c.getAttribute('r'));
      const y = Number(c.getAttribute('cy')) + fy * Number(c.getAttribute('r'));
      return { x: m.a * x + m.c * y + m.e, y: m.b * x + m.d * y + m.f };
    }, [fx, fy]);
  const top = await ringAt(0, -1);
  await penTap(top.x, top.y);
  check('a touch on the ring picks the circle, its panel and a size handle with it', `${await page.locator('#tab-body [data-editor="circle"]').count()} ${await page.locator('#canvas [data-circle-size]').count()}`, (v) => v === '1 1', '1 1');
  const r0 = (await ringNow()).r;
  await page.click('#tab-body [data-a="circle-bigger"]');
  await page.waitForTimeout(250);
  check('Bigger makes it a quarter bigger', (await ringNow()).r / r0, (v) => Math.abs(v - 1.25) < 1e-6, '1.25');
  const before = await ringNow();
  const from = await ringAt(0, -1);
  await pen('mousePressed', from.x, from.y);
  for (let i = 1; i <= 6; i += 1) {
    await pen('mouseMoved', from.x + i * 10, from.y + i * 5);
    await page.waitForTimeout(40);
  }
  await pen('mouseReleased', from.x + 60, from.y + 30);
  await page.waitForTimeout(400);
  const after = await ringNow();
  check('dragged by its ring, it moves and keeps its size and note', `${Math.hypot(after.x - before.x, after.y - before.y) > 1} ${Math.abs(after.r - before.r) < 1e-6} ${after.text}`, (v) => v === 'true true CHECK', 'true true CHECK');
  const handle = await page.locator('#canvas [data-circle-size]').boundingBox();
  const hx = handle.x + handle.width / 2;
  const hy = handle.y + handle.height / 2;
  await pen('mousePressed', hx, hy);
  for (let i = 1; i <= 6; i += 1) {
    await pen('mouseMoved', hx + i * 8, hy);
    await page.waitForTimeout(40);
  }
  await pen('mouseReleased', hx + 48, hy);
  await page.waitForTimeout(400);
  const sized = await ringNow();
  check('its edge handle dragged out makes it bigger, the middle staying', `${sized.r > after.r * 1.2} ${Math.abs(sized.x - after.x) < 1e-6}`, (v) => v === 'true true', 'true true');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(150);
  const cnBox = await page.locator('#canvas [data-balloon^="cn:"]').boundingBox();
  await penTap(cnBox.x + cnBox.width / 2, cnBox.y + cnBox.height / 2);
  check('a touch on the note opens it, with Remove the circle', `${await page.locator('.dim-editor').inputValue()} ${await page.locator('.dim-keypad button:has-text("Remove the circle")').count()}`, (v) => v === 'CHECK 1', 'CHECK 1');
  await page.locator('.dim-keypad button:has-text("Remove the circle")').dispatchEvent('pointerdown', { bubbles: true });
  await page.waitForTimeout(300);
  check('removed, the circle goes with its note', `${(await drawingNow()).circles?.length ?? 0} ${await page.locator('#canvas .circle-note').count()}`, (v) => v === '0 0', '0 0');
}

/* ------------------------------------------------------- a 45° elbow */

// "Add a 45° elbow to the fittings" (2026-10-18): on an open end, asked
// which way it turns and how long the pipe at 45° is; drawing on the way
// the line went makes the second 45° of an offset.
{
  await routeLine('3"\nSTD\nORIGIN 0 0 0\nE 1000');
  const endId = (await drawingNow()).nodes.find((n) => n.pos.e === 1000).id;
  await tapNode(endId);
  await page.click('.tool[data-elbow45]');
  await page.waitForTimeout(300);
  check('Elbow 45 asks which way it turns, square off the line', await page.locator('.dialog [data-f="e45-turn"] option').evaluateAll((os) => os.map((o) => o.value).join(',')), (v) => v === 'N,S,U,D', 'N,S,U,D');
  await page.selectOption('.dialog [data-f="e45-turn"]', 'N');
  await page.fill('.dialog [data-f="e45-length"]', '600');
  await page.click('.dialog [data-confirm]');
  await page.waitForTimeout(400);
  await page.click('#tabs button:has-text("Command")');
  await page.fill('#command-text', 'E 1000');
  await page.click('[data-a="run-commands"]');
  await page.waitForTimeout(500);
  await page.keyboard.press('Escape');
  await page.click('#tabs button:has-text("Route")');
  await page.waitForTimeout(150);
  const placed = (await drawingNow()).nodes.map((n) => `${Math.round(n.pos.e)} ${Math.round(n.pos.n)}`).join(' | ');
  check('the pipe at 45° goes 424 on and 424 across, and the line carries on east', placed, (v) => v === '0 0 | 1000 0 | 1424 424 | 2424 424', '0 0 | 1000 0 | 1424 424 | 2424 424');
  await page.click('#tabs button:has-text("Welds")');
  await page.waitForTimeout(200);
  const rows45 = await page.locator('#tab-body table tbody tr').allInnerTexts();
  check('four welds, each PIPE / 45 ELBOW LR', rows45.filter((r) => /PIPE \/ 45 ELBOW LR/.test(r)).length, (v) => v === 4, '4');
  await page.click('#tabs button:has-text("Items")');
  await page.waitForTimeout(200);
  check('two 45 elbows on the list', await page.locator('#tab-body table tbody tr', { hasText: '45 ELBOW LR' }).first().innerText(), (v) => /\t2\t/.test(v), 'QTY 2');
  await page.click('#tabs button:has-text("Route")');
  await page.waitForTimeout(150);
  // Its length typed on the drawing: the pipe at 45° is made 800.
  const skew = (await drawingNow()).runs.find((r) => r.from === endId);
  const skewFig = await page.locator(`#canvas [data-dim^="${skew.id}:"]`).first().boundingBox();
  await pen('mousePressed', skewFig.x + skewFig.width / 2, skewFig.y + skewFig.height / 2);
  await page.waitForTimeout(80);
  await pen('mouseReleased', skewFig.x + skewFig.width / 2, skewFig.y + skewFig.height / 2);
  await page.waitForTimeout(150);
  for (const k of ['8', '0', '0', 'OK']) await page.locator(`.dim-keypad [data-key="${k}"]`).dispatchEvent('pointerdown', { bubbles: true });
  await page.waitForTimeout(400);
  const after45 = await drawingNow();
  const r45 = after45.runs.find((r) => r.id === skew.id);
  const pa = after45.nodes.find((n) => n.id === r45.from).pos;
  const pb = after45.nodes.find((n) => n.id === r45.to).pos;
  check('typed 800, the pipe at 45° is 800 and still at 45°', `${Math.round(Math.hypot(pb.e - pa.e, pb.n - pa.n, pb.u - pa.u))} ${Math.round(pb.e - pa.e) === Math.round(pb.n - pa.n)}`, (v) => v === '800 true', '800 true');
}

/* ------------------------------------------------- an elbow turned */

// His HAM-LET sheet 2 (2026-10-18): "rotate the 90 elbow between W5 and W6
// to get pipe E pure east" — up a riser, west 330, a 45° to the north-west;
// the elbow at the riser's top is rolled, everything after it going round.
{
  await routeLine('3"\nSTD\nORIGIN 0 0 0\nN 500\nU 1080\nW 330');
  const top = (await drawingNow()).nodes.find((n) => n.pos.u === 1080 && n.pos.e === 0).id;
  const westEnd = (await drawingNow()).nodes.find((n) => n.pos.e === -330).id;
  await tapNode(westEnd);
  await page.click('.tool[data-elbow45]');
  await page.waitForTimeout(300);
  await page.selectOption('.dialog [data-f="e45-turn"]', 'N');
  await page.click('.dialog [data-confirm]');
  await page.waitForTimeout(400);
  await page.keyboard.press('Escape');
  await tapNode(top);
  const turns = await page.locator('#tab-body [data-f="elbow-turn"] option').allInnerTexts();
  check('the elbow offers the ways the line after it can go, and the pipe after that', turns.join(' | '), (v) => v.startsWith('West, then north-west (as now)') && v.includes('North-east, then east') && turns.length === 8, 'West, then north-west (as now) … North-east, then east');
  const toEast = await page.locator('#tab-body [data-f="elbow-turn"] option', { hasText: 'North-east, then east' }).getAttribute('value');
  await page.selectOption('#tab-body [data-f="elbow-turn"]', toEast);
  await page.waitForTimeout(400);
  const turned = await drawingNow();
  const at = (id) => turned.nodes.find((n) => n.id === id).pos;
  const ends = turned.nodes.filter((n) => n.pos.u === 1080 && n.id !== top).map((n) => n.pos).sort((a, b) => a.e - b.e);
  check('turned: the pipe after it goes north-east, the last pipe pure east, lengths kept', `${Math.round(ends[0].e)} ${Math.round(ends[0].n)} | ${Math.round(ends[1].e - ends[0].e)} ${Math.round(ends[1].n - ends[0].n)}`, (v) => v === '233 733 | 500 0', '233 733 | 500 0');
  check('the riser stays where it was', `${at(top).e} ${at(top).n} ${at(top).u}`, (v) => v === '0 500 1080', '0 500 1080');
  await page.click('#tabs button:has-text("Welds")');
  await page.waitForTimeout(200);
  const turnedWelds = await page.locator('#tab-body table tbody tr').allInnerTexts();
  check('still a 90 and a 45 elbow, two welds each', `${turnedWelds.filter((r) => /90 ELBOW LR/.test(r)).length} ${turnedWelds.filter((r) => /45 ELBOW LR/.test(r)).length}`, (v) => v === '4 2', '4 2');
  await page.click('#tabs button:has-text("Route")');
  await page.waitForTimeout(150);
}

/* ----------------------------------------------------------- a meter */

// "Add a meter to the fittings" (2026-10-18): in the line like the filter,
// flanged both sides, a box with an M.
{
  await routeLine('3"\nSTD\nORIGIN 0 0 0\nE 2000');
  await page.locator('#canvas [data-run]').first().click({ force: true });
  await page.waitForTimeout(200);
  check('the palette has the meter among the valves', await page.locator('.tool[data-kind="METER"]').innerText(), (v) => v.trim() === 'Meter', 'Meter');
  await page.locator('.tool[data-kind="METER"]').click();
  await page.waitForTimeout(400);
  await page.keyboard.press('Escape');
  const met = (await drawingNow()).runs.flatMap((r) => r.inline).find((c) => c.kind === 'METER');
  check('a meter goes in the line', !!met, (v) => v === true, 'true');
  await page.click('#tabs button:has-text("Welds")');
  await page.waitForTimeout(200);
  const meterWelds = await page.locator('#tab-body table tbody tr').allInnerTexts();
  check('welded like a flanged valve: two PIPE / WELD NECK FLANGE welds', meterWelds.filter((r) => /PIPE \/ WELD NECK FLANGE/.test(r)).length, (v) => v === 2, '2');
  await page.click('#tabs button:has-text("Items")');
  await page.waitForTimeout(200);
  const meterList = await page.locator('#tab-body table tbody tr').allInnerTexts();
  check('on the list as METER, with its two flanges', `${meterList.filter((r) => /^\d+\tMETER\t/.test(r)).length} ${meterList.find((r) => /\tWELD NECK FLANGE\t/.test(r))?.split('\t')[4]}`, (v) => v === '1 2', '1 2');
  await page.click('#tabs button:has-text("Route")');
  await page.waitForTimeout(150);
}

/* ---------------------------------------- welds numbered along the line */

// His HAM-LET sheets (2026-10-18): "I set numbering across the project and
// got the numbers in the wrong order" — welds went by the order the pipes
// were kept in and the way each was drawn, not along the line.
{
  await routeLine('3"\nSTD\nORIGIN 0 0 0\nEND FLG\nE 2000\nN 1000\nE 800\nEND FLG');
  await page.evaluate(() => {
    const d = JSON.parse(localStorage.getItem('iso-draw.drawing.v1'));
    // Kept last first, and the first pipe drawn from its far end.
    d.runs.reverse();
    const first = d.runs[d.runs.length - 1];
    [first.from, first.to] = [first.to, first.from];
    localStorage.setItem('iso-draw.drawing.v1', JSON.stringify(d));
  });
  await page.reload();
  await page.waitForTimeout(700);
  await page.click('#tabs button:has-text("Welds")');
  await page.waitForTimeout(200);
  const along = await page.locator('#tab-body table tbody tr').evaluateAll((trs) => trs.map((tr) => `${tr.querySelector('[data-weld-no]')?.value} ${tr.innerText.split('\t').slice(-2).join(' ')}`));
  check('numbered from the start of the line to its end, the pipes lettered so', along.join(' | '), (v) => /^W1 PIPE \/ WELD NECK FLANGE A [\d.]+ \| W2 PIPE \/ 90 ELBOW LR A [\d.]+ \| W3 PIPE \/ 90 ELBOW LR B [\d.]+ \| W4 PIPE \/ 90 ELBOW LR B [\d.]+ \| W5 PIPE \/ 90 ELBOW LR C [\d.]+ \| W6 PIPE \/ WELD NECK FLANGE C [\d.]+$/.test(v), 'W1 flange A, W2–W5 the elbows, W6 flange C');
  await page.click('#tabs button:has-text("Route")');
  await page.waitForTimeout(150);
}

/* --------------------------------------- end the sheet here, the rest on */

// His idea (2026-10-19): "I draw it all on one sheet, then mark where the
// first sheet ends and move the rest to a new sheet after it; on the new
// one I mark again" — the manual New sheet stays as it was.
{
  await routeLine('3"\nSTD\nORIGIN 0 0 0\nEND FLG\nE 2000\nN 1500\nE 1000\nEND CONT');
  await page.evaluate(() => {
    const d = JSON.parse(localStorage.getItem('iso-draw.drawing.v1'));
    d.id = 'cut-one'; d.meta.project = 'CUT TEST'; d.meta.sheet = '1 of 2';
    for (const n of d.nodes) if (n.terminal?.kind === 'CONTINUATION') n.terminal.note = 'CONT. ON SH.2';
    const two = JSON.parse(JSON.stringify(d)); two.id = 'cut-two'; two.meta.sheet = '2 of 2';
    two.nodes = [{ id: 'z0', pos: { e: 0, n: 0, u: 0 }, terminal: { kind: 'CONTINUATION', note: 'CONT. FROM SH.1' } }, { id: 'z1', pos: { e: 0, n: 0, u: 500 } }];
    two.runs = [{ id: 'zr', from: 'z0', to: 'z1', dn: 'DN80', schedule: 'STD', inline: [] }];
    const lib = JSON.parse(localStorage.getItem('iso-draw.library.v1') || '[]').filter((e) => e.drawing.meta.project !== 'CUT TEST');
    localStorage.setItem('iso-draw.library.v1', JSON.stringify([...lib, { id: 'cut-one', savedAt: Date.now() - 1000, drawing: d }, { id: 'cut-two', savedAt: Date.now() - 2000, drawing: two }]));
    localStorage.setItem('iso-draw.drawing.v1', JSON.stringify(d));
  });
  await page.reload();
  await page.waitForTimeout(800);
  await page.click('#fit');
  await page.waitForTimeout(200);
  const before = await drawingNow();
  const rise = before.runs.find((r) => before.nodes.find((n) => n.id === r.from).pos.n !== before.nodes.find((n) => n.id === r.to).pos.n);
  await page.locator(`#canvas line.hit[data-run="${rise.id}"]`).click({ force: true });
  await page.waitForTimeout(300);
  check('a pipe picked offers to end the sheet there', await page.locator('#tab-body [data-a="split-sheet"]').innerText(), (v) => /End the sheet here — the rest to sheet 2/.test(v), 'End the sheet here — the rest to sheet 2');
  await page.click('#tab-body [data-a="split-sheet"]');
  await page.waitForTimeout(800);
  const cutLib = (await page.evaluate(() => JSON.parse(localStorage.getItem('iso-draw.library.v1')))).filter((e) => e.drawing.meta.project === 'CUT TEST');
  const sheetsNow = cutLib
    .map((e) => `${e.drawing.meta.sheet}: ${e.drawing.nodes.filter((n) => n.terminal?.note).map((n) => n.terminal.note).join(' + ')}`)
    .sort()
    .join(' | ');
  check('sheet 1 ends at the cut, the rest is sheet 2, the old sheet 2 is 3 and comes from 2', sheetsNow, (v) => v === '1 of 3: CONT. ON SH.2 | 2 of 3: CONT. FROM SH.1 + CONT. ON SH.3 | 3 of 3: CONT. FROM SH.2', '1: ON 2 | 2: FROM 1 + ON 3 | 3: FROM 2');
  const first = cutLib.find((e) => e.id === 'cut-one').drawing;
  check('sheet 1 keeps the line up to the cut, at the spot tapped', JSON.stringify(first.nodes.map((n) => [n.pos.e, n.pos.n])), (v) => v === '[[0,0],[2000,0],[2000,750]]', '[[0,0],[2000,0],[2000,750]]');
  const onScreen = await drawingNow();
  check('the new sheet is open, starting at the cut', `${onScreen.meta.sheet} ${JSON.stringify(onScreen.nodes[0].pos)} ${onScreen.runs.length}`, (v) => v === '2 of 3 {"e":2000,"n":750,"u":0} 2', '2 of 3, from (2000,750), two pipes');
  await page.evaluate(() => {
    const lib = JSON.parse(localStorage.getItem('iso-draw.library.v1') || '[]').filter((e) => e.drawing.meta.project !== 'CUT TEST');
    localStorage.setItem('iso-draw.library.v1', JSON.stringify(lib));
  });
}

check('no console errors', consoleErrors, (v) => v.length === 0, 'none');

await browser.close();


/* ------------------------------------------------------------- sandboxed */

// The app also runs embedded in a viewer that sandboxes it without modals.
// That is where a native confirm() is silently ignored, so the buttons that
// ask a question are exercised there too — running only the local file is
// what let a dead New button ship.
{
  const { writeFile, rm } = await import('node:fs/promises');
  const inner = await readFile('dist/artifact.html', 'utf8');
  await writeFile(
    'dist/_sandbox-page.html',
    `<!doctype html><html><head><meta charset="utf-8"><style>html,body{height:100%;margin:0}</style></head><body>${inner}</body></html>`,
  );
  await writeFile(
    'dist/_sandbox-host.html',
    '<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;height:100%}iframe{border:0;width:100%;height:100%;display:block}</style></head>' +
      '<body><iframe src="_sandbox-page.html" sandbox="allow-scripts allow-same-origin"></iframe></body></html>',
  );

  const sandboxBrowser = await chromium.launch(launchOptions);
  const host = await sandboxBrowser.newPage({ viewport: { width: 1400, height: 900 } });
  const ignored = [];
  host.on('console', (m) => {
    if (/Ignored call to/i.test(m.text())) ignored.push(m.text());
  });
  await host.goto(`file://${process.cwd()}/dist/_sandbox-host.html`);
  await host.waitForTimeout(800);
  const frame = host.frames()[1];

  await frame.click('[data-a="load-sample"]');
  await host.waitForTimeout(800);
  check('the app draws inside a sandboxed viewer', await frame.locator('#canvas line.pipe').count(), (v) => v === 5, '5');

  await frame.click('#new');
  await host.waitForTimeout(400);
  check('New asks in the page, not through a blocked dialog', await frame.locator('.dialog-backdrop [data-confirm]').count(), (v) => v === 1, '1');
  await frame.click('.dialog-backdrop [data-confirm]');
  await host.waitForTimeout(600);
  check('New works in a sandboxed viewer', await frame.locator('#canvas line.pipe').count(), (v) => v === 0, '0');
  check('nothing was silently ignored by the sandbox', ignored, (v) => v.length === 0, 'no ignored calls');

  await sandboxBrowser.close();
  await rm('dist/_sandbox-page.html', { force: true });
  await rm('dist/_sandbox-host.html', { force: true });
}

console.log(`\nscreenshots and sheet in ${out}`);
if (failures.length > 0) {
  console.error(`\n${failures.length} check(s) failed: ${failures.join(', ')}`);
  process.exit(1);
}
console.log('\nall checks passed');
