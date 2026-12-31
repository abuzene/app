import './styles.css';
import type { Axis, CircleNote, Drawing, InlineComponent, Run, Vec3, WeldCounter } from './model/types';
import type { Preview, Pt, Selection } from './render/renderer';
import type { AppState, Host, OletAsk, OletChoice, ReducerAsk, ReducerChoice } from './ui/types';
import { reducerPreview } from './ui/reducer-preview';
import { tidyLayout, type LayoutSpecs } from './render/tidy';
import { COMPONENT_LABEL, carryPieceShift, shiftBefore, isValve, analyse, chainStops, dimensionStops, drawnLength, drawnStations, runDrawnFloor, trueAtShare, type DrawnStations, isMark, isReducer, itemAtEnd, itemHalf, runGroupIds, emptyDrawing, oletLegs, oletMarks, pipeStretchAt, type PipeStretchPart, uid } from './model/drawing';
import { copyArea, loadClip, pasteClip, saveClip, type PasteResult } from './model/clipboard';
import { CLAUDE_KEY, applySketch, readSketch, sketchSource, type SketchReading, type SketchSource } from './model/sketch';
import { isRemoved, loadLibrary, makeRoomAfter, markRemoved, mendFromPutBack, takeFromBin, retargetFrom, projectsOf, removeDrawing, renumberProject, renumberSheets, sheetNumber, upsertDrawing, worthKeeping } from './model/library';
import { allowFolder, chooseFolder, folderStatus, forgetFolder, restoreFolder, syncFolder } from './model/folder';
import { beginDriveSignIn, driveSignOut, driveStatus, finishDriveSignIn, setDriveClientId, syncDrive } from './model/drive';
import { AXES, AXIS_VECTOR, add, axisFromScreenDelta, length3, lengthAlongAxis, scale3, sub } from './model/iso';
import { initialCommandState, runCommands, type CommandError } from './model/commands';
import { applyAgainstFree, applyKeepingOthers, closePipeStretch, sheetCutSpot, splitSheet, mergeOlet, applyMeasureOnLine, moveNodes, replaceComponent, addMeasure, applyMeasureToOlet, autoCouplings, DASHED_NOTE, deleteRunGroup, measureTypeable, applyChainDimension, applyDimension, connectNodes, removeMeasure, deletePoint, ensureNode, isCouplingPoint, isPlainPoint, removeComponent, removeEquipment, removeFlangeJoint, removeOlet, route, runLength, setLineSize, setRunDashed, setRunDirect, startFromEquipment, straightenBranches, stretchRun, syncEquipment, uncoverPoints } from './model/edit';
import { DN_LIST, schedulesFor, sizeLabel, sizeOf } from './model/pipe-data';
import { northArrow, paperOf, renderDrawing, runOffsetAtPaper, symbolSizeFor } from './render/renderer';
import { SHEET_STAMPS, renderSheet, sheetLegibility, sheetStamp, sheetSymbolSize, type SheetSize } from './render/sheet';
import { renderSupportDetailSheet, renderSupportSheets, supportPreview } from './render/support-sheet';
import { PROFILES, SUPPORT_SHAPES, defaultPlate, gussetCount, membersOf, newSupportType, nextSupportName, supportMarks, supportParts, supportSheetGroups, supportUses, uBoltRod, type SupportShape, type SupportType } from './model/supports';
import { Canvas } from './ui/canvas';
import { esc, fileStem, renderPanel, renderTabs } from './ui/panels';
import { renderTools } from './ui/tools';
import { open3dView } from './ui/view3d-window';

const STORAGE_KEY = 'iso-draw.drawing.v1';
const UNDO_LIMIT = 100;

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

const svg = $<HTMLElement>('canvas') as unknown as SVGSVGElement;
const toolsEl = $('tools');
const tabsEl = $('tabs');
const tabBodyEl = $('tab-body');
const hudEl = $('hud');
const compassEl = $('compass');
const emptyHintEl = $('empty-hint');
const fileInput = $<HTMLInputElement>('file-input');

/* ------------------------------------------------------------------ state */

// A pinch zooms the drawing, never the page: iOS zooms the whole page on a
// pinch that starts off the drawing (its bars and panels too) unless its
// gesture events are refused, whatever the viewport says.
for (const type of ['gesturestart', 'gesturechange', 'gestureend']) {
  document.addEventListener(type, (event) => event.preventDefault(), { passive: false });
}
document.addEventListener(
  'touchmove',
  (event) => {
    if (event.touches.length > 1 && !(event.target instanceof Element && event.target.closest('#canvas'))) event.preventDefault();
  },
  { passive: false },
);

const drawing = loadStored() ?? emptyDrawing();
if (!drawing.id) drawing.id = uid('d');
const asLoaded = JSON.stringify(drawing);
straightenBranches(drawing);
syncEquipment(drawing);
uncoverPoints(drawing);
autoCouplings(drawing);
// A sheet put right on opening (a box back on its line, a reducer's sizes
// in order) is kept so, not only shown so.
if (JSON.stringify(drawing) !== asLoaded) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(drawing));
  } catch {
    // Storage unavailable: the next edit keeps it.
  }
}

const state: AppState = {
  drawing,
  analysis: analyse(drawing),
  selection: null,
  measureFrom: null,
  joinFrom: null,
  preview: null,
  commandState: initialCommandState(),
  commandText: '',
  commandErrors: [],
  tab: 'route',
  currentDn: 'DN80',
  currentSchedule: drawing.options.pipeSchedule ?? 'SCH40',
  view: { x: -400, y: -300, w: 800, h: 600 },
};

const undoStack: string[] = [];
const redoStack: string[] = [];
let toast: { message: string; until: number } | null = null;
/** The sheet removed last, offered back on the HUD for a while (Undo remove). */
let lastRemoved: { id: string; until: number } | null = null;
/** The box being drawn is for Copy area, not Move area. */
let areaForCopy = false;
/** The hand sketch picked in the Command tab, and how reading it went. */
const sketch: { image: SketchSource | null; busy: boolean; assumptions: string[]; message: string } = {
  image: null,
  busy: false,
  assumptions: [],
  message: '',
};

function snapshot(): string {
  return JSON.stringify(state.drawing);
}

function recompute(): void {
  state.drawing.weldStarts = projectWeldStarts(state.drawing);
  if (!state.drawing.weldStarts) delete state.drawing.weldStarts;
  state.analysis = analyse(state.drawing);
}

/** Where each size's count stands after a kept sheet, by its id, stamp and what it began from. */
const weldEndCache = new Map<string, Record<string, WeldCounter>>();

/**
 * The order a project's sheets are numbered in: each sheet right after the
 * one it carries on from (his ask, 2026-10-01: "the next sheet starts where
 * the sheet before it, that points to it, ended") — its "CONT. FROM SH.k",
 * else another sheet's "CONT. ON SH.n" pointing to it — and otherwise by
 * sheet number.
 */
function sheetNumberingOrder<T extends { id: string; drawing: Drawing }>(sheets: T[]): T[] {
  const byNo = [...sheets].sort((a, b) => sheetNumber(a.drawing.meta.sheet) - sheetNumber(b.drawing.meta.sheet));
  const no = (t: T) => sheetNumber(t.drawing.meta.sheet);
  const notes = (t: T) => t.drawing.nodes.flatMap((n) => [n.terminal?.note ?? '', ...(n.olets ?? []).map((m) => m.note ?? '')]).filter(Boolean);
  const parent = new Map<string, T>();
  for (const sheet of byNo) {
    const from = notes(sheet).map((note) => note.match(/CONT\.?\s*FROM\s*SH\.?\s*(\d+)/i)).find(Boolean);
    const p = from ? byNo.find((t) => no(t) === Number(from[1]) && t !== sheet) : undefined;
    if (p) parent.set(sheet.id, p);
  }
  for (const sheet of byNo) {
    for (const note of notes(sheet)) {
      const on = note.match(/CONT\.?\s*ON\s*SH\.?\s*(\d+)/i);
      const child = on ? byNo.find((t) => no(t) === Number(on[1]) && t !== sheet) : undefined;
      if (child && !parent.has(child.id)) parent.set(child.id, sheet);
    }
  }
  const out: T[] = [];
  const seen = new Set<string>();
  const visit = (sheet: T) => {
    if (seen.has(sheet.id)) return;
    seen.add(sheet.id);
    out.push(sheet);
    for (const child of byNo) if (parent.get(child.id) === sheet) visit(child);
  };
  // From the sheets that carry on from none, then any left in a loop.
  for (const sheet of byNo) if (!parent.has(sheet.id)) visit(sheet);
  for (const sheet of byNo) visit(sheet);
  return out;
}

/**
 * Numbered across the project: where each size's count stands after the
 * project's sheets before this one, taken in numbering order (each right
 * after the sheet it carries on from), each running on from the one before
 * (a number typed by hand on one sets its size's count for the rest).
 * Undefined when the project is not numbered so.
 */
function projectWeldStarts(drawing: Drawing): Record<string, WeldCounter> | undefined {
  const code = drawing.meta.weldCode?.trim();
  const project = drawing.meta.project || '';
  if (!code || !project) return undefined;
  const sheets = [
    ...loadLibrary().filter((e) => e.id !== drawing.id && (e.drawing.meta.project || '') === project),
    { id: drawing.id ?? '', savedAt: 0, drawing },
  ];
  const order = sheetNumberingOrder(sheets);
  const before = order.slice(0, order.findIndex((e) => e.drawing === drawing));
  let state: Record<string, WeldCounter> = {};
  for (const entry of before) {
    const key = `${entry.id}:${entry.savedAt}:${code}:${JSON.stringify(state)}`;
    let ends = weldEndCache.get(key);
    if (!ends) {
      const sheet = { ...emptyDrawing(), ...entry.drawing, meta: { ...entry.drawing.meta, weldCode: code }, weldStarts: state } as Drawing;
      ends = analyse(sheet).weldEnds;
      weldEndCache.set(key, ends);
    }
    state = ends;
  }
  return state;
}

/**
 * Welds numbered across the whole project ("HYF 1/2.1") or per sheet (W1…):
 * set on every kept sheet of the project and the one on screen.
 */
function setProjectWeldCode(code: string | null): void {
  const project = state.drawing.meta.project || '';
  if (!project) {
    host.notify('Name the project in the Title tab first: the numbers run across its sheets.');
    return;
  }
  const clean = code ? code.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 3) : '';
  keepNow();
  for (const entry of loadLibrary()) {
    if (entry.id === state.drawing.id || (entry.drawing.meta.project || '') !== project) continue;
    upsertDrawing({ ...entry.drawing, meta: { ...entry.drawing.meta, weldCode: clean || undefined } });
  }
  host.edit(clean ? 'Number welds across the project' : 'Number welds per sheet', (d) => {
    d.meta.weldCode = clean || undefined;
  });
  host.notify(clean ? `Welds numbered across ${project}: ${clean} 3.1, ${clean} 1/2.1 …` : 'Welds numbered W1, W2 … on each sheet.');
}

const host: Host = {
  state,
  edit(_label, mutator, options) {
    undoStack.push(snapshot());
    if (undoStack.length > UNDO_LIMIT) undoStack.shift();
    redoStack.length = 0;
    const shifted = shiftBefore(state.drawing, state.analysis);
    mutator(state.drawing);
    // A piece whose first point went keeps where it is drawn.
    carryPieceShift(shifted, state.drawing);
    // Equipment keeps with its point, and the line beyond it with the box.
    syncEquipment(state.drawing);
    uncoverPoints(state.drawing);
    autoCouplings(state.drawing);
    recompute();
    persist();
    if (options?.keepPanel) renderCanvasOnly();
    else render();
  },
  touch() {
    render();
  },
  select(selection) {
    state.selection = selection;
    syncSizeFromSelection();
    render();
  },
  setTab(tab) {
    state.tab = tab;
    render();
  },
  applyCommands(text) {
    undoStack.push(snapshot());
    redoStack.length = 0;
    state.commandText = text;
    const result = runCommands(state.drawing, text, state.commandState);
    autoCouplings(state.drawing);
    state.commandState = result.state;
    state.commandErrors = result.errors;
    // Typed commands set the size as they go; drawing on carries it.
    state.currentDn = result.state.dn;
    state.currentSchedule = result.state.schedule;
    refreshSizeSelects();
    if (result.applied === 0) undoStack.pop();
    recompute();
    persist();
    if (result.applied > 0) {
      canvas.setAnchor(state.commandState.currentNode);
      fitView();
    }
    host.notify(
      result.errors.length > 0
        ? `${result.applied} applied, ${result.errors.length} could not be read`
        : `${result.applied} command${result.applied === 1 ? '' : 's'} applied`,
    );
  },
  sketchState() {
    return {
      image: sketch.image ? { kind: sketch.image.kind, url: sketch.image.url, name: sketch.image.name, pages: sketch.image.pages } : null,
      busy: sketch.busy,
      hasKey: !!localStorage.getItem(CLAUDE_KEY),
      assumptions: sketch.assumptions,
      message: sketch.message,
    };
  },
  setSketchImage(file) {
    void sketchSource(file)
      .then((img) => {
        sketch.image = img;
        sketch.message = '';
        sketch.assumptions = [];
        render();
      })
      .catch((err: Error) =>
        host.notify(
          err.message === 'too big'
            ? 'That PDF is over 20 MB. Scan it again at a lower resolution, or only the pages of the sketch.'
            : err.message === 'not a PDF'
              ? 'That file is not a PDF that can be read. Scan it again, or take a photo of the sketch.'
              : 'That picture could not be opened. Take the photo again as a JPEG.',
        ),
      );
  },
  setClaudeKey(key) {
    const clean = key.trim();
    if (clean) localStorage.setItem(CLAUDE_KEY, clean);
    else localStorage.removeItem(CLAUDE_KEY);
    render();
  },
  drawFromSketch(hint) {
    void drawFromSketch(hint);
  },
  download(filename, content, mime) {
    const blob = new Blob([content], { type: `${mime};charset=utf-8` });
    void saveFile(blob, filename);
  },
  copy(label, content) {
    void copyText(content, label);
  },
  pickLogo() {
    logoInput.click();
  },
  continueFrom(nodeId) {
    canvas.setAnchor(nodeId);
    state.selection = { kind: 'node', id: nodeId };
    state.commandState.currentNode = nodeId;
    syncSizeFromSelection();
    // Drawing from an olet lays its branch, at the branch size.
    const info = state.analysis.nodeInfo.get(nodeId);
    const pending = info?.fitting === 'OLET' ? oletLegs(info)?.pending[0] : undefined;
    if (pending) {
      state.currentDn = pending.dn;
      refreshSizeSelects();
    }
    render();
    host.notify(pending ? `Tap where the branch goes: ${sizeLabel(pending.dn)} from the olet, ${AXIS_NAMES[pending.dir].toLowerCase()}.` : 'Carry on clicking to continue the line.');
  },
  startFromEquipment(id) {
    let started: string | null = null;
    host.edit('Start from equipment', (d) => {
      started = startFromEquipment(d, id);
    });
    if (!started) return;
    host.continueFrom(started);
    host.notify('A point on the far side of the equipment — tap where the pipe goes from it.');
  },
  notify(message) {
    toast = { message, until: Date.now() + 3200 };
    render();
    // Only the status line changes when the notice goes: redrawing the whole
    // panel then threw away whatever was half typed in one of its fields.
    setTimeout(renderHud, 3400);
  },
  stopDrawing() {
    stopDrawing();
  },
  library() {
    return loadLibrary();
  },
  openFromLibrary(id) {
    const entry = loadLibrary().find((e) => e.id === id);
    if (!entry) {
      host.notify('That sheet is no longer on this device.');
      return;
    }
    keepNow();
    undoStack.push(snapshot());
    redoStack.length = 0;
    takeUp(entry.drawing);
    host.notify(`Opened ${entry.drawing.meta.project || 'the drawing'}, sheet ${entry.drawing.meta.sheet || '1 of 1'}.`);
  },
  removeFromLibrary(id) {
    const entry = loadLibrary().find((e) => e.id === id);
    if (!entry) return;
    const drive = driveStatus();
    const where = drive.clientId ? 'on this device and in the Google Drive folder' : 'on this device';
    void confirmDialog(
      'Remove this sheet',
      `Sheet ${entry.drawing.meta.sheet || '1 of 1'} of ${entry.drawing.meta.project || 'the unnamed project'} will be removed ${where}. A file you saved of it elsewhere is untouched.`,
      'Remove',
    ).then((ok) => {
      if (!ok) return;
      removeDrawing(id);
      lastRemoved = { id, until: Date.now() + 30000 };
      setTimeout(renderHud, 30200);
      // The sheet on screen goes too: kept under a new id it came straight
      // back into the list and Drive (his complaint, 2026-09-26).
      if (id === state.drawing.id) clearRemovedSheet();
      // The sheets left are numbered 1…n again, no gap (2026-09-30).
      renumberKept(entry.drawing.meta.project || '');
      render();
      // Its Drive copy goes now, not at some later sync (his ask,
      // 2026-09-26: "remove should delete the project's file from Drive").
      if (folderStatus().connected) void runFolderSync();
      if (drive.connected) void runDriveSync();
      else if (drive.clientId) host.notify('Removed here. Its Drive copy goes at the next sync — sign in to Google Drive to do it now.');
      else host.notify('Removed. Undo remove puts it back; so does Put back under Removed lately in this tab.');
    });
  },
  putBackSheet(binId) {
    putBackSheet(binId);
  },
  closePickedPiece() {
    return closePickedPiece();
  },
  splitSheetHere(runId) {
    splitSheetHere(runId);
  },
  divideIntoSheets() {
    void divideIntoSheets();
  },
  numberFrom(nodeId) {
    void numberFrom(nodeId);
  },
  undoDivision() {
    void undoDivision();
  },
  canUndoDivision() {
    const saved = divideUndo();
    return !!saved && saved.project === (state.drawing.meta.project || '');
  },
  newSheetInProject() {
    newSheetInProject();
  },
  setProjectWeldCode(code) {
    setProjectWeldCode(code);
  },
  printProject(name) {
    openPrintDialog({ project: name, all: true });
  },
  editSupportType(id, forComp, shape) {
    supportTypeDialog(id, forComp, shape);
  },
  printSupports() {
    openPrintDialog({ supports: true });
  },
  arrangeSupports() {
    arrangeSupportSheets();
  },
  driveStatus() {
    return driveStatus();
  },
  driveConnect(clientId) {
    setDriveClientId(clientId);
    if (!driveStatus().clientId) {
      host.notify('Paste the OAuth client ID from Google Cloud first.');
      return;
    }
    keepNow();
    beginDriveSignIn();
  },
  driveSync() {
    void runDriveSync();
  },
  folderStatus() {
    return folderStatus();
  },
  folderConnect() {
    chooseFolder()
      .then((name) => {
        host.notify(`Folder ${name} connected.`);
        return runFolderSync();
      })
      .catch((error) => {
        // Closing the picker is not an error worth a word.
        if ((error as Error)?.name !== 'AbortError') host.notify(`The folder could not be opened (${(error as Error)?.message ?? 'unknown'}).`);
      })
      .finally(render);
  },
  folderAllow() {
    void allowFolder().then((ok) => {
      if (ok) void runFolderSync();
      else host.notify('The folder was not allowed.');
      render();
    });
  },
  folderSync() {
    void runFolderSync();
  },
  folderForget() {
    void forgetFolder().then(() => {
      host.notify('The folder is no longer connected; its files are left as they are.');
      render();
    });
  },
  reducerDialog(ask) {
    return reducerDialog(ask);
  },
  elbow45Dialog(ask) {
    return elbow45Dialog(ask);
  },
  drawingFrom() {
    return canvas.drawingFrom;
  },
  oletDialog(ask) {
    return oletDialog(ask);
  },
  replaceItem(compId, kind, ends) {
    state.replacing = null;
    let refused: string | null = null;
    host.edit('Replace item', (d) => {
      refused = replaceComponent(d, compId, kind, ends);
    });
    if (refused) {
      undoStack.pop();
      render();
      host.notify(refused);
      return;
    }
    state.selection = { kind: 'component', id: compId };
    render();
    host.notify(`Replaced: ${COMPONENT_LABEL[kind] ?? kind}${ends ? (ends === 'SW' ? ', socket weld ends' : ', threaded ends') : ''} in its place.`);
  },
  startCircle() {
    canvas.circleMode = true;
    canvas.areaMode = false;
    canvas.area = null;
    canvas.setAnchor(null);
    state.preview = null;
    state.selection = null;
    render();
    host.notify('Draw the circle with the pen: from its middle out.');
  },
  startCopyArea() {
    host.startArea();
    areaForCopy = true;
    renderHud();
    host.notify('Draw a box with the pen round what to copy.');
  },
  paste() {
    pasteClipboard();
  },
  hasClipboard() {
    return loadClip() !== null;
  },
  startArea() {
    areaForCopy = false;
    canvas.circleMode = false;
    canvas.areaMode = true;
    canvas.area = null;
    canvas.setAnchor(null);
    state.preview = null;
    state.selection = null;
    render();
    host.notify('Draw a box with the pen round what to move.');
  },
  measureFrom(nodeId) {
    state.measureFrom = nodeId;
    state.selection = { kind: 'node', id: nodeId };
    render();
    host.notify('Tap the other point of the dimension.');
  },
  joinFrom(nodeId) {
    state.joinFrom = nodeId;
    state.measureFrom = null;
    state.selection = { kind: 'node', id: nodeId };
    canvas.setAnchor(null);
    render();
    host.notify('Tap the open end to join this one to — on this line or another.');
  },
  setCurrentSize(dn) {
    state.currentDn = dn;
    if (!schedulesFor(dn).includes(state.currentSchedule)) state.currentSchedule = schedulesFor(dn)[0] ?? state.currentSchedule;
    refreshSizeSelects();
  },
  driveSignOut() {
    driveSignOut();
    host.notify('Signed out of Google Drive on this device. The sheets stay here.');
    render();
  },
  editDimension(key) {
    // The figure has to be on the sheet to be typed over: find its target.
    render();
    const target = svg.querySelector<SVGCircleElement>(`[data-dim="${key}"]`);
    if (!target) {
      host.notify('Turn dimensions on to type one.');
      return;
    }
    const box = target.getBoundingClientRect();
    // Opened by placing an item: typed, it positions that item and the
    // other side takes the rest.
    openDimensionEditor(key, box.left + box.width / 2, box.top + box.height / 2, true);
  },
};

/* ------------------------------------------------- typing a dimension */

let dimensionEditor: HTMLInputElement | null = null;

/**
 * A box over the figure on the drawing, to type the length of that piece.
 * Up to a valve it moves the valve; on the last piece it moves the end. The
 * other side of whatever moved takes up the difference.
 */
function openDimensionEditor(key: string, clientX: number, clientY: number, placing = false): void {
  // A header chain's pieces and its olets' distances have keys of their own.
  const chained = key.startsWith('hdr:') || key.startsWith('chain:') || key.startsWith('olet:');
  const measured = key.startsWith('meas:');
  let current: number;
  if (measured) {
    const measure = state.drawing.measures?.find((m) => m.id === key.slice(5));
    const na = measure ? state.analysis.nodeById.get(measure.a) : undefined;
    const nb = measure ? state.analysis.nodeById.get(measure.b) : undefined;
    if (!na || !nb) return;
    current = Math.round(Math.hypot(nb.pos.e - na.pos.e, nb.pos.n - na.pos.n, nb.pos.u - na.pos.u));
  } else if (chained) {
    const olet = key.match(/^olet:(.+)$/);
    const piece = key.match(/^(?:hdr|chain):(.+):(\d+|all)$/);
    const chain = olet
      ? state.analysis.chains.find((c) => c.olets.some((o) => o.nodeId === olet[1]))
      : state.analysis.chains.find((c) => c.id === piece?.[1]);
    if (!chain) return;
    if (olet) current = Math.round(chain.olets.find((o) => o.nodeId === olet[1])!.along);
    else if (piece![2] === 'all') current = Math.round(chain.total);
    else {
      const stops = chainStops(state.drawing, chain);
      const index = Number(piece![2]);
      if (index + 1 >= stops.length) return;
      current = Math.round(stops[index + 1] - stops[index]);
    }
  } else {
    const [runId, indexText] = key.split(':');
    const index = Number(indexText);
    const run = state.drawing.runs.find((r) => r.id === runId);
    if (!run) return;
    const stops = dimensionStops(state.drawing, run);
    if (index + 1 >= stops.length) return;
    current = Math.round(stops[index + 1] - stops[index]);
  }
  openInlineEditor(
    String(current),
    'numeric',
    clientX,
    clientY,
    (text) => {
      const value = Number(text);
      if (!Number.isFinite(value) || value <= 0 || Math.round(value) === current) return;
      let refused: string | null = null;
      if (measured && !measureTypeable(state.drawing, state.analysis, key.slice(5))) {
        host.notify('A dimension between two points: move a point to change it.');
        return;
      }
      host.edit('Set dimension', (d) => {
        // A piece whose dimension was deleted is free: it takes up the
        // difference, and what lies past it stays (his ask, 2026-09-28).
        // A free piece on the line gives, when it has the pipe; when it has
        // not, the figure is typed the usual way and the line's total
        // changes (his DESHANIM sheet, 2026-10-21: "always let me change a
        // piece's dimension, and the total with it if need be" — a free
        // piece with no pipe in it refused the 161 and the 120).
        let againstFree = measured ? undefined : applyAgainstFree(JSON.parse(JSON.stringify(d)), state.analysis, key, Math.round(value));
        if (againstFree === null) againstFree = applyAgainstFree(d, state.analysis, key, Math.round(value));
        else if (typeof againstFree === 'string') againstFree = undefined;
        if (againstFree !== undefined) refused = againstFree;
        else if (measured) {
          // Along a straight line the side that keeps the other dimensions
          // moves (his complaint, 2026-09-28: "the third sets itself").
          const onLine = applyMeasureOnLine(d, state.analysis, key.slice(5), Math.round(value));
          refused = onLine !== undefined ? onLine : applyMeasureToOlet(d, state.analysis, key.slice(5), Math.round(value));
        }
        else if (chained) {
          // The others on the drawing stay as they read (his complaint,
          // 2026-09-30: "the ones beside it always change").
          const usual = (dd: Drawing) => applyChainDimension(dd, state.analysis, key, Math.round(value));
          refused = placing ? usual(d) : applyKeepingOthers(d, state.analysis, key, Math.round(value), usual);
        } else {
          const [runId, indexText] = key.split(':');
          const usual = (dd: Drawing) => applyDimension(dd, runId, Number(indexText), Math.round(value));
          // Just placed, the item goes where typed and the other side gives;
          // tapped later, the dimensions beside it stay (2026-09-30).
          refused = placing ? usual(d) : applyKeepingOthers(d, state.analysis, key, Math.round(value), usual);
          // Typed up to a coupling the app put in, it is his from then on.
          const run = d.runs.find((r) => r.id === runId);
          const end = run && d.nodes.find((n) => n.id === run.to);
          if (!refused && end?.autoCoupling) delete end.autoCoupling;
        }
      });
      if (refused) {
        undoStack.pop();
        host.notify(refused);
      }
    },
    measured
      ? [
          {
            label: 'Remove this dimension',
            act: () => {
              host.edit('Remove dimension', (d) => removeMeasure(d, key.slice(5)));
            },
          },
        ]
      : [
          {
            label: 'Delete this dimension',
            act: () => {
              host.edit('Delete dimension', (d) => {
                // All of it goes, where it was dragged to as well: the piece is free.
                d.dimOverrides = { ...d.dimOverrides, [key]: { hidden: true } };
              });
              host.notify('Dimension deleted: that piece is free now — a dimension typed beside it on the line, it gives. The pipe\'s panel dimensions it again.');
            },
          },
        ],
  );
}

/** A weld number, typed over right on the drawing. */
/**
 * A weld number typed: the welds of its size after it run on from it, or,
 * this one only, they keep their numbers. A number naming another size
 * than the weld's own is said so.
 */
function renumberWeld(key: string, text: string, alone: boolean): void {
  const weld = state.analysis.joints.find((j) => j.key === key);
  if (!weld) return;
  const number = text.trim().toUpperCase();
  if (number === weld.number && !alone) return;
  host.edit(alone ? 'Renumber this weld only' : 'Renumber weld', (d) => {
    // A number typed on a joint marked as not welded makes it a weld again.
    const was = d.weldOverrides[key] ?? {};
    if (number) d.weldOverrides[key] = { ...was, number, skip: undefined, alone: alone || undefined };
    else if (d.weldOverrides[key]) {
      delete d.weldOverrides[key].number;
      delete d.weldOverrides[key].alone;
    }
  });
  const now = state.analysis.joints.find((j) => j.key === key);
  if (now?.sizeMismatch) host.notify(`${number} reads ${now.sizeMismatch.replace('-', ' ')}", but this weld is on ${sizeLabel(now.dn)} pipe. The ${sizeLabel(now.dn)} welds after it keep their numbers.`);
  else if (alone) host.notify(`${number} on this weld only; the others keep their numbers.`);
}

function openWeldEditor(key: string, clientX: number, clientY: number): void {
  const weld = state.analysis.joints.find((j) => j.key === key);
  if (!weld) return;
  openInlineEditor(
    weld.number,
    'text',
    clientX,
    clientY,
    (text) => renumberWeld(key, text, false),
    weld.skipped
      ? [
          {
            label: 'Weld here after all',
            act: () => {
              host.edit('Weld here', (d) => {
                if (d.weldOverrides[key]) delete d.weldOverrides[key].skip;
              });
            },
          },
        ]
      : [
          {
            label: 'No weld here',
            act: () => {
              host.edit('No weld', (d) => {
                d.weldOverrides[key] = { ...d.weldOverrides[key], number: undefined, skip: true };
              });
              host.notify('Marked as not welded: no number, not on the list. Tap it again to weld it after all.');
            },
          },
          {
            // His ask, 2026-10-01: "a change of one, without changing all
            // the other numbers".
            label: 'Change this one only',
            act: (text) => renumberWeld(key, text, true),
          },
          // A pipe-to-pipe weld on a straight line is a point that need not
          // be there: it goes, and the pipe runs on whole.
          ...(plainWeldPoint(key) ? [{ label: 'Remove this weld — one pipe', act: () => removePlainWeld(key) }] : []),
        ],
  );
}

/**
 * The point under a pipe-to-pipe weld on a straight line, when the weld can
 * go by joining the pipe through (his INBAR sheet, 2026-11-24: "an
 * unnecessary weld 2.9 — a straight piece of 200 from the half coupling to
 * the flange; deleting the weld deletes the whole line"): the weld itself
 * could not be deleted, a tap beside it picked the pipe, and Delete pipe
 * took the pipe.
 */
function plainWeldPoint(key: string): string | null {
  const m = /^n:([^:]+)$/.exec(key);
  return m && isPlainPoint(state.drawing, m[1]) ? m[1] : null;
}

/** Takes a pipe-to-pipe weld out: its point goes, the pipe either side is one. */
function removePlainWeld(key: string): void {
  const node = plainWeldPoint(key);
  if (!node) return;
  const number = state.analysis.joints.find((j) => j.key === key)?.number;
  host.edit('Remove weld', (d) => deletePoint(d, node));
  canvas.setAnchor(null);
  host.select(null);
  host.notify(`Weld${number ? ` ${number}` : ''} removed; the pipe runs on as one length.`);
}

/**
 * A box over the drawing to type into, opened on the tap itself so the
 * keyboard comes up with it. Enter or tapping away keeps the value, Esc drops it.
 */
function openInlineEditor(
  value: string,
  mode: 'numeric' | 'text',
  clientX: number,
  clientY: number,
  onCommit: (text: string) => void,
  extras: { label: string; act: (text: string) => void }[] = [],
): void {
  closeDimensionEditor();
  const wrap = svg.parentElement as HTMLElement;
  const rect = wrap.getBoundingClientRect();
  const input = document.createElement('input');
  input.type = mode === 'numeric' ? 'number' : 'text';
  input.inputMode = mode;
  input.autocapitalize = 'characters';
  input.className = 'dim-editor';
  input.value = value;
  input.setAttribute('aria-label', mode === 'numeric' ? 'Dimension in millimetres' : 'Weld number');
  dimensionEditor = input;

  let done = false;
  const commit = () => {
    if (done) return;
    done = true;
    const text = input.value;
    closeDimensionEditor();
    onCommit(text);
  };

  // A keypad beside the box: on a tablet the pencil never brings the keyboard
  // up on its own, and a number is quicker to tap in anyway. Its keys keep
  // the box focused, so the keyboard, if there is one, stays too.
  // A figure: the first key typed replaces the old value, as typing over a
  // selection would. Text (names, weld numbers, notes) opens with the mark
  // at its end, and keys add to it (his ask, 2026-10-01: "the mark right at
  // the end, not over the whole name").
  let fresh = mode === 'numeric';
  const toEnd = () => {
    const end = input.value.length;
    input.setSelectionRange(end, end);
    input.scrollLeft = input.scrollWidth;
  };
  const keypad = document.createElement('div');
  keypad.className = `dim-keypad ${mode}`;
  // Typed text is every capital letter, the figures, a point, a space and
  // the dash and slash of "HYF 1/2.1" (his ask, 2026-09-28: "all the
  // English letters, capitals, with a point and numbers"), laid out as on a
  // keyboard.
  const keys =
    mode === 'numeric'
      ? ['7', '8', '9', '4', '5', '6', '1', '2', '3', '⌫', '0', 'OK']
      : [...'1234567890', ...'QWERTYUIOP', ...'ASDFGHJKL.', ...'ZXCVBNM-/', '⌫', ' ', 'OK'];
  const keyClass = (k: string) => (k === 'OK' ? ' class="ok"' : k === ' ' ? ' class="space"' : '');
  keypad.innerHTML =
    keys.map((k) => `<button type="button" data-key="${k}"${keyClass(k)}>${k === ' ' ? 'SPACE' : k}</button>`).join('') +
    // What else can be done to the thing being typed over, across the bottom.
    extras.map((x, i) => `<button type="button" class="wide" data-extra="${i}">${x.label}</button>`).join('');
  // The box sits at the top of the keypad, so what is typed is always in
  // sight: set apart, a keypad taller than reckoned (a Delete row under it)
  // covered the box, and the figure typed could not be seen (2026-09-26).
  keypad.prepend(input);
  keypad.addEventListener('pointerdown', (event) => {
    if (event.target === input) return;
    event.preventDefault();
    const extra = (event.target as HTMLElement).closest<HTMLElement>('[data-extra]')?.dataset.extra;
    if (extra !== undefined) {
      done = true;
      const text = input.value;
      closeDimensionEditor();
      extras[Number(extra)]?.act(text);
      return;
    }
    const key = (event.target as HTMLElement).closest<HTMLElement>('[data-key]')?.dataset.key;
    if (!key) return;
    if (key === 'OK') {
      commit();
      return;
    }
    if (key === '⌫') input.value = input.value.slice(0, -1);
    else if (fresh) input.value = key;
    else input.value += key;
    fresh = false;
    input.focus();
    if (mode === 'text') toEnd();
  });
  input.addEventListener('input', () => {
    fresh = false;
    // Capitals only, from a keyboard too.
    if (mode === 'text' && input.value !== input.value.toUpperCase()) {
      const at = input.selectionStart;
      input.value = input.value.toUpperCase();
      if (at !== null) input.setSelectionRange(at, at);
    }
  });
  wrap.appendChild(keypad);
  keypadEl = keypad;
  // Above the touch, not under it: the pencil hand covers what is below the
  // tip, and a pad that opened under the tip would take the lift itself.
  // Placed by its own height, measured now it is in.
  const padW = keypad.offsetWidth;
  const padH = keypad.offsetHeight;
  const x = clientX - rect.left;
  const y = clientY - rect.top;
  const left = Math.max(8, Math.min(rect.width - padW - 8, x - padW / 2));
  const top = y - 24 - padH >= 8 ? y - 24 - padH : Math.max(8, Math.min(rect.height - padH - 8, y + 24));
  keypad.style.left = `${left}px`;
  keypad.style.top = `${top}px`;
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      commit();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      done = true;
      closeDimensionEditor();
    }
    event.stopPropagation();
  });
  input.addEventListener('blur', commit);
  input.focus();
  if (mode === 'numeric') input.select();
  else toEnd();
}

let keypadEl: HTMLElement | null = null;

function closeDimensionEditor(): void {
  // Taking the box out blurs it, and the blur commits and closes again: the
  // references go first so that second close finds nothing left to do.
  const input = dimensionEditor;
  const keypad = keypadEl;
  dimensionEditor = null;
  keypadEl = null;
  keypad?.remove();
  try {
    input?.remove();
  } catch {
    // Already on its way out.
  }
}

/**
 * Ends a dimension by hand on what was tapped: a point; a pipe, at its end
 * nearest the point it starts from; a weld mark or tag, at its point. The
 * point under an elbow's or tee's welds and tags was hard to hit, and a tap
 * on the pipe or a weld let the dimension go ("I can't put a dimension from
 * the centre of the elbow to the pipe", 2026-09-26).
 */
let measureDoneAt = 0;
/**
 * An olet's line note (`on:<node>:<dir>`, "CONT. ON SH.2") or a circle's
 * note (`cn:<id>`) typed over on the letter keypad (his ask, 2026-10-01).
 */
function editNote(key: string, clientX: number, clientY: number): void {
  const [kind, id, dir] = [key.slice(0, 2), key.slice(3).split(':')[0], key.slice(3).split(':')[1]];
  if (kind === 'on') {
    const node = state.drawing.nodes.find((n) => n.id === id);
    const current = node ? oletMarks(node).find((m) => m.dir === dir)?.note ?? '' : '';
    const write = (d: Drawing, note: string | undefined) => {
      const target = d.nodes.find((n) => n.id === id);
      if (!target) return;
      target.olets = oletMarks(target).map((m) => (m.dir === dir ? { ...m, note } : { ...m }));
      target.olet = undefined;
      if (!note && d.itemOverrides) delete d.itemOverrides[key];
    };
    openInlineEditor(
      current,
      'text',
      clientX,
      clientY,
      (text) => {
        const note = text.trim().toUpperCase();
        if (note === current) return;
        host.edit('Edit olet note', (d) => write(d, note || undefined));
      },
      [
        {
          label: 'Remove this text',
          act: () => {
            host.edit('Remove olet note', (d) => write(d, undefined));
            host.notify('Text removed. The olet\'s panel (Goes on, sheet) can write it again.');
          },
        },
      ],
    );
    return;
  }
  const ring = state.drawing.circles?.find((c) => c.id === id);
  if (!ring) return;
  const remove = (d: Drawing) => {
    d.circles = (d.circles ?? []).filter((c) => c.id !== id);
    if (d.circles.length === 0) d.circles = undefined;
    if (d.itemOverrides) delete d.itemOverrides[key];
  };
  openInlineEditor(
    ring.text,
    'text',
    clientX,
    clientY,
    (text) => {
      const note = text.trim().toUpperCase();
      if (note === ring.text) return;
      host.edit(note ? 'Circle note' : 'Remove circle', (d) => {
        // A circle with nothing written on it goes.
        if (!note) return remove(d);
        const target = d.circles?.find((c) => c.id === id);
        if (target) target.text = note;
      });
    },
    [
      {
        label: 'Remove the circle',
        act: () => {
          host.edit('Remove circle', remove);
          host.notify('Circle and its note removed.');
        },
      },
    ],
  );
}

function finishMeasure(selection: Selection): void {
  const from = state.measureFrom;
  state.measureFrom = null;
  if (!from) return;
  measureDoneAt = Date.now();
  const d = state.drawing;
  const start = d.nodes.find((n) => n.id === from);
  const nearestEnd = (runId: string): string | null => {
    const run = d.runs.find((r) => r.id === runId);
    if (!run || !start) return null;
    const ends = [run.from, run.to].filter((id) => id !== from);
    const dist = (id: string) => {
      const n = d.nodes.find((x) => x.id === id);
      return n ? length3(sub(n.pos, start.pos)) : Infinity;
    };
    return ends.sort((a, b) => dist(a) - dist(b))[0] ?? null;
  };
  let to: string | null = null;
  if (selection?.kind === 'node') to = selection.id;
  else if (selection?.kind === 'run') to = nearestEnd(selection.id);
  else if (selection?.kind === 'weld') {
    const key = selection.key;
    if (key.startsWith('n:')) to = key.split(':')[1] ?? null;
    else if (key.startsWith('d:')) to = nearestEnd(key.slice(2));
  }
  if (to && to !== from && d.nodes.some((n) => n.id === to)) {
    const target = to;
    host.edit('Add dimension', (dr) => addMeasure(dr, from, target));
    host.notify('Dimension added. Tap its figure to take it off.');
    return;
  }
  host.notify('Dimension not added.');
  render();
}

/* ----------------------------------------------------------------- canvas */

const canvas = new Canvas(svg, {
  onCircleDrawn(ring) {
    canvas.circleMode = false;
    if (!ring) {
      render();
      return;
    }
    // It goes with the point nearest its middle, so it stays round what it
    // was drawn round when the drawing is laid out again.
    let near: { id: string; x: number; y: number } | null = null;
    let best = Infinity;
    for (const n of state.drawing.nodes) {
      const p = paperOf(state.analysis, state.drawing, n.id);
      if (!p) continue;
      const dist = Math.hypot(p.x - ring.cx, p.y - ring.cy);
      if (dist < best) {
        best = dist;
        near = { id: n.id, x: p.x, y: p.y };
      }
    }
    const id = uid('c');
    host.edit('Circle note', (d) => {
      d.circles = [
        ...(d.circles ?? []),
        { id, node: near?.id, dx: near ? ring.cx - near.x : 0, dy: near ? ring.cy - near.y : 0, x: ring.cx, y: ring.cy, r: ring.r, text: '' },
      ];
    });
    const at = canvas.toClient({ x: ring.cx + ring.r * Math.SQRT1_2, y: ring.cy - ring.r * Math.SQRT1_2 });
    host.notify('Write the note for the circle.');
    editNote(`cn:${id}`, at.x, at.y);
  },
  onEditNote(key, clientX, clientY) {
    editNote(key, clientX, clientY);
  },
  onCircleEdit(id, change, commit) {
    if (!circleFrom) {
      const ring = state.drawing.circles?.find((c) => c.id === id);
      if (!ring) return;
      circleFrom = { snap: snapshot(), ring: { ...ring } };
    }
    const start = circleFrom.ring;
    const least = symbolSizeFor(state.drawing, state.analysis) * 0.8;
    const apply = (d: Drawing) => {
      const target = d.circles?.find((c) => c.id === id);
      if (!target) return;
      if ('r' in change) {
        target.r = Math.max(change.r, least);
        return;
      }
      target.x = start.x + change.move.dx;
      target.y = start.y + change.move.dy;
      target.dx = start.dx + change.move.dx;
      target.dy = start.dy + change.move.dy;
    };
    if (commit) {
      replaceDrawing(JSON.parse(circleFrom.snap) as Drawing);
      circleFrom = null;
      host.edit('r' in change ? 'Size circle' : 'Move circle', (d) => {
        apply(d);
        // Let go somewhere else, it goes with the point now nearest it.
        const target = d.circles?.find((c) => c.id === id);
        if (!target || 'r' in change) return;
        const base = target.node ? paperOf(state.analysis, d, target.node) : null;
        const centre = base ? { x: base.x + target.dx, y: base.y + target.dy } : { x: target.x, y: target.y };
        let best = Infinity;
        for (const n of d.nodes) {
          const p = paperOf(state.analysis, d, n.id);
          if (!p) continue;
          const dist = Math.hypot(p.x - centre.x, p.y - centre.y);
          if (dist < best) {
            best = dist;
            target.node = n.id;
            target.dx = centre.x - p.x;
            target.dy = centre.y - p.y;
          }
        }
        target.x = centre.x;
        target.y = centre.y;
      }, { keepPanel: true });
      return;
    }
    apply(state.drawing);
    recompute();
    renderCanvasOnly();
  },
  onAreaSelect(box) {
    canvas.areaMode = false;
    const ids = box
      ? state.drawing.nodes
          .filter((n) => {
            const p = paperOf(state.analysis, state.drawing, n.id);
            return !!p && p.x >= box.minX && p.x <= box.maxX && p.y >= box.minY && p.y <= box.maxY;
          })
          .map((n) => n.id)
      : [];
    if (areaForCopy) {
      areaForCopy = false;
      canvas.area = null;
      state.selection = null;
      copyPoints(ids);
      return;
    }
    canvas.area = ids.length > 0 ? ids : null;
    state.selection = null;
    render();
    host.notify(ids.length > 0 ? `${ids.length} point${ids.length === 1 ? '' : 's'} in the box: drag inside it to move them.` : 'Nothing in the box.');
  },
  onAreaMove(delta, commit) {
    const ids = canvas.area;
    if (!ids) return;
    if (!areaFrom) areaFrom = snapshot();
    replaceDrawing(JSON.parse(areaFrom) as Drawing);
    recompute();
    const rotation = state.drawing.options.northRotation;
    const axis = axisFromScreenDelta(delta.dx, delta.dy, rotation, 0.5);
    const snap = dragSnap();
    const length = axis ? Math.round(lengthAlongAxis(delta.dx, delta.dy, axis, state.drawing.options.scale, rotation) / snap) * snap : 0;
    const v = axis && length > 0 ? scale3(AXIS_VECTOR[axis], length) : null;
    const held = new Set(ids);
    if (commit) {
      areaFrom = null;
      hoverMessage = null;
      if (!v) {
        render();
        return;
      }
      let refused: string | null = null;
      host.edit('Move area', (d) => {
        refused = moveNodes(d, held, v);
      });
      if (refused) {
        undoStack.pop();
        render();
        host.notify(refused);
      } else host.notify(`Moved ${axis} ${length} mm.`);
      return;
    }
    let refused: string | null = null;
    if (v) {
      refused = moveNodes(state.drawing, held, v);
      if (refused) {
        replaceDrawing(JSON.parse(areaFrom) as Drawing);
      }
      recompute();
    }
    renderCanvasOnly();
    hoverMessage = refused ?? (v ? `moving ${axis} ${length} mm` : 'drag along a line of the drawing');
    renderHud();
  },
  onSelect(selection: Selection) {
    // Picking anything, or tapping the open sheet, lets go of a box.
    canvas.area = null;
    // A dimension by hand under way: the point tapped ends it.
    if (state.measureFrom) {
      finishMeasure(selection);
      return;
    }
    // Joining one open end to another: the end tapped next is the other.
    if (state.joinFrom) {
      const from = state.joinFrom;
      state.joinFrom = null;
      if (selection?.kind === 'node') {
        const to = selection.id === from ? endInSamePlace(from) : selection.id;
        if (to && to !== from) {
          const run = state.drawing.runs.find((r) => r.from === from || r.to === from);
          joinPoints(from, to, run?.dn ?? state.currentDn, run?.schedule ?? state.currentSchedule, false);
          return;
        }
      }
      host.notify('Not joined.');
    }
    // Something picked on the drawing is edited in the Route tab, so that is
    // where the panel goes — unless the weld list is open, which edits welds too.
    if (selection && state.tab !== 'route' && !(selection.kind === 'weld' && state.tab === 'welds')) {
      state.tab = 'route';
    }
    host.select(selection);
  },
  onRoute(fromId, axis, length) {
    let newNode: string | null = null;
    let refused: string | null = null;
    host.edit('Route', (d) => {
      const result = route(d, fromId, axis, length, state.currentDn, state.currentSchedule, 0, length);
      refused = result?.refused ?? null;
      newNode = refused ? null : (result?.nodeId ?? null);
    });
    if (refused) {
      // Nothing changed, so the edit just recorded is not worth an undo step.
      undoStack.pop();
      state.preview = null;
      host.notify(refused);
      render();
      return;
    }
    if (newNode) {
      state.selection = { kind: 'node', id: newNode };
      state.commandState.currentNode = newNode;
      // Carry on from the end of what was just drawn.
      canvas.setAnchor(newNode);
      state.preview = null;
      render();
    }
  },
  onConnect(fromId, toId) {
    joinPoints(fromId, toId, state.currentDn, state.currentSchedule);
  },
  onStart() {
    let started: string | null = null;
    host.edit('Start route', (d) => {
      // A point already down with no pipe (the picked one, else the last)
      // is where it starts; else the first point at the origin.
      const picked = state.selection?.kind === 'node' ? state.selection.id : null;
      const lone = d.nodes.filter((n) => !d.runs.some((r) => r.from === n.id || r.to === n.id));
      const id = (lone.find((n) => n.id === picked) ?? lone[lone.length - 1])?.id ?? ensureNode(d, { e: 0, n: 0, u: 0 } as Vec3);
      started = id;
      state.selection = { kind: 'node', id };
      state.commandState.currentNode = id;
    });
    if (started) canvas.setAnchor(started);
    syncSizeFromSelection();
    fitView();
    host.notify('Point placed — now click where the pipe goes.');
  },
  onPreview(preview: Preview | null) {
    state.preview = preview;
    canvas.setState(state.drawing, state.analysis, state.selection, state.preview);
  },
  onHover(message) {
    hoverMessage = message;
    renderHud();
  },

  /**
   * Slides a component along the run it sits in. The drag is live but only the
   * drop is recorded, so one move is one undo rather than a hundred.
   */
  onSlideComponent(componentId, paper, commit) {
    // A reducer in a run of its own moves as one piece with its two face
    // points, the pipe either side giving and taking.
    if (slideBlockFrom?.id === componentId || blockOf(componentId)) {
      slideBlock(componentId, paper, commit);
      return;
    }
    const run = state.drawing.runs.find((r) => r.inline.some((c) => c.id === componentId));
    const comp = run?.inline.find((c) => c.id === componentId);
    if (!run || !comp) return;

    // The drag is shown live by moving the real thing, so the position before
    // it started is kept and put back before the edit is recorded. Otherwise
    // undo would restore the drawing to half way through the drag.
    if (!slideFrom || slideFrom.id !== componentId) {
      // Not to scale, where the pen is read along the run is fixed for the
      // whole drag and laid out without the item itself: read through the
      // layout it changes as it moves, a valve flicked between two places
      // (his complaint, 2026-09-24: "something blocks it, it only jumps
      // between two points").
      const now = state.analysis.stations.get(run.id);
      const stations = now
        ? drawnStations(state.drawing, { ...run, inline: run.inline.filter((c) => c.id !== componentId) }, runLength(state.drawing, run), now.length)
        : undefined;
      // The run's ends as drawn when the drag began, too: not to scale the
      // run grows and shrinks as a piece of pipe opens or closes beside it.
      const pa = paperOf(state.analysis, state.drawing, run.from);
      const pb = paperOf(state.analysis, state.drawing, run.to);
      slideFrom = { id: componentId, offset: comp.offset, stations, ends: pa && pb ? [pa, pb] : undefined };
    }
    const read = offsetFromPaper(run, paper, slideFrom.stations, slideFrom.ends, false);
    if (read === null) return;
    // Where the pen took hold stays under it: the item moves by as much as
    // the pen does, from where it stood, and never jumps on being touched.
    if (slideFrom.grab === undefined) slideFrom.grab = read;
    const snap = dragSnap();
    const raw = Math.max(0, Math.min(runLength(state.drawing, run), Math.round((slideFrom.offset + read - slideFrom.grab) / snap) * snap));
    // It moves along its own run and stops at what stands either side of
    // it — the run's ends, another item — so the run keeps its length and
    // nothing is passed through (his complaint, 2026-09-24).
    const offset = slideLimits(run, comp, slideFrom.offset, raw);

    if (commit) {
      comp.offset = slideFrom.offset;
      slideFrom = null;
      host.edit('Move component', (d) => {
        const target = d.runs.flatMap((r) => r.inline).find((c) => c.id === componentId);
        if (target) target.offset = offset;
        // A coupling put in every 6 m, moved by hand, is his: it stays there.
        if (target) delete target.auto;
      });
      return;
    }
    comp.offset = offset;
    recompute();
    renderCanvasOnly();
    hoverMessage = `${Math.round(offset)} mm along the run`;
    renderHud();
  },

  onEditDimension(key, clientX, clientY) {
    openDimensionEditor(key, clientX, clientY);
  },
  /**
   * What a support is — "L50", or nothing — typed over right on the
   * drawing. The number stays; it is the detail after it that is typed.
   */
  onEditSupport(componentId, clientX, clientY) {
    const comp = state.drawing.runs.flatMap((r) => r.inline).find((c) => c.id === componentId);
    if (!comp) return;
    const current = comp.note ?? '';
    openInlineEditor(current, 'text', clientX, clientY, (text) => {
      const detail = text.trim();
      if (detail === current) return;
      host.edit('Describe support', (d) => {
        const target = d.runs.flatMap((r) => r.inline).find((c) => c.id === componentId);
        if (target) target.note = detail || undefined;
      });
    });
  },
  onEditRunNote(runId, clientX, clientY) {
    const run = state.drawing.runs.find((r) => r.id === runId);
    if (!run) return;
    const current = run.note ?? '';
    openInlineEditor(
      current,
      'text',
      clientX,
      clientY,
      (text) => {
        const note = text.trim().toUpperCase();
        if (note === current) return;
        host.edit('Edit note', (d) => {
          const target = d.runs.find((r) => r.id === runId);
          if (target) target.note = note || undefined;
        });
      },
      [
        {
          label: 'Remove this text',
          act: () => {
            host.edit('Remove note', (d) => {
              const target = d.runs.find((r) => r.id === runId);
              if (target) target.note = undefined;
              if (d.itemOverrides) delete d.itemOverrides[`rn:${runId}`];
            });
            host.notify('Text removed. The run\'s panel can write it again.');
          },
        },
      ],
    );
  },
  onEditEndNote(nodeId, clientX, clientY) {
    // The note on a line's end ("CONT. FROM SH.2") typed over on the touch
    // (his ask, 2026-09-30: "let me change this text").
    const node = state.drawing.nodes.find((n) => n.id === nodeId);
    if (!node?.terminal) return;
    const current = node.terminal.note ?? '';
    openInlineEditor(
      current,
      'text',
      clientX,
      clientY,
      (text) => {
        const note = text.trim().toUpperCase();
        if (note === current) return;
        host.edit('Edit end note', (d) => {
          const target = d.nodes.find((n) => n.id === nodeId);
          if (target?.terminal) target.terminal = { ...target.terminal, note: note || undefined };
        });
      },
      [
        {
          label: 'Remove this text',
          act: () => {
            host.edit('Remove end note', (d) => {
              const target = d.nodes.find((n) => n.id === nodeId);
              if (target?.terminal) target.terminal = { ...target.terminal, note: undefined };
              if (d.itemOverrides) delete d.itemOverrides[`en:${nodeId}`];
            });
            host.notify('Text removed. The point\'s panel (End note) can write it again.');
          },
        },
      ],
    );
  },
  onStopDrawing() {
    stopDrawing();
  },
  onEditWeld(key, clientX, clientY) {
    // A weld at the point a dimension by hand goes to: that point, no keypad.
    if (state.measureFrom) {
      finishMeasure({ kind: 'weld', key });
      return;
    }
    if (Date.now() - measureDoneAt < 800) return;
    openWeldEditor(key, clientX, clientY);
  },

  /**
   * Drags an end of a run along the run's own line. To scale, that is the
   * run's true length; not to scale, it is only how long the run is drawn,
   * and the true length is what is typed on the dimension.
   */
  onStretchRun(runId, end, paper, commit) {
    const run = state.drawing.runs.find((r) => r.id === runId);
    if (!run) return;
    const schematic = !!state.drawing.options.schematic;
    const fixedId = end === 'to' ? run.from : run.to;

    if (!stretchFrom || stretchFrom.id !== runId) {
      const fixed = state.analysis.display.get(fixedId);
      stretchFrom = {
        id: runId,
        visual: run.visual,
        snapshot: snapshot(),
        fixed: fixed ? { ...fixed } : null,
        fixedPaper: paperOf(state.analysis, state.drawing, fixedId),
        shift: { ...(state.drawing.pieceShift ?? {}) },
      };
    }
    const from = stretchFrom;
    const length = stretchLengthTo(run, end, paper, from.fixedPaper);
    if (length === null) return;

    /**
     * Not to scale a piece is drawn on from its first point, so a run made
     * longer pushed whatever lay on from its start: dragged by its start,
     * the far end moved (his complaint, 2026-09-27: "only one side drags;
     * the other side must stay where it is until I finish"). The piece is
     * shifted back by as much as the end held still has moved.
     */
    const stretchDrawn = (d: Drawing, analysisNow: () => typeof state.analysis) => {
      const target = d.runs.find((r) => r.id === runId);
      if (!target) return;
      target.visual = Math.max(length, runDrawnFloor(d, target));
      d.pieceShift = { ...from.shift };
      if (Object.keys(d.pieceShift).length === 0) delete d.pieceShift;
      const moved = analysisNow();
      const now = moved.display.get(fixedId);
      const start = moved.pieceStart.get(fixedId);
      if (!now || !from.fixed || !start) return;
      const drift = sub(now, from.fixed);
      if (length3(drift) < 0.01) return;
      const had = from.shift[start] ?? { e: 0, n: 0, u: 0 };
      d.pieceShift = { ...from.shift, [start]: sub(had, drift) };
    };

    if (commit) {
      stretchFrom = null;
      // Put the drawing back as it was before the drag, then record the move
      // as one edit so undo returns there rather than to half way through.
      replaceDrawing(JSON.parse(from.snapshot) as Drawing);
      host.edit('Stretch run', (d) => {
        if (schematic) stretchDrawn(d, () => analyse(d));
        else stretchRun(d, runId, length, end);
      });
      return;
    }
    if (schematic) {
      stretchDrawn(state.drawing, () => {
        recompute();
        return state.analysis;
      });
    } else stretchRun(state.drawing, runId, length, end);
    recompute();
    renderCanvasOnly();
    hoverMessage = schematic ? 'drawn length — type the dimension for the real one' : `${Math.round(length)} mm`;
    renderHud();
  },

  /**
   * Moves a dimension: out from the pipe or across to its other side, and
   * along the line, from where its figure was dragged. The box that opened
   * on the touch goes as soon as the drag is under way.
   */
  onSlideDim(key, delta, frame, commit) {
    closeDimensionEditor();
    const offset = frame.off + delta.dx * frame.nx + delta.dy * frame.ny;
    // Inside the piece, or out past an end by up to four symbols (a short
    // piece's figure, as Tidy may set it).
    const out = (symbolSizeFor(state.drawing, state.analysis) * 4) / Math.max(frame.len, 1);
    const along = Math.max(Math.min(0.08, -out), Math.min(Math.max(0.92, 1 + out), frame.along + (delta.dx * frame.ux + delta.dy * frame.uy) / Math.max(frame.len, 1)));
    const apply = (d: Drawing) => {
      d.dimOverrides = { ...d.dimOverrides, [key]: { ...d.dimOverrides?.[key], offset, along } };
    };
    if (commit) {
      if (tagFrom) {
        replaceDrawing(JSON.parse(tagFrom) as Drawing);
        tagFrom = null;
      }
      host.edit('Move dimension', apply);
      return;
    }
    if (!tagFrom) tagFrom = snapshot();
    apply(state.drawing);
    recompute();
    renderCanvasOnly();
  },

  /** Moves a weld number tag or an item balloon; the leader stays on what it points at. */
  onSlideTag(key, offset, commit) {
    const balloon = key.startsWith('item:') ? key.slice(5) : null;
    // A support's name opened for typing on the touch; a drag means it was
    // being moved, not typed, so the box goes away.
    if (balloon?.startsWith('sup:') || balloon?.startsWith('rn:') || balloon?.startsWith('en:') || balloon?.startsWith('on:') || balloon?.startsWith('cn:')) closeDimensionEditor();
    const apply = (d: Drawing) => {
      if (balloon) {
        // A support's name Tidy set centred stays centred under the pen.
        const centred = d.itemOverrides?.[balloon]?.centred;
        d.itemOverrides = { ...d.itemOverrides, [balloon]: centred ? { dx: offset.dx, dy: offset.dy, centred } : { dx: offset.dx, dy: offset.dy } };
        // An item balloon dragged stays on the place it was dragged from,
        // rather than moving to wherever has most room later.
        const inst = state.analysis.items.find((i) => i.key === balloon);
        if (inst) d.balloons = { ...d.balloons, [inst.line]: { ...d.balloons?.[inst.line], at: balloon, hidden: undefined } };
        return;
      }
      d.weldOverrides[key] = { ...d.weldOverrides[key], tag: { dx: offset.dx, dy: offset.dy } };
    };
    if (commit) {
      if (tagFrom) {
        replaceDrawing(JSON.parse(tagFrom) as Drawing);
        tagFrom = null;
      }
      host.edit(balloon ? 'Move balloon' : 'Move weld tag', apply);
      return;
    }
    if (!tagFrom) tagFrom = snapshot();
    apply(state.drawing);
    recompute();
    renderCanvasOnly();
  },

  /**
   * Slides a point that a line runs straight through — an olet, a tee, a
   * flanged joint, a weld — along that line. The line keeps its length:
   * what one side gains the other gives (his complaint, 2026-09-24: moving
   * an olet stretched the header). Every step is worked out from where the
   * drag began, so the steps cannot add up.
   */
  onSlideNode(nodeId, paper, commit) {
    // A face point of a reducer standing in a run of its own: the reducer
    // moves, both its faces with it.
    const face = slideBlockFrom?.face === nodeId ? slideBlockFrom.id : blockAt(nodeId);
    if (face) {
      slideBlock(face, paper, commit, nodeId);
      return;
    }
    if (!state.drawing.nodes.some((n) => n.id === nodeId)) return;
    if (!slideNodeFrom || slideNodeFrom.id !== nodeId) {
      slideNodeFrom = { id: nodeId, snapshot: snapshot() };
    }
    // Back to where the drag began, then on to where the pointer is now.
    replaceDrawing(JSON.parse(slideNodeFrom.snapshot) as Drawing);
    recompute();
    // Let go over another olet of its header: the two go on one point (his
    // HYF sheet, 2026-09-30: "I want them at exactly the same point").
    const onto = oletDropTarget(nodeId, paper);
    if (onto) {
      if (commit) {
        slideNodeFrom = null;
        const why = mergeOlet(structuredClone(state.drawing), state.analysis, nodeId, onto);
        if (why) {
          host.notify(why);
          render();
          return;
        }
        host.edit('Olets on one point', (d) => {
          mergeOlet(d, state.analysis, nodeId, onto);
        });
        state.selection = { kind: 'node', id: onto };
        host.notify('Put on the same point of the header.');
        render();
        return;
      }
      renderCanvasOnly();
      hoverMessage = 'let go to put it on this point, with the other';
      renderHud();
      return;
    }
    // Not to scale, sliding a point moves it on the drawing only: the drawn
    // lengths either side change, the typed ones stay.
    const apply = state.drawing.options.schematic ? slideDrawnTo(nodeId, paper) : slideNodeTo(nodeId, paper);

    if (commit) {
      slideNodeFrom = null;
      if (apply)
        host.edit('Move point', (d) => {
          apply(d);
          // A coupling the app put in, moved by hand, is his: it stays there.
          const node = d.nodes.find((n) => n.id === nodeId);
          if (node) delete node.autoCoupling;
        });
      else render();
      return;
    }
    if (apply) {
      apply(state.drawing);
      recompute();
    }
    renderCanvasOnly();
    hoverMessage = 'sliding along the line — its length stays';
    renderHud();
  },
});

/**
 * Joins two points with pipe (closing a gap, or joining two open ends of
 * one line); the new pipe is the given size.
 */
function joinPoints(fromId: string, toId: string, dn: string, schedule: string, arm = true): void {
  let path: string[] = [];
  let refused: string | null = null;
  host.edit('Join points', (d) => {
    const result = connectNodes(d, fromId, toId, dn, schedule);
    refused = result.refused ?? null;
    path = result.path;
  });
  if (refused) {
    undoStack.pop();
    state.preview = null;
    host.notify(refused);
    render();
    return;
  }
  // The point tapped may be gone: joined straight on, the pipe runs
  // through and there is nothing left to draw on from.
  const still = state.drawing.nodes.some((n) => n.id === toId);
  state.selection = still ? { kind: 'node', id: toId } : null;
  state.commandState.currentNode = still ? toId : null;
  // Drawing, the pencil carries on from the end joined to; joined by hand,
  // there is nothing more to draw.
  canvas.setAnchor(still && arm ? toId : null);
  state.preview = null;
  const elbows = path.filter((id) => state.analysis.nodeInfo.get(id)?.fitting === 'ELBOW_90').length;
  host.notify(elbows === 0 ? 'Joined: the pipe runs straight through.' : elbows === 1 ? 'Joined, with an elbow at the turn.' : `Joined, with ${elbows} elbows.`);
  render();
}

/** Another olet of the same header under the pointer, to put a dragged one on. */
function oletDropTarget(nodeId: string, paper: { x: number; y: number }): string | null {
  const chain = state.analysis.chains.find((c) => c.olets.some((o) => o.nodeId === nodeId));
  if (!chain) return null;
  let best: string | null = null;
  let nearest = symbolSizeFor(state.drawing, state.analysis) * 1.6;
  for (const olet of chain.olets) {
    if (olet.nodeId === nodeId) continue;
    const q = paperOf(state.analysis, state.drawing, olet.nodeId);
    if (!q) continue;
    const d = Math.hypot(q.x - paper.x, q.y - paper.y);
    if (d < nearest) {
      nearest = d;
      best = olet.nodeId;
    }
  }
  return best;
}

/** Another open end lying where this one does, if there is one. */
function endInSamePlace(nodeId: string): string | null {
  const node = state.drawing.nodes.find((n) => n.id === nodeId);
  if (!node) return null;
  const other = state.drawing.nodes.find(
    (n) =>
      n.id !== nodeId &&
      length3(sub(n.pos, node.pos)) < 1 &&
      state.drawing.runs.filter((r) => r.from === n.id || r.to === n.id).length === 1,
  );
  return other?.id ?? null;
}

/** What a slide started from, so undo returns there and not to mid-drag. */
let slideFrom: { id: string; offset: number; stations?: DrawnStations; ends?: [{ x: number; y: number }, { x: number; y: number }]; grab?: number } | null = null;
let slideNodeFrom: { id: string; snapshot: string } | null = null;
/** The drawing as it was when what a box holds began to be dragged. */
let areaFrom: string | null = null;
let stretchFrom: {
  id: string;
  visual: number | undefined;
  snapshot: string;
  /** Where the end held still is drawn, on the drawing and on the paper, as the drag began. */
  fixed: Vec3 | null;
  fixedPaper: { x: number; y: number } | null;
  shift: Record<string, Vec3>;
} | null = null;
let tagFrom: string | null = null;
let circleFrom: { snap: string; ring: CircleNote } | null = null;

/**
 * The length a run would have with one end dragged to a point: the point is
 * measured along the run's own line from the end that stays, so the run only
 * ever gets longer or shorter, never turns.
 */
function stretchLengthTo(run: Run, end: 'from' | 'to', paper: { x: number; y: number }, fixedAt?: { x: number; y: number } | null): number | null {
  const fixedId = end === 'to' ? run.from : run.to;
  const movingId = end === 'to' ? run.to : run.from;
  const fixed = state.analysis.nodeById.get(fixedId);
  const moving = state.analysis.nodeById.get(movingId);
  if (!fixed || !moving) return null;
  // Measured from where the end held still was when the drag began.
  const pf = fixedAt ?? paperOf(state.analysis, state.drawing, fixedId);
  const pm = paperOf(state.analysis, state.drawing, movingId);
  if (!pf || !pm) return null;
  const vx = pm.x - pf.x;
  const vy = pm.y - pf.y;
  const drawn = Math.hypot(vx, vy);
  if (drawn < 0.01) return null;
  const along = ((paper.x - pf.x) * vx + (paper.y - pf.y) * vy) / drawn;
  // Paper units per mm along this run, however it is currently drawn.
  const shown = state.drawing.options.schematic
    ? drawnLength(state.drawing, run, length3(sub(moving.pos, fixed.pos)))
    : length3(sub(moving.pos, fixed.pos));
  const perMm = shown > 0 ? drawn / shown : 0;
  if (perMm <= 0) return null;
  const snap = dragSnap();
  return Math.max(snap, Math.round(along / perMm / snap) * snap);
}

/**
 * An item's offset along its run kept between what stands either side of
 * where it began: the run's ends and the items before and after it (marks
 * such as supports are notes and are passed freely).
 */
function slideLimits(run: Run, comp: Run['inline'][number], from: number, offset: number): number {
  const total = runLength(state.drawing, run);
  const half = itemHalf(state.drawing, run, comp);
  let lo = half;
  let hi = total - half;
  if (!isMark(comp.kind)) {
    for (const other of run.inline) {
      if (other.id === comp.id || isMark(other.kind)) continue;
      const reach = itemHalf(state.drawing, run, other) + half;
      if (other.offset <= from) lo = Math.max(lo, other.offset + reach);
      else hi = Math.min(hi, other.offset - reach);
    }
  }
  // Where it stands now is always allowed (a valve on an open end without
  // its last flange sits nearer the end than its flanged half).
  lo = Math.min(lo, from);
  hi = Math.max(hi, from);
  return Math.max(lo, Math.min(hi, offset));
}

/** Where along a run a paper point falls, snapped, or null if it cannot be read. */
function offsetFromPaper(run: Run, paper: { x: number; y: number }, stations = state.analysis.stations.get(run.id), ends?: [{ x: number; y: number }, { x: number; y: number }], snapped = true): number | null {
  const a = state.analysis.nodeById.get(run.from);
  const b = state.analysis.nodeById.get(run.to);
  if (!a || !b) return null;
  // Where the run is drawn: not to scale that is not where it is.
  const pa = ends?.[0] ?? paperOf(state.analysis, state.drawing, run.from);
  const pb = ends?.[1] ?? paperOf(state.analysis, state.drawing, run.to);
  if (!pa || !pb) return null;
  const vx = pb.x - pa.x;
  const vy = pb.y - pa.y;
  const lenSq = vx * vx + vy * vy;
  if (lenSq < 1) return null;
  const t = Math.max(0, Math.min(1, ((paper.x - pa.x) * vx + (paper.y - pa.y) * vy) / lenSq));
  const total = length3(sub(b.pos, a.pos));
  const snap = dragSnap();
  const mm = trueAtShare(stations, t, total);
  if (!snapped) return mm;
  return Math.max(0, Math.min(total, Math.round(mm / snap) * snap));
}

/** The two runs that make the straight line through a point, if there is one. */
function lineThrough(nodeId: string): [Run, Run] | null {
  const info = state.analysis.nodeInfo.get(nodeId);
  if (!info) return null;
  for (let i = 0; i < info.legs.length; i += 1) {
    for (let j = i + 1; j < info.legs.length; j += 1) {
      const a = info.legs[i];
      const b = info.legs[j];
      if (a.e * b.e + a.n * b.n + a.u * b.u < -0.999) return [info.runs[i], info.runs[j]];
    }
  }
  return null;
}

/**
 * A reducer standing in a run of its own (its faces are points), with a
 * straight run on each side: what is dragged as one piece, like a tee
 * slides along its line (his ask, 2026-09-25: "does a reducer behave like
 * a tee — put in a line, dragged, the pipe split in two").
 */
function blockOf(compId: string): { run: Run; comp: InlineComponent; before: Run; after: Run } | null {
  const run = state.drawing.runs.find((r) => r.inline.some((c) => c.id === compId));
  const comp = run?.inline.find((c) => c.id === compId);
  if (!run || !comp || !isReducer(comp.kind)) return null;
  if (run.inline.some((c) => c.id !== compId && !isMark(c.kind))) return null;
  // Its faces on its run's two points, or against a flange welded straight
  // to it there: the whole run is the reducer (and those flanges).
  if (itemAtEnd(state.drawing, run, true)?.comp.id !== compId || itemAtEnd(state.drawing, run, false)?.comp.id !== compId) return null;
  const other = (nodeId: string) => lineThrough(nodeId)?.find((r) => r.id !== run.id);
  const before = other(run.from);
  const after = other(run.to);
  if (!before || !after) return null;
  return { run, comp, before, after };
}

/** The reducer whose face this point is, when it can be slid as one piece. */
function blockAt(nodeId: string): string | null {
  for (const run of state.drawing.runs) {
    if (run.from !== nodeId && run.to !== nodeId) continue;
    const comp = run.inline.find((c) => isReducer(c.kind));
    if (comp && blockOf(comp.id)) return comp.id;
  }
  return null;
}

let slideBlockFrom: { id: string; face?: string; snapshot: string; grab?: number } | null = null;

/**
 * Slides a reducer and its two face points along their line together. To
 * scale the points move and the runs either side change length, what
 * stands on them keeping its place, no nearer the far ends than their
 * take-outs and items; not to scale the two sides share their drawn total.
 * Taken hold of where the pen went down, like any item.
 */
function slideBlock(compId: string, paper: { x: number; y: number }, commit: boolean, face?: string): void {
  if (!slideBlockFrom || slideBlockFrom.id !== compId) slideBlockFrom = { id: compId, face, snapshot: snapshot() };
  const from = slideBlockFrom;
  replaceDrawing(JSON.parse(from.snapshot) as Drawing);
  recompute();
  const block = blockOf(compId);
  const apply = block ? (state.drawing.options.schematic ? slideBlockDrawn(block, paper, from) : slideBlockTrue(block, paper, from)) : null;
  if (commit) {
    slideBlockFrom = null;
    if (apply) host.edit('Move reducer', apply);
    else render();
    return;
  }
  if (apply) {
    apply(state.drawing);
    recompute();
  }
  renderCanvasOnly();
  hoverMessage = 'sliding the reducer along its line — the line keeps its length';
  renderHud();
}

type Block = { run: Run; comp: InlineComponent; before: Run; after: Run };

function slideBlockTrue(b: Block, paper: { x: number; y: number }, from: { grab?: number }): ((d: Drawing) => void) | null {
  const near = state.analysis.nodeById.get(b.run.from);
  const farNear = state.analysis.nodeById.get(b.run.to);
  const backId = b.before.from === b.run.from ? b.before.to : b.before.from;
  const forwardId = b.after.from === b.run.to ? b.after.to : b.after.from;
  const back = state.analysis.nodeById.get(backId);
  const forward = state.analysis.nodeById.get(forwardId);
  if (!near || !farNear || !back || !forward) return null;
  const span = sub(forward.pos, back.pos);
  const spanLen = length3(span);
  if (spanLen < 1) return null;
  const size = length3(sub(farNear.pos, near.pos));
  const now = length3(sub(near.pos, back.pos));
  const snap = dragSnap();
  const lo = Math.max(snap, roomOn(b.before, backId));
  const hi = spanLen - size - Math.max(snap, roomOn(b.after, forwardId));
  if (lo > hi) return null;
  const pa = paperOf(state.analysis, state.drawing, backId);
  const pb = paperOf(state.analysis, state.drawing, forwardId);
  if (!pa || !pb) return null;
  const vx = pb.x - pa.x;
  const vy = pb.y - pa.y;
  const lenSq = vx * vx + vy * vy;
  if (lenSq < 1) return null;
  const read = (((paper.x - pa.x) * vx + (paper.y - pa.y) * vy) / lenSq) * spanLen;
  if (from.grab === undefined) from.grab = read - now;
  const at = Math.max(lo, Math.min(hi, Math.round((read - from.grab) / snap) * snap));
  const shift = at - now;
  const nearPos = add(back.pos, scale3(span, at / spanLen));
  const farPos = add(back.pos, scale3(span, (at + size) / spanLen));
  return (d) => {
    const n1 = d.nodes.find((n) => n.id === b.run.from);
    const n2 = d.nodes.find((n) => n.id === b.run.to);
    if (!n1 || !n2) return;
    n1.pos = { ...nearPos };
    n2.pos = { ...farPos };
    // Offsets are from a run's start: on a run starting at a moved face
    // they change by the move, so what stands on it stays where it is.
    const before = d.runs.find((r) => r.id === b.before.id);
    const after = d.runs.find((r) => r.id === b.after.id);
    if (before && before.from === b.run.from) for (const c of before.inline) c.offset += shift;
    if (after && after.from === b.run.to) for (const c of after.inline) c.offset -= shift;
  };
}

function slideBlockDrawn(b: Block, paper: { x: number; y: number }, from: { grab?: number }): ((d: Drawing) => void) | null {
  const backId = b.before.from === b.run.from ? b.before.to : b.before.from;
  const forwardId = b.after.from === b.run.to ? b.after.to : b.after.from;
  const pa = paperOf(state.analysis, state.drawing, backId);
  const pb = paperOf(state.analysis, state.drawing, forwardId);
  if (!pa || !pb) return null;
  const vx = pb.x - pa.x;
  const vy = pb.y - pa.y;
  const lenSq = vx * vx + vy * vy;
  if (lenSq < 1) return null;
  const drawnOf = (run: Run) => drawnLength(state.drawing, run, runLength(state.drawing, run));
  const d0 = drawnOf(b.before);
  const d1 = drawnOf(b.after);
  const whole = d0 + drawnOf(b.run) + d1;
  const floor0 = runDrawnFloor(state.drawing, b.before);
  const floor1 = runDrawnFloor(state.drawing, b.after);
  if (d0 + d1 < floor0 + floor1) return null;
  const read = (((paper.x - pa.x) * vx + (paper.y - pa.y) * vy) / lenSq) * whole;
  if (from.grab === undefined) from.grab = read - d0;
  const snap = dragSnap();
  const tenth = (v: number) => Math.round(v * 10) / 10;
  const first = tenth(Math.max(floor0, Math.min(d0 + d1 - floor1, Math.round((read - from.grab) / snap) * snap)));
  return (d) => {
    const before = d.runs.find((r) => r.id === b.before.id);
    const after = d.runs.find((r) => r.id === b.after.id);
    if (before) before.visual = first;
    if (after) after.visual = tenth(d0 + d1 - first);
  };
}

/** How near a point may come to the far end of a run: its take-outs and what stands on it. */
function roomOn(run: Run, farNode: string): number {
  const len = runLength(state.drawing, run);
  const cut = state.analysis.runLengths.get(run.id)?.cut ?? len;
  let need = len - cut;
  for (const comp of run.inline) {
    const fromFar = run.from === farNode ? comp.offset : len - comp.offset;
    need = Math.max(need, fromFar + itemHalf(state.drawing, run, comp));
  }
  return need;
}

/**
 * Not to scale: the drawn lengths either side of a point, with the point
 * dragged along the drawn line between its neighbours. Their sum stays,
 * and neither side is drawn under the floor (one that was would be drawn
 * at its own length, and the line would grow).
 */
function slideDrawnTo(nodeId: string, paper: { x: number; y: number }): ((d: Drawing) => void) | null {
  const through = lineThrough(nodeId);
  if (!through) return null;
  const farOf = (run: Run) => (run.from === nodeId ? run.to : run.from);
  const pa = paperOf(state.analysis, state.drawing, farOf(through[0]));
  const pb = paperOf(state.analysis, state.drawing, farOf(through[1]));
  if (!pa || !pb) return null;
  const vx = pb.x - pa.x;
  const vy = pb.y - pa.y;
  const lenSq = vx * vx + vy * vy;
  if (lenSq < 1) return null;
  const drawnOf = (run: Run) => drawnLength(state.drawing, run, runLength(state.drawing, run));
  const total = drawnOf(through[0]) + drawnOf(through[1]);
  // Each side at least what its own items need drawn (`runDrawnFloor`).
  const floor0 = runDrawnFloor(state.drawing, through[0]);
  const floor1 = runDrawnFloor(state.drawing, through[1]);
  if (total < floor0 + floor1) return null;
  const t = ((paper.x - pa.x) * vx + (paper.y - pa.y) * vy) / lenSq;
  const snap = dragSnap();
  // Kept to a tenth of a millimetre, so the two always add up to the total.
  const tenth = (v: number) => Math.round(v * 10) / 10;
  const first = tenth(Math.max(floor0, Math.min(total - floor1, Math.round((t * total) / snap) * snap)));
  const lengths: [string, number][] = [
    [through[0].id, first],
    [through[1].id, tenth(total - first)],
  ];
  return (d) => {
    for (const [runId, visual] of lengths) {
      const target = d.runs.find((r) => r.id === runId);
      if (target) target.visual = visual;
    }
  };
}

/**
 * To scale: the point moved along the line between its neighbours, the
 * ends staying where they are. What stands along either side — a valve,
 * a support — keeps its place in space, and the point cannot pass it or
 * leave less pipe than the fittings take.
 */
function slideNodeTo(nodeId: string, paper: { x: number; y: number }): ((d: Drawing) => void) | null {
  const through = lineThrough(nodeId);
  if (!through) return null;
  const node = state.analysis.nodeById.get(nodeId);
  const farId = (run: Run) => (run.from === nodeId ? run.to : run.from);
  const back = state.analysis.nodeById.get(farId(through[0]));
  const forward = state.analysis.nodeById.get(farId(through[1]));
  if (!node || !back || !forward) return null;

  const span = sub(forward.pos, back.pos);
  const spanLen = length3(span);
  if (spanLen < 1) return null;
  const now = length3(sub(node.pos, back.pos));
  // How near the point may come to each end: the side's own take-outs
  // (its cut cannot go under nothing) and the items standing on it.
  const room = (run: Run, farNode: string): number => {
    const len = runLength(state.drawing, run);
    const cut = state.analysis.runLengths.get(run.id)?.cut ?? len;
    let need = len - cut;
    for (const comp of run.inline) {
      const fromFar = run.from === farNode ? comp.offset : len - comp.offset;
      need = Math.max(need, fromFar + itemHalf(state.drawing, run, comp));
    }
    return need;
  };
  const snap = dragSnap();
  const lo = Math.max(snap, room(through[0], back.id));
  const hi = Math.min(spanLen - snap, spanLen - room(through[1], forward.id));
  if (lo > hi) return null;

  const pa = paperOf(state.analysis, state.drawing, back.id);
  const pb = paperOf(state.analysis, state.drawing, forward.id);
  if (!pa || !pb) return null;
  const vx = pb.x - pa.x;
  const vy = pb.y - pa.y;
  const lenSq = vx * vx + vy * vy;
  if (lenSq < 1) return null;
  const raw = (((paper.x - pa.x) * vx + (paper.y - pa.y) * vy) / lenSq) * spanLen;
  const at = Math.max(lo, Math.min(hi, Math.round(raw / snap) * snap));
  const shift = at - now;
  const pos = add(back.pos, scale3(span, at / spanLen));
  const [backRun, forwardRun] = through;
  return (d) => {
    const target = d.nodes.find((n) => n.id === nodeId);
    if (!target) return;
    target.pos = { ...pos };
    // Offsets are from a run's start: on a run that starts at this point
    // they change by the move, so its items stay where they are.
    for (const run of d.runs) {
      if (run.id !== backRun.id && run.id !== forwardRun.id) continue;
      if (run.from !== nodeId) continue;
      const sign = run.id === forwardRun.id ? -1 : 1;
      for (const comp of run.inline) comp.offset += sign * shift;
    }
  };
}

/**
 * Dragging snaps finer than tapping does: a 50 mm snap is right for laying
 * out a route, but makes a drag leap in steps on a short run.
 */
function dragSnap(): number {
  return Math.max(1, Math.min(10, state.drawing.options.snap));
}

let hoverMessage: string | null = null;

/* ----------------------------------------------------------------- render */

/** Pushes the current state to the canvas and zooms to fit in one step. */
function fitView(): void {
  canvas.setState(state.drawing, state.analysis, state.selection, state.preview);
  canvas.fit();
}

/** Redraws the sheet without rebuilding the side panel, so focus is preserved. */
function renderCanvasOnly(): void {
  canvas.setState(state.drawing, state.analysis, state.selection, state.preview);
  compassEl.innerHTML = northArrow(state.drawing);
  emptyHintEl.classList.toggle('hidden', state.drawing.runs.length > 0 || canvas.drawingFrom !== null);
  renderHud();
  $<HTMLButtonElement>('undo').disabled = undoStack.length === 0;
  $<HTMLButtonElement>('redo').disabled = redoStack.length === 0;
}

function render(): void {
  canvas.setState(state.drawing, state.analysis, state.selection, state.preview);
  renderTabs(tabsEl, host);
  renderPanel(tabBodyEl, host);
  renderTools(toolsEl, host);
  compassEl.innerHTML = northArrow(state.drawing);
  syncSymbolSelect();
  emptyHintEl.classList.toggle('hidden', state.drawing.runs.length > 0 || canvas.drawingFrom !== null);
  renderHud();
  $<HTMLButtonElement>('undo').disabled = undoStack.length === 0;
  $<HTMLButtonElement>('redo').disabled = redoStack.length === 0;
}

function renderHud(): void {
  const parts: string[] = [];
  if (hoverMessage) parts.push(`<span>${hoverMessage}</span>`);
  else if (canvas.drawingFrom) parts.push('<span>drawing — tap where the pipe goes</span>');
  // No keyboard on a tablet, so stopping the line is a button as well as Esc,
  // and so is deleting what is selected.
  if (canvas.drawingFrom) parts.push('<button class="hud-stop" id="hud-stop" type="button">Stop drawing</button>');
  // Installed, the app fetches a new version in the background; this says so,
  // so nobody keeps working on an old one without knowing.
  if (updateReady) parts.push('<button class="hud-stop hud-update" id="hud-update" type="button">New version ready — tap to reload</button>');
  // A sheet just removed can be put back from here for half a minute, and
  // from the Projects tab's Removed lately after that.
  if (lastRemoved && Date.now() < lastRemoved.until) parts.push('<button class="hud-stop" id="hud-undo-remove" type="button">Undo remove</button>');
  const sel = state.selection;
  // Drawing on from a picked point is a button here as well as in the panel,
  // which may be folded away on a tablet.
  if (sel?.kind === 'node' && canvas.drawingFrom !== sel.id) {
    parts.push('<button class="hud-stop" id="hud-draw-from" type="button">Draw from here</button>');
  }
  if (state.joinFrom) parts.push('<span>join — tap the other open end</span>');
  else if (sel?.kind === 'node' && state.analysis.nodeInfo.get(sel.id)?.degree === 1) parts.push('<button class="hud-stop" id="hud-join" type="button">Join to another end</button>');
  if (canvas.circleMode) parts.push('<span>circle — draw it with the pen, from its middle out</span><button class="hud-stop" id="hud-area-done" type="button">Cancel</button>');
  if (canvas.areaMode) parts.push(`<span>box — draw it round what to ${areaForCopy ? 'copy' : 'move'}</span><button class="hud-stop" id="hud-area-done" type="button">Cancel</button>`);
  else if (canvas.area) parts.push(`<span>${canvas.area.length} point${canvas.area.length === 1 ? '' : 's'} held — drag inside the box to move</span><button class="hud-stop" id="hud-area-copy" type="button">Copy</button><button class="hud-stop" id="hud-area-done" type="button">Done</button>`);
  // What was copied goes onto the picked open end.
  if (sel?.kind === 'node' && !canvas.drawingFrom && state.analysis.nodeInfo.get(sel.id)?.degree === 1 && loadClip()) parts.push('<button class="hud-stop" id="hud-paste" type="button">Paste here</button>');
  if (state.measureFrom) parts.push('<span>dimension — tap the other point</span>');
  else if (sel?.kind === 'node') parts.push('<button class="hud-stop" id="hud-measure" type="button">Dimension from here</button>');
  if (sel?.kind === 'equipment') parts.push('<button class="hud-stop" id="hud-equip-draw" type="button">Draw on from the far side</button>');
  if (state.replacing) parts.push('<span>replace — pick the new item in the palette</span>');
  else if (sel?.kind === 'component') {
    const kind = state.drawing.runs.flatMap((r) => r.inline).find((c) => c.id === sel.id)?.kind;
    if (kind && (isValve(kind) || isReducer(kind))) parts.push('<button class="hud-stop" id="hud-replace" type="button">Replace…</button>');
  }
  if (sel?.kind === 'run') {
    // Fitting welded straight to fitting, no pipe between: the run stays as
    // their centre-to-centre, but there is nothing to cut and one weld.
    const run = state.drawing.runs.find((r) => r.id === sel.id);
    // A header through olets is one pipe: its fittings never touch.
    const header = runGroupIds(state.analysis, sel.id).length > 1;
    if (run && !header) parts.push(`<button class="hud-stop" id="hud-direct" type="button">${run.direct ? 'Pipe here after all' : 'No pipe — fittings touch'}</button>`);
    if (run) parts.push(`<button class="hud-stop" id="hud-dashed" type="button">${run.dashed ? 'Solid line' : 'Dashed — next sheet'}</button>`);
  }
  if (sel?.kind === 'weld' && plainWeldPoint(sel.key)) parts.push('<button class="hud-stop hud-delete" id="hud-remove-weld" type="button">Remove weld</button>');
  if (sel && sel.kind !== 'weld') {
    const flanged = sel.kind === 'node' && !!state.drawing.nodes.find((n) => n.id === sel.id)?.flange;
    const olet = sel.kind === 'node' && oletAlone(sel.id);
    const plain = sel.kind === 'node' && isPlainPoint(state.drawing, sel.id);
    const coupling = sel.kind === 'node' && isCouplingPoint(state.drawing, sel.id);
    const what = sel.kind === 'run' ? 'pipe' : sel.kind === 'node' ? (flanged ? 'flanges' : 'point') : sel.kind === 'equipment' ? 'equipment' : sel.kind === 'circle' ? 'circle' : 'item';
    const union = coupling && !!state.drawing.nodes.find((n) => n.id === sel.id)?.union;
    const half = olet && !!state.drawing.nodes.find((n) => n.id === sel.id)?.halfCoupling;
    parts.push(`<button class="hud-stop hud-delete" id="hud-delete" type="button">${flanged ? 'Remove flanges' : half ? 'Remove half coupling' : olet ? 'Remove olet' : union ? 'Remove union' : coupling ? 'Remove coupling' : plain ? 'Remove point' : `Delete ${what}`}</button>`);
  }
  parts.push(`<span>snap ${state.drawing.options.snap} mm</span>`);
  if (state.drawing.options.schematic) parts.push('<span>not to scale</span>');
  for (const warning of state.analysis.warnings.slice(0, 2)) {
    parts.push(`<span class="warn">${warning}</span>`);
  }
  if (toast && toast.until > Date.now()) parts.push(`<span>${toast.message}</span>`);
  hudEl.innerHTML = parts.join('');
  hudEl.querySelector('#hud-stop')?.addEventListener('click', stopDrawing);
  hudEl.querySelector('#hud-delete')?.addEventListener('click', deleteSelection);
  hudEl.querySelector('#hud-remove-weld')?.addEventListener('click', () => {
    if (state.selection?.kind === 'weld') removePlainWeld(state.selection.key);
  });
  hudEl.querySelector('#hud-direct')?.addEventListener('click', () => {
    if (state.selection?.kind !== 'run') return;
    if (closePickedPiece()) return;
    const id = state.selection.id;
    const on = !state.drawing.runs.find((r) => r.id === id)?.direct;
    let onFace: string | null = null;
    host.edit(on ? 'Fittings touch' : 'Pipe between fittings', (d) => {
      onFace = setRunDirect(d, state.analysis, id, on);
    });
    if (onFace) {
      host.select({ kind: 'node', id: onFace });
      host.notify('The end piece sits straight on the fitting: the pipe between them is gone.');
    } else if (on && state.drawing.runs.find((r) => r.id === id)?.inline.some((c) => isReducer(c.kind))) {
      host.notify('The ends close up on the reducer: welded straight to it, no pipe between.');
    } else host.notify(on ? 'The fittings are joined directly: one weld, no pipe to cut.' : 'A pipe between the fittings again.');
  });
  hudEl.querySelector('#hud-dashed')?.addEventListener('click', () => {
    if (state.selection?.kind !== 'run') return;
    const id = state.selection.id;
    const on = !state.drawing.runs.find((r) => r.id === id)?.dashed;
    const group = runGroupIds(state.analysis, id);
    host.edit(on ? 'Dashed run' : 'Solid run', (d) => {
      for (const runId of group) setRunDashed(d, runId, on);
      if (on) for (const run of d.runs.filter((r) => group.includes(r.id) && r.id !== id && r.note === DASHED_NOTE)) run.note = undefined;
    });
    host.notify(on ? 'Drawn dashed, carried on to the next sheet: not on this sheet\'s list. Tap the note beside it to type it over, or drag it.' : 'A solid line again.');
  });
  hudEl.querySelector('#hud-update')?.addEventListener('click', () => location.reload());
  hudEl.querySelector('#hud-undo-remove')?.addEventListener('click', () => {
    if (lastRemoved) putBackSheet(lastRemoved.id);
  });
  hudEl.querySelector('#hud-replace')?.addEventListener('click', () => {
    if (state.selection?.kind !== 'component') return;
    state.replacing = state.selection.id;
    renderHud();
    host.notify('Pick the new item in the palette: a valve, regulator, filter or relief valve (or the other reducer).');
  });
  hudEl.querySelector('#hud-area-copy')?.addEventListener('click', () => {
    if (canvas.area) copyPoints(canvas.area);
  });
  hudEl.querySelector('#hud-paste')?.addEventListener('click', () => pasteClipboard());
  hudEl.querySelector('#hud-area-done')?.addEventListener('click', () => {
    areaForCopy = false;
    canvas.circleMode = false;
    canvas.areaMode = false;
    canvas.area = null;
    render();
  });
  hudEl.querySelector('#hud-join')?.addEventListener('click', () => {
    if (state.selection?.kind === 'node') host.joinFrom(state.selection.id);
  });
  hudEl.querySelector('#hud-measure')?.addEventListener('click', () => {
    if (state.selection?.kind === 'node') host.measureFrom(state.selection.id);
  });
  hudEl.querySelector('#hud-equip-draw')?.addEventListener('click', () => {
    if (state.selection?.kind === 'equipment') host.startFromEquipment(state.selection.id);
  });
  hudEl.querySelector('#hud-draw-from')?.addEventListener('click', () => {
    if (state.selection?.kind === 'node') host.continueFrom(state.selection.id);
  });
}

/* ------------------------------------------------------------- updates */

let updateReady = false;

/**
 * Watches the service worker the built page registers. A new version takes
 * over as soon as it has downloaded; the page it took over from is told, and
 * offers a reload. The very first install is not an update, and says nothing.
 * The worker is also asked to check for a new version every hour, since an
 * app left open on a tablet for days would otherwise never look.
 */
if ('serviceWorker' in navigator) {
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController) return;
    updateReady = true;
    renderHud();
  });
  navigator.serviceWorker.ready
    .then((registration) => {
      const look = () => void registration.update().catch(() => {});
      // Now, every hour, and whenever the app is brought back to the front:
      // a tablet keeps the app alive in the background, so coming back to it
      // is not a fresh start, and this is when a new version would be missed.
      look();
      setInterval(look, 60 * 60 * 1000);
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') look();
      });
    })
    .catch(() => {});
}

/** The build this page is, stamped in by the app build; 'dev' when run from source. */
const APP_VERSION = document.querySelector('meta[name="app-version"]')?.getAttribute('content') ?? 'dev';

/** Asks the worker for a new version now, and says what came of it. */
async function checkForUpdate(): Promise<void> {
  const registration = 'serviceWorker' in navigator ? await navigator.serviceWorker.getRegistration().catch(() => undefined) : undefined;
  if (!registration) {
    host.notify(`Version ${APP_VERSION}. Not installed as an app here — reload the page to get the latest.`);
    return;
  }
  host.notify('Looking for a new version…');
  try {
    await registration.update();
  } catch {
    host.notify('Could not reach the update server — try again when online.');
    return;
  }
  if (registration.installing || registration.waiting) {
    host.notify('A new version is on its way: the bar below will offer to reload.');
    return;
  }
  host.notify(`This is the latest version (${APP_VERSION}).`);
}

/** Puts the pencil down: the route stays as drawn, nothing more is armed. */
function stopDrawing(): void {
  canvas.setAnchor(null);
  state.preview = null;
  hoverMessage = null;
  host.select(null);
}

/**
 * The size in the toolbar follows what is selected, so a line carried on from
 * a point keeps the size of the pipe already there rather than whatever was
 * last picked. Changing the size afterwards still applies to what comes next.
 */
function syncSizeFromSelection(): void {
  const sel = state.selection;
  let run: Run | undefined;
  if (sel?.kind === 'run') run = state.drawing.runs.find((r) => r.id === sel.id);
  else if (sel?.kind === 'node') run = state.drawing.runs.find((r) => r.from === sel.id || r.to === sel.id);
  else if (sel?.kind === 'component') run = state.drawing.runs.find((r) => r.inline.some((c) => c.id === sel.id));
  // A sheet's start carried on from the sheet before: the size it left at.
  const carried = sel?.kind === 'node' && !run ? state.drawing.nodes.find((n) => n.id === sel.id)?.terminal : undefined;
  if (run) {
    state.currentDn = run.dn;
    state.currentSchedule = run.schedule;
    refreshSizeSelects();
  } else if (carried?.dn) {
    state.currentDn = carried.dn;
    if (carried.schedule) state.currentSchedule = carried.schedule;
    refreshSizeSelects();
  }
  // The joint in the toolbar shows the picked point's own joint, since that
  // is what changing it would set; otherwise the drawing's default.
  const node = sel?.kind === 'node' ? state.drawing.nodes.find((n) => n.id === sel.id) : undefined;
  jointSelect.value = (node ? state.analysis.nodeJoint.get(node.id) : undefined) ?? node?.joint ?? state.drawing.options.joint ?? 'BW';
}

/* ---------------------------------------------------------------- toolbar */

const dnSelect = $<HTMLSelectElement>('dn');
const scheduleSelect = $<HTMLSelectElement>('schedule');
const snapSelect = $<HTMLSelectElement>('snap');

function refreshSizeSelects(): void {
  dnSelect.innerHTML = DN_LIST.map(
    (dn) => `<option value="${dn}"${dn === state.currentDn ? ' selected' : ''}>${sizeLabel(dn)}</option>`,
  ).join('');
  const schedules = schedulesFor(state.currentDn);
  if (!schedules.includes(state.currentSchedule)) state.currentSchedule = schedules[0] ?? 'STD';
  scheduleSelect.innerHTML = schedules
    .map((s) => `<option value="${s}"${s === state.currentSchedule ? ' selected' : ''}>${s}</option>`)
    .join('');
}

dnSelect.addEventListener('change', () => {
  state.currentDn = dnSelect.value;
  refreshSizeSelects();
  applyToSelectedRun();
});
scheduleSelect.addEventListener('change', () => {
  state.currentSchedule = scheduleSelect.value;
  applyToSelectedRun();
});

/** Changing the toolbar size also retags the run you have selected. */
function applyToSelectedRun(): void {
  const sel = state.selection;
  if (sel?.kind !== 'run') return;
  host.edit('Change size', (d) => setLineSize(d, runGroupIds(state.analysis, sel.id), state.currentDn, state.currentSchedule));
}

/**
 * Drawing options feed the analysis — the joint type decides every mark and
 * which joints are welds, and not-to-scale mode changes the layout — so an
 * option change has to recompute, not just redraw.
 */
function updateOptions(mutate: (options: typeof state.drawing.options) => void): void {
  mutate(state.drawing.options);
  recompute();
  persist();
  render();
}

const jointSelect = $<HTMLSelectElement>('joint');
jointSelect.addEventListener('change', () => {
  const joint = jointSelect.value as 'BW' | 'SW' | 'THD';
  const sel = state.selection;
  // With a corner or tee picked, the choice is for that point; otherwise it
  // is the drawing's default for everything not set on its own.
  const info = sel?.kind === 'node' ? state.analysis.nodeInfo.get(sel.id) : undefined;
  if (sel?.kind === 'node' && info && info.degree >= 2 && info.fitting !== 'OLET') {
    const id = sel.id;
    host.edit('Set joint on point', (d) => {
      const node = d.nodes.find((n) => n.id === id);
      if (node) node.joint = joint;
    });
    host.notify(`This ${info.fitting === 'NONE' ? 'joint' : 'fitting'} is now ${joint === 'BW' ? 'butt welded' : joint === 'SW' ? 'socket weld' : 'threaded'}.`);
    return;
  }
  updateOptions((o) => {
    o.joint = joint;
  });
});

scheduleSelect.addEventListener('change', () => {
  // Kept in step so the Line section and the toolbar never disagree.
  state.drawing.options.pipeSchedule = state.currentSchedule;
});

snapSelect.addEventListener('change', () => {
  updateOptions((o) => {
    o.snap = Number(snapSelect.value) || 50;
  });
});

/* --------------------------------------------------------------- layout */

/**
 * The drawing is the point of the app, so both side panels fold away. The
 * canvas resizes itself, so the view only needs re-fitting, not rebuilding.
 */
const appEl = $('app');
const LAYOUT_KEY = 'iso-draw.layout.v1';

function setLayout(cls: 'panel-hidden' | 'wide', on: boolean): void {
  appEl.classList.toggle(cls, on);
  if (cls === 'wide' && on) appEl.classList.remove('panel-hidden');
  try {
    localStorage.setItem(
      LAYOUT_KEY,
      JSON.stringify({ panelHidden: appEl.classList.contains('panel-hidden'), wide: appEl.classList.contains('wide') }),
    );
  } catch {
    // Remembering the layout is a convenience, not a requirement.
  }
  $<HTMLButtonElement>('wide').textContent = appEl.classList.contains('wide') ? 'Panels' : 'Wide';
  requestAnimationFrame(() => canvas.render());
}

// On a narrow screen the view switches live behind a button, so that Print
// and the rest stay on screen. Tapping anywhere else puts them away again.
const viewMenuEl = $('view-menu');
$('view-menu-button').addEventListener('click', (event) => {
  event.stopPropagation();
  const open = viewMenuEl.classList.toggle('open');
  $('view-menu-button').setAttribute('aria-expanded', String(open));
});
document.addEventListener('pointerdown', (event) => {
  if (!viewMenuEl.contains(event.target as Node)) {
    viewMenuEl.classList.remove('open');
    $('view-menu-button').setAttribute('aria-expanded', 'false');
  }
});

$('panel-toggle').addEventListener('click', () => {
  setLayout('panel-hidden', !appEl.classList.contains('panel-hidden'));
});
$('wide').addEventListener('click', () => {
  setLayout('wide', !appEl.classList.contains('wide'));
});

try {
  const saved = JSON.parse(localStorage.getItem(LAYOUT_KEY) ?? '{}') as {
    panelHidden?: boolean;
    wide?: boolean;
  };
  if (saved.wide) setLayout('wide', true);
  else if (saved.panelHidden) setLayout('panel-hidden', true);
} catch {
  // No remembered layout; the default is fine.
}

$('undo').addEventListener('click', undo);
$('redo').addEventListener('click', redo);
$('fit').addEventListener('click', () => fitView());
$('tidy').addEventListener('click', () => tidyDrawing());

/**
 * Lays out every dimension, weld tag, balloon and pipe letter so none sits
 * on another or on the pipe, each as close to what it belongs to as it can
 * be, and keeps the result as though each had been dragged there: one
 * undo step, and every one can still be moved by hand. Laid out for the
 * bigger of the screen's symbols and the sheet's, so the PDF reads as well.
 */
/**
 * The items of a rendered drawing traced into short segments, for Tidy to
 * keep clear of: each line, path and outline of an item's symbol, sampled
 * along its length in the drawing's own units.
 */
function symbolOutlines(content: string, size: number): [Pt, Pt][] {
  const host = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  host.setAttribute('width', '10');
  host.setAttribute('height', '10');
  host.style.cssText = 'position:absolute;left:-10000px;top:0;visibility:hidden;pointer-events:none';
  host.innerHTML = content;
  host.querySelectorAll('.hits').forEach((e) => e.remove());
  document.body.appendChild(host);
  const out: [Pt, Pt][] = [];
  try {
    // The items along the line: supports, valves, regulators and their
    // like reach well off the pipe. A fitting's symbol hugs its point,
    // which is kept clear of already, and traced it only drove weld
    // numbers off round tees and across the dimensions.
    const shapes = host.querySelectorAll<SVGGeometryElement>(':scope > g.component :is(line, path, polygon, polyline, circle, rect, ellipse)');
    for (const el of shapes) {
      const m = el.getCTM();
      const len = el.getTotalLength();
      if (!m || !(len > 0)) continue;
      const n = Math.max(1, Math.ceil(len / (size * 0.6)));
      let prev: Pt | null = null;
      for (let i = 0; i <= n; i += 1) {
        const q = el.getPointAtLength((len * i) / n).matrixTransform(m);
        const p = { x: q.x, y: q.y };
        if (prev) out.push([prev, p]);
        prev = p;
      }
    }
  } catch {
    // No layout to measure: Tidy goes by the items' centres alone.
  } finally {
    host.remove();
  }
  return out;
}

function tidyDrawing(): void {
  if (state.drawing.runs.length === 0) return;
  const size = Math.max(symbolSizeFor(state.drawing, state.analysis), sheetSymbolSize(state.drawing, state.analysis));
  const specs: LayoutSpecs = { size, centroid: { x: 0, y: 0 }, pipes: [], points: [], texts: [], dims: [], tags: [], balloons: [], letters: [], notes: [] };
  const content = renderDrawing({ drawing: state.drawing, analysis: state.analysis, view: { x: 0, y: 0, w: 1, h: 1 }, selection: null, symbol: size, collect: specs });
  specs.outlines = symbolOutlines(content, size);
  const result = tidyLayout(specs);
  host.edit('Tidy', (d) => {
    const dims = { ...d.dimOverrides };
    for (const [key, place] of Object.entries(result.dims)) dims[key] = { ...dims[key], offset: place.offset, along: place.along };
    d.dimOverrides = dims;
    for (const [key, tag] of Object.entries(result.tags)) d.weldOverrides[key] = { ...d.weldOverrides[key], tag };
    const items = { ...d.itemOverrides };
    const balloons = { ...d.balloons };
    for (const [key, b] of Object.entries(result.balloons)) {
      items[key] = { dx: b.dx, dy: b.dy };
      balloons[b.line] = { ...balloons[b.line], at: key, hidden: undefined };
    }
    // Letters that sit well where they are anyway lose any old drag.
    for (const letter of specs.letters) {
      const moved = result.letters[letter.key];
      if (moved) items[letter.key] = moved;
      else delete items[letter.key];
    }
    // Line-end notes and support names: moved, or back where they sit
    // anyway. A support's name is set centred where Tidy put it.
    for (const note of specs.notes) {
      const moved = result.notes[note.key];
      if (moved) items[note.key] = note.key.startsWith('sup:') ? { ...moved, centred: true } : moved;
      else delete items[note.key];
    }
    d.itemOverrides = items;
    d.balloons = balloons;
  });
  host.notify('Tidied: dimensions, weld numbers, balloons, letters and support names laid out clear of each other. Undo puts them back.');
}
// The line in 3D, and a picture of it on the sheet (his ask, 2026-09-27).
$('view3d').addEventListener('click', () => open3dView(host));
$('rotate').addEventListener('click', () => {
  updateOptions((o) => {
    o.northRotation = ((o.northRotation + 1) % 4) as 0 | 1 | 2 | 3;
  });
  fitView();
});
// The north arrow turns on its own, for a sheet whose north lies off the
// isometric axes; Rotate still turns the whole drawing. A tap on the
// compass opens a choice of arrows, each drawn as it would point (his ask,
// 2026-09-26: "choose it on the arrow itself, not in the toolbar").
const turnNorthArrow = (turn: number) => {
  updateOptions((o) => {
    o.northArrow = ((turn % 360) + 360) % 360 || undefined;
  });
};
let northPicker: HTMLElement | null = null;
function closeNorthPicker(): void {
  northPicker?.remove();
  northPicker = null;
}
function openNorthPicker(): void {
  closeNorthPicker();
  const current = state.drawing.options.northArrow ?? 0;
  const picker = document.createElement('div');
  picker.className = 'north-picker';
  picker.innerHTML =
    '<div class="north-title">Which way north points</div>' +
    [0, 45, 90, 135, 180, 225, 270, 315]
      .map((turn) => {
        const look = { ...state.drawing, options: { ...state.drawing.options, northArrow: turn } };
        return `<button type="button" class="north-choice${turn === current ? ' on' : ''}" data-north="${turn}">${northArrow(look, 46)}<span>${turn === 0 ? 'With drawing' : `${turn}°`}</span></button>`;
      })
      .join('');
  picker.addEventListener('pointerdown', (event) => event.stopPropagation());
  picker.addEventListener('click', (event) => {
    const choice = (event.target as HTMLElement).closest<HTMLElement>('[data-north]');
    if (!choice) return;
    turnNorthArrow(Number(choice.dataset.north));
    closeNorthPicker();
  });
  compassEl.parentElement?.appendChild(picker);
  northPicker = picker;
}
// Anywhere else touched, the choice goes away.
document.addEventListener('pointerdown', (event) => {
  if (northPicker && !(event.target instanceof Element && (event.target.closest('.north-picker') || event.target.closest('#compass')))) closeNorthPicker();
});
// Symbols against the pipe: the drawing's sheetScale (1:15 is 100%), the
// same the print dialog sets. A bigger share makes the pipe read shorter
// against its fittings, on screen and on the sheet alike.
function syncSymbolSelect(): void {
  const select = document.getElementById('opt-symbols') as HTMLSelectElement | null;
  if (!select) return;
  const r = state.drawing.options.sheetScale ?? 15;
  if (![...select.options].some((o) => Number(o.value) === r)) {
    const option = document.createElement('option');
    option.value = String(r);
    option.textContent = r === 0 ? 'Fit' : `${Math.round((r / 15) * 100)}%`;
    select.appendChild(option);
  }
  select.value = String(r);
}
document.getElementById('opt-symbols')?.addEventListener('change', (event) => {
  const value = Number((event.target as HTMLSelectElement).value);
  host.edit('Symbol size', (d) => {
    d.options.sheetScale = value;
  });
});
compassEl.addEventListener('click', () => (northPicker ? closeNorthPicker() : openNorthPicker()));

for (const [id, key] of [
  ['opt-dims', 'showDimensions'],
  ['opt-items', 'showItems'],
  ['opt-welds', 'showWelds'],
  ['opt-grid', 'showGrid'],
  ['opt-schematic', 'schematic'],
] as const) {
  const input = $<HTMLInputElement>(id);
  input.checked = Boolean(state.drawing.options[key]);
  input.addEventListener('change', () => {
    updateOptions((o) => {
      (o[key] as boolean) = input.checked;
    });
    if (key === 'schematic') fitView();
  });
}

/**
 * Replaces the drawing on screen with another state. Object.assign alone
 * left optional parts behind — equipment, measures, balloons, notes — when
 * the new state had none (New kept the last sheet's equipment; undoing the
 * first box did not take it away).
 */
function replaceDrawing(next: Drawing): void {
  for (const key of Object.keys(state.drawing)) delete (state.drawing as unknown as Record<string, unknown>)[key];
  Object.assign(state.drawing, next);
  // An older sheet may have a valve lying across a point: joined through;
  // a box that lost the point it stood on is put back on its line; a
  // branch left askew off its tee is squared up.
  straightenBranches(state.drawing);
  syncEquipment(state.drawing);
  uncoverPoints(state.drawing);
  autoCouplings(state.drawing);
}


/**
 * Reads the sketch with Claude and draws it on a new sheet: the route
 * through the Command tab's language (left in the box to correct and apply
 * again), the title block and notes, a weld every 6 m where the sketch has
 * one, then Tidy. What was guessed is listed under the photo.
 */
async function drawFromSketch(hint: string): Promise<void> {
  if (!sketch.image || sketch.busy) return;
  const key = localStorage.getItem(CLAUDE_KEY);
  if (!key) {
    host.notify('Paste a Claude API key first (console.anthropic.com → API keys).');
    return;
  }
  if (state.drawing.runs.length > 0) {
    const ok = await confirmDialog(
      'Draw the sketch on a new sheet',
      'The sheet on screen is kept in Projects; the sketch is drawn on a new one.',
      'Draw it',
    );
    if (!ok) return;
  }
  sketch.busy = true;
  sketch.message = 'Reading the sketch — this takes a minute or two.';
  sketch.assumptions = [];
  render();
  try {
    const readings = await readSketch(key, sketch.image, hint);
    keepNow();
    const project =
      readings.map((r) => r.project.trim().toUpperCase()).find(Boolean) ?? (state.drawing.meta.project ?? '').trim();
    const before = project ? loadLibrary().filter((e) => (e.drawing.meta.project ?? '').trim() === project).length : 0;
    const n = readings.length;
    const drawn: { id: string; errors: CommandError[]; reading: SketchReading; dn: string; schedule: string }[] = [];
    readings.forEach((reading, i) => {
      startFreshSheet();
      const { errors, dn, schedule } = applySketch(state.drawing, reading, state.currentDn, state.currentSchedule);
      state.currentDn = dn;
      state.currentSchedule = schedule;
      if (project && !state.drawing.meta.project) state.drawing.meta.project = project;
      if (n > 1 || before > 0) state.drawing.meta.sheet = `${before + i + 1} of ${before + n}`;
      recompute();
      persist();
      if (state.drawing.runs.length > 0) tidyDrawing();
      keepNow();
      drawn.push({ id: state.drawing.id ?? '', errors, reading, dn, schedule });
    });
    if (project && (n > 1 || before > 0)) renumberKept(project);
    if (n > 1 && drawn[0].id && drawn[0].id !== state.drawing.id) host.openFromLibrary(drawn[0].id);
    const first = drawn[0];
    state.currentDn = first.dn;
    state.currentSchedule = first.schedule;
    refreshSizeSelects();
    state.commandText = first.reading.commands;
    state.commandErrors = first.errors;
    state.commandState = initialCommandState(state.currentDn, state.currentSchedule);
    sketch.assumptions = drawn.flatMap((d, i) =>
      d.reading.assumptions.map((a) => (n > 1 ? `Sheet ${before + i + 1}: ${a}` : a)),
    );
    const unread = drawn.reduce((k, d) => k + d.errors.length, 0);
    sketch.message =
      (n > 1
        ? `Drawn ${n} sheets${project ? ` of ${project}` : ''}: sheet ${before + 1} is on screen, the others are in Projects. `
        : `Drawn: ${state.drawing.runs.length} runs. `) +
      (unread
        ? `${unread} line${unread === 1 ? '' : 's'} of the route could not be read — see below.`
        : 'Check it against the sketch.');
    recompute();
    render();
    fitView();
  } catch (err) {
    const status = (err as { status?: number }).status;
    sketch.message =
      status === 401
        ? 'The Claude API key was refused. Check it and paste it again.'
        : status === 429 || status === 529
          ? 'Claude is busy right now. Try again in a minute.'
          : `The sketch could not be read: ${(err as Error).message}`;
    if (status === 401) localStorage.removeItem(CLAUDE_KEY);
  } finally {
    sketch.busy = false;
    render();
  }
}

$('new').addEventListener('click', async () => {
  if (state.drawing.runs.length > 0) {
    const ok = await confirmDialog(
      'Start a new drawing',
      'The route on this drawing will be cleared. Your logo, project and pipe settings are kept.',
      'Start new drawing',
    );
    if (!ok) return;
  }
  startFreshSheet();
});

/**
 * A new sheet on the same job: the route goes, but the company mark, the
 * project and the way the pipe is specified carry over, because retyping
 * them for every isometric is the opposite of useful. One undo step.
 */
function startFreshSheet(): void {
  undoStack.push(snapshot());
  redoStack.length = 0;
  keepNow();
  const fresh = emptyDrawing();
  fresh.id = uid('d');
  const kept = state.drawing;
  replaceDrawing({
    ...fresh,
    options: { ...kept.options },
    meta: {
      ...fresh.meta,
      logo: kept.meta.logo,
      project: kept.meta.project,
      drawnBy: kept.meta.drawnBy,
    },
  });

  state.selection = null;
  state.preview = null;
  hoverMessage = null;
  canvas.setAnchor(null);
  state.commandState = initialCommandState(state.currentDn, state.currentSchedule);
  recompute();
  persist();
  render();
  fitView();
}

// Save: into the Drive folder once Drive is set up, so the other device
// has it; a file on this device only where Drive is not in use.
$('save').addEventListener('click', () => {
  const drive = driveStatus();
  const folder = folderStatus();
  // Into the folder on this computer too, once one is connected.
  if (folder.connected) void runFolderSync().then(() => !drive.clientId && host.notify(`Saved to the folder ${folder.name}.`));
  if (folder.connected && !drive.clientId) return;
  if (drive.clientId) {
    keepNow();
    if (drive.connected) {
      void runDriveSync().then(() => host.notify('Saved to Google Drive.'));
    } else {
      beginDriveSignIn();
    }
    return;
  }
  host.download(`${fileStem(host)}.iso.json`, JSON.stringify(state.drawing, null, 2), 'application/json');
});

$('open').addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', async () => {
  const file = fileInput.files?.[0];
  if (!file) return;
  try {
    const parsed = JSON.parse(await file.text()) as Drawing;
    if (!parsed || !Array.isArray(parsed.nodes) || !Array.isArray(parsed.runs)) {
      throw new Error('Not an isometric file.');
    }
    const putBack = openInPlace(parsed);
    host.notify(putBack ? `Opened ${file.name} — back in its place as sheet ${putBack.k} of ${putBack.project}.` : `Opened ${file.name}`);
  } catch (error) {
    host.notify(error instanceof Error ? error.message : 'Could not open that file.');
  }
  fileInput.value = '';
});

$('print').addEventListener('click', () => openPrintDialog());

/* ------------------------------------------------------------------- logo */

const logoInput = $<HTMLInputElement>('logo-input');
const MAX_LOGO_BYTES = 600_000;

logoInput.addEventListener('change', async () => {
  const file = logoInput.files?.[0];
  logoInput.value = '';
  if (!file) return;
  if (!file.type.startsWith('image/')) {
    host.notify('That is not an image file.');
    return;
  }
  if (file.size > MAX_LOGO_BYTES) {
    host.notify('That image is too large — use one under 600 KB.');
    return;
  }
  try {
    const dataUri = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(new Error('read failed'));
      reader.readAsDataURL(file);
    });
    host.edit('Add logo', (d) => {
      d.meta.logo = dataUri;
    });
    host.notify('Logo added');
  } catch {
    host.notify('That image could not be read.');
  }
});

/* -------------------------------------------------------------- undo/redo */

function undo(): void {
  const previous = undoStack.pop();
  if (!previous) return;
  redoStack.push(snapshot());
  replaceDrawing(JSON.parse(previous) as Drawing);
  state.selection = null;
  recompute();
  persist();
  render();
}

function redo(): void {
  const next = redoStack.pop();
  if (!next) return;
  undoStack.push(snapshot());
  replaceDrawing(JSON.parse(next) as Drawing);
  state.selection = null;
  recompute();
  persist();
  render();
}

/* ---------------------------------------------------------------- exports */

/** True when the app is embedded, where page-initiated downloads are inert. */
const embedded = (() => {
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
})();

/**
 * Printing is the whole of export: the sheet goes to the printer dialog, where
 * "Save as PDF" puts it on the machine. Everything else a fabrication drawing
 * needs is on that sheet.
 */
function openPrintDialog(ask: { project?: string; all?: boolean; supports?: boolean } = {}): void {
  // Which sheets: this one, another of its project, or every sheet of the
  // project in one PDF (his ask, 2026-09-26). The library has them all, the
  // one on screen as it is now.
  keepNow();
  const onScreen = state.drawing.meta.project || '';
  const project = ask.project ?? onScreen;
  const sheets = (projectsOf(loadLibrary()).find((p) => p.name === project)?.sheets ?? []).map((e) =>
    e.id === state.drawing.id ? state.drawing : ({ ...emptyDrawing(), ...e.drawing } as Drawing),
  );
  const here = project === onScreen;
  if (here && !sheets.some((d) => d.id === state.drawing.id)) sheets.push(state.drawing);
  const choices: { value: string; label: string }[] = [];
  if (here) choices.push({ value: 'here', label: `This sheet — ${state.drawing.meta.sheet || '1 of 1'}, on screen` });
  for (const d of sheets) if (d.id !== state.drawing.id || !here) choices.push({ value: d.id ?? '', label: `Sheet ${d.meta.sheet || '1 of 1'}` });
  if (sheets.length > 1) choices.push({ value: 'all', label: `All ${sheets.length} sheets of ${project || 'this project'} — one PDF` });
  // The support detail sheets of the sheet on screen (his ask, 2026-11-15).
  const supportCount = here ? supportSheetGroups(state.drawing).length : 0;
  if (supportCount) {
    choices.push({ value: 'supports', label: `Support details — ${supportCount} sheet${supportCount === 1 ? '' : 's'}` });
    choices.push({ value: 'here+supports', label: `This sheet and its support details` });
  }
  const picked = ask.supports && supportCount ? 'supports' : ask.all && sheets.length > 1 ? 'all' : choices[0]?.value ?? 'here';
  const backdrop = document.createElement('div');
  backdrop.className = 'dialog-backdrop';
  backdrop.innerHTML = `
<div class="dialog" role="dialog" aria-label="Print">
  <h3>Print</h3>
  <p>The sheet carries the drawing, the material list, the weld list and the title block. Choose <strong>Save as PDF</strong> in the printer dialog to keep a copy on this device.</p>
  ${choices.length > 1 || !here ? `<div class="row"><label>Sheets</label><select id="sheet-pages">${choices.map((c) => `<option value="${esc(c.value)}"${c.value === picked ? ' selected' : ''}>${esc(c.label)}</option>`).join('')}</select></div>` : ''}
  <div class="row"><label>Sheet size</label><select id="sheet-size">
    <option value="A4">A4 landscape</option>
    <option value="A3" selected>A3 landscape</option>
    <option value="A2">A2 landscape</option>
  </select></div>
  <div class="row" data-here-only><label>Stamp</label><select id="sheet-stamp">
    ${SHEET_STAMPS.map((label) => `<option value="${label}"${sheetStamp(state.drawing) === label ? ' selected' : ''}>${label}</option>`).join('')}
  </select></div>
  <div class="row" data-here-only><label>Notes</label><textarea id="sheet-notes" rows="3" placeholder="Printed above the stamp, one note a line">${esc(state.drawing.meta.notes ?? '')}</textarea></div>
  <div class="row"><label>Paper</label><select id="sheet-paper">
    <option value="landscape"${tabletPrinter ? '' : ' selected'}>Landscape, as the sheet is</option>
    <option value="upright"${tabletPrinter ? ' selected' : ''}>Upright — the sheet is turned to fill it</option>
  </select></div>
  <p class="empty-note">A tablet prints on upright paper unless told otherwise, so the sheet is turned to lie along it; a printer fed landscape paper takes the sheet as it is.</p>
  <div class="row" data-here-only><label>Symbols against the pipe</label><select id="sheet-scale">
    ${[...new Set([8, 10, 12, 15, 18, 22, 27, 33, state.drawing.options.sheetScale ?? 15])]
      .sort((a, b) => a - b)
      .map((r) => `<option value="${r}"${(state.drawing.options.sheetScale ?? 15) === r ? ' selected' : ''}>${r === 0 ? 'Fit to the sheet' : `${Math.round((r / 15) * 100)}%`}</option>`)
      .join('')}
  </select></div>
  <p class="empty-note" data-here-only>The sheet fits the whole drawing to the page, with the pipe and the symbols in the proportions you see on screen (View → Symbols sets them too); on a long line the lettering is printed at least at the size chosen here, never too small to read.</p>
  <div class="btn-row">
    <button class="btn-line${tabletPrinter ? ' solid' : ''}" data-x="pdf">PDF sheet</button>
    <button class="btn-line${tabletPrinter ? '' : ' solid'}" data-x="print">Print / Save as PDF</button>
    <button class="btn-line" data-x="preview">View sheet first</button>
    <button class="btn-line" data-x="close">Cancel</button>
  </div>
  <p class="empty-note">PDF sheet makes the sheet itself as a PDF, at its own size with its own 5 mm margins and nothing added, and hands it to the share sheet — print it from there, or save it. Print goes through the browser's printer dialog, which on a tablet adds margins and a footer of its own.</p>
  <p class="empty-note" style="margin-top:12px">App version ${APP_VERSION} · <button class="btn-line" data-x="update" type="button">Check for a new version</button></p>
  ${
    embedded
      ? '<p class="empty-note" style="margin-top:12px">Running inside a viewer, printing can be blocked. Installed as an app it prints straight to your printer dialog.</p>'
      : ''
  }
</div>`;
  document.body.appendChild(backdrop);

  const close = () => backdrop.remove();
  backdrop.addEventListener('click', (event) => {
    if (event.target === backdrop) close();
  });

  const sheetSize = () => (backdrop.querySelector<HTMLSelectElement>('#sheet-size')?.value ?? 'A3') as SheetSize;
  // The stamp and notes set here are the sheet on screen's: shown only for it.
  const showHereOnly = () => {
    const pick = backdrop.querySelector<HTMLSelectElement>('#sheet-pages')?.value ?? picked;
    backdrop.querySelectorAll<HTMLElement>('[data-here-only]').forEach((row) => (row.style.display = pick === 'here' || pick === 'here+supports' ? '' : 'none'));
  };
  showHereOnly();
  backdrop.querySelector<HTMLSelectElement>('#sheet-pages')?.addEventListener('change', showHereOnly);
  const upright = () => backdrop.querySelector<HTMLSelectElement>('#sheet-paper')?.value === 'upright';
  // What the sheet is stamped: kept with the drawing, as in the Title tab.
  backdrop.querySelector<HTMLSelectElement>('#sheet-stamp')?.addEventListener('change', (event) => {
    const value = (event.target as HTMLSelectElement).value;
    host.edit('Set stamp', (d) => {
      d.meta.stamp = value === 'AS MADE' ? undefined : value;
    });
  });
  // His notes for the sheet: kept with the drawing, as in the Title tab.
  backdrop.querySelector<HTMLTextAreaElement>('#sheet-notes')?.addEventListener('change', (event) => {
    const value = (event.target as HTMLTextAreaElement).value;
    host.edit('Sheet notes', (d) => {
      d.meta.notes = value.trim() ? value : undefined;
    });
  });
  // The scale is the drawing's own, kept with it, and sizes the symbols on screen too.
  backdrop.querySelector<HTMLSelectElement>('#sheet-scale')?.addEventListener('change', (event) => {
    const value = Number((event.target as HTMLSelectElement).value);
    host.edit('Set drawing scale', (d) => {
      d.options.sheetScale = value;
    });
  });

  backdrop.querySelectorAll<HTMLButtonElement>('[data-x]').forEach((button) => {
    button.addEventListener('click', () => {
      const what = button.dataset.x;
      if (what === 'close') return close();
      if (what === 'update') {
        close();
        void checkForUpdate();
        return;
      }
      const pick = backdrop.querySelector<HTMLSelectElement>('#sheet-pages')?.value ?? picked;
      const withSupports = pick === 'supports' || pick === 'here+supports';
      const chosen = pick === 'here' || pick === 'here+supports' ? [state.drawing] : pick === 'all' ? sheets : pick === 'supports' ? [] : sheets.filter((d) => d.id === pick);
      if (chosen.length === 0 && !withSupports) return close();
      const rendered = chosen.map((d) => {
        if (d === state.drawing) return renderSheet(d, state.analysis, sheetSize());
        // Its numbers run on from the sheets before it, as they are now.
        const sheet = { ...d, weldStarts: projectWeldStarts(d) };
        return renderSheet(sheet, analyse(sheet), sheetSize());
      });
      if (withSupports) rendered.push(...renderSupportSheets(state.drawing, sheetSize()));
      const stem = (d: Drawing) =>
        (d.meta.lineNumber || d.meta.drawingNo || d.meta.project || 'isometric').replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase() || 'isometric';
      const fileName =
        pick === 'supports'
          ? `${fileStem(host)}-supports.pdf`
          : pick === 'here+supports'
            ? `${fileStem(host)}-with-supports.pdf`
            : pick === 'all'
          ? `${(project || 'project').replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase() || 'project'}-all-sheets.pdf`
            : chosen[0] === state.drawing
              ? `${fileStem(host)}.pdf`
              : `${stem(chosen[0])}-sheet-${sheetNumber(chosen[0].meta.sheet)}.pdf`;
      // PDF sheet makes one PDF, a page each; Print sends them all to the
      // printer dialog, a page each (his complaint, 2026-10-20: the whole
      // project went to the share sheet only, with no way to print it).
      if (what === 'pdf') {
        close();
        void makePdfSheet(rendered, sheetSize(), fileName);
        return;
      }
      if (what === 'preview') {
        // Printed from the preview itself (his ask, 2026-11-04: "a button to
        // print from this view instead of going back and printing unseen"):
        // a bar kept in sight at the top, with the sheets as seen below it.
        const tablet = tabletPrinter;
        const overlay = openOverlay(
          rendered.length > 1 ? `${rendered.length} sheets` : 'Sheet preview',
          `<div class="preview-bar">
            <button class="btn-line${tablet ? '' : ' solid'}" data-preview="print">Print${rendered.length > 1 ? ` all ${rendered.length}` : ''}</button>
            <button class="btn-line${tablet ? ' solid' : ''}" data-preview="pdf">PDF sheet${rendered.length > 1 ? 's' : ''}</button>
            <button class="btn-line" data-close>Close</button>
          </div>` + rendered.map((sheet) => `<div class="sheet-preview">${sheet}</div>`).join(''),
          true,
        );
        overlay.querySelector('.dialog')?.classList.add('previewing');
        const fromPreview = (how: string) => {
          overlay.remove();
          if (how === 'pdf') void makePdfSheet(rendered, sheetSize(), fileName);
          else printSheet(rendered, sheetSize(), upright(), pick === 'all' || withSupports ? fileName.replace(/\.pdf$/, '') : undefined);
        };
        overlay.querySelectorAll<HTMLButtonElement>('[data-preview]').forEach((b) => b.addEventListener('click', () => fromPreview(b.dataset.preview ?? 'print')));
      } else {
        printSheet(rendered, sheetSize(), upright(), pick === 'all' || withSupports ? fileName.replace(/\.pdf$/, '') : undefined);
      }
      close();
    });
  });
}

const SHEET_MM: Record<SheetSize, { w: number; h: number }> = {
  A4: { w: 297, h: 210 },
  A3: { w: 420, h: 297 },
  A2: { w: 594, h: 420 },
};

/**
 * The sheet is printed from this page itself: it goes into a root that only
 * shows in print, where it is the only thing on the page, at the sheet's size.
 *
 * It used to be printed from a hidden frame, which an iPad prints as a blank
 * page — the frame has no size on screen, and that is the size it prints at.
 */
/* ------------------------------------------------------------ pdf sheet */

/**
 * The sheet as a PDF made here, not by the browser's printer: the page is
 * the sheet's own size, its frame 5 mm from the paper edge, and nothing is
 * added — a tablet's printer dialog puts margins and a footer of its own
 * round anything it prints and cannot be told not to. The sheet is drawn
 * onto a canvas at print resolution and put in the PDF as one image, which
 * the share sheet then prints, saves or sends.
 */
async function makePdfSheet(sheets: string | string[], size: SheetSize, fileName?: string): Promise<void> {
  const all = Array.isArray(sheets) ? sheets : [sheets];
  const name = fileName ?? `${fileStem(host)}.pdf`;
  host.notify(all.length > 1 ? `Making the PDF, ${all.length} sheets…` : 'Making the PDF sheet…');
  let blob: Blob;
  try {
    blob = await sheetsToPdf(all, size);
  } catch (error) {
    host.notify(`The PDF could not be made here (${(error as Error)?.message ?? 'unknown'}) — use Print instead.`);
    return;
  }
  const file = new File([blob], name, { type: 'application/pdf' });
  const share = navigator as Navigator & { canShare?: (data: ShareData) => boolean };
  if (typeof share.share === 'function' && typeof share.canShare === 'function' && share.canShare({ files: [file] })) {
    try {
      // The file alone: a title given as well comes out of a tablet's share
      // sheet as a second, text file beside the PDF.
      await share.share({ files: [file] });
      return;
    } catch (error) {
      // Closing the share sheet is not an error worth a word.
      if ((error as Error)?.name === 'AbortError') return;
    }
  }
  await saveFile(blob, name);
}

/** Every sheet a page of its own, in order, in one PDF. */
async function sheetsToPdf(sheets: string[], size: SheetSize): Promise<Blob> {
  const { w, h } = SHEET_MM[size];
  const pages: PdfImage[] = [];
  for (const sheet of sheets) pages.push(await sheetToImage(sheet, size));
  return assemblePdf(pages, (w / 25.4) * 72, (h / 25.4) * 72);
}

interface PdfImage {
  data: Uint8Array;
  filter: string;
  pxW: number;
  pxH: number;
}

async function sheetToImage(sheet: string, size: SheetSize): Promise<PdfImage> {
  const { w, h } = SHEET_MM[size];
  // Print resolution, within what a tablet lets one canvas hold.
  const budget = 11e6;
  const dpi = Math.min(240, Math.floor(Math.sqrt(budget / ((w / 25.4) * (h / 25.4)))));
  const pxW = Math.round((w / 25.4) * dpi);
  const pxH = Math.round((h / 25.4) * dpi);

  const image = new Image();
  const url = URL.createObjectURL(new Blob([sheet], { type: 'image/svg+xml;charset=utf-8' }));
  try {
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error('the sheet could not be drawn'));
      image.src = url;
    });
    const canvas = document.createElement('canvas');
    canvas.width = pxW;
    canvas.height = pxH;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('no canvas');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, pxW, pxH);
    ctx.drawImage(image, 0, 0, pxW, pxH);

    // Lossless where the browser can deflate; otherwise a fine JPEG.
    let data: Uint8Array;
    let filter: string;
    if (typeof CompressionStream === 'function') {
      const rgba = ctx.getImageData(0, 0, pxW, pxH).data;
      const rgb = new Uint8Array(pxW * pxH * 3);
      for (let i = 0, j = 0; i < rgba.length; i += 4, j += 3) {
        rgb[j] = rgba[i];
        rgb[j + 1] = rgba[i + 1];
        rgb[j + 2] = rgba[i + 2];
      }
      const packed = await new Response(new Blob([rgb]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer();
      data = new Uint8Array(packed);
      filter = '/FlateDecode';
    } else {
      const jpeg = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.92));
      if (!jpeg) throw new Error('no image');
      data = new Uint8Array(await jpeg.arrayBuffer());
      filter = '/DCTDecode';
    }
    return { data, filter, pxW, pxH };
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** A page for each image, the image filling it: the smallest PDF there is. */
function assemblePdf(pages: PdfImage[], wPt: number, hPt: number): Blob {
  const enc = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const offsets: number[] = [];
  let length = 0;
  const put = (part: string | Uint8Array) => {
    const bytes = typeof part === 'string' ? enc.encode(part) : part;
    chunks.push(bytes);
    length += bytes.length;
  };
  const object = (n: number, body: string, stream?: Uint8Array) => {
    offsets[n] = length;
    put(`${n} 0 obj\n${body}\n`);
    if (stream) {
      put('stream\n');
      put(stream);
      put('\nendstream\n');
    }
    put('endobj\n');
  };
  const content = enc.encode(`q ${wPt.toFixed(3)} 0 0 ${hPt.toFixed(3)} 0 0 cm /Im0 Do Q`);
  // 1 catalog, 2 pages, then page, contents and image for each: 3 + 3k.
  const kids = pages.map((_, k) => `${3 + k * 3} 0 R`).join(' ');
  put('%PDF-1.4\n%\u00e2\u00e3\u00cf\u00d3\n');
  object(1, '<< /Type /Catalog /Pages 2 0 R >>');
  object(2, `<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`);
  pages.forEach((page, k) => {
    const n = 3 + k * 3;
    object(
      n,
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${wPt.toFixed(3)} ${hPt.toFixed(3)}] /Resources << /XObject << /Im0 ${n + 2} 0 R >> >> /Contents ${n + 1} 0 R >>`,
    );
    object(n + 1, `<< /Length ${content.length} >>`, content);
    object(
      n + 2,
      `<< /Type /XObject /Subtype /Image /Width ${page.pxW} /Height ${page.pxH} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter ${page.filter} /Length ${page.data.length} >>`,
      page.data,
    );
  });
  const count = 3 + pages.length * 3;
  const xref = length;
  put(`xref\n0 ${count}\n0000000000 65535 f \n`);
  for (let n = 1; n < count; n += 1) put(`${String(offsets[n]).padStart(10, '0')} 00000 n \n`);
  put(`trailer\n<< /Size ${count} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return new Blob(chunks as BlobPart[], { type: 'application/pdf' });
}

/** A tablet's printer gives upright paper unless told otherwise. */
const tabletPrinter = /iPad|iPhone|Android/.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent));

function printSheet(sheets: string | string[], size: SheetSize, upright = false, title?: string): void {
  const all = Array.isArray(sheets) ? sheets : [sheets];
  const { w, h } = SHEET_MM[size];
  let root = document.getElementById('print-root');
  if (!root) {
    root = document.createElement('div');
    root.id = 'print-root';
    root.setAttribute('aria-hidden', 'true');
    document.body.appendChild(root);
  }
  let page = document.getElementById('print-page') as HTMLStyleElement | null;
  if (!page) {
    page = document.createElement('style');
    page.id = 'print-page';
    document.head.appendChild(page);
  }
  // Where the browser honours it, the paper is the sheet itself; elsewhere
  // the sheet is fitted to the paper by the print stylesheet.
  // Where the browser honours it the paper is the sheet's own; a tablet takes
  // no notice, keeps its own margins and footers, and gives upright paper
  // unless told otherwise. So on upright paper the sheet itself is turned to
  // lie along the page, and either way it is fitted to the printable area.
  const orient = upright ? 'portrait' : 'landscape';
  const named = size === 'A4' ? `A4 ${orient}` : size === 'A3' ? `A3 ${orient}` : upright ? `${h}mm ${w}mm` : `${w}mm ${h}mm`;
  page.textContent = `@page { size: ${named}; margin: 0; }`;
  const turn = (sheet: string) =>
    sheet
      .replace(/<svg([^>]*)viewBox="0 0 ([\d.]+) ([\d.]+)"([^>]*)width="[^"]*" height="[^"]*"/, (_m, a, sw, sh, b) =>
        `<svg${a}viewBox="0 0 ${sh} ${sw}"${b}width="${sh}mm" height="${sw}mm"><g transform="translate(${sh} 0) rotate(90)">`)
      .replace(/<\/svg>\s*$/, '</g></svg>');
  // A tablet prints nothing that is pinned to the page, so there the sheet
  // is laid out in the flow instead, at a width whose height is sure to fit
  // inside the margins and footer the tablet keeps for itself.
  // A tablet's printer decides the paper's orientation in its own dialog,
  // taking no notice of ours, so the tablet gets both sheets and the print
  // stylesheet shows the one that lies along the paper it actually got; the
  // choice here only says which to expect. Elsewhere the page is the sheet.
  root.className = [tabletPrinter ? `tablet ${upright ? 'want-upright' : 'want-landscape'}` : '', all.length > 1 ? 'pages' : ''].join(' ').trim();
  const one = (sheet: string) =>
    tabletPrinter ? `<div class="sheet-land">${sheet}</div><div class="sheet-port">${turn(sheet)}</div>` : upright ? turn(sheet) : sheet;
  root.innerHTML = all.length > 1 ? all.map((sheet) => `<div class="print-page">${one(sheet)}</div>`).join('') : one(all[0]);

  // The page title is what "Save as PDF" names the file.
  const before = document.title;
  document.title = title ?? fileStem(host);
  const restore = () => {
    document.title = before;
  };
  window.addEventListener('afterprint', restore, { once: true });
  setTimeout(restore, 4000);
  try {
    window.print();
  } catch {
    host.notify('Printing is not available here — install the app to print.');
  }
}

/**
 * Asks the viewer to confirm something destructive.
 *
 * Deliberately not `confirm()`: embedded viewers run the page sandboxed without
 * modals, where the browser ignores the call and it returns false — which
 * silently turned New into a button that did nothing at all.
 */
function confirmDialog(title: string, message: string, confirmLabel: string): Promise<boolean> {
  return new Promise((resolve) => {
    const backdrop = document.createElement('div');
    backdrop.className = 'dialog-backdrop';
    backdrop.innerHTML = `
<div class="dialog" role="dialog" aria-label="${title}">
  <h3>${title}</h3>
  <p>${message}</p>
  <div class="btn-row">
    <button class="btn-line solid" data-confirm>${confirmLabel}</button>
    <button class="btn-line" data-cancel>Cancel</button>
  </div>
</div>`;
    document.body.appendChild(backdrop);
    const close = (answer: boolean) => {
      backdrop.remove();
      resolve(answer);
    };
    backdrop.querySelector('[data-confirm]')?.addEventListener('click', () => close(true));
    backdrop.querySelector('[data-cancel]')?.addEventListener('click', () => close(false));
    backdrop.addEventListener('click', (event) => {
      if (event.target === backdrop) close(false);
    });
    backdrop.querySelector<HTMLButtonElement>('[data-confirm]')?.focus();
  });
}

/**
 * The box that opens when a reducer is picked: its large and small ends,
 * which way round it goes, and whether to carry on drawing from it. What it
 * says is what the item is called on the list: CON RED 4" X 2".
 */
function reducerDialog(ask: ReducerAsk): Promise<ReducerChoice | null> {
  return new Promise((resolve) => {
    const backdrop = document.createElement('div');
    backdrop.className = 'dialog-backdrop';
    const sizeOptions = (picked: string) => DN_LIST.map((dn) => `<option value="${dn}"${dn === picked ? ' selected' : ''}>${sizeLabel(dn)}</option>`).join('');
    const name = (large: string, small: string) => `${ask.kind === 'RED_ECC' ? 'ECC RED' : 'CON RED'} ${sizeLabel(large)} X ${sizeLabel(small)}`;
    // The picture reads left to right: the line as drawn so far, then the
    // reducer, then the open end (or the flange it sits against); along a
    // run, the run's start then its end.
    const leftSide = ask.sides?.[0] ?? (ask.atEnd ? 'LINE' : 'RUN START');
    const rightSide = ask.sides?.[1] ?? (ask.atEnd ? ask.against ?? 'OPEN END' : 'RUN END');
    let largeOutward = !!ask.largeRight;
    backdrop.innerHTML = `
<div class="dialog" role="dialog" aria-label="Reducer" data-editor="reducer">
  <h3 data-red-name>${name(ask.large, ask.small)}</h3>
  <div class="row"><label>Large end</label><select data-f="red-large">${sizeOptions(ask.large)}</select></div>
  <div class="row"><label>Small end</label><select data-f="red-small">${sizeOptions(ask.small)}</select></div>
  <div class="row red-row"><div data-red-preview></div><button class="btn-line" type="button" data-a="red-flip">Flip</button></div>
  ${ask.drawOn ? '<div class="row"><label>Then</label><label class="check"><input type="checkbox" data-f="red-drawon" checked /> Carry on drawing from its far end, at that size</label></div>' : ''}
  <p class="empty-note">${ask.against ? `Welded straight to the ${ask.against.toLowerCase()}${ask.atEnd ? ' on the end' : ''}. ` : ''}The pipe either side takes the size of the end it meets; both ends are points the line can be picked up at.</p>
  <div class="btn-row">
    <button class="btn-line solid" data-confirm>Place reducer</button>
    <button class="btn-line" data-cancel>Cancel</button>
  </div>
</div>`;
    document.body.appendChild(backdrop);
    const field = <T extends HTMLElement>(key: string) => backdrop.querySelector<T>(`[data-f="${key}"]`);
    const large = field<HTMLSelectElement>('red-large')!;
    const small = field<HTMLSelectElement>('red-small')!;
    const redraw = () => {
      const heading = backdrop.querySelector('[data-red-name]');
      if (heading) heading.textContent = name(large.value, small.value);
      const preview = backdrop.querySelector('[data-red-preview]');
      if (preview) preview.innerHTML = reducerPreview(ask.kind, large.value, small.value, !largeOutward, leftSide, rightSide);
    };
    redraw();
    large.addEventListener('change', redraw);
    small.addEventListener('change', redraw);
    backdrop.querySelector('[data-a="red-flip"]')?.addEventListener('click', () => {
      largeOutward = !largeOutward;
      redraw();
    });
    const close = (answer: ReducerChoice | null) => {
      backdrop.remove();
      resolve(answer);
    };
    backdrop.querySelector('[data-confirm]')?.addEventListener('click', () =>
      // Large and small picked the other way round: the same reducer turned about.
      close({
        ...(sizeOf(large.value).od < sizeOf(small.value).od
          ? { large: small.value, small: large.value, largeOutward: !largeOutward }
          : { large: large.value, small: small.value, largeOutward }),
        drawOn: ask.drawOn && (field<HTMLInputElement>('red-drawon')?.checked ?? false),
      }),
    );
    backdrop.querySelector('[data-cancel]')?.addEventListener('click', () => close(null));
    backdrop.addEventListener('click', (event) => {
      if (event.target === backdrop) close(null);
    });
  });
}

const AXIS_NAMES: Record<Axis, string> = { N: 'North', S: 'South', E: 'East', W: 'West', U: 'Up', D: 'Down' };

/** Which way an olet's branch will go, and its size; the olet then waits on the line for it. */
/**
 * A 45° elbow on an open end (his ask, 2026-10-18): which way it turns, off
 * the line, and how long the pipe at 45° is, centre to centre; the offset
 * it makes is shown as it is typed.
 */
/**
 * The support detail sheets laid out by hand (his ask, 2026-11-16: "move
 * the plate drawn in the detail, set the dimensions and balloons"): each
 * sheet as it prints, and the pen drags a balloon, a dimension (its line
 * out or in, its figure along), a plate's flat view or a whole support to
 * where he wants it, kept with the type (`layout`); a plate dragged on the
 * support itself slides along its seat (`shift`, to 5 mm). One undo step
 * a drag.
 */
function arrangeSupportSheets(start = 0): void {
  let page = start;
  const backdrop = document.createElement('div');
  backdrop.className = 'dialog-backdrop';
  backdrop.innerHTML = `
<div class="dialog wide previewing arrange-dialog" role="dialog" aria-label="Arrange the support details" data-editor="support-arrange">
  <div class="preview-bar">
    <button class="btn-line" data-ar="prev" type="button">‹ Sheet</button>
    <strong data-ar-title></strong>
    <button class="btn-line" data-ar="next" type="button">Sheet ›</button>
    <button class="btn-line" data-ar="reset" type="button">Put this sheet back as drawn</button>
    <button class="btn-line solid" data-ar="close" type="button">Done</button>
  </div>
  <p class="empty-note">Drag a balloon, a dimension, a plate's own drawing or a whole support with the pen. A plate dragged on the support itself moves along its seat.</p>
  <div class="arrange-sheet"></div>
</div>`;
  document.body.appendChild(backdrop);
  const sheetEl = backdrop.querySelector<HTMLElement>('.arrange-sheet')!;
  const titleEl = backdrop.querySelector<HTMLElement>('[data-ar-title]')!;
  let groups = supportSheetGroups(state.drawing);
  const draw = () => {
    groups = supportSheetGroups(state.drawing);
    if (!groups.length) {
      backdrop.remove();
      return;
    }
    page = Math.max(0, Math.min(page, groups.length - 1));
    sheetEl.innerHTML = renderSupportDetailSheet(state.drawing, groups[page], 'A3', page + 1, groups.length);
    titleEl.textContent = `Sheet ${page + 1} of ${groups.length} — ${groups[page].map((t) => t.name).join(', ')}`;
    // Something to take hold of: a thin dimension line is hard to hit with a pen.
    sheetEl.querySelectorAll<SVGGElement>('g[data-sd]:not([data-whole])').forEach((g) => {
      const b = g.getBBox();
      const r = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
      r.setAttribute('x', String(b.x - 1.2));
      r.setAttribute('y', String(b.y - 1.2));
      r.setAttribute('width', String(b.width + 2.4));
      r.setAttribute('height', String(b.height + 2.4));
      r.setAttribute('class', 'arrange-grip');
      g.insertBefore(r, g.firstChild);
    });
  };
  draw();
  let drag: { el: SVGGElement; inv: DOMMatrix; x: number; y: number; base: string; dx: number; dy: number; axis: 'x' | 'y' | null } | null = null;
  const at = (event: PointerEvent, inv: DOMMatrix) => new DOMPoint(event.clientX, event.clientY).matrixTransform(inv);
  sheetEl.addEventListener('pointerdown', (event) => {
    const el = (event.target as Element).closest<SVGGElement>('g[data-sd]');
    const svg = sheetEl.querySelector('svg');
    if (!el || !svg) return;
    const inv = svg.getScreenCTM()?.inverse();
    if (!inv) return;
    event.preventDefault();
    sheetEl.setPointerCapture(event.pointerId);
    const key = el.dataset.sd!.split('|')[1];
    const p = at(event, inv);
    drag = { el, inv, x: p.x, y: p.y, base: el.getAttribute('transform') ?? '', dx: 0, dy: 0, axis: key === 'ps:wallPlate' ? 'y' : key.startsWith('ps:') ? 'x' : null };
    el.classList.add('dragging');
  });
  sheetEl.addEventListener('pointermove', (event) => {
    if (!drag) return;
    const p = at(event, drag.inv);
    drag.dx = drag.axis === 'y' ? 0 : p.x - drag.x;
    drag.dy = drag.axis === 'x' ? 0 : p.y - drag.y;
    drag.el.setAttribute('transform', `translate(${drag.dx.toFixed(2)} ${drag.dy.toFixed(2)}) ${drag.base}`);
  });
  const drop = () => {
    if (!drag) return;
    const { el, dx, dy } = drag;
    drag = null;
    el.classList.remove('dragging');
    if (Math.hypot(dx, dy) < 0.3) return;
    const [id, key] = el.dataset.sd!.split('|');
    const scale = Number(el.dataset.s ?? '1');
    // Kept for the sheet's layout it was made on (a sheet of its own, a grid…).
    const grid = sheetEl.querySelector('svg')?.dataset.grid ?? '1x1';
    host.edit(key.startsWith('ps:') ? 'Move plate' : 'Arrange support detail', (d) => {
      const t = d.supportTypes?.find((x) => x.id === id);
      if (!t) return;
      if (key.startsWith('ps:')) {
        const plate = t[key.slice(3) as 'basePlate' | 'topPlate' | 'wallPlate'];
        if (!plate) return;
        const along = key === 'ps:wallPlate' ? -dy / scale : dx / scale;
        const shift = Math.round(((plate.shift ?? 0) + along) / 5) * 5;
        if (shift) plate.shift = shift;
        else delete plate.shift;
        return;
      }
      const layout = (t.layout ??= {});
      // What was drawn, read the way the sheet read it, then moved on.
      const was = layout[`${grid}|${key}`] ?? (grid === '1x1' ? layout[key] : undefined) ?? { dx: 0, dy: 0 };
      delete layout[key];
      layout[`${grid}|${key}`] = { dx: Math.round((was.dx + dx) * 10) / 10, dy: Math.round((was.dy + dy) * 10) / 10 };
    });
    draw();
  };
  sheetEl.addEventListener('pointerup', drop);
  sheetEl.addEventListener('pointercancel', drop);
  backdrop.querySelectorAll<HTMLButtonElement>('[data-ar]').forEach((b) =>
    b.addEventListener('click', () => {
      const what = b.dataset.ar;
      if (what === 'close') return backdrop.remove();
      if (what === 'prev') page -= 1;
      if (what === 'next') page += 1;
      if (what === 'reset') {
        const ids = new Set(groups[page]?.map((t) => t.id));
        const grid = sheetEl.querySelector('svg')?.dataset.grid ?? '1x1';
        host.edit('Support detail as drawn', (d) => {
          for (const t of d.supportTypes ?? []) {
            if (!ids.has(t.id) || !t.layout) continue;
            // This layout's arrangement only; one made on another layout stays.
            for (const k of Object.keys(t.layout)) if (k.startsWith(`${grid}|`) || (grid === '1x1' && !k.includes('|'))) delete t.layout[k];
            if (!Object.keys(t.layout).length) delete t.layout;
          }
        });
      }
      draw();
    }),
  );
}

/**
 * A pipe support type (his ask, 2026-11-15): its shape, the steel sections
 * of its members, its plates with their holes, the U-bolt and its sizes,
 * with a picture of it looking along the pipe as it is set. Saved to the
 * sheet's `supportTypes`; made for a support (`forComp`), that support is
 * given it.
 */
function supportTypeDialog(id: string | null, forComp?: string, shape?: SupportShape): void {
  const d = state.drawing;
  const comp = forComp ? d.runs.flatMap((r) => r.inline.map((c) => ({ c, r }))).find((x) => x.c.id === forComp) : undefined;
  const old = id ? d.supportTypes?.find((t) => t.id === id) : undefined;
  let t: SupportType = old
    ? (JSON.parse(JSON.stringify(old)) as SupportType)
    : newSupportType(shape ?? 'POST_LOW', comp?.r.dn ?? state.currentDn, nextSupportName(d), uid('st'));
  const backdrop = document.createElement('div');
  backdrop.className = 'dialog-backdrop';
  const num = (path: string, label: string, value: number | undefined) =>
    `<div class="row"><label>${label}</label><input type="number" inputmode="numeric" min="0" data-st="${path}" value="${value ?? ''}" /></div>`;
  const profileSelect = (key: 'post' | 'beam' | 'arm' | 'brace', label: string) => {
    const now = t[key];
    const group = (kind: string, title: string) =>
      `<optgroup label="${title}">${PROFILES.filter((p) => p.kind === kind)
        .map((p) => `<option value="${p.name}"${p.name === now ? ' selected' : ''}>${p.name} · ${p.kgm} kg/m</option>`)
        .join('')}</optgroup>`;
    return `<div class="row"><label>${label}</label><select data-st="${key}">${group('UPN', 'U channel (UPN)')}${group('RHS', 'RHS / SHS')}${group('L', 'Angle (L)')}</select></div>`;
  };
  // A plate, or none: the member welded to steel already there (his ask,
  // 2026-11-16), and where the plate sits, moved off its middle.
  const plateRows = (key: 'basePlate' | 'topPlate' | 'wallPlate', label: string, none: string, shiftHint: string) => {
    const p = t[key];
    const cell = (f: string, hint: string, v: number, min = '0') => `<label class="st-cell"><span>${hint}</span><input type="number" inputmode="numeric"${min ? ` min="${min}"` : ''} data-st="${key}.${f}" value="${v}" /></label>`;
    return `<div class="st-plate"><div class="row"><label>${label}</label><select data-st-plate="${key}"><option value="1"${p ? ' selected' : ''}>Plate</option><option value="0"${p ? '' : ' selected'}>${none}</option></select></div>${
      p
        ? `<div class="st-cells">${cell('w', 'Width', p.w)}${cell('l', 'Length', p.l)}${cell('t', 'Thick', p.t)}${cell('hole', 'Hole Ø', p.hole)}${key === 'topPlate' ? '' : cell('edge', 'Hole from edge', p.edge)}</div>
           <div class="st-cells st-shift">${cell('shift', shiftHint, p.shift ?? 0, '')}</div>`
        : ''
    }</div>`;
  };
  // Which supports on the line are of this type, by the names they carry
  // there (his ask, 2026-11-16: "which support it is, by the names on the plans").
  const marks = supportMarks(d);
  const chosen = new Set(marks.filter((m) => (old ? m.type === t.id : m.id === forComp)).map((m) => m.id));
  const markRows = () =>
    marks.length
      ? `<div class="st-plate"><div class="st-plate-name">Supports on the line of this type</div><div class="st-marks">${marks
          .map((m) => {
            const other = m.type && m.type !== t.id ? d.supportTypes?.find((x) => x.id === m.type)?.name : '';
            return `<label class="st-mark"><input type="checkbox" data-st-mark="${esc(m.id)}"${chosen.has(m.id) ? ' checked' : ''} /> SUPPORT ${esc(m.name)}${other ? ` <span class="st-other">(now ${esc(other)})</span>` : ''}</label>`;
          })
          .join('')}</div></div>`
      : '';
  const weighs = (kg: number) => {
    const n = t.qty ?? (supportUses(d).get(t.id) || 1);
    return `${supportParts(t).length} parts · ${kg.toFixed(1)} kg each · ${n} off = <strong>${(kg * n).toFixed(1)} kg</strong>`;
  };
  const form = () => {
    const m = membersOf(t.shape);
    const kg = supportParts(t).reduce((a, p) => a + p.kg, 0);
    return `
<div class="dialog support-dialog" role="dialog" aria-label="Support type" data-editor="support-type">
  <h3>${old ? `Support type ${esc(t.name)}` : 'New support type'}</h3>
  <div class="st-layout">
    <div class="st-form">
      <div class="row"><label>Name</label><input type="text" data-st="name" value="${esc(t.name)}" /></div>
      <div class="row"><label>Shape</label><select data-st="shape">${SUPPORT_SHAPES.map((sh) => `<option value="${sh.id}"${sh.id === t.shape ? ' selected' : ''}>${sh.name}</option>`).join('')}</select></div>
      <p class="empty-note">${esc(SUPPORT_SHAPES.find((sh) => sh.id === t.shape)?.hint ?? '')}</p>
      <div class="row"><label>Pipe size</label><select data-st="dn">${DN_LIST.map((dn) => `<option value="${dn}"${dn === t.dn ? ' selected' : ''}>${sizeLabel(dn)}</option>`).join('')}</select></div>
      ${m.post ? profileSelect('post', 'Post') : ''}
      ${m.beam ? profileSelect('beam', 'Beam') : ''}
      ${m.arm ? profileSelect('arm', 'Arm') : ''}
      ${m.brace ? profileSelect('brace', 'Brace') : ''}
      ${m.post ? num('height', t.shape === 'HANGER_ARM' ? 'Roof to pipe bottom, mm' : 'Floor to pipe bottom, mm', t.height) : ''}
      ${m.beam ? num('beamLength', 'Beam length, mm', t.beamLength) : ''}
      ${m.arm ? num('armLength', m.post ? 'Arm from the post, mm' : 'Arm from the wall, mm', t.armLength) : ''}
      ${m.arm || m.beam ? num('pipeAt', m.post ? 'Pipe from the post centre, mm' : 'Pipe from the wall, mm', t.pipeAt) : ''}
      ${m.brace ? num('braceDrop', 'Brace foot below the arm, mm', t.braceDrop) + num('braceReach', 'Brace top along the arm, mm', t.braceReach) : ''}
      ${m.base ? (t.shape === 'HANGER_ARM' ? plateRows('basePlate', 'Roof plate (bolted)', 'None — welded to the steel above', 'Off the post centre, mm (+ right)') : plateRows('basePlate', 'Base plate', 'None — welded to existing steel', 'Off the post centre, mm (+ right)')) : ''}${m.top ? plateRows('topPlate', 'Top plate', 'None — the pipe on the post', 'Off the post centre, mm (+ right)') : ''}${m.wall ? plateRows('wallPlate', 'Wall plate', 'None — welded to existing steel', 'Off its place, mm (+ up)') : ''}
      ${gussetCount(t) ? `<div class="st-plate"><div class="row"><label>Rib (gusset)</label><select data-st-gusset><option value="0"${t.gusset ? '' : ' selected'}>None</option><option value="1"${t.gusset ? ' selected' : ''}>Triangle — ${gussetCount(t) === 2 ? 'two, under the beam each side' : 'in the corner of the arm'}</option></select></div>${
        t.gusset
          ? `<div class="st-cells"><label class="st-cell"><span>Leg, mm</span><input type="number" inputmode="numeric" min="10" data-st="gusset.leg" value="${t.gusset.leg}" /></label><label class="st-cell"><span>Thick</span><input type="number" inputmode="numeric" min="1" data-st="gusset.t" value="${t.gusset.t}" /></label></div>`
          : ''
      }</div>` : ''}
      <div class="row"><label>U-bolt</label><select data-st="uBolt"><option value="1"${t.uBolt ? ' selected' : ''}>Yes — M${uBoltRod(t.dn)} DIN 3570</option><option value="0"${t.uBolt ? '' : ' selected'}>No — the pipe rests on it</option></select></div>
      <div class="row"><label>Note</label><input type="text" data-st="note" value="${esc(t.note ?? '')}" placeholder="printed on its detail sheet" /></div>
      <div class="row"><label>Quantity to make</label><input type="number" inputmode="numeric" min="0" step="1" data-st="qty" value="${t.qty ?? ''}" placeholder="as on the line (${supportUses(d).get(t.id) || 1})" /></div>
      <div class="row"><label>Detail sheet No.</label><input type="number" inputmode="numeric" min="0" data-st="sheet" value="${t.sheet ?? ''}" placeholder="its own sheet" /></div>
      ${markRows()}
    </div>
    <div class="st-picture">${supportPreview(t)}<p class="empty-note">${weighs(kg)}</p></div>
  </div>
  <div class="btn-row">
    <button class="btn-line solid" data-confirm>${old ? 'Save' : comp ? 'Make it and give it to this support' : 'Make support type'}</button>
    <button class="btn-line" data-cancel>Cancel</button>
  </div>
</div>`;
  };
  const read = (el: HTMLInputElement | HTMLSelectElement) => {
    const path = el.dataset.st!;
    if (path === 'shape') {
      const fresh = newSupportType(el.value as SupportShape, t.dn, t.name, t.id);
      t = { ...fresh, note: t.note };
      return true;
    }
    if (path === 'dn') {
      t.dn = el.value;
      if (t.topPlate) {
        const rod = uBoltRod(t.dn);
        t.topPlate.hole = rod + 2;
        t.topPlate.w = Math.max(t.topPlate.w, Math.ceil((sizeOf(t.dn).od + 2 * rod + 40) / 10) * 10);
      }
      return true;
    }
    if (path === 'qty') {
      const v = Math.round(Number(el.value));
      t.qty = el.value.trim() && v >= 0 ? v : undefined;
      refreshPicture();
      return false;
    }
    if (path === 'sheet') {
      const v = Math.round(Number(el.value));
      t.sheet = el.value.trim() && v > 0 ? v : undefined;
      return false;
    }
    if (path === 'name') t.name = el.value.trim().toUpperCase() || t.name;
    else if (path === 'note') t.note = el.value.trim() || undefined;
    else if (path === 'uBolt') t.uBolt = el.value === '1';
    else if (path === 'post' || path === 'beam' || path === 'arm' || path === 'brace') t[path] = el.value;
    else if (path.startsWith('gusset.')) {
      const v = Number(el.value);
      if (t.gusset && Number.isFinite(v) && v > 0) t.gusset[path.slice(7) as 'leg' | 't'] = v;
    } else if (path.includes('.')) {
      const [plate, f] = path.split('.') as ['basePlate' | 'topPlate' | 'wallPlate', keyof NonNullable<SupportType['basePlate']>];
      const v = Number(el.value);
      if (t[plate] && Number.isFinite(v) && (v >= 0 || f === 'shift')) t[plate]![f] = v;
    } else {
      const v = Number(el.value);
      if (Number.isFinite(v) && v >= 0) (t as unknown as Record<string, number>)[path] = v;
    }
    return false;
  };
  const draw = () => {
    backdrop.innerHTML = form();
    wireForm();
  };
  const refreshPicture = () => {
    const pic = backdrop.querySelector('.st-picture');
    const kg = supportParts(t).reduce((a, p) => a + p.kg, 0);
    if (pic) pic.innerHTML = `${supportPreview(t)}<p class="empty-note">${weighs(kg)}</p>`;
  };
  const wireForm = () => {
    backdrop.querySelectorAll<HTMLSelectElement>('[data-st-plate]').forEach((el) =>
      el.addEventListener('change', () => {
        const key = el.dataset.stPlate as 'basePlate' | 'topPlate' | 'wallPlate';
        if (el.value === '1') t[key] = defaultPlate(t, key);
        else delete t[key];
        draw();
      }),
    );
    backdrop.querySelector<HTMLSelectElement>('[data-st-gusset]')?.addEventListener('change', (e) => {
      if ((e.target as HTMLSelectElement).value === '1') t.gusset = t.gusset ?? { leg: 100, t: 8 };
      else delete t.gusset;
      draw();
    });
    backdrop.querySelectorAll<HTMLInputElement>('[data-st-mark]').forEach((el) =>
      el.addEventListener('change', () => {
        if (el.checked) chosen.add(el.dataset.stMark!);
        else chosen.delete(el.dataset.stMark!);
      }),
    );
    backdrop.querySelectorAll<HTMLInputElement | HTMLSelectElement>('[data-st]').forEach((el) => {
      el.addEventListener(el.tagName === 'SELECT' ? 'change' : 'input', () => {
        if (read(el) || el.tagName === 'SELECT') draw();
        else refreshPicture();
      });
    });
    backdrop.querySelector('[data-confirm]')?.addEventListener('click', () => {
      backdrop.querySelectorAll<HTMLInputElement>('input[data-st]').forEach((el) => read(el));
      const name = t.name;
      if ((state.drawing.supportTypes ?? []).some((x) => x.name === name && x.id !== t.id)) {
        host.notify(`There is a support type ${name} already — give this one another name.`);
        return;
      }
      backdrop.remove();
      host.edit(old ? `Support type ${name}` : `New support type ${name}`, (dr) => {
        const list = (dr.supportTypes ??= []);
        const at = list.findIndex((x) => x.id === t.id);
        if (at >= 0) list[at] = t;
        else list.push(t);
        // The supports ticked are of this type; one unticked that was, is no longer.
        for (const r of dr.runs)
          for (const c of r.inline) {
            if (chosen.has(c.id) || c.id === forComp) c.supportType = t.id;
            else if (c.supportType === t.id && marks.some((m) => m.id === c.id)) delete c.supportType;
          }
      });
    });
    backdrop.querySelector('[data-cancel]')?.addEventListener('click', () => {
      backdrop.remove();
      host.touch();
    });
  };
  backdrop.addEventListener('click', (event) => {
    if (event.target === backdrop) {
      backdrop.remove();
      host.touch();
    }
  });
  document.body.appendChild(backdrop);
  draw();
}

function elbow45Dialog(ask: { ways: Axis[]; dn: string }): Promise<{ turn: Axis; length: number } | null> {
  return new Promise((resolve) => {
    const backdrop = document.createElement('div');
    backdrop.className = 'dialog-backdrop';
    const pick = ask.ways.find((w) => w !== 'U' && w !== 'D') ?? ask.ways[0];
    backdrop.innerHTML = `
<div class="dialog" role="dialog" aria-label="45° elbow" data-editor="elbow45">
  <h3>45° elbow on ${sizeLabel(ask.dn)}</h3>
  <div class="row"><label>Turns toward</label><select data-f="e45-turn">${ask.ways.map((w) => `<option value="${w}"${w === pick ? ' selected' : ''}>${AXIS_NAMES[w]}</option>`).join('')}</select></div>
  <div class="row"><label>Pipe at 45°, mm</label><input type="number" inputmode="numeric" min="1" data-f="e45-length" value="500" /></div>
  <p class="empty-note" data-f="e45-offset"></p>
  <div class="btn-row">
    <button class="btn-line solid" data-confirm>Place 45° elbow</button>
    <button class="btn-line" data-cancel>Cancel</button>
  </div>
</div>`;
    document.body.appendChild(backdrop);
    const lengthEl = backdrop.querySelector<HTMLInputElement>('[data-f="e45-length"]')!;
    const offsetEl = backdrop.querySelector<HTMLElement>('[data-f="e45-offset"]')!;
    const showOffset = () => {
      const len = Number(lengthEl.value);
      const leg = len > 0 ? Math.round(len * Math.SQRT1_2 * 10) / 10 : 0;
      offsetEl.textContent = len > 0 ? `Centre to centre ${len}: it goes ${leg} on and ${leg} across. Draw on from its end the way the line went for the second 45° of an offset.` : 'Type the length of the pipe at 45°.';
    };
    showOffset();
    lengthEl.addEventListener('input', showOffset);
    const close = (answer: { turn: Axis; length: number } | null) => {
      backdrop.remove();
      resolve(answer);
    };
    backdrop.querySelector('[data-confirm]')?.addEventListener('click', () => {
      const length = Number(lengthEl.value);
      if (!(length > 0)) return;
      close({ turn: backdrop.querySelector<HTMLSelectElement>('[data-f="e45-turn"]')!.value as Axis, length });
    });
    backdrop.querySelector('[data-cancel]')?.addEventListener('click', () => close(null));
    backdrop.addEventListener('click', (event) => {
      if (event.target === backdrop) close(null);
    });
  });
}

function oletDialog(ask: OletAsk): Promise<OletChoice | null> {
  return new Promise((resolve) => {
    const backdrop = document.createElement('div');
    backdrop.className = 'dialog-backdrop';
    const same = (a: Axis, b: Axis | null) => b !== null && (a === b || AXIS_VECTOR[a].e === -AXIS_VECTOR[b].e && AXIS_VECTOR[a].n === -AXIS_VECTOR[b].n && AXIS_VECTOR[a].u === -AXIS_VECTOR[b].u);
    const dirs = AXES.filter((axis) => !same(axis, ask.along) && !(ask.taken ?? []).includes(axis));
    const pick = dirs.includes('U') ? 'U' : dirs[0];
    const at = DN_LIST.indexOf(ask.header);
    const tee = ask.kind === 'tee';
    // A tee is equal unless a smaller branch is picked; an olet's branch is
    // a size down unless said otherwise.
    const small = tee ? ask.header : DN_LIST[Math.max(0, at - 1)] ?? ask.header;
    const name = tee ? 'Tee' : ask.half ? 'Half coupling' : ask.joint === 'SW' ? 'Sockolet' : ask.joint === 'THD' ? 'Threadolet' : 'Weldolet';
    const sizes = tee ? DN_LIST.filter((dn) => DN_LIST.indexOf(dn) <= at) : DN_LIST;
    backdrop.innerHTML = `
<div class="dialog" role="dialog" aria-label="${tee ? 'Tee' : 'Olet'}" data-editor="${tee ? 'tee' : 'olet'}">
  <h3>${name} on ${sizeLabel(ask.header)}</h3>
  <div class="row"><label>Branch size</label><select data-f="olet-dn">${sizes.map((dn) => `<option value="${dn}"${dn === small ? ' selected' : ''}>${sizeLabel(dn)}${tee ? (dn === ask.header ? ' — equal tee' : ' — reducing tee') : ''}</option>`).join('')}</select></div>
  ${tee ? '' : `<div class="row"><label>Branch goes</label><select data-f="olet-dir">${dirs.map((axis) => `<option value="${axis}"${axis === pick ? ' selected' : ''}>${AXIS_NAMES[axis]}</option>`).join('')}</select></div>`}
  <p class="empty-note">${
    tee
      ? 'An equal tee at the header\'s size, or a reducing tee with a smaller branch. Then tap where the branch goes; it is drawn at that size.'
      : 'The olet rides on the header, which keeps its full length. Type the dimension up to it to place it; draw the branch from it whenever you like, at the branch size.'
  }</p>
  <div class="btn-row">
    <button class="btn-line solid" data-confirm>${tee ? 'Place tee' : ask.half ? 'Place half coupling' : 'Place olet'}</button>
    <button class="btn-line" data-cancel>Cancel</button>
  </div>
</div>`;
    document.body.appendChild(backdrop);
    const close = (answer: OletChoice | null) => {
      backdrop.remove();
      resolve(answer);
    };
    backdrop.querySelector('[data-confirm]')?.addEventListener('click', () =>
      close({
        dn: backdrop.querySelector<HTMLSelectElement>('[data-f="olet-dn"]')!.value,
        dir: (backdrop.querySelector<HTMLSelectElement>('[data-f="olet-dir"]')?.value as Axis | undefined) ?? pick,
      }),
    );
    backdrop.querySelector('[data-cancel]')?.addEventListener('click', () => close(null));
    backdrop.addEventListener('click', (event) => {
      if (event.target === backdrop) close(null);
    });
  });
}

/** Full-screen overlay used to show something the page cannot hand over as a file. */
function openOverlay(title: string, body: string, wide = false): HTMLElement {
  const backdrop = document.createElement('div');
  backdrop.className = 'dialog-backdrop';
  backdrop.innerHTML = `<div class="dialog${wide ? ' wide' : ''}" role="dialog" aria-label="${title}">
  <h3>${title}</h3>
  ${body}
  <div class="btn-row"><button class="btn-line" data-close>Close</button></div>
</div>`;
  document.body.appendChild(backdrop);
  const close = () => backdrop.remove();
  backdrop.addEventListener('click', (event) => {
    if (event.target === backdrop || (event.target as HTMLElement).hasAttribute('data-close')) close();
  });
  return backdrop;
}

/**
 * Copies text to the clipboard. Where the clipboard is unavailable — some
 * embedded viewers withhold it — the text is shown ready to select instead, so
 * there is always a way to get the drawing out.
 */
async function copyText(text: string, label: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    host.notify(`${label} copied to the clipboard`);
    return;
  } catch {
    const overlay = openOverlay(
      label,
      `<p>Your browser would not let the page reach the clipboard. Select all of this and copy it.</p>
       <textarea class="command" readonly style="min-height:240px"></textarea>`,
      true,
    );
    const area = overlay.querySelector('textarea');
    if (area) {
      area.value = text;
      area.focus();
      area.select();
    }
  }
}

/**
 * The claude.ai artifact viewer refuses downloads a page starts for itself and
 * offers a mediated `downloads` capability instead. It is absent everywhere
 * else, including when the file is opened straight from disk, so the ordinary
 * anchor download stays as the fallback.
 */
interface SaveCapability {
  save(request: { filename: string; data: Blob }): Promise<{ status: string }>;
}

let savePromise: Promise<SaveCapability | null> | null = null;

function saveCapability(): Promise<SaveCapability | null> {
  if (!savePromise) {
    const claude = (window as unknown as { claude?: { use?(name: string): Promise<unknown> } }).claude;
    savePromise = claude?.use
      ? claude.use('downloads').then((c) => (c as SaveCapability | null) ?? null, () => null)
      : Promise.resolve(null);
  }
  return savePromise;
}

async function saveFile(blob: Blob, filename: string): Promise<void> {
  const downloads = await saveCapability();
  if (downloads) {
    try {
      await downloads.save({ filename, data: blob });
      return;
    } catch (error) {
      const code = (error as { code?: string } | null)?.code;
      // The viewer simply said no; nothing failed and nothing needs saying.
      if (code === 'declined') return;
      if (code === 'rate_limited') {
        host.notify('A save is already waiting for you — finish that one first.');
        return;
      }
      host.notify('That file could not be saved here. Use View sheet or the copy buttons instead.');
      return;
    }
  }
  triggerDownload(blob, filename);
}

function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/* ---------------------------------------------------------------- drive */

let driveBusy = false;

/** Syncs the library with Google Drive and says what moved. */
async function runDriveSync(): Promise<void> {
  if (driveBusy) return;
  if (!driveStatus().connected) {
    host.notify('Sign in to Google Drive first.');
    render();
    return;
  }
  driveBusy = true;
  keepNow();
  hoverMessage = 'syncing with Google Drive…';
  renderHud();
  try {
    const result = await syncDrive();
    const parts = [
      result.up ? `${result.up} up` : '',
      result.down ? `${result.down} down` : '',
      result.removed ? `${result.removed} removed` : '',
      result.gone.length ? `${result.gone.length} removed on the other device` : '',
    ].filter(Boolean);
    host.notify(parts.length ? `Drive: ${parts.join(', ')}.` : 'Drive: everything was already the same.');
    // The sheet on screen was removed on the other device: it goes here too.
    if (state.drawing.id && result.gone.includes(state.drawing.id)) clearRemovedSheet();
    // The sheet on screen came back newer from Drive: show that one.
    else if (state.drawing.id && result.downloaded.includes(state.drawing.id)) {
      const entry = loadLibrary().find((e) => e.id === state.drawing.id);
      if (entry) {
        undoStack.push(snapshot());
        redoStack.length = 0;
        takeUp(entry.drawing);
      }
    }
    // A sheet removed on the other device leaves no gap here either.
    renumberKept();
    // A sheet before this one may have come down changed: count on from it.
    recompute();
  } catch (err) {
    host.notify(err instanceof Error ? err.message : 'Google Drive could not be reached.');
  } finally {
    driveBusy = false;
    hoverMessage = null;
    render();
  }
}

/* -------------------------------------------------------------- storage */

function persist(): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state.drawing));
  } catch {
    // Storage can be unavailable or full; the drawing is still exportable.
  }
  // The library follows a moment later, so a run of quick edits writes it once.
  if (keepTimer) clearTimeout(keepTimer);
  keepTimer = setTimeout(keepNow, 800);
  // And the folder a little after that, when one is connected.
  if (folderTimer) clearTimeout(folderTimer);
  if (folderStatus().connected) folderTimer = setTimeout(() => void runFolderSync(true), 2500);
}

let folderTimer: ReturnType<typeof setTimeout> | null = null;
let folderBusy = false;

/**
 * Syncs the library with the folder on this computer. Quiet (after edits,
 * at start) it says nothing unless a sheet came in from the folder.
 */
async function runFolderSync(quiet = false): Promise<void> {
  if (folderBusy || !folderStatus().connected) return;
  folderBusy = true;
  keepNow();
  let downloaded = false;
  try {
    const result = await syncFolder();
    downloaded = result.down > 0;
    const parts = [
      result.up ? `${result.up} written` : '',
      result.down ? `${result.down} read in` : '',
      result.removed ? `${result.removed} removed` : '',
    ].filter(Boolean);
    if (!quiet || downloaded || result.removed) host.notify(parts.length ? `Folder: ${parts.join(', ')}.` : 'Folder: everything was already the same.');
    // The sheet on screen changed in the folder: show that copy.
    if (state.drawing.id && result.downloaded.includes(state.drawing.id)) {
      const entry = loadLibrary().find((e) => e.id === state.drawing.id);
      if (entry) {
        undoStack.push(snapshot());
        redoStack.length = 0;
        takeUp(entry.drawing);
      }
    }
    if (downloaded || result.removed) {
      renumberKept();
      recompute();
    }
  } catch (err) {
    host.notify(`The folder could not be reached (${err instanceof Error ? err.message : 'unknown'}).`);
  } finally {
    folderBusy = false;
    if (!quiet || downloaded) render();
  }
}

let keepTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * Numbers the kept sheets of a project (or of every project) 1…n of n
 * again, and brings the sheet on screen into line with its kept copy.
 */
function renumberKept(project?: string): void {
  keepNow();
  const changed = renumberSheets(project);
  if (!state.drawing.id || !changed.includes(state.drawing.id)) return;
  const kept = loadLibrary().find((e) => e.id === state.drawing.id)?.drawing;
  if (!kept) return;
  state.drawing.meta.sheet = kept.meta.sheet;
  for (const node of state.drawing.nodes) {
    const note = kept.nodes.find((n) => n.id === node.id)?.terminal?.note;
    if (node.terminal && note) node.terminal.note = note;
  }
  recompute();
  persist();
}

/**
 * Copy area (his ask, 2026-11-25: "a box like Move area that copies, then
 * paste even on another sheet"): the points given, with the pipes between
 * them, kept on this device for Paste on any sheet.
 */
function copyPoints(ids: string[]): void {
  const clip = ids.length > 0 ? copyArea(state.drawing, new Set(ids)) : null;
  render();
  if (!clip) {
    host.notify(ids.length > 0 ? 'No pipe lies wholly in the box: draw it round both ends of what to copy.' : 'Nothing in the box.');
    return;
  }
  if (!saveClip(clip)) {
    host.notify('Could not keep the copy: the device storage is full.');
    return;
  }
  render();
  host.notify(`Copied ${clip.runs.length} pipe${clip.runs.length === 1 ? '' : 's'}. Paste on any sheet: pick an open end first to join it there.`);
}

/** Paste: onto the picked open end, else beside the drawing, held in a box to drag. */
function pasteClipboard(): void {
  const clip = loadClip();
  if (!clip) {
    host.notify('Nothing copied yet: Copy area first.');
    return;
  }
  const sel = state.selection;
  const onto = sel?.kind === 'node' && state.analysis.nodeInfo.get(sel.id)?.degree === 1 ? sel.id : null;
  if (canvas.drawingFrom) stopDrawing();
  let result: PasteResult = { ids: [] };
  host.edit('Paste', (d) => {
    result = pasteClip(d, clip, onto);
  });
  if (result.refused) {
    // Refused before anything was put in: the undo step taken goes.
    undoStack.pop();
    render();
    host.notify(result.refused);
    return;
  }
  const ids = result.ids.filter((id) => state.drawing.nodes.some((n) => n.id === id));
  canvas.area = ids.length > 0 ? ids : null;
  state.selection = null;
  render();
  host.notify(onto ? `Pasted onto the picked end, joined. Drag inside the box to move it, or Done.` : `Pasted beside the drawing: drag inside the box to move it into place, then Done.`);
}

/**
 * Puts a sheet on screen; one not in the library whose number its project
 * already holds goes back in its place (`putBackAt`).
 */
function openInPlace(parsed: Drawing): { project: string; k: number; goesOnTo: number[] } | null {
  keepNow();
  undoStack.push(snapshot());
  const putBack = putBackAt(parsed);
  if (putBack) makeRoomAfter(putBack.project, putBack.k - 1);
  takeUp(parsed);
  if (putBack) {
    keepNow();
    mendFromPutBack(putBack.project, putBack.k, putBack.goesOnTo);
    renumberKept(putBack.project);
  }
  return putBack;
}

/**
 * A sheet removed lately put back (his ask, 2026-11-25: "add undo of a
 * removal"): under a new id, in its place in its project, on screen.
 */
function putBackSheet(binId: string): void {
  const entry = takeFromBin(binId);
  if (!entry) {
    host.notify('That sheet is no longer kept here.');
    return;
  }
  const drawing = entry.drawing;
  // Its own id stays removed for good (Drive and the other device lose
  // it); taken up, it gets a new one.
  markRemoved([entry.id]);
  const putBack = openInPlace(drawing);
  if (!putBack && drawing.meta.project) renumberKept(drawing.meta.project);
  lastRemoved = null;
  const project = drawing.meta.project || 'the drawing';
  host.notify(putBack ? `Put back as sheet ${putBack.k} of ${project}.` : `Put back: ${project}, sheet ${state.drawing.meta.sheet || '1 of 1'}.`);
  const drive = driveStatus();
  if (folderStatus().connected) void runFolderSync();
  if (drive.connected) void runDriveSync();
}

/**
 * A sheet file opened that is not in the library (a removed sheet comes
 * back under a new id) and whose number another sheet of its project now
 * holds goes back in its place: the sheets from that number on move up
 * one. His INBAR sheet 1, removed by mistake, 2026-11-24: opened again it
 * sorted after the sheet that had become 1.
 */
function putBackAt(parsed: Drawing): { project: string; k: number; goesOnTo: number[] } | null {
  const project = parsed.meta?.project || '';
  if (!project || !parsed.meta?.sheet) return null;
  const library = loadLibrary();
  if (parsed.id && !isRemoved(parsed.id) && library.some((e) => e.id === parsed.id)) return null;
  const k = sheetNumber(parsed.meta.sheet);
  const taken = library.some((e) => (e.drawing.meta.project || '') === project && e.id !== state.drawing.id && sheetNumber(e.drawing.meta.sheet) === k);
  const onScreen = (state.drawing.meta.project || '') === project && state.drawing.runs.length > 0 && sheetNumber(state.drawing.meta.sheet) === k;
  if (!taken && !onScreen) return null;
  const goesOnTo: number[] = [];
  for (const node of parsed.nodes) {
    const m = node.terminal?.note?.match(/CONT\. ON SH\.(\d+)/);
    if (m) goesOnTo.push(Number(m[1]));
  }
  return { project, k, goesOnTo };
}

/** Puts the drawing on screen in the library now, if it is worth keeping. */
function keepNow(): void {
  if (keepTimer) clearTimeout(keepTimer);
  keepTimer = null;
  if (!state.drawing.id) state.drawing.id = uid('d');
  if (worthKeeping(state.drawing)) upsertDrawing(state.drawing);
}

/**
 * The sheet on screen was removed: an empty one takes its place, the logo
 * and pipe settings kept, so nothing on screen puts the sheet back.
 */
function clearRemovedSheet(): void {
  if (keepTimer) clearTimeout(keepTimer);
  keepTimer = null;
  const kept = state.drawing;
  const fresh = emptyDrawing();
  fresh.id = uid('d');
  undoStack.length = 0;
  redoStack.length = 0;
  takeUp({ ...fresh, options: { ...kept.options }, meta: { ...fresh.meta, logo: kept.meta.logo, drawnBy: kept.meta.drawnBy } });
}

/** Puts a drawing on screen in place of the one there. */
function takeUp(drawing: Drawing): void {
  replaceDrawing({ ...emptyDrawing(), ...drawing });
  // A file of a removed sheet opened again is a new sheet, kept as such.
  if (!state.drawing.id || isRemoved(state.drawing.id)) state.drawing.id = uid('d');
  state.selection = null;
  state.preview = null;
  hoverMessage = null;
  canvas.setAnchor(null);
  state.commandState = initialCommandState(state.currentDn, state.currentSchedule);
  recompute();
  persist();
  render();
  fitView();
}

/**
 * Ends the sheet on screen at a pipe and moves all beyond it to a new
 * sheet right after it (his ask, 2026-10-19: "I draw it all on one sheet,
 * then mark where the first sheet ends; the rest goes to a new sheet, and
 * on that one I mark again"). The sheets after it move up one, their
 * continuation notes with them; the new sheet opens, to be cut again.
 */
function splitSheetHere(runId: string): void {
  const project = state.drawing.meta.project || '';
  if (!project) {
    host.notify('Name the project in the Title tab first: its sheets are numbered together.');
    return;
  }
  const run = state.drawing.runs.find((r) => r.id === runId);
  if (!run) return;
  const sel = state.selection;
  const tapped = sel?.kind === 'run' && sel.id === runId && sel.at ? runOffsetAtPaper(state.drawing, state.analysis, run, sel.at) : null;
  const at = sheetCutSpot(state.drawing, run, tapped);
  if (at === null) {
    host.notify('No bare pipe there to end the sheet on: pick a pipe with a length of pipe in it.');
    return;
  }
  const done = cutSheet(project, runId, at);
  if (typeof done === 'string') {
    host.notify(done);
    return;
  }
  host.notify(`Sheet ${done.here} ends at the cut (CONT. ON SH.${done.here + 1}); the rest is sheet ${done.here + 1} of ${done.total}, open now.`);
}

/**
 * The sheet on screen cut at a pipe, `at` mm along it: the start side kept
 * ending "CONT. ON SH.k+1", the rest a new sheet k+1 after it, open now.
 * Says why not, else which sheet it was and how many there are now.
 */
function cutSheet(project: string, runId: string, at: number): { here: number; total: number; rest: string } | string {
  const here = sheetNumber(state.drawing.meta.sheet);
  const trial = splitSheet(state.drawing, runId, at, here);
  if (typeof trial === 'string') return trial;
  // Room for it first: the sheets after this one move up one.
  keepNow();
  makeRoomAfter(project, here);
  const kept = loadLibrary().find((e) => e.id === state.drawing.id)?.drawing;
  const base = kept ? (JSON.parse(JSON.stringify(kept)) as Drawing) : state.drawing;
  const split = splitSheet(base, runId, at, here);
  if (typeof split === 'string') return split;
  const total = loadLibrary().filter((e) => (e.drawing.meta.project || '') === project).length + 1;
  split.keep.meta = { ...split.keep.meta, sheet: `${here} of ${total}` };
  split.rest.meta = { ...split.rest.meta, sheet: `${here + 1} of ${total}`, notes: undefined, stamp: split.keep.meta.stamp };
  host.edit('End the sheet here', (d) => {
    for (const key of Object.keys(d) as (keyof Drawing)[]) delete (d as Partial<Drawing>)[key];
    Object.assign(d, split.keep);
  });
  keepNow();
  upsertDrawing(split.rest);
  // The sheets its ends go on to carry on from the new sheet now.
  const onward = [...split.rest.nodes.map((n) => n.terminal?.note ?? ''), ...split.rest.nodes.flatMap((n) => (n.olets ?? []).map((m) => m.note ?? ''))];
  for (const note of onward) {
    const to = note.match(/CONT\.?\s*ON\s*SH\.?\s*(\d+)/i);
    if (to) retargetFrom(project, Number(to[1]), here, here + 1);
  }
  renumberProject(project, total);
  renumberKept(project);
  // On to the new sheet, to be cut again if need be.
  undoStack.push(snapshot());
  redoStack.length = 0;
  takeUp(split.rest);
  canvas.setAnchor(null);
  state.selection = null;
  recompute();
  render();
  return { here, total, rest: state.drawing.id ?? '' };
}

/**
 * The weld numbers put in order along the flow of the gas (his ask,
 * 2026-10-26): the point picked is where the gas comes in, the route is
 * walked from it (`drawing.routeStart`, read by `routeOrder`), so weld 1
 * is the one nearest it and the numbers run on along the line, then down
 * each branch as it is passed. Numbers typed by hand would break the
 * order: they are numbered afresh, once he agrees. Null goes back to the
 * line's own start.
 */
async function numberFrom(nodeId: string | null): Promise<void> {
  const typed = Object.values(state.drawing.weldOverrides ?? {}).filter((o) => (o.number ?? '').trim() !== '').length;
  if (typed > 0) {
    const ok = await confirmDialog(
      'Number the welds along the flow',
      `${nodeId ? 'Weld 1 goes to the weld nearest the point picked' : 'The numbers go back to the line\'s own start'}, and the rest run on along the flow. The ${typed} number${typed === 1 ? '' : 's'} typed by hand ${typed === 1 ? 'is' : 'are'} numbered afresh too.`,
      'Number afresh',
    );
    if (!ok) return;
  }
  host.edit(nodeId ? 'Weld numbers along the flow' : 'Weld numbers from the line\'s start', (d) => {
    d.routeStart = nodeId ?? undefined;
    for (const o of Object.values(d.weldOverrides ?? {})) {
      delete o.number;
      delete o.alone;
    }
  });
  const first = state.analysis.welds.find((w) => !w.skipped)?.number;
  host.notify(nodeId ? `Welds numbered along the flow from the point picked${first ? `: ${first} is the one nearest it` : ''}.` : 'Welds numbered from the line\'s own start again.');
}

/** What a division into sheets undoes to: the project's sheets as they were. */
const DIVIDE_UNDO_KEY = 'iso-draw.divide.v1';
interface DivideUndo {
  project: string;
  /** The sheet that was on screen. */
  onScreen: string;
  sheets: Drawing[];
  /** The sheets the division made. */
  made: string[];
}

function divideUndo(): DivideUndo | null {
  try {
    const parsed = JSON.parse(localStorage.getItem(DIVIDE_UNDO_KEY) ?? 'null') as DivideUndo | null;
    return parsed && Array.isArray(parsed.sheets) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Where the line on screen could end its sheet: spots on bare pipe along
 * the main line, from the line's start (as `splitSheet` reckons it) to its
 * far end, in that order. What hangs off the main line before a spot stays
 * with the start side.
 */
function mainLineCuts(drawing: Drawing): { runId: string; at: number }[] {
  const start = drawing.nodes.find((n) => n.id === drawing.routeStart) ?? drawing.nodes.find((n) => /FROM/i.test(n.terminal?.note ?? '')) ?? drawing.nodes[0];
  if (!start) return [];
  const out: { runId: string; at: number }[] = [];
  const used = new Set<string>();
  let node = start.id;
  let inbound: { e: number; n: number; u: number } | null = null;
  const pos = (id: string) => drawing.nodes.find((n) => n.id === id)!.pos;
  for (let guard = 0; guard < 2000; guard += 1) {
    const open = drawing.runs.filter((r) => !used.has(r.id) && (r.from === node || r.to === node));
    if (open.length === 0) break;
    const way = (r: Run) => {
      const a = pos(node);
      const b = pos(r.from === node ? r.to : r.from);
      const l = Math.hypot(b.e - a.e, b.n - a.n, b.u - a.u) || 1;
      return { e: (b.e - a.e) / l, n: (b.n - a.n) / l, u: (b.u - a.u) / l };
    };
    const run = (inbound && open.find((r) => { const d = way(r); return d.e * inbound!.e + d.n * inbound!.n + d.u * inbound!.u > 0.999; })) || open[0];
    used.add(run.id);
    const forward = run.from === node;
    const total = runLength(drawing, run);
    const items = run.inline.filter((c) => !isMark(c.kind)).sort((x, y) => x.offset - y.offset);
    const gaps: [number, number][] = [];
    let cursor = 0;
    for (const comp of items) {
      const half = itemHalf(drawing, run, comp);
      if (comp.offset - half > cursor) gaps.push([cursor, comp.offset - half]);
      cursor = Math.max(cursor, comp.offset + half);
    }
    if (total > cursor) gaps.push([cursor, total]);
    const spots = gaps.filter(([a, b]) => b - a > 60).map(([a, b]) => Math.round((a + b) / 2));
    for (const at of forward ? spots : spots.reverse()) out.push({ runId: run.id, at });
    inbound = way(run);
    node = forward ? run.to : run.from;
  }
  return out;
}

/** Whether a drawing reads clearly on its printed sheet. */
function readsClearly(drawing: Drawing): boolean {
  return sheetLegibility(drawing, analyse(drawing)).clear;
}

/**
 * Divides the drawing on screen into as few sheets as read clearly (his
 * ask, 2026-10-26: "a button that divides the drawing into sheets so each
 * sheet is seen clearly, as few sheets as possible, and a way back if the
 * division does not suit me"). Along the main line, each sheet is ended as
 * far on as it still reads clearly (`sheetLegibility`: its lists fit the
 * column, its lettering is not crowded), found by halving the spots on
 * bare pipe, and cut there as End the sheet here does; the rest is weighed
 * up again. The project's sheets as they were are kept for Undo division.
 */
async function divideIntoSheets(): Promise<void> {
  const project = state.drawing.meta.project || '';
  if (!project) {
    host.notify('Name the project in the Title tab first: its sheets are numbered together.');
    return;
  }
  if (readsClearly(state.drawing)) {
    host.notify('This sheet reads clearly as it is: no need to divide it.');
    return;
  }
  host.notify('Dividing into sheets…');
  await new Promise((r) => setTimeout(r, 30));
  keepNow();
  const before: DivideUndo = {
    project,
    onScreen: state.drawing.id ?? '',
    sheets: loadLibrary()
      .filter((e) => (e.drawing.meta.project || '') === project)
      .map((e) => JSON.parse(JSON.stringify(e.drawing)) as Drawing),
    made: [],
  };
  const first = state.drawing.id ?? '';
  let crowded = false;
  for (let guard = 0; guard < 30; guard += 1) {
    if (readsClearly(state.drawing)) break;
    const here = sheetNumber(state.drawing.meta.sheet);
    const cuts = mainLineCuts(state.drawing).filter((c) => typeof splitSheet(state.drawing, c.runId, c.at, here) !== 'string');
    if (cuts.length === 0) {
      crowded = true;
      break;
    }
    // The furthest spot whose start side still reads clearly.
    let lo = 0;
    let hi = cuts.length - 1;
    let best = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const trial = splitSheet(state.drawing, cuts[mid].runId, cuts[mid].at, here);
      if (typeof trial !== 'string' && readsClearly(trial.keep)) {
        best = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    if (best < 0) {
      // Not even the first piece reads clearly on its own: cut there anyway, so the rest can.
      best = 0;
      crowded = true;
    }
    const done = cutSheet(project, cuts[best].runId, cuts[best].at);
    if (typeof done === 'string') break;
    before.made.push(done.rest);
  }
  if (before.made.length === 0) {
    host.notify('The line cannot be divided along its main line: there is no bare pipe to end a sheet on.');
    return;
  }
  try {
    localStorage.setItem(DIVIDE_UNDO_KEY, JSON.stringify(before));
  } catch {
    // Too big to keep: the division stands, with no way back but by hand.
  }
  const sheets = before.made.length + 1;
  const firstSheet = loadLibrary().find((e) => e.id === first)?.drawing;
  if (firstSheet) takeUp(JSON.parse(JSON.stringify(firstSheet)) as Drawing);
  render();
  host.notify(
    `Divided into ${sheets} sheets, each ending CONT. ON the next${crowded ? ' (one piece still reads tight on its own)' : ''}. Not right? Undo division in the Projects tab puts the sheets back as they were.`,
  );
}

/** Puts the project's sheets back as they were before the division. */
async function undoDivision(): Promise<void> {
  const saved = divideUndo();
  if (!saved) return;
  const ok = await confirmDialog('Undo division', `Put the sheets of ${saved.project} back as they were before the division? Changes made to them since are lost.`, 'Put back');
  if (!ok) return;
  for (const id of saved.made) removeDrawing(id, false);
  for (const sheet of saved.sheets) upsertDrawing(sheet);
  localStorage.removeItem(DIVIDE_UNDO_KEY);
  const back = saved.sheets.find((d) => d.id === saved.onScreen);
  undoStack.length = 0;
  redoStack.length = 0;
  if (back) takeUp(JSON.parse(JSON.stringify(back)) as Drawing);
  render();
  host.notify(`The sheets of ${saved.project} are back as they were before the division.`);
  // The sheets it made go from Drive and the folder too.
  if (folderStatus().connected) void runFolderSync();
  if (driveStatus().connected) void runDriveSync();
}

/**
 * The next sheet of the project on screen. The title block, logo and pipe
 * settings carry over and the sheet count moves on across every sheet of
 * the project. Picked on an open end, that end is marked "CONT. ON SH.n"
 * and the new sheet starts from a point marked "CONT. FROM SH.k", the way
 * the sheets say where a line goes on.
 */
function newSheetInProject(): void {
  const prev = state.drawing;
  const project = prev.meta.project || '';
  const prevNo = sheetNumber(prev.meta.sheet);
  const picked = state.selection?.kind === 'node' ? state.selection.id : null;
  const pickedEnd = picked && state.analysis.nodeInfo.get(picked)?.degree === 1 ? picked : null;
  // The line goes on at the size it leaves this sheet at (his complaint,
  // 2026-09-26: the next sheet started at the toolbar's size instead).
  const leaving = pickedEnd ? prev.runs.find((r) => r.from === pickedEnd || r.to === pickedEnd) : undefined;

  // This sheet first: kept, with the continuation marked on it.
  keepNow();
  const siblings = loadLibrary().filter((e) => (e.drawing.meta.project || '') === project);
  const total = Math.max(siblings.length, prevNo) + 1;
  const nextNo = total;
  if (pickedEnd) {
    host.edit('Mark continuation', (d) => {
      const node = d.nodes.find((n) => n.id === pickedEnd);
      if (node) node.terminal = { kind: 'CONTINUATION', note: `CONT. ON SH.${nextNo}` };
    });
  }
  keepNow();
  renumberProject(project, total);

  undoStack.push(snapshot());
  redoStack.length = 0;
  const fresh = emptyDrawing();
  fresh.id = uid('d');
  fresh.options = { ...prev.options };
  fresh.meta = {
    ...fresh.meta,
    logo: prev.meta.logo,
    project: prev.meta.project,
    lineNumber: prev.meta.lineNumber,
    drawingNo: prev.meta.drawingNo,
    drawnBy: prev.meta.drawnBy,
    revision: prev.meta.revision,
    weldCode: prev.meta.weldCode,
    sheet: `${nextNo} of ${total}`,
  };
  // The project's support types go on with it (PS-1 is the same support on every sheet).
  if (prev.supportTypes?.length) fresh.supportTypes = JSON.parse(JSON.stringify(prev.supportTypes));
  // The point the line comes in at, marked as continuing from the sheet before.
  const startId = uid('n');
  fresh.nodes.push({
    id: startId,
    pos: { e: 0, n: 0, u: 0 },
    terminal: { kind: 'CONTINUATION', note: `CONT. FROM SH.${prevNo}`, ...(leaving ? { dn: leaving.dn, schedule: leaving.schedule } : {}) },
  });
  if (leaving) {
    state.currentDn = leaving.dn;
    state.currentSchedule = leaving.schedule;
  }
  takeUp(fresh);
  refreshSizeSelects();
  canvas.setAnchor(startId);
  state.selection = { kind: 'node', id: startId };
  state.commandState.currentNode = startId;
  render();
  host.notify(`Sheet ${nextNo} of ${total} — tap where the line goes on.`);
}

function loadStored(): Drawing | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Drawing;
    if (!parsed || !Array.isArray(parsed.nodes) || !Array.isArray(parsed.runs)) return null;
    // Removed (here, or on the other device): an empty sheet instead.
    if (parsed.id && isRemoved(parsed.id)) {
      const fresh = emptyDrawing();
      return { ...fresh, options: { ...fresh.options, ...parsed.options }, meta: { ...fresh.meta, logo: parsed.meta?.logo, drawnBy: parsed.meta?.drawnBy } };
    }
    return { ...emptyDrawing(), ...parsed };
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------- shortcuts */

window.addEventListener('keydown', (event) => {
  const target = event.target as HTMLElement | null;
  const typing = target && (/^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName) || target.isContentEditable);

  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
    event.preventDefault();
    if (event.shiftKey) redo();
    else undo();
    return;
  }
  if (typing) return;

  if (event.key === 'Escape') {
    state.measureFrom = null;
    state.joinFrom = null;
    canvas.circleMode = false;
    canvas.areaMode = false;
    canvas.area = null;
    state.replacing = null;
    viewMenuEl.classList.remove('open');
    canvas.setAnchor(null);
    state.preview = null;
    hoverMessage = null;
    host.select(null);
  } else if (event.key === 'f' || event.key === 'F') {
    fitView();
  } else if (event.key === 'w' || event.key === 'W') {
    setLayout('wide', !appEl.classList.contains('wide'));
  } else if (event.key === 'Delete' || event.key === 'Backspace') {
    if (!state.selection) return;
    event.preventDefault();
    deleteSelection();
  }
});

/** Removes whatever is selected: a run, a point and its runs, or an item. */
/** An olet point with no branch drawn yet: only the olet is there to remove. */
function oletAlone(nodeId: string): boolean {
  const node = state.drawing.nodes.find((n) => n.id === nodeId);
  return !!node && oletMarks(node).length > 0 && state.analysis.nodeInfo.get(nodeId)?.degree === 2;
}

/** The length of pipe picked in a run that holds items, if one is. */
function pickedPiece(): PipeStretchPart[] | null {
  const sel = state.selection;
  if (sel?.kind !== 'run' || !sel.at) return null;
  const run = state.drawing.runs.find((r) => r.id === sel.id);
  if (!run) return null;
  const at = runOffsetAtPaper(state.drawing, state.analysis, run, sel.at);
  return at === null ? null : pipeStretchAt(state.drawing, state.analysis, run, at);
}

/**
 * Takes the picked length of pipe out, so what is either side of it meets
 * with no pipe between (his DESHANIM sheet, 2026-10-21: "delete this pipe so
 * the reducer is welded straight to the flange"). Returns whether one was.
 */
function closePickedPiece(): boolean {
  const piece = pickedPiece();
  if (!piece) return false;
  if (!closePipeStretch(JSON.parse(JSON.stringify(state.drawing)), piece)) {
    host.notify('That length of pipe cannot come out here.');
    return true;
  }
  host.edit('Delete pipe', (d) => {
    closePipeStretch(d, piece);
  });
  host.select(null);
  host.notify('That length of pipe is gone: the items either side meet with no pipe, one weld between them.');
  return true;
}

function deleteSelection(): void {
  const sel = state.selection;
  if (!sel || sel.kind === 'weld') return;
  if (closePickedPiece()) return;
  // A flanged joint: the pair of flanges goes and the pipe is joined
  // straight through, rather than the point and its runs.
  const flanged = sel.kind === 'node' && !!state.drawing.nodes.find((n) => n.id === sel.id)?.flange;
  // An olet with no branch: only the olet goes, and the header runs on whole.
  const olet = sel.kind === 'node' && oletAlone(sel.id);
  // A plain point along a line just goes, and the pipe runs on through.
  const plain = sel.kind === 'node' && isPlainPoint(state.drawing, sel.id);
  // A coupling goes, and the pipe runs on through as one.
  const coupling = sel.kind === 'node' && isCouplingPoint(state.drawing, sel.id);
  const union = coupling && !!state.drawing.nodes.find((n) => n.id === sel.id)?.union;
  const half = olet && !!state.drawing.nodes.find((n) => n.id === sel.id)?.halfCoupling;
  host.edit(flanged ? 'Remove flanges' : half ? 'Remove half coupling' : olet ? 'Remove olet' : union ? 'Remove union' : coupling ? 'Remove coupling' : plain ? 'Remove point' : 'Delete', (d) => {
    if (sel.kind === 'run') deleteRunGroup(d, state.analysis, sel.id);
    else if (sel.kind === 'equipment') removeEquipment(d, sel.id);
    else if (sel.kind === 'circle') {
      d.circles = (d.circles ?? []).filter((c) => c.id !== sel.id);
      if (d.circles.length === 0) d.circles = undefined;
      if (d.itemOverrides) delete d.itemOverrides[`cn:${sel.id}`];
    } else if (sel.kind === 'node' && flanged) removeFlangeJoint(d, sel.id);
    else if (sel.kind === 'node' && olet) removeOlet(d, sel.id);
    else if (sel.kind === 'node') deletePoint(d, sel.id);
    else removeComponent(d, sel.id);
  });
  if (flanged) host.notify('Flanges removed; the pipe runs straight through.');
  if (olet) host.notify('Olet removed; the header runs on whole.');
  if (plain) host.notify('Point removed; the pipe runs straight through.');
  if (coupling) host.notify('Coupling removed; the pipe runs straight through.');
  if (sel.kind === 'node') canvas.setAnchor(null);
  state.preview = null;
  host.select(null);
}

/* --------------------------------------------------------------- sample */

const SAMPLE = `3"
STD
ORIGIN 0 0 0
LABEL N1
END FLG
E 2400
+BALL 600
N 1800
MARK tee
U 1200
E 1500
END FLG
GOTO tee
E 1200
+BALLAIR 50%
END CONT`;

document.addEventListener('click', (event) => {
  const target = event.target as HTMLElement | null;
  if (target?.dataset.a === 'load-sample') {
    host.applyCommands(SAMPLE);
    state.tab = 'route';
    render();
  }
});

/* ----------------------------------------------------------------- start */

snapSelect.value = String(state.drawing.options.snap);
jointSelect.value = state.drawing.options.joint ?? 'BW';
refreshSizeSelects();
// Back from Google's sign-in page: the token is in the address, so take
// it and sync straight away, in the Projects tab where it was asked for.
const signedIn = finishDriveSignIn();
if (signedIn) state.tab = 'projects';
// Sheets kept with a gap in their numbers (one removed before this was
// done) are numbered again.
renumberKept();
// The weld counts run on from the project's sheets as they are now, not
// as they were when this sheet was last saved.
recompute();
render();
fitView();
if (signedIn || driveStatus().connected) void runDriveSync();
// The folder kept from before: synced at once when the browser still allows
// it; otherwise the Projects tab offers to allow it again.
void restoreFolder().then((access) => {
  if (access === 'granted') void runFolderSync(true);
  else if (access === 'prompt') render();
});
