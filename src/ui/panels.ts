import type { Axis, CircleNote, ComponentKind, EndType, Equipment, FittingKind, FlangeKind, JointType, TerminalKind } from '../model/types';
import type { Host, TabId } from './types';
import { headerTakenOff, COMPONENT_LABEL, DEFAULT_LOGO, ROOT_GAP, TERMINAL_LABEL, fittingLabel, fmtMm, isCoupling, isMark, isReducer, isSupport, isValve, oletLabel, oletLegs, oletMarks, pipeNetAt, reducerName, resolveEnds, suggestWeldCode, runGroupIds, valveOpenSide, itemAtEnd, endDn } from '../model/drawing';
import { COMMAND_HELP } from '../model/commands';
import { DN_LIST, SIZE_LABELS, defaultValveEnds, schedulesFor, sizeLabel } from '../model/pipe-data';
import { AXES, AXIS_VECTOR, axisBetween } from '../model/iso';
import { loadBin, projectsOf, sheetNumber } from '../model/library';
import { applyChainDimension, applyReducer, setFlangeStd, elbowTurns, turnElbow, freeDimensions, offersAutoCoupling, resetDrawnLength, setAutoCoupling, wantsAutoCoupling, deletePoint, isCouplingPoint, isPlainPoint, removeComponent, removeEquipment, removeFlangeJoint, removeOlet, runLength, setGroupLength, setLastFlange, deleteRunGroup, DASHED_NOTE, setLineSize, setRunDashed, setRunDirect, setRunLength, setTerminal, setEndSize, splitRun, addStockWelds } from '../model/edit';
import { setDriveClientId } from '../model/drive';
import { reducerPreview } from './reducer-preview';
import { SUPPORT_SHAPES, supportMarks, supportMaterial, supportParts, supportQty, supportSchedule, supportSheetGroups, supportUses, SUPPORT_BILL_MIN_KG, type SupportShape } from '../model/supports';

const supportShapeName = (shape: SupportShape) => SUPPORT_SHAPES.find((x) => x.id === shape)?.name ?? shape;
import { SHEET_STAMPS, sheetStamp } from '../render/sheet';

const TABS: { id: TabId; label: string }[] = [
  { id: 'route', label: 'Route' },
  { id: 'command', label: 'Command' },
  { id: 'items', label: 'Items' },
  { id: 'welds', label: 'Welds' },
  { id: 'supports', label: 'Supports' },
  { id: 'title', label: 'Title' },
  { id: 'projects', label: 'Projects' },
];

const TERMINALS: TerminalKind[] = ['OPEN', 'FLG_WN', 'FLG_SO', 'FLG_SW', 'FLG_THD', 'FLG_LAP', 'FLG_BLIND', 'CAP', 'TRANSITION', 'CONTINUATION', 'EQUIPMENT'];
const FITTINGS: FittingKind[] = ['ELBOW_90', 'ELBOW_45', 'BEND', 'TEE', 'TEE_REDUCING', 'CROSS', 'OLET', 'MITRE'];
const JOINTS: JointType[] = ['BW', 'SW', 'THD'];
const FLANGE_KINDS: FlangeKind[] = ['FLG_WN', 'FLG_SO', 'FLG_SW', 'FLG_THD', 'FLG_LAP'];
const JOINT_LABEL: Record<string, string> = {
  BW: 'Butt weld',
  SW: 'Socket weld',
  THD: 'Threaded',
};
const END_TYPES: EndType[] = ['BW', 'SW', 'THD', 'FLG', 'PLAIN'];
const COMPONENT_KINDS = (Object.keys(COMPONENT_LABEL) as ComponentKind[]).filter((k) => k !== 'TRANSITION');

/** What a valve can be replaced by (his ask, 2026-09-27): kind, and ends when not its own. */
const VALVE_CHOICES = ['BALL', 'BALL_ACT', 'BALL|SW', 'BALL|THD', 'GATE', 'GLOBE', 'CHECK', 'BUTTERFLY', 'PLUG', 'REGULATOR', 'FILTER', 'METER', 'RELIEF'];
const REDUCER_CHOICES = ['RED_CONC', 'RED_ECC'];
const choiceLabel = (value: string): string => {
  const [kind, ends] = value.split('|');
  const name = COMPONENT_LABEL[kind] ?? kind;
  return ends === 'SW' ? `${name}, socket weld ends` : ends === 'THD' ? `${name}, threaded ends` : name;
};

export function esc(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function options(values: string[], selected: string, labels?: Record<string, string>): string {
  return values
    .map(
      (v) =>
        `<option value="${esc(v)}"${v === selected ? ' selected' : ''}>${esc(labels?.[v] ?? v)}</option>`,
    )
    .join('');
}

function mm(value: number): string {
  return Math.round(value).toLocaleString('en-GB');
}

export function renderTabs(nav: HTMLElement, host: Host): void {
  nav.innerHTML = TABS.map(
    (t) => `<button data-tab="${t.id}"${host.state.tab === t.id ? ' class="active"' : ''}>${t.label}</button>`,
  ).join('');
  nav.querySelectorAll<HTMLButtonElement>('button').forEach((b) => {
    b.addEventListener('click', () => host.setTab(b.dataset.tab as TabId));
  });
}

/* ------------------------------------------------------------------ route */

function runDirection(host: Host, runId: string): string {
  const { drawing } = host.state;
  const run = drawing.runs.find((r) => r.id === runId);
  if (!run) return '—';
  const a = drawing.nodes.find((n) => n.id === run.from);
  const b = drawing.nodes.find((n) => n.id === run.to);
  if (!a || !b) return '—';
  return axisBetween(a.pos, b.pos) ?? 'SKEW';
}

function runProperties(host: Host, runId: string): string {
  const { drawing, analysis } = host.state;
  const run = drawing.runs.find((r) => r.id === runId);
  if (!run) return '';
  // A header through olets is one pipe: its length end to end, cut summed.
  const group = runGroupIds(analysis, run.id);
  const header = group.length > 1 ? analysis.chainOfRun.get(run.id) : undefined;
  const centre = header ? header.total : (analysis.runLengths.get(run.id)?.centre ?? 0);
  const cut = group.reduce((sum, id) => sum + (analysis.runLengths.get(id)?.cut ?? 0), 0);
  const oletCount = header?.olets.length ?? 0;
  return `
<div class="section" data-editor="run" data-id="${run.id}">
  <h3>${header ? `Header — ${runDirection(host, run.id)}, one pipe with ${oletCount} olet${oletCount === 1 ? '' : 's'} on it` : `Run — ${runDirection(host, run.id)}`}</h3>
  <div class="row"><label>Length</label><input type="number" data-f="length" step="1" min="1" value="${Math.round(centre)}" /></div>
  <div class="row"><label>Size</label><select data-f="dn">${options(DN_LIST, run.dn, SIZE_LABELS)}</select></div>
  <div class="row"><label>Schedule</label><select data-f="schedule">${options(schedulesFor(run.dn), run.schedule)}</select></div>
  <div class="row"><label>Line</label><select data-f="dashed">${options(['solid', 'dashed'], run.dashed ? 'dashed' : 'solid', { solid: 'Solid — pipe on this sheet', dashed: 'Dashed — continued on the next sheet' })}</select></div>
  <div class="row"><label>Note</label><input type="text" data-f="note" value="${esc(run.note ?? '')}" placeholder="${run.dashed ? 'CONT. ON NEXT SHEET' : 'optional, drawn beside the pipe'}" /></div>
  ${offersAutoCoupling(run) ? `<div class="row"><label>Couplings</label><select data-f="autocpl">${options(['auto', 'none'], wantsAutoCoupling(run) ? 'auto' : 'none', { auto: 'One every 6 m of pipe', none: 'None put in by the app' })}</select></div>` : ''}
  <div class="row"><label>Dimension</label><select data-f="nodim">${options(['show', 'hide'], run.noDim || (header && headerTakenOff(drawing, header)) ? 'hide' : 'show')}</select></div>
  ${freeDimensions(drawing, analysis, run.id)
    .map(
      (f) =>
        `<div class="row"><label>Free piece</label><button class="btn-line" data-a="dim-again" data-key="${esc(f.key)}" title="Its dimension was deleted: it gives when a dimension beside it is typed">${mm(f.length)} — dimension it again</button></div>`,
    )
    .join('')}
  ${header ? '' : `<div class="row"><label>Pipe</label><select data-f="direct">${options(['pipe', 'touch'], run.direct ? 'touch' : 'pipe', { pipe: 'A pipe between the fittings', touch: 'None — fittings joined directly' })}</select></div>`}
  <p class="empty-note">Cut length after take-outs: <strong>${mm(cut)} mm</strong>${header ? '. The olets ride on it: place each by its own dimension from the header\'s start, or a hand dimension from the olet to any point on the header.' : ''}</p>
  <div class="btn-row">
    ${header ? '' : '<button class="btn-line" data-a="split">Split in half</button>'}
    ${drawing.options.schematic && group.some((id) => drawing.runs.find((r) => r.id === id)?.visual !== undefined) ? '<button class="btn-line" data-a="drawn-reset" title="Not to scale: clear the drawn length set by hand or left by a stretch">Redraw at its own length</button>' : ''}
    <button class="btn-line" data-a="split-sheet" title="Cut this pipe where you tapped it: this sheet ends there, everything after it goes to a new sheet right after this one">End the sheet here — the rest to sheet ${sheetNumber(drawing.meta.sheet) + 1}</button>
    <button class="btn-line danger" data-a="delete-run">${header ? 'Delete this header' : 'Delete pipe — this length only'}</button>
  </div>
</div>`;
}

/** What "automatic" means for a point's joint: its line's, or the drawing's. */
function autoJointLabel(host: Host, nodeId: string): string {
  const inherited = host.state.analysis.inheritedJoint.get(nodeId);
  if (inherited) {
    const olet = host.state.analysis.nodeInfo.get(inherited.from)?.node;
    return `Automatic — ${JOINT_LABEL[inherited.joint] ?? inherited.joint}, as its line from the ${olet ? oletLabel(olet.joint ?? inherited.joint, !!olet.halfCoupling).toLowerCase() : 'olet'}`;
  }
  return `Drawing default (${JOINT_LABEL[host.state.drawing.options.joint] ?? 'butt weld'})`;
}

/**
 * For a point the line runs straight through — a tee, an olet, a flange, a
 * plain joint — the two lengths either side of it. Setting one slides the
 * point and the other takes up the difference, which is how something put
 * into a drawn line is placed where it belongs.
 */
function alongLine(host: Host, nodeId: string): string {
  const { drawing, analysis } = host.state;
  const info = analysis.nodeInfo.get(nodeId);
  if (!info) return '';
  for (let i = 0; i < info.legs.length; i += 1) {
    for (let j = i + 1; j < info.legs.length; j += 1) {
      const a = info.legs[i];
      const b = info.legs[j];
      if (a.e * b.e + a.n * b.n + a.u * b.u > -0.999) continue;
      const back = info.runs[i];
      const on = info.runs[j];
      const len = (r: import('../model/types').Run) => Math.round(analysis.runLengths.get(r.id)?.centre ?? runLength(drawing, r));
      return `
  <div class="row"><label>Before</label><input type="number" data-slide="${back.id}" data-node="${nodeId}" step="1" min="1" value="${len(back)}" /></div>
  <div class="row"><label>After</label><input type="number" data-slide="${on.id}" data-node="${nodeId}" step="1" min="1" value="${len(on)}" /></div>`;
    }
  }
  return '';
}

/**
 * An olet's place on its header, typed from the header's start: it may go
 * past the other olets there (his Strauss sheet, 2026-09-28: "can the 3"
 * branch go under the 2" one"), its branch with it.
 */
function oletAlongHeader(host: Host, nodeId: string): string {
  const { drawing, analysis } = host.state;
  const chain = analysis.chains.find((c) => c.olets.some((o) => o.nodeId === nodeId));
  const along = chain?.olets.find((o) => o.nodeId === nodeId)?.along;
  const a = chain && drawing.nodes.find((n) => n.id === chain.from);
  const b = chain && drawing.nodes.find((n) => n.id === chain.to);
  if (!chain || along === undefined || !a || !b) return '';
  const end: Record<string, string> = { U: 'bottom', D: 'top', E: 'west', W: 'east', N: 'south', S: 'north' };
  const axis = axisBetween(a.pos, b.pos);
  return `<div class="row"><label>On the header</label><input type="number" data-f="olet-along" step="1" min="1" value="${Math.round(along)}" title="From its ${axis ? end[axis] : 'first'} end; it may pass the other olets" /></div>
  <p class="empty-note">mm from the header's ${axis ? end[axis] : 'first'} end (${Math.round(chain.total)} long). Type a place past another olet to move this one there, branch and all.</p>`;
}

/**
 * An elbow rolled about the leg that stays (his HAM-LET sheet 2,
 * 2026-10-18): which way the line after it goes, everything beyond turning
 * with it.
 */
function elbowTurnRow(host: Host, nodeId: string, fitting: string): string {
  // A tee's branch turns the same way about its header (his ask, 2026-10-26).
  const tee = fitting === 'TEE' || fitting === 'TEE_REDUCING';
  if (!tee && fitting !== 'ELBOW_90' && fitting !== 'ELBOW_45' && fitting !== 'BEND' && fitting !== 'MITRE') return '';
  const turns = elbowTurns(host.state.drawing, nodeId);
  if (!turns) return '';
  return `<div class="row"><label>${tee ? 'Branch goes' : 'Line after it goes'}</label><select data-f="elbow-turn">${turns
    .map((t) => `<option value="${t.steps}"${t.steps === 0 ? ' selected' : ''}>${esc(t.label)}${t.steps === 0 ? ' (as now)' : ''}</option>`)
    .join('')}</select></div>`;
}

function nodeProperties(host: Host, nodeId: string): string {
  const { drawing, analysis } = host.state;
  const node = drawing.nodes.find((n) => n.id === nodeId);
  if (!node) return '';
  const info = analysis.nodeInfo.get(nodeId);
  const isEnd = (info?.degree ?? 0) <= 1;
  const fitting = info?.fitting ?? 'NONE';

  const isOlet = fitting === 'OLET';
  // Olets placed but not yet drawn from: each has its branch size and way.
  const pendingOlets = isOlet && info ? oletLegs(info)?.pending ?? [] : [];
  const pendingOlet = pendingOlets.length > 0;
  const oletAlone = pendingOlet && (info?.degree ?? 0) === 2;
  const nodeJoint = node.joint ?? host.state.drawing.options.joint;
  const straight = fitting === 'NONE' && (info?.degree ?? 0) === 2;
  const flanged = straight && !!node.flange;
  const heading = isOlet
    ? oletLabel(nodeJoint, !!node.halfCoupling)
    : flanged
      ? `flanged joint — ${COMPONENT_LABEL[node.flange!] ?? node.flange}`
      : fitting === 'NONE'
        ? isEnd
          ? node.terminal && !['OPEN', 'CONTINUATION', 'EQUIPMENT'].includes(node.terminal.kind)
            ? `line end — ${TERMINAL_LABEL[node.terminal.kind] ?? node.terminal.kind}`
            : 'line end'
          : 'joint'
        : fittingLabel(fitting);

  return `
<div class="section" data-editor="node" data-id="${node.id}">
  <h3>Point — ${esc(heading)}</h3>
  <div class="row"><label>Label</label><input type="text" data-f="label" value="${esc(node.label ?? '')}" placeholder="e.g. N1" /></div>
  <div class="row"><label>East</label><input type="number" data-f="e" step="1" value="${Math.round(node.pos.e)}" /></div>
  <div class="row"><label>North</label><input type="number" data-f="n" step="1" value="${Math.round(node.pos.n)}" /></div>
  <div class="row"><label>Up</label><input type="number" data-f="u" step="1" value="${Math.round(node.pos.u)}" /></div>
  ${
    isEnd
      ? `<div class="row"><label>End type</label><select data-f="terminal">${options(TERMINALS, node.terminal?.kind ?? 'OPEN', TERMINAL_LABEL)}</select></div>
         ${node.terminal?.kind.startsWith('FLG_') ? flangeStdRow(host, node.terminal.std) : ''}
         ${endSizeRow(host, nodeId)}
         <div class="row"><label>End note</label><input type="text" data-f="termnote" value="${esc(node.terminal?.note ?? '')}" placeholder="e.g. TO V-101 N3" /></div>`
      : `<div class="row"><label>Fitting</label><select data-f="fitting">${options(['auto', ...FITTINGS], node.fittingOverride ?? 'auto', { auto: `Automatic (${fittingLabel(fitting) || 'none'})` })}</select></div>`
  }
  ${elbowTurnRow(host, nodeId, fitting)}
  ${
    straight
      ? `<div class="row"><label>Flange</label><select data-f="flange">${options(['none', ...FLANGE_KINDS], node.flange ?? 'none', { ...COMPONENT_LABEL, none: 'None — welded through' })}</select></div>` +
        (node.flange ? flangeStdRow(host, node.flangeStd) : '')
      : ''
  }
  ${alongLine(host, nodeId)}
  ${isOlet ? oletAlongHeader(host, nodeId) : ''}
  ${pendingOlets
    .map(
      (mark, k) => `<div class="row"><label>${pendingOlets.length > 1 ? `Olet ${k + 1} size` : 'Branch size'}</label><select data-olet-dn="${mark.markIndex}">${options(DN_LIST, mark.dn, SIZE_LABELS)}</select></div>
         <div class="row"><label>${pendingOlets.length > 1 ? `Olet ${k + 1} goes` : 'Branch goes'}</label><select data-olet-dir="${mark.markIndex}">${options(AXES.filter((axis) => !axisAlong(host, nodeId, axis)), mark.dir, AXIS_NAMES)}</select></div>
         <div class="row"><label>${pendingOlets.length > 1 ? `Olet ${k + 1} goes on, sheet` : 'Goes on, sheet'}</label><input type="number" inputmode="numeric" min="1" data-olet-sheet="${mark.markIndex}" value="${mark.note?.match(/SH\.?\s*(\d+)/i)?.[1] ?? ''}" placeholder="none" /></div>`,
    )
    .join('')}
  ${
    isOlet
      ? node.halfCoupling
        ? `<div class="row"><label>Ends</label><select data-f="joint">${options(['THD', 'SW'], nodeJoint, { THD: 'Threaded (NPT)', SW: 'Socket weld' })}</select></div>`
        : `<div class="row"><label>Olet type</label><select data-f="joint">${options(JOINTS, nodeJoint, { BW: 'Weldolet', SW: 'Sockolet', THD: 'Threadolet' })}</select></div>`
      : flanged
        ? ''
        : `<div class="row"><label>Joint</label><select data-f="joint">${options(['auto', ...JOINTS], node.joint ?? 'auto', { ...JOINT_LABEL, auto: autoJointLabel(host, nodeId) })}</select></div>`
  }
  <p class="empty-note">${
    pendingOlet
      ? 'The olet rides on the header, which keeps its full length. Drag it along the line, or type the dimension up to it. Draw the branch from it whenever you like, at the branch size.'
      : isOlet
      ? 'The header keeps its full length — an olet is welded to its wall, not cut into it.'
      : flanged
        ? 'The pipe stops at the flange faces here: each side is its own piece, with its own flange, weld and cut length. Drag the joint along the line to move it.'
      : `Drag from this point on the drawing to route a new run. ${
          (info?.degree ?? 0) >= 2 ? 'Routing from a point that already has two runs creates a tee.' : ''
        }`
  }</p>
  <div class="btn-row">
    <button class="btn-line solid" data-a="draw-from">${pendingOlet ? 'Draw the branch from here' : 'Draw from here'}</button>
    ${balloonButtons(host, [`node:${nodeId}`, `term:${nodeId}`, ...drawing.runs.filter((r) => r.from === nodeId || r.to === nodeId).map((r) => `flg:${nodeId}:${r.id}`)])}
    ${node.flange ? '<button class="btn-line danger" data-a="remove-flanges">Remove both flanges — join the pipe straight</button>' : ''}
    <button class="btn-line" data-a="measure-from">Dimension from here</button>
    ${(info?.degree ?? 0) > 0 ? `<button class="btn-line" data-a="route-start" title="The gas comes in here: weld 1 is the one nearest this point, and the numbers run on along the flow">${drawing.routeStart === nodeId ? 'Weld 1 starts here ✓' : 'Weld 1 starts here'}</button>` : ''}
    ${isEnd && (info?.degree ?? 0) === 1 ? '<button class="btn-line" data-a="join-from">Join to another end</button>' : ''}
    ${oletAlone ? `<button class="btn-line danger" data-a="remove-olet">Remove ${node.halfCoupling ? 'half coupling' : 'olet'} — the header runs on whole</button>` : isCouplingPoint(drawing, nodeId) ? `<button class="btn-line danger" data-a="delete-node">Remove ${drawing.nodes.find((n) => n.id === nodeId)?.union ? 'union' : 'coupling'} — the pipe runs straight through</button>` : isPlainPoint(drawing, nodeId) ? '<button class="btn-line danger" data-a="delete-node">Remove point — the pipe runs straight through</button>' : '<button class="btn-line danger" data-a="delete-node">Delete point and its runs</button>'}
  </div>
</div>`;
}

/**
 * Which standard a flange is made to, ASA or DIN (his ask, 2026-11-15):
 * its own, or as the sheet (the Flanges switch in the palette).
 */
function flangeStdRow(host: Host, own: 'ASA' | 'DIN' | undefined): string {
  const sheet = host.state.drawing.options.flangeStd ?? 'ASA';
  // Short: a long option widens the panel, and the drawing shifts under the pen.
  const name = { ASA: 'ASA 150', DIN: 'DIN PN16' };
  return `<div class="row"><label>Standard</label><select data-f="flange-std" title="ASA 150 is ASME B16.5 class 150; DIN PN16 is DIN 2633 / EN 1092-1">${options(['auto', 'ASA', 'DIN'], own ?? 'auto', {
    auto: `Sheet's (${sheet})`,
    ...name,
  })}</select></div>`;
}

/**
 * The size of a flange, cap or blind on a line's end (his DESHANIM sheet,
 * 2026-10-21: "let me pick the flange and change its diameter"): its pipe's
 * size, or the end of the reducer welded straight to it.
 */
function endSizeRow(host: Host, nodeId: string): string {
  const { drawing } = host.state;
  const node = drawing.nodes.find((n) => n.id === nodeId);
  const runs = drawing.runs.filter((r) => r.from === nodeId || r.to === nodeId);
  const kind = node?.terminal?.kind;
  if (!kind || kind === 'OPEN' || kind === 'CONTINUATION' || kind === 'EQUIPMENT' || runs.length !== 1) return '';
  const run = runs[0];
  const meets = itemAtEnd(drawing, run, run.from === nodeId);
  const dn = endDn(drawing, run, run.from === nodeId);
  const what = (TERMINAL_LABEL[kind] ?? kind).toLowerCase();
  return `<div class="row"><label>Size</label><select data-f="end-dn">${options(DN_LIST, dn, SIZE_LABELS)}</select></div>
    <p class="empty-note">${meets && isReducer(meets.comp.kind) ? `The ${what} is welded straight to the reducer: its end changes with it.` : meets ? `The ${what} is the size of the item welded to it.` : `The ${what} is its pipe's size: the line changes with it, up to the next branch or reducer.`}</p>`;
}

function componentProperties(host: Host, compId: string): string {
  const { drawing } = host.state;
  const run = drawing.runs.find((r) => r.inline.some((c) => c.id === compId));
  const comp = run?.inline.find((c) => c.id === compId);
  if (!run || !comp) return '';
  const total = runLength(drawing, run);
  const reducer = isReducer(comp.kind);
  // A mark on the line has no size or ends of its own: it is where it is.
  const mark = isMark(comp.kind);

  return `
<div class="section" data-editor="component" data-id="${comp.id}">
  <h3>${esc(reducer ? reducerName(comp, run.dn) : COMPONENT_LABEL[comp.kind] ?? comp.kind)}</h3>
  ${
    isValve(comp.kind) || reducer
      ? `<div class="row"><label>Replace with</label><select data-f="replace">${(() => {
          const choices = reducer ? REDUCER_CHOICES : VALVE_CHOICES;
          const now = comp.ends === 'SW' || comp.ends === 'THD' ? `${comp.kind}|${comp.ends}` : comp.kind;
          const list = choices.includes(now) ? choices : [now, ...choices];
          return options(list, now, Object.fromEntries(list.map((v) => [v, choiceLabel(v)])));
        })()}</select></div>`
      : `<div class="row"><label>Type</label><select data-f="kind">${options(COMPONENT_KINDS, comp.kind, COMPONENT_LABEL)}</select></div>`
  }
  <div class="row"><label>From start</label><input type="number" data-f="offset" step="1" min="0" max="${Math.round(total)}" value="${Math.round(comp.offset)}" /></div>
  <div class="row"><label>To end</label><input type="number" data-f="toend" step="1" min="0" max="${Math.round(total)}" value="${Math.round(total - comp.offset)}" /></div>
  ${mark || reducer ? '' : `<div class="row"><label>Size</label><select data-f="dn">${options(DN_LIST, comp.dn ?? run.dn, SIZE_LABELS)}</select></div>`}
  ${
    reducer
      ? `<div class="row"><label>Large end</label><select data-f="red-large">${options(DN_LIST, comp.dn ?? run.dn, SIZE_LABELS)}</select></div>
         <div class="row"><label>Small end</label><select data-f="red-small">${options(DN_LIST, comp.dn2 ?? comp.dn ?? run.dn, SIZE_LABELS)}</select></div>
         <div class="row red-row"><div data-red-preview>${reducerPreview(comp.kind as 'RED_CONC' | 'RED_ECC', comp.dn ?? run.dn, comp.dn2 ?? comp.dn ?? run.dn, !comp.flip, 'RUN START', 'RUN END')}</div><button class="btn-line" type="button" data-a="red-flip" data-flip="${comp.flip ? '1' : ''}">Flip</button></div>`
      : ''
  }
  ${
    comp.kind === 'TRANSITION'
      ? `<div class="row"><label>Steel side</label><select data-f="flip">${options(['end', 'start'], comp.flip ? 'start' : 'end', { end: 'Towards the end of the run', start: 'Towards the start of the run' })}</select></div>`
      : comp.kind === 'REGULATOR'
        ? `<div class="row"><label>Flow</label><select data-f="flip">${options(['end', 'start'], comp.flip ? 'start' : 'end', { end: 'Towards the end of the run', start: 'Towards the start of the run' })}</select></div>
           <p class="empty-note">The sensing line goes to the pipe downstream, the way the line flows.</p>`
      : comp.kind === 'GROUND'
        ? `<div class="row"><label>AG side</label><select data-f="flip">${options(['end', 'start'], comp.flip ? 'start' : 'end', { end: 'As drawn (up a riser, else towards the end)', start: 'The other way' })}</select></div>`
        : ''
  }
  ${
    valveOpenSide(drawing, run, comp) !== null
      ? `<div class="row"><label>Last flange</label><select data-f="last-flange">${options(['flange', 'none', 'blind'], comp.lastFlange ?? 'flange', {
          flange: 'Its flange',
          none: 'None — flange taken off',
          blind: 'Blind on the valve',
        })}</select></div>`
      : ''
  }
  ${isValve(comp.kind) && resolveEnds(comp.kind, comp.dn ?? run.dn, comp.ends, drawing.options.joint ?? 'BW') === 'FLG' ? flangeStdRow(host, comp.flangeStd) : ''}
  ${mark || isCoupling(comp.kind) ? '' : `<div class="row"><label>Ends</label><select data-f="ends">${options(['auto', ...END_TYPES], comp.ends ?? 'auto', {
    auto: isValve(comp.kind)
      ? `By size (${defaultValveEnds(comp.dn ?? run.dn) === 'FLG' ? 'flanged' : 'threaded'})`
      : `Drawing default (${host.state.drawing.options.joint})`,
    FLG: 'Flanged',
    BW: 'Butt weld',
    SW: 'Socket weld',
    THD: 'Threaded',
    PLAIN: 'Plain',
  })}</select></div>`}
  ${
    comp.kind === 'GROUND'
      ? ''
      : `<div class="row"><label>${isSupport(comp.kind) ? 'Number' : 'Tag'}</label><input type="text" data-f="tag" value="${esc(comp.tag ?? '')}" placeholder="${isSupport(comp.kind) ? 'numbered along the line; or e.g. A' : 'e.g. HV-101'}" /></div>` +
        (isSupport(comp.kind)
          ? `<div class="row"><label>Type</label><select data-f="support-type">
              <option value="">None — a mark only</option>
              ${(host.state.drawing.supportTypes ?? []).map((t) => `<option value="${esc(t.id)}"${comp.supportType === t.id ? ' selected' : ''}>${esc(t.name)} — ${esc(supportShapeName(t.shape))}</option>`).join('')}
              <option value="new">New type…</option>
            </select></div>` +
            (comp.supportType ? `<div class="btn-row"><button class="btn-line" data-a="support-type-edit">Edit ${esc(host.state.drawing.supportTypes?.find((t) => t.id === comp.supportType)?.name ?? 'type')}</button></div>` : '') +
            `<div class="row"><label>Detail</label><input type="text" data-f="note" value="${esc(comp.note ?? '')}" placeholder="e.g. L50 — typed on the drawing too" /></div>`
          : '')
  }
  <p class="empty-note">Measured ${mm(comp.offset)} mm from the start of a ${mm(total)} mm run.${
    isValve(comp.kind)
      ? ` Valves come flanged over 1" and threaded at 1" and under; this one is ${
          resolveEnds(comp.kind, comp.dn ?? run.dn, comp.ends, host.state.drawing.options.joint) === 'FLG'
            ? 'flanged, so it is drawn and counted with a pair of weld neck flanges'
            : 'threaded, so it takes no welds'
        }.`
      : ''
  }</p>
  <div class="btn-row">
    ${balloonButtons(host, [`comp:${comp.id}`])}
    <button class="btn-line danger" data-a="delete-component">Remove</button>
  </div>
</div>`;
}

function runList(host: Host): string {
  const { drawing, analysis, selection } = host.state;
  if (drawing.runs.length === 0) {
    return `<div class="section"><h3>Runs</h3><p class="empty-note">No runs yet. Click the drawing to place the first point, then drag along one of the six isometric directions.</p></div>`;
  }
  // A header through olets is one pipe, so one row.
  const shown = drawing.runs.filter((run) => runGroupIds(analysis, run.id)[0] === run.id);
  const picked = selection?.kind === 'run' ? runGroupIds(analysis, selection.id) : [];
  const rows = shown
    .map((run, i) => {
      const group = runGroupIds(analysis, run.id);
      const centre = group.length > 1 ? (analysis.chainOfRun.get(run.id)?.total ?? 0) : (analysis.runLengths.get(run.id)?.centre ?? 0);
      const cut = group.reduce((sum, id) => sum + (analysis.runLengths.get(id)?.cut ?? 0), 0);
      const selected = picked.includes(run.id);
      return `<tr class="clickable${selected ? ' is-selected' : ''}" data-run-row="${run.id}">
  <td class="num">${i + 1}</td>
  <td>${runDirection(host, run.id)}</td>
  <td>${esc(sizeLabel(run.dn))}</td>
  <td class="len num"><input type="number" step="1" min="1" data-run-len="${run.id}" value="${Math.round(centre)}" /></td>
  <td class="num">${mm(cut)}</td>
</tr>`;
    })
    .join('');

  const total = [...analysis.runLengths.values()].reduce((sum, r) => sum + r.centre, 0);
  return `
<div class="section">
  <h3>Runs</h3>
  <table class="run-list">
    <thead><tr><th class="num">#</th><th>Dir</th><th>Size</th><th class="num">C/C mm</th><th class="num">Cut mm</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>
  <div class="totals"><span>Developed length <strong>${(total / 1000).toFixed(2)} m</strong></span><span>Welds <strong>${analysis.welds.length}</strong></span></div>
</div>`;
}

const AXIS_NAMES: Record<string, string> = { N: 'North', S: 'South', E: 'East', W: 'West', U: 'Up', D: 'Down' };

/** Whether an axis lies along the line through a point (either way). */
function axisAlong(host: Host, nodeId: string, axis: Axis): boolean {
  const info = host.state.analysis.nodeInfo.get(nodeId);
  if (!info) return false;
  const v = AXIS_VECTOR[axis];
  return info.legs.some((leg) => Math.abs(leg.e * v.e + leg.n * v.n + leg.u * v.u) > 0.999);
}

/** A circle note picked: its note, its size, and away with it (his ask, 2026-10-01). */
function circleProperties(host: Host, id: string): string {
  const ring = host.state.drawing.circles?.find((c) => c.id === id);
  if (!ring) return '';
  return `
<div class="section" data-editor="circle" data-id="${ring.id}">
  <h3>Circle note</h3>
  <div class="row"><label>Note</label><input type="text" data-f="text" value="${esc(ring.text)}" placeholder="e.g. CHECK FIT-UP" /></div>
  <div class="row"><label>Size</label><span><button type="button" data-a="circle-smaller">Smaller</button> <button type="button" data-a="circle-bigger">Bigger</button></span></div>
  <p class="empty-note">Drag the ring to move it; drag the handle on its edge to make it bigger or smaller.</p>
  <div class="row"><button type="button" class="danger" data-a="circle-remove">Remove the circle</button></div>
</div>`;
}

function equipmentProperties(host: Host, id: string): string {
  const box = host.state.drawing.equipment?.find((q) => q.id === id);
  if (!box) return '';
  return `
<div class="section" data-editor="equipment" data-id="${box.id}">
  <h3>Equipment — ${esc(box.name || 'unnamed')}</h3>
  <div class="row"><label>Name</label><input type="text" data-f="name" value="${esc(box.name)}" placeholder="e.g. P-101 PUMP" /></div>
  <div class="row"><label>Length</label><input type="number" data-f="length" step="1" min="1" value="${Math.round(box.length)}" /></div>
  <div class="row"><label>Width</label><input type="number" data-f="width" step="1" min="1" value="${Math.round(box.width)}" /></div>
  <div class="row"><label>Reaches</label><select data-f="axis">${options(AXES, box.axis, AXIS_NAMES)}</select></div>
  <div class="row"><label>Wide along</label><select data-f="across">${options(AXES.filter((a) => a !== box.axis), box.across, AXIS_NAMES)}</select></div>
  <div class="row"><label>East</label><input type="number" data-f="e" step="1" value="${Math.round(box.at.e)}" /></div>
  <div class="row"><label>North</label><input type="number" data-f="n" step="1" value="${Math.round(box.at.n)}" /></div>
  <div class="row"><label>Up</label><input type="number" data-f="u" step="1" value="${Math.round(box.at.u)}" /></div>
  <p class="empty-note">A dashed box with a name in it, in millimetres: it stands on this point and reaches away from the line, its width centred. Drag it on the drawing to where it reads best. A note, not material: nothing on the list, no welds.</p>
  <div class="btn-row">
    <button class="btn-line solid" data-a="equip-draw">Draw on from the far side</button>
    <button class="btn-line danger" data-a="delete-equipment">Delete equipment</button>
  </div>
</div>`;
}

function routeTab(host: Host): string {
  const sel = host.state.selection;
  let props = '';
  if (sel?.kind === 'run') props = runProperties(host, sel.id);
  else if (sel?.kind === 'node') props = nodeProperties(host, sel.id);
  else if (sel?.kind === 'component') props = componentProperties(host, sel.id);
  else if (sel?.kind === 'weld') props = weldProperties(host, sel.key);
  else if (sel?.kind === 'equipment') props = equipmentProperties(host, sel.id);
  else if (sel?.kind === 'circle') props = circleProperties(host, sel.id);
  else
    props = `<div class="section"><h3>Nothing selected</h3><p class="empty-note">Click a run, a point or a component on the drawing to edit it.</p></div>`;
  return props + runList(host);
}

/* ---------------------------------------------------------------- command */

function sketchSection(host: Host): string {
  const sk = host.sketchState();
  return `
<div class="section sketch">
  <h3>From a hand sketch</h3>
  <p class="empty-note">Photograph the sketch on the isometric sheet, or pick its scan as a PDF, then Draw it: Claude reads it into a new sheet (the one on screen is kept in Projects), and writes the route below, to put right and apply again.</p>
  <div class="btn-row">
    <label class="btn-line${sk.image ? '' : ' solid'}">${sk.image?.kind === 'image' ? 'Another photo' : sk.image ? 'Photo' : 'Photo of the sketch'}<input type="file" accept="image/*" data-f="sketch-file" hidden /></label>
    <label class="btn-line${sk.image ? '' : ' solid'}">${sk.image?.kind === 'pdf' ? 'Another PDF' : 'Scanned PDF'}<input type="file" accept="application/pdf,.pdf" data-f="sketch-pdf" hidden /></label>
    <button class="btn-line${sk.image ? ' solid' : ''}" data-a="sketch-draw"${!sk.image || sk.busy ? ' disabled' : ''}>${sk.busy ? 'Reading the sketch…' : 'Draw it'}</button>
  </div>
  ${
    sk.image?.kind === 'pdf'
      ? `<p class="sketch-pdf"><span class="sketch-pdf-icon">PDF</span>${esc(sk.image.name)}${sk.image.pages ? ` · ${sk.image.pages} page${sk.image.pages === 1 ? '' : 's'}` : ''}</p>`
      : sk.image
        ? `<img class="sketch-thumb" src="${sk.image.url}" alt="The sketch" />`
        : ''
  }
  ${sk.image ? `<input type="text" data-f="sketch-hint" placeholder="Anything to tell it (e.g. the ends are WN flanges)" />` : ''}
  ${
    sk.hasKey
      ? `<p class="empty-note">Claude API key kept on this device. <button class="btn-line" data-a="claude-key-change" type="button">Change</button></p>`
      : `<div class="row"><label>Claude API key</label><input type="password" data-f="claude-key" placeholder="sk-ant-…" autocomplete="off" /></div>
  <p class="empty-note">From console.anthropic.com (API keys). Kept on this device only; each sketch read is charged to that account.</p>`
  }
  ${sk.message ? `<p class="sketch-msg">${esc(sk.message)}</p>` : ''}
  ${
    sk.assumptions.length
      ? `<p class="empty-note">Check these — they were guessed:</p><ul class="sketch-guesses">${sk.assumptions.map((a) => `<li>${esc(a)}</li>`).join('')}</ul>`
      : ''
  }
</div>`;
}

function commandTab(host: Host): string {
  const errors = host.state.commandErrors;
  return `${sketchSection(host)}
<div class="section">
  <h3>Route by typing</h3>
  <textarea class="command" id="command-text" spellcheck="false" placeholder="DN80\nSTD\nN 1500\nUP 800\n+GATE\nE 2400\nEND FLG">${esc(host.state.commandText)}</textarea>
  <div class="btn-row">
    <button class="btn-line solid" data-a="run-commands">Apply</button>
    <button class="btn-line" data-a="clear-commands">Clear</button>
  </div>
  ${
    errors.length > 0
      ? `<ul class="errors">${errors
          .map((e) => `<li><code>line ${e.line}: ${esc(e.text)}</code><br/>${esc(e.message)}</li>`)
          .join('')}</ul>`
      : ''
  }
</div>
<div class="section">
  <h3>Syntax</h3>
  <pre class="help">${esc(COMMAND_HELP)}</pre>
</div>`;
}

/* ------------------------------------------------------------------ items */

/** Where an item is on the drawing, in words: "E 3000 N 0 U 0". */
function placeName(pos: { e: number; n: number; u: number }): string {
  return `E ${Math.round(pos.e)} N ${Math.round(pos.n)} U ${Math.round(pos.u)}`;
}

/** The balloon control for a list line: where it is, or off. */
function balloonSelect(host: Host, line: string): string {
  const places = host.state.analysis.items.filter((i) => i.line === line);
  if (places.length === 0) return '';
  const choice = host.state.drawing.balloons?.[line];
  const picked = choice?.hidden ? 'none' : choice?.at && places.some((p) => p.key === choice.at) ? choice.at : 'auto';
  const opts = [
    `<option value="auto"${picked === 'auto' ? ' selected' : ''}>Balloon where there is room</option>`,
    ...places.map((p, i) => `<option value="${esc(p.key)}"${picked === p.key ? ' selected' : ''}>Balloon at ${i + 1}: ${placeName(p.pos)}</option>`),
    `<option value="none"${picked === 'none' ? ' selected' : ''}>No balloon</option>`,
  ];
  return `<select class="balloon-at" data-balloon-at="${esc(line)}" title="Where this item's balloon is">${opts.join('')}</select>`;
}

/** The balloon buttons on a picked point or item: put the balloon here, or take it off. */
function balloonButtons(host: Host, keys: string[]): string {
  const inst = host.state.analysis.items.find((i) => keys.includes(i.key));
  if (!inst) return '';
  const choice = host.state.drawing.balloons?.[inst.line];
  const here = choice?.at === inst.key && !choice.hidden;
  return (
    (here ? '' : `<button class="btn-line" data-a="balloon-here" data-line="${esc(inst.line)}" data-key="${esc(inst.key)}">Balloon ${inst.number} here</button>`) +
    (choice?.hidden ? '' : `<button class="btn-line" data-a="balloon-off" data-line="${esc(inst.line)}">No balloon ${inst.number}</button>`)
  );
}

function itemsTab(host: Host): string {
  const { bom } = host.state.analysis;
  if (bom.length === 0) {
    return `<div class="section"><h3>Bill of materials</h3><p class="empty-note">The take-off builds itself as you draw.</p></div>`;
  }
  const rows = bom
    .map(
      (line, i) => `<tr>
  <td class="num">${i + 1}</td>
  <td${line.key ? ` class="bom-name" contenteditable="plaintext-only" spellcheck="false" data-bom-name="${esc(line.key)}" title="Type a name of your own; clear it for the list's own"` : ''}>${esc(line.description)}</td>
  <td>${esc(sizeLabel(line.dn))}</td>
  <td>${esc(line.schedule)}</td>
  <td class="num">${line.unit === 'm' ? line.quantity.toFixed(2) : Math.round(line.quantity)}</td>
  <td>${line.unit}</td>
  <td>${line.key ? balloonSelect(host, line.key) : ''}</td>
</tr>`,
    )
    .join('');
  const pipe = bom.filter((l) => l.category === 'PIPE').reduce((sum, l) => sum + l.quantity, 0);
  const items = bom.filter((l) => l.unit === 'off').reduce((sum, l) => sum + l.quantity, 0);
  return `
<div class="section">
  <h3>Bill of materials</h3>
  <table>
    <thead><tr><th class="num">#</th><th>Description</th><th>Size</th><th>Thk</th><th class="num">Qty</th><th>Unit</th><th>Balloon</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>
  <div class="totals">
    <span>Pipe <strong>${pipe.toFixed(2)} m</strong></span>
    <span>Items <strong>${Math.round(items)}</strong></span>
  </div>
  <p class="empty-note">Names can be typed over; they go on the printed sheet as typed. Each line has one balloon on the drawing: where there is most room, at a place picked here, or none.</p>
  <div class="btn-row"><button class="btn-line" data-a="copy-bom">Copy list</button></div>
</div>
${pipeCutList(host)}`;
}

/* ------------------------------------------------------------------ welds */

/** One weld, picked on the drawing: its number is typed here. */
function weldProperties(host: Host, key: string): string {
  const weld = host.state.analysis.joints.find((j) => j.key === key);
  if (!weld) return '';
  const override = host.state.drawing.weldOverrides[key]?.number;
  return `
<div class="section" data-editor="weld" data-key="${esc(key)}">
  <h3>Weld ${esc(weld.number)}</h3>
  <div class="row"><label>Number</label><input type="text" data-f="number" value="${esc(weld.number)}" placeholder="e.g. W12" /></div>
  <div class="row"><label>Size</label><span>${esc(sizeLabel(weld.dn))} ${esc(weld.schedule)}</span></div>
  <div class="row"><label>Joins</label><span>${esc(weld.joins)}</span></div>
  <p class="empty-note">${
    override
      ? 'Numbered by hand. Clear the number to go back to numbering along the route.'
      : 'Numbered along the route. Type a number of your own to keep it whatever else changes.'
  }</p>
</div>`;
}

function weldsTab(host: Host): string {
  const { welds } = host.state.analysis;
  if (welds.length === 0) {
    return `<div class="section"><h3>Weld schedule</h3><p class="empty-note">Welds are generated from the route — every fitting, valve and flange adds its own.</p></div>`;
  }
  const sel = host.state.selection;
  const rows = welds
    .map(
      (w) => `<tr class="clickable${sel?.kind === 'weld' && sel.key === w.key ? ' is-selected' : ''}" data-weld-row="${esc(w.key)}">
  <td><input class="cell${w.sizeMismatch ? ' size-mismatch' : ''}" type="text" data-weld-no="${esc(w.key)}" value="${esc(w.number)}"${w.sizeMismatch ? ` title="Reads ${esc(w.sizeMismatch.replace('-', ' '))}&quot;, but this weld is on ${esc(sizeLabel(w.dn))} pipe"` : host.state.drawing.weldOverrides[w.key]?.alone ? ' title="This one only: the others keep their numbers"' : ''} />${host.state.drawing.weldOverrides[w.key]?.alone ? '<span class="weld-alone" title="This one only">1</span>' : ''}</td>
  <td>${esc(sizeLabel(w.dn))}</td>
  <td>${esc(w.joint)}</td>
  <td>${esc(w.joins)}</td>
  <td class="num" data-pipe-net="${esc(w.key)}">${esc(pipeNetAt(host.state.analysis, w.key))}</td>
</tr>`,
    )
    .join('');
  const byPrep = welds.reduce<Record<string, number>>((acc, w) => {
    acc[w.joint] = (acc[w.joint] ?? 0) + 1;
    return acc;
  }, {});
  const skipped = host.state.analysis.joints.filter((j) => j.skipped);
  const notWelded =
    skipped.length === 0
      ? ''
      : `<div class="section">
  <h3>Not welded</h3>
  <p class="empty-note">Joints marked as not welded: on the drawing but not numbered or counted.</p>
  <table><tbody>${skipped
    .map((w) => `<tr><td>${esc(sizeLabel(w.dn))}</td><td>${esc(w.joins)}</td><td><button class="btn-line" data-restore-weld="${esc(w.key)}">Weld after all</button></td></tr>`)
    .join('')}</tbody></table>
</div>`;
  return `${weldNumbering(host)}${notWelded}
<div class="section">
  <h3>Weld list</h3>
  <p class="empty-note">Numbered along the route; type over any number to set it by hand. Threaded joints are marked on the drawing but are not welds.</p>
  <table>
    <thead><tr><th>No.</th><th>Size</th><th>Prep</th><th>Joins</th><th class="num">Pipe net</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>
  <p class="empty-note">Pipe net: the pipe at the weld as it is cut, by its letter on the drawing — take-outs off, and a ${ROOT_GAP} mm root gap off for every fitting butt-welded to it. Pipe to pipe takes its gap off one of the two; an olet takes nothing off its header.</p>
  <div class="totals">
    ${Object.entries(byPrep)
      .map(([prep, n]) => `<span>${esc(prep)} <strong>${n}</strong></span>`)
      .join('')}
    <span>Total <strong>${welds.length}</strong></span>
  </div>
  <div class="btn-row">
    <button class="btn-line" data-a="copy-welds">Copy list</button>
    <button class="btn-line" data-a="stock-welds" title="Every length of butt-welded pipe over 6 m is cut every 6 m and welded pipe to pipe">Weld every 6 m</button>
  </div>
</div>`;
}

/**
 * How the welds are numbered: W1, W2… on each sheet, or across the whole
 * project by its code and size, "HYF 1/2.1", the count per size running on
 * from sheet to sheet (his ask, 2026-09-27).
 */
function weldNumbering(host: Host): string {
  const { meta } = host.state.drawing;
  const code = meta.weldCode ?? '';
  const project = meta.project || '';
  const example = code || suggestWeldCode(project);
  return `<div class="section" data-editor="weld-numbering">
  <h3>Numbering</h3>
  <div class="row"><label>Welds</label><select data-f="weld-scheme">${options(['sheet', 'project'], code ? 'project' : 'sheet', {
    sheet: 'W1, W2 … on this sheet',
    project: `Across the project: ${example} 3.1, ${example} 1/2.1 …`,
  })}</select></div>
  ${code ? `<div class="row"><label>Project code</label><input type="text" data-f="weld-code" maxlength="3" value="${esc(code)}" /></div>` : ''}
  ${flowStart(host)}
  <p class="empty-note">${
    code
      ? `Every sheet of ${esc(project)}: the code, the size, then a number per size running on from sheet 1 onwards, along the route. A number typed over by hand stays as typed.`
      : project
        ? 'Across the project, each size is counted on from the sheets before this one.'
        : 'Name the project in the Title tab to number its welds across all its sheets.'
  }</p>
</div>`;
}

/**
 * Where the weld numbers start: the point the gas comes in at, as he marks
 * it (his ask, 2026-10-26: "a button that puts the weld numbers in order
 * with the flow of the gas; I mark the start, weld 1 is the nearest to it,
 * and on from there in order").
 */
function flowStart(host: Host): string {
  const { drawing, selection } = host.state;
  const picked = flowPoint(host);
  const marked = drawing.routeStart && drawing.nodes.some((n) => n.id === drawing.routeStart) ? drawing.routeStart : null;
  const where = (id: string) => {
    const p = drawing.nodes.find((n) => n.id === id)?.pos;
    return p ? `E ${Math.round(p.e)} N ${Math.round(p.n)} U ${Math.round(p.u)}` : '';
  };
  return `<div class="row"><label>Gas comes in</label><span>${marked ? `at the point marked, ${where(marked)}` : 'at the line\'s own start'}</span></div>
  <div class="btn-row">
    <button class="btn-line${picked ? ' solid' : ''}" data-a="flow-number"${picked ? '' : ' disabled'} title="Weld 1 nearest the picked point, then on along the flow">Number along the flow from the picked ${selection?.kind === 'weld' ? 'weld' : 'point'}</button>
    ${marked ? '<button class="btn-line" data-a="flow-reset">Back to the line\'s own start</button>' : ''}
  </div>
  ${picked ? '' : '<p class="empty-note">Pick the point (or the weld) where the gas comes in, then number along the flow from it.</p>'}`;
}

/** The point the flow numbering would start at: the point picked, or the point of a weld picked. */
function flowPoint(host: Host): string | null {
  const { drawing, selection } = host.state;
  if (selection?.kind === 'node') return drawing.nodes.some((n) => n.id === selection.id) ? selection.id : null;
  if (selection?.kind === 'weld' && selection.key.startsWith('n:')) {
    const id = selection.key.split(':')[1];
    return drawing.nodes.some((n) => n.id === id) ? id : null;
  }
  return null;
}

/** Every length of pipe by its letter: what to cut, and what it runs between. */
function pipeCutList(host: Host): string {
  const { pieces, joints } = host.state.analysis;
  if (pieces.length === 0) return '';
  const nameOf = (key: string | undefined) => {
    const j = key ? joints.find((x) => x.key === key) : undefined;
    return j ? j.number || j.joins.replace(/^PIPE \/ /, '') : 'open end';
  };
  const rows = pieces
    .map(
      (p) => `<tr>
  <td><strong>${esc(p.letter)}</strong></td>
  <td>${esc(sizeLabel(p.dn))}</td>
  <td>${esc(nameOf(p.ends[0].key))} – ${esc(nameOf(p.ends[1].key))}</td>
  <td class="num">${esc(fmtMm(p.net))}</td>
</tr>`,
    )
    .join('');
  return `
<div class="section">
  <h3>Pipe cut list</h3>
  <p class="empty-note">Each length of pipe by the letter it carries on the drawing, the welds it runs between, and its net length to cut.</p>
  <table>
    <thead><tr><th>Pipe</th><th>Size</th><th>Between</th><th class="num">Net mm</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>
</div>`;
}

/* ------------------------------------------------------------------ title */

const META_FIELDS: { key: keyof import('../model/types').Meta; label: string; placeholder?: string }[] = [
  { key: 'project', label: 'Project' },
  { key: 'lineNumber', label: 'Line number', placeholder: '6"-P-1201' },
  { key: 'drawingNo', label: 'Drawing no.' },
  { key: 'sheet', label: 'Sheet' },
  { key: 'revision', label: 'Revision' },
  { key: 'date', label: 'Date' },
  { key: 'drawnBy', label: 'Drawn by' },
];

function titleTab(host: Host): string {
  const meta = host.state.drawing.meta;
  return `
<div class="section" data-editor="meta">
  <h3>Title block</h3>
  <div class="row"><label>Stamp</label><select data-meta="stamp">${options([...SHEET_STAMPS], sheetStamp(host.state.drawing))}</select></div>
  ${META_FIELDS.map(
    (f) =>
      `<div class="row"><label>${esc(f.label)}</label><input type="text" data-meta="${f.key}" value="${esc(String(meta[f.key] ?? ''))}" placeholder="${esc(f.placeholder ?? '')}" /></div>`,
  ).join('')}
  <div class="row"><label>Notes</label><textarea data-meta="notes" rows="3" placeholder="Printed on the sheet above the stamp, one note a line">${esc(meta.notes ?? '')}</textarea></div>
</div>
<div class="section" data-editor="line">
  <h3>Pipe and fittings</h3>
  <div class="row"><label>Pipe schedule</label><select data-f="pipesch">${options(schedulesFor(host.state.currentDn), host.state.drawing.options.pipeSchedule)}</select></div>
  <div class="row"><label>Fitting thk</label><select data-f="fitthk">${options(schedulesFor(host.state.currentDn), host.state.drawing.options.fittingThickness)}</select></div>
  <p class="empty-note">Pipe schedule applies to every run on the drawing. Fittings are taken off at their own thickness — normally standard weight even where the pipe is heavier.</p>
</div>
<div class="section">
  <h3>Logo</h3>
  ${
    meta.logo
      ? `<div class="logo-preview"><img src="${esc(meta.logo)}" alt="Company logo" /></div>`
      : '<p class="empty-note">Add your logo and it prints in the corner of every sheet.</p>'
  }
  <p class="empty-note">${
    meta.logo === DEFAULT_LOGO
      ? 'This is a stand-in. Load your own artwork — a PNG or SVG — and it prints instead.'
      : 'Saved with the drawing, so it travels with the file.'
  }</p>
  <div class="btn-row">
    <button class="btn-line" data-a="pick-logo">${meta.logo ? 'Replace logo' : 'Add logo'}</button>
    ${meta.logo && meta.logo !== DEFAULT_LOGO ? '<button class="btn-line" data-a="clear-logo">Back to default</button>' : ''}
  </div>
</div>`;
}

/* ------------------------------------------------------------------- wire */

export function renderPanel(body: HTMLElement, host: Host): void {
  const { tab } = host.state;
  body.innerHTML =
    tab === 'route'
      ? routeTab(host)
      : tab === 'command'
        ? commandTab(host)
        : tab === 'items'
          ? itemsTab(host)
          : tab === 'welds'
            ? weldsTab(host)
            : tab === 'projects'
              ? projectsTab(host)
              : tab === 'supports'
                ? supportsTab(host)
                : titleTab(host);

  wire(body, host);
}

/* -------------------------------------------------------------- supports */

/**
 * Pipe supports built of steel sections (his ask, 2026-11-15): the sheet's
 * support types, each with a detail sheet of its own, how many supports on
 * the line are of each, and the support steel of the whole sheet as a
 * list of its own.
 */
function supportsTab(host: Host): string {
  const { drawing } = host.state;
  const types = drawing.supportTypes ?? [];
  const uses = supportUses(drawing);
  const marks = drawing.runs.flatMap((r) => r.inline).filter((c) => isSupport(c.kind));
  const loose = marks.filter((c) => !c.supportType || !types.some((t) => t.id === c.supportType)).length;
  const material = supportMaterial(drawing);
  const sheetOf = new Map<string, number>();
  supportSheetGroups(drawing).forEach((g, i) => g.forEach((t) => sheetOf.set(t.id, i + 1)));
  const onLine = supportMarks(drawing);
  const names = (id: string) => {
    const these = onLine.filter((m) => m.type === id).map((m) => m.name);
    return these.length ? ` (${these.join(', ')})` : '';
  };
  const made = supportQty(drawing);
  const schedule = supportSchedule(drawing);
  const rows = types
    .map((t) => {
      const n = uses.get(t.id) ?? 0;
      const q = made.get(t.id) ?? 0;
      const kg = supportParts(t).reduce((a, p) => a + p.kg, 0);
      return `<div class="sheet-row" data-support-type="${esc(t.id)}">
      <div class="sheet-main"><strong>${esc(t.name)}</strong> · ${esc(supportShapeName(t.shape))} · ${esc(sizeLabel(t.dn))} pipe</div>
      <div class="sheet-sub">${n ? `${n} on the line${names(t.id)}` : 'not on the line yet — counted as 1'} · ${kg.toFixed(1)} kg each · detail sheet ${sheetOf.get(t.id) ?? '—'}</div>
      <label class="support-qty">Quantity <input type="number" inputmode="numeric" min="0" step="1" data-support-qty="${esc(t.id)}" value="${t.qty ?? ''}" placeholder="${n || 1}" /> = <strong>${(Math.max(kg, SUPPORT_BILL_MIN_KG) * q).toFixed(1)} kg</strong>${kg < SUPPORT_BILL_MIN_KG && q ? ` <span class="st-other">(${SUPPORT_BILL_MIN_KG} kg each at least)</span>` : ''}</label>
      <button class="sheet-remove" data-remove-support="${esc(t.id)}" type="button" title="Delete this support type">×</button>
    </div>`;
    })
    .join('');
  return `
<div class="section">
  <h3>Support types</h3>
  ${rows || '<p class="empty-note">No support types yet. Make one from U channel (UPN), RHS or angle, with plates and a U-bolt; then pick a support on the line and give it the type.</p>'}
  <div class="row"><label>New type</label><select data-f="support-new">
    <option value="">Choose a shape…</option>
    ${SUPPORT_SHAPES.map((sh) => `<option value="${sh.id}">${esc(sh.name)}</option>`).join('')}
  </select></div>
  ${marks.length ? `<p class="empty-note">${marks.length} support${marks.length === 1 ? '' : 's'} on the line${loose ? `, ${loose} with no type yet (pick one and choose its Type)` : ''}.</p>` : ''}
</div>
${
  material.length
    ? `<div class="section">
  <h3>Support material — this sheet</h3>
  <table class="support-material"><thead><tr><th>Description</th><th>Length / size</th><th>Qty</th><th>kg</th></tr></thead><tbody>
  ${material.map((r) => `<tr><td>${esc(r.description)}</td><td>${esc(r.size)}</td><td>${r.qty || ''}</td><td>${r.kg ? r.kg.toFixed(1) : '—'}</td></tr>`).join('')}
  <tr class="total"><td colspan="3">Steel</td><td>${schedule.steel.toFixed(1)}</td></tr>
  <tr class="total billed"><td colspan="3">Billed — ${schedule.rows.reduce((a, r) => a + r.qty, 0)} supports, ${SUPPORT_BILL_MIN_KG} kg each at least</td><td>${schedule.billed.toFixed(1)}</td></tr>
  </tbody></table>
</div>`
    : ''
}
${
  types.length
    ? `<div class="section">
  <h3>Detail sheets</h3>
  <p class="empty-note">Each type has a sheet of its own unless given a sheet number in its editor; types with one number share a sheet, with lines between them.</p>
  <div class="btn-row">
    ${types.length > 1 ? '<button class="btn-line" data-a="supports-one-sheet">All on one sheet</button><button class="btn-line" data-a="supports-each-sheet">Each on its own sheet</button>' : ''}
    <button class="btn-line" data-a="arrange-supports">Arrange the detail sheets</button>
  </div>
  <div class="btn-row"><button class="btn-line solid" data-a="print-supports">Print / PDF the detail sheets</button></div>
</div>`
    : ''
}`;
}

/* -------------------------------------------------------------- projects */

const RECENT_PROJECTS = 5;

/**
 * The drawings kept on this device, by project. A job with more than one
 * isometric is picked up sheet by sheet from here, and its next sheet is
 * started from here with the title block carried over.
 */
function projectsTab(host: Host): string {
  const { drawing, selection, showAllProjects } = host.state;
  const projects = projectsOf(host.library());
  const shown = showAllProjects ? projects : projects.slice(0, RECENT_PROJECTS);
  const name = drawing.meta.project || '';
  const pickedEnd =
    selection?.kind === 'node' && host.state.analysis.nodeInfo.get(selection.id)?.degree === 1 ? selection.id : null;
  const when = (t: number) => {
    const d = new Date(t);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  };
  const sheetRow = (entry: (typeof projects)[number]['sheets'][number]) => {
    const m = entry.drawing.meta;
    const current = entry.id === drawing.id;
    const what = [m.lineNumber, m.drawingNo].filter(Boolean).join(' · ');
    return `<div class="sheet-row${current ? ' current' : ''}" data-open-sheet="${esc(entry.id)}">
      <div class="sheet-main"><strong>Sheet ${esc(m.sheet || '1 of 1')}</strong>${what ? ` · ${esc(what)}` : ''}${current ? ' <span class="sheet-here">on screen</span>' : ''}</div>
      <div class="sheet-sub">${entry.drawing.runs.length} run${entry.drawing.runs.length === 1 ? '' : 's'} · ${when(entry.savedAt)}</div>
      <button class="sheet-remove" data-remove-sheet="${esc(entry.id)}" type="button" title="Remove from this device">×</button>
    </div>`;
  };
  return `
<div class="section">
  <h3>This project</h3>
  <p class="empty-note"><strong>${esc(name || 'No project name yet')}</strong>${
    name ? ` — sheet ${esc(drawing.meta.sheet || '1 of 1')} is on screen.` : ' — name it in the Title tab and its sheets are kept together here.'
  }</p>
  <div class="btn-row">
    <button class="btn-line solid" data-a="new-sheet">New sheet in this project</button>
    ${name ? '<button class="btn-line" data-a="divide-sheets" title="As few sheets as read clearly: each ends CONT. ON the next">Divide into sheets</button>' : ''}
    ${host.canUndoDivision() ? '<button class="btn-line" data-a="undo-divide" title="The sheets back as they were before the division">Undo division</button>' : ''}
  </div>
  <p class="empty-note">${
    pickedEnd
      ? 'The picked end will be marked as continuing on the new sheet, and the new sheet starts from it.'
      : 'Pick the open end the line continues from first, and the new sheet carries on from there — or just start a fresh sheet.'
  } The title block, logo and pipe settings carry over; every sheet is kept on this device as you draw.</p>
</div>
<div class="section">
  <h3>${showAllProjects ? 'All projects' : 'Recent projects'}</h3>
  ${
    shown.length === 0
      ? '<p class="empty-note">Nothing kept yet. Drawings are kept here as you draw them, by project name.</p>'
      : shown
          .map(
            (p) => `<div class="project">
      <div class="project-name">${esc(p.name || '(no project name)')} <span class="project-count">${p.sheets.length} sheet${p.sheets.length === 1 ? '' : 's'}</span><button class="btn-line project-pdf" type="button" data-project-pdf="${esc(p.name)}" title="Print or make a PDF of this project's sheets">PDF</button></div>
      ${p.sheets.map(sheetRow).join('')}
    </div>`,
          )
          .join('')
  }
  ${
    projects.length > RECENT_PROJECTS
      ? `<div class="btn-row"><button class="btn-line" data-a="toggle-projects">${showAllProjects ? `Show the ${RECENT_PROJECTS} most recent` : `Show all ${projects.length} projects`}</button></div>`
      : ''
  }
</div>
${binSection(when)}
${driveSection(host)}
${folderSection(host)}`;
}

/**
 * The sheets removed lately, each put back with a tap (his ask,
 * 2026-11-25): back in its place in its project, under a new id.
 */
function binSection(when: (t: number) => string): string {
  const bin = loadBin();
  if (bin.length === 0) return '';
  return `
<div class="section" data-editor="bin">
  <h3>Removed lately</h3>
  <p class="empty-note">A sheet removed by mistake goes back in its place in its project, the sheets after it moving up one.</p>
  ${bin
    .map((e) => {
      const m = e.drawing.meta;
      return `<div class="sheet-row bin-row">
      <div class="sheet-main"><strong>${esc(m.project || '(no project name)')}</strong> · sheet ${esc(m.sheet || '1 of 1')}${m.lineNumber ? ` · ${esc(m.lineNumber)}` : ''}</div>
      <div class="sheet-sub">${e.drawing.runs.length} run${e.drawing.runs.length === 1 ? '' : 's'} · removed ${when(e.removedAt)}</div>
      <button class="btn-line" type="button" data-put-back="${esc(e.id)}">Put back</button>
    </div>`;
    })
    .join('')}
</div>`;
}

/** A folder on this computer, beside Google Drive: a file per sheet. */
function folderSection(host: Host): string {
  const status = host.folderStatus();
  if (!status.supported) {
    return `
<div class="section" data-editor="folder">
  <h3>Folder on this computer</h3>
  <p class="empty-note">This browser cannot open a folder (Safari, and so the iPad, does not allow it). On the PC, open the app in Edge or Chrome to keep the sheets in a folder there; here, Google Drive keeps them.</p>
</div>`;
  }
  const time = (t: number) => {
    const d = new Date(t);
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  };
  const last = status.last
    ? `Last sync ${time(status.last.at)}: ${status.last.up} written, ${status.last.down} read in${status.last.removed ? `, ${status.last.removed} removed` : ''}.`
    : '';
  if (!status.name) {
    return `
<div class="section" data-editor="folder">
  <h3>Folder on this computer</h3>
  <p class="empty-note">Keep every sheet as a file in a folder you choose — on the PC's disk, a network drive, or a folder OneDrive or Dropbox keeps. Each change is written there a moment later, and a sheet file put in the folder shows up here.</p>
  <div class="btn-row"><button class="btn-line solid" data-a="folder-connect">Choose a folder</button></div>
</div>`;
  }
  return `
<div class="section" data-editor="folder">
  <h3>Folder on this computer</h3>
  <p class="empty-note">${status.connected ? `Connected to <strong>${esc(status.name)}</strong>, one file per sheet; each change is written there a moment later.` : `The folder <strong>${esc(status.name)}</strong> needs to be allowed again (the browser asks after a restart).`} ${esc(last)}</p>
  <div class="btn-row">
    ${status.connected ? '<button class="btn-line solid" data-a="folder-sync">Sync now</button>' : '<button class="btn-line solid" data-a="folder-allow">Allow the folder</button>'}
    <button class="btn-line" data-a="folder-connect">Another folder</button>
    <button class="btn-line" data-a="folder-forget">Disconnect</button>
  </div>
</div>`;
}

/** Google Drive: one folder of sheets shared by every device signed in. */
function driveSection(host: Host): string {
  const status = host.driveStatus();
  const when = (t: number) => {
    const d = new Date(t);
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  };
  const last = status.last
    ? `Last sync ${when(status.last.at)}: ${status.last.up} up, ${status.last.down} down${status.last.removed ? `, ${status.last.removed} removed` : ''}.`
    : '';
  if (!status.clientId) {
    return `
<div class="section" data-editor="drive">
  <h3>Google Drive</h3>
  <p class="empty-note">Keep the sheets in a folder in your Google Drive, so the iPad and the office PC see the same ones. One-time setup: in Google Cloud make an OAuth client ID of type Web application, with <code>${esc(location.origin)}</code> as an authorised JavaScript origin and <code>${esc(location.origin + location.pathname.replace(/index\.html$/, ''))}</code> as an authorised redirect URI, and paste the client ID here.</p>
  <div class="row"><label>Client ID</label><input type="text" data-f="drive-client" placeholder="….apps.googleusercontent.com" /></div>
  <div class="btn-row"><button class="btn-line solid" data-a="drive-connect">Sign in to Google Drive</button></div>
</div>`;
  }
  return `
<div class="section" data-editor="drive">
  <h3>Google Drive</h3>
  <p class="empty-note">${status.connected ? 'Signed in.' : 'Signed out, or the sign-in has run out.'} The folder is <strong>Isometric Piping</strong>, one file per sheet; a sync moves the newer copy of each sheet each way. ${esc(last)}</p>
  <div class="btn-row">
    ${status.connected ? '<button class="btn-line solid" data-a="drive-sync">Sync now</button>' : '<button class="btn-line solid" data-a="drive-connect">Sign in and sync</button>'}
    <button class="btn-line" data-a="drive-signout">${status.connected ? 'Sign out' : 'Forget the client ID'}</button>
  </div>
</div>`;
}

function wire(body: HTMLElement, host: Host): void {
  const { drawing } = host.state;

  // Supports.
  body.querySelectorAll<HTMLElement>('[data-support-type]').forEach((row) =>
    row.addEventListener('click', (event) => {
      if ((event.target as HTMLElement).closest('[data-remove-support], .support-qty')) return;
      host.editSupportType(row.dataset.supportType!);
    }),
  );
  body.querySelectorAll<HTMLElement>('[data-remove-support]').forEach((button) =>
    button.addEventListener('click', () => {
      const id = button.dataset.removeSupport!;
      const t = drawing.supportTypes?.find((x) => x.id === id);
      const n = supportUses(drawing).get(id) ?? 0;
      if (!t || !window.confirm(`Delete support type ${t.name}?${n ? ` The ${n} support${n === 1 ? '' : 's'} of this type stay on the line as marks.` : ''}`)) return;
      host.edit('Delete support type', (d) => {
        d.supportTypes = (d.supportTypes ?? []).filter((x) => x.id !== id);
        if (d.supportTypes.length === 0) delete d.supportTypes;
        for (const r of d.runs) for (const c of r.inline) if (c.supportType === id) delete c.supportType;
      });
    }),
  );
  // How many of a type are made, counted in every weight; cleared, as many as on the line.
  body.querySelectorAll<HTMLInputElement>('[data-support-qty]').forEach((field) =>
    field.addEventListener('change', () => {
      const id = field.dataset.supportQty!;
      const v = Math.round(Number(field.value));
      host.edit('Support quantity', (d) => {
        const t = d.supportTypes?.find((x) => x.id === id);
        if (!t) return;
        if (field.value.trim() === '' || !(v >= 0)) delete t.qty;
        else t.qty = v;
      });
    }),
  );
  body.querySelector<HTMLSelectElement>('[data-f="support-new"]')?.addEventListener('change', (e) => {
    const shape = (e.target as HTMLSelectElement).value as SupportShape;
    if (shape) host.editSupportType(null, undefined, shape);
  });
  body.querySelector('[data-a="print-supports"]')?.addEventListener('click', () => host.printSupports());
  body.querySelector('[data-a="arrange-supports"]')?.addEventListener('click', () => host.arrangeSupports());
  body.querySelector('[data-a="supports-one-sheet"]')?.addEventListener('click', () =>
    host.edit('Supports on one sheet', (d) => {
      // Up to six to a sheet; more go on the next.
      (d.supportTypes ?? []).forEach((t, i) => (t.sheet = Math.floor(i / 6) + 1));
    }),
  );
  body.querySelector('[data-a="supports-each-sheet"]')?.addEventListener('click', () =>
    host.edit('Supports a sheet each', (d) => {
      for (const t of d.supportTypes ?? []) delete t.sheet;
    }),
  );

  // Projects.
  body.querySelector('[data-a="new-sheet"]')?.addEventListener('click', () => host.newSheetInProject());
  body.querySelector('[data-a="divide-sheets"]')?.addEventListener('click', () => host.divideIntoSheets());
  body.querySelector('[data-a="undo-divide"]')?.addEventListener('click', () => host.undoDivision());
  body.querySelectorAll<HTMLElement>('[data-project-pdf]').forEach((button) => {
    button.addEventListener('click', () => host.printProject(button.dataset.projectPdf ?? ''));
  });
  body.querySelector('[data-a="drive-connect"]')?.addEventListener('click', () => {
    const field = body.querySelector<HTMLInputElement>('[data-f="drive-client"]');
    host.driveConnect(field ? field.value : host.driveStatus().clientId);
  });
  body.querySelector('[data-a="drive-sync"]')?.addEventListener('click', () => host.driveSync());
  body.querySelector('[data-a="folder-connect"]')?.addEventListener('click', () => host.folderConnect());
  body.querySelector('[data-a="folder-allow"]')?.addEventListener('click', () => host.folderAllow());
  body.querySelector('[data-a="folder-sync"]')?.addEventListener('click', () => host.folderSync());
  body.querySelector('[data-a="folder-forget"]')?.addEventListener('click', () => host.folderForget());
  body.querySelector('[data-a="drive-signout"]')?.addEventListener('click', () => {
    if (!host.driveStatus().connected) setDriveClientId('');
    host.driveSignOut();
  });
  body.querySelector('[data-a="toggle-projects"]')?.addEventListener('click', () => {
    host.state.showAllProjects = !host.state.showAllProjects;
    host.touch();
  });
  body.querySelectorAll<HTMLElement>('[data-open-sheet]').forEach((row) => {
    row.addEventListener('click', (event) => {
      if ((event.target as HTMLElement).closest('[data-remove-sheet]')) return;
      const id = row.dataset.openSheet!;
      if (id !== drawing.id) host.openFromLibrary(id);
    });
  });
  body.querySelectorAll<HTMLElement>('[data-remove-sheet]').forEach((button) => {
    button.addEventListener('click', () => host.removeFromLibrary(button.dataset.removeSheet!));
  });
  body.querySelectorAll<HTMLElement>('[data-put-back]').forEach((button) => {
    button.addEventListener('click', () => host.putBackSheet(button.dataset.putBack!));
  });

  // Selecting a run from the list.
  body.querySelectorAll<HTMLElement>('[data-run-row]').forEach((row) => {
    row.addEventListener('click', (event) => {
      if ((event.target as HTMLElement).tagName === 'INPUT') return;
      host.select({ kind: 'run', id: row.dataset.runRow! });
    });
  });

  body.querySelectorAll<HTMLInputElement>('[data-run-len]').forEach((input) => {
    input.addEventListener('change', () => {
      const value = Number(input.value);
      if (!Number.isFinite(value) || value <= 0) return;
      host.edit('Change length', (d) => setGroupLength(d, host.state.analysis, input.dataset.runLen!, value));
    });
  });

  // Run editor.
  const runEditor = body.querySelector<HTMLElement>('[data-editor="run"]');
  if (runEditor) {
    const id = runEditor.dataset.id!;
    const field = (name: string) => runEditor.querySelector<HTMLInputElement & HTMLSelectElement>(`[data-f="${name}"]`);
    const group = runGroupIds(host.state.analysis, id);
    field('length')?.addEventListener('change', (e) => {
      const value = Number((e.target as HTMLInputElement).value);
      if (value > 0) host.edit('Change length', (d) => setGroupLength(d, host.state.analysis, id, value));
    });
    field('dn')?.addEventListener('change', (e) => {
      const value = (e.target as HTMLSelectElement).value;
      // On along the line through its elbows, up to a branch or a reducer.
      host.edit('Change size', (d) => setLineSize(d, group, value));
    });
    field('schedule')?.addEventListener('change', (e) => {
      const value = (e.target as HTMLSelectElement).value;
      host.edit('Change schedule', (d) => {
        for (const run of d.runs.filter((r) => group.includes(r.id))) run.schedule = value;
      });
    });
    field('note')?.addEventListener('change', (e) => {
      const value = (e.target as HTMLInputElement).value.trim().toUpperCase();
      host.edit('Edit note', (d) => {
        const run = d.runs.find((r) => r.id === id);
        if (run) run.note = value || undefined;
      }, { keepPanel: true });
    });
    field('dashed')?.addEventListener('change', (e) => {
      const on = (e.target as HTMLSelectElement).value === 'dashed';
      host.edit(on ? 'Dashed run' : 'Solid run', (d) => {
        for (const runId of group) setRunDashed(d, runId, on);
        // One note for the pipe, not one per stretch of it.
        if (on) for (const run of d.runs.filter((r) => group.includes(r.id) && r.id !== id && r.note === DASHED_NOTE)) run.note = undefined;
      });
    });
    field('autocpl')?.addEventListener('change', (e) => {
      const off = (e.target as HTMLSelectElement).value === 'none';
      host.edit(off ? 'No couplings every 6 m' : 'Couplings every 6 m', (d) => setAutoCoupling(d, group, !off));
    });
    field('nodim')?.addEventListener('change', (e) => {
      const value = (e.target as HTMLSelectElement).value;
      host.edit('Toggle dimension', (d) => {
        const run = d.runs.find((r) => r.id === id);
        if (run) run.noDim = value === 'hide' ? true : undefined;
        // Shown again means every piece of it, including any hidden by hand.
        if (value === 'show' && d.dimOverrides) {
          const chainId = host.state.analysis.chainOfRun.get(id)?.id;
          for (const key of Object.keys(d.dimOverrides)) {
            const chain = host.state.analysis.chainOfRun.get(id);
            const ofChain =
              chainId && (key.startsWith(`hdr:${chainId}:`) || key.startsWith(`chain:${chainId}:`) || !!chain?.olets.some((o) => key === `olet:${o.nodeId}`));
            if (key.startsWith(`${id}:`) || ofChain) delete d.dimOverrides[key].hidden;
          }
        }
      });
    });
    field('direct')?.addEventListener('change', (e) => {
      const on = (e.target as HTMLSelectElement).value === 'touch';
      let onFace: string | null = null;
      host.edit(on ? 'Fittings touch' : 'Pipe between fittings', (d) => {
        onFace = setRunDirect(d, host.state.analysis, id, on);
      });
      if (onFace) host.select({ kind: 'node', id: onFace });
    });
    runEditor.querySelector('[data-a="split"]')?.addEventListener('click', () => {
      const run = drawing.runs.find((r) => r.id === id);
      if (!run) return;
      const half = runLength(drawing, run) / 2;
      host.edit('Split run', (d) => {
        splitRun(d, id, half);
      });
    });
    // A free piece dimensioned again: its dimension is back, fixed, to type.
    runEditor.querySelectorAll<HTMLButtonElement>('[data-a="dim-again"]').forEach((button) =>
      button.addEventListener('click', () => {
        const key = button.dataset.key!;
        host.edit('Dimension again', (d) => {
          if (d.dimOverrides?.[key]) delete d.dimOverrides[key].hidden;
        });
        host.notify('The dimension is back and the piece fixed again: tap its figure to type it.');
      }),
    );
    runEditor.querySelector('[data-a="split-sheet"]')?.addEventListener('click', () => host.splitSheetHere(id));
    runEditor.querySelector('[data-a="drawn-reset"]')?.addEventListener('click', () => {
      host.edit('Redraw at its own length', (d) => resetDrawnLength(d, host.state.analysis, id));
    });
    runEditor.querySelector('[data-a="delete-run"]')?.addEventListener('click', () => {
      // A length picked between items comes out and they meet, as on the HUD;
      // deleting the run would cut the line in two there.
      if (host.closePickedPiece()) return;
      host.edit('Delete run', (d) => deleteRunGroup(d, host.state.analysis, id));
      host.select(null);
    });
  }

  // Node editor.
  const nodeEditor = body.querySelector<HTMLElement>('[data-editor="node"]');
  if (nodeEditor) {
    const id = nodeEditor.dataset.id!;
    const field = (name: string) => nodeEditor.querySelector<HTMLInputElement & HTMLSelectElement>(`[data-f="${name}"]`);
    for (const axis of ['e', 'n', 'u'] as const) {
      field(axis)?.addEventListener('change', (event) => {
        const value = Number((event.target as HTMLInputElement).value);
        if (!Number.isFinite(value)) return;
        host.edit('Move point', (d) => {
          const node = d.nodes.find((n) => n.id === id);
          if (node) node.pos = { ...node.pos, [axis]: value };
        });
      });
    }
    field('label')?.addEventListener('change', (e) => {
      const value = (e.target as HTMLInputElement).value;
      host.edit('Label point', (d) => {
        const node = d.nodes.find((n) => n.id === id);
        if (node) node.label = value || undefined;
      }, { keepPanel: true });
    });
    field('terminal')?.addEventListener('change', (e) => {
      const value = (e.target as HTMLSelectElement).value as TerminalKind;
      host.edit('Set end type', (d) => setTerminal(d, id, value));
    });
    field('end-dn')?.addEventListener('change', (e) => {
      const value = (e.target as HTMLSelectElement).value;
      const why = setEndSize(JSON.parse(JSON.stringify(host.state.drawing)), id, value);
      if (why) {
        host.notify(why);
        host.select({ kind: 'node', id });
        return;
      }
      host.edit('End size', (d) => {
        setEndSize(d, id, value);
      });
      host.select({ kind: 'node', id });
    });
    field('termnote')?.addEventListener('change', (e) => {
      const value = (e.target as HTMLInputElement).value;
      host.edit('Edit end note', (d) => {
        const node = d.nodes.find((n) => n.id === id);
        // The rest of the end (a continuation's size) stays as it was.
        if (node) node.terminal = { ...node.terminal, kind: node.terminal?.kind ?? 'OPEN', note: value || undefined };
      }, { keepPanel: true });
    });
    field('joint')?.addEventListener('change', (e) => {
      const value = (e.target as HTMLSelectElement).value;
      host.edit('Set joint type', (d) => {
        const node = d.nodes.find((n) => n.id === id);
        if (node) node.joint = value === 'auto' ? undefined : (value as JointType);
      });
    });
    field('flange-std')?.addEventListener('change', (e) => {
      const value = (e.target as HTMLSelectElement).value;
      host.edit('Flange standard', (d) => setFlangeStd(d, { node: id }, value === 'auto' ? undefined : (value as 'ASA' | 'DIN')));
    });
    field('flange')?.addEventListener('change', (e) => {
      const value = (e.target as HTMLSelectElement).value;
      host.edit('Set flanged joint', (d) => {
        const node = d.nodes.find((n) => n.id === id);
        if (node) node.flange = value === 'none' ? undefined : (value as FlangeKind);
      });
    });
    field('fitting')?.addEventListener('change', (e) => {
      const value = (e.target as HTMLSelectElement).value;
      host.edit('Set fitting', (d) => {
        const node = d.nodes.find((n) => n.id === id);
        if (node) node.fittingOverride = value === 'auto' ? undefined : (value as FittingKind);
      });
    });
    nodeEditor.querySelectorAll<HTMLInputElement>('[data-slide]').forEach((input) => {
      input.addEventListener('change', () => {
        const value = Number(input.value);
        if (!Number.isFinite(value) || value <= 0) return;
        host.edit('Place point', (d) => {
          if (!setRunLength(d, input.dataset.slide!, value)) return;
        });
      });
    });
    // Double tapping a point works with a mouse, but is awkward with a pencil,
    // so picking the route back up is a button too.
    nodeEditor.querySelector('[data-a="draw-from"]')?.addEventListener('click', () => {
      host.continueFrom(id);
    });
    nodeEditor.querySelector('[data-a="route-start"]')?.addEventListener('click', () => host.numberFrom(id));
    nodeEditor.querySelector<HTMLInputElement>('[data-f="olet-along"]')?.addEventListener('change', (e) => {
      const value = Math.round(Number((e.target as HTMLInputElement).value));
      if (!(value > 0)) return;
      // Tried on a copy first, so a refusal leaves nothing in the undo list.
      const why = applyChainDimension(structuredClone(host.state.drawing), host.state.analysis, `olet:${id}`, value);
      if (why) {
        host.notify(why);
        host.touch();
        return;
      }
      host.edit('Move olet', (d) => {
        applyChainDimension(d, host.state.analysis, `olet:${id}`, value);
      });
    });
    // "CONT. ON SH.n" written at the olet's line (his ask, 2026-10-01); the
    // number his to change, cleared to take it off.
    nodeEditor.querySelector<HTMLSelectElement>('[data-f="elbow-turn"]')?.addEventListener('change', (e) => {
      const steps = Number((e.target as HTMLSelectElement).value);
      let refused: string | null = null;
      const tee = (host.state.analysis.nodeInfo.get(id)?.degree ?? 0) === 3;
      host.edit(tee ? 'Turn tee branch' : 'Turn elbow', (d) => {
        refused = turnElbow(d, id, steps);
      });
      if (refused) host.notify(refused);
      else host.notify(tee ? 'Branch turned: all on it goes round with it, every length kept.' : 'Elbow turned: the line after it goes round with it, every length kept.');
    });
    nodeEditor.querySelectorAll<HTMLInputElement>('[data-olet-sheet]').forEach((input) => {
      input.addEventListener('change', () => {
        const at = Number(input.dataset.oletSheet);
        const n = Math.round(Number(input.value));
        host.edit('Olet goes on', (d) => {
          const node = d.nodes.find((x) => x.id === id);
          if (!node) return;
          const marks = oletMarks(node).map((m) => ({ ...m }));
          const mark = marks[at];
          if (!mark) return;
          if (!input.value.trim() || !(n > 0)) {
            mark.note = undefined;
            if (d.itemOverrides) delete d.itemOverrides[`on:${id}:${mark.dir}`];
          } else if (mark.note && /SH\.?\s*\d+/i.test(mark.note)) mark.note = mark.note.replace(/(SH\.?\s*)\d+/i, `$1${n}`);
          else mark.note = `CONT. ON SH.${n}`;
          node.olets = marks;
          node.olet = undefined;
        });
      });
    });
    nodeEditor.querySelectorAll<HTMLSelectElement>('[data-olet-dn], [data-olet-dir]').forEach((select) => {
      select.addEventListener('change', () => {
        const isSize = select.dataset.oletDn !== undefined;
        const at = Number(isSize ? select.dataset.oletDn : select.dataset.oletDir);
        const value = select.value;
        host.edit(isSize ? 'Set branch size' : 'Turn olet', (d) => {
          const node = d.nodes.find((n) => n.id === id);
          if (!node) return;
          const marks = oletMarks(node).map((m) => ({ ...m }));
          if (!marks[at]) return;
          if (isSize) marks[at].dn = value;
          else marks[at].dir = value as Axis;
          node.olets = marks;
          node.olet = undefined;
        });
      });
    });
    nodeEditor.querySelector('[data-a="measure-from"]')?.addEventListener('click', () => host.measureFrom(id));
    nodeEditor.querySelector('[data-a="join-from"]')?.addEventListener('click', () => host.joinFrom(id));
    nodeEditor.querySelector('[data-a="remove-olet"]')?.addEventListener('click', () => {
      host.edit('Remove olet', (d) => removeOlet(d, id));
      host.select(null);
      host.notify('Olet removed; the header runs on whole.');
    });
    nodeEditor.querySelector('[data-a="remove-flanges"]')?.addEventListener('click', () => {
      host.edit('Remove flanges', (d) => removeFlangeJoint(d, id));
      host.select(null);
      host.notify('Flanges removed; the pipe runs straight through.');
    });
    nodeEditor.querySelector('[data-a="delete-node"]')?.addEventListener('click', () => {
      host.edit('Delete point', (d) => deletePoint(d, id));
      host.select(null);
    });
  }

  const circleEditor = body.querySelector<HTMLElement>('[data-editor="circle"]');
  if (circleEditor) {
    const id = circleEditor.dataset.id!;
    const withRing = (label: string, fn: (c: CircleNote) => void) =>
      host.edit(label, (d) => {
        const ring = d.circles?.find((c) => c.id === id);
        if (ring) fn(ring);
      }, { keepPanel: true });
    circleEditor.querySelector<HTMLInputElement>('[data-f="text"]')?.addEventListener('change', (e) => withRing('Circle note', (c) => { c.text = (e.target as HTMLInputElement).value.trim().toUpperCase(); }));
    circleEditor.querySelector('[data-a="circle-smaller"]')?.addEventListener('click', () => withRing('Circle smaller', (c) => { c.r = Math.max(c.r * 0.8, 1); }));
    circleEditor.querySelector('[data-a="circle-bigger"]')?.addEventListener('click', () => withRing('Circle bigger', (c) => { c.r *= 1.25; }));
    circleEditor.querySelector('[data-a="circle-remove"]')?.addEventListener('click', () => {
      host.edit('Remove circle', (d) => {
        d.circles = (d.circles ?? []).filter((c) => c.id !== id);
        if (d.circles.length === 0) d.circles = undefined;
        if (d.itemOverrides) delete d.itemOverrides[`cn:${id}`];
      });
      host.select(null);
    });
  }

  // Component editor.
  const equipEditor = body.querySelector<HTMLElement>('[data-editor="equipment"]');
  if (equipEditor) {
    const id = equipEditor.dataset.id!;
    const field = (name: string) => equipEditor.querySelector<HTMLInputElement & HTMLSelectElement>(`[data-f="${name}"]`);
    const withBox = (label: string, fn: (q: Equipment) => void) =>
      host.edit(label, (d) => {
        const box = d.equipment?.find((q) => q.id === id);
        if (box) fn(box);
      }, { keepPanel: true });
    field('name')?.addEventListener('change', (e) => withBox('Name equipment', (q) => { q.name = (e.target as HTMLInputElement).value.trim().toUpperCase(); }));
    for (const key of ['length', 'width'] as const) {
      field(key)?.addEventListener('change', (e) => {
        const value = Number((e.target as HTMLInputElement).value);
        if (Number.isFinite(value) && value > 0) withBox('Size equipment', (q) => { q[key] = value; });
      });
    }
    field('axis')?.addEventListener('change', (e) =>
      withBox('Turn equipment', (q) => {
        q.axis = (e.target as HTMLSelectElement).value as Axis;
        if (q.across === q.axis) q.across = q.axis === 'E' || q.axis === 'W' ? 'N' : 'E';
      }),
    );
    field('across')?.addEventListener('change', (e) => withBox('Turn equipment', (q) => { q.across = (e.target as HTMLSelectElement).value as Axis; }));
    for (const key of ['e', 'n', 'u'] as const) {
      field(key)?.addEventListener('change', (e) => {
        const value = Number((e.target as HTMLInputElement).value);
        if (Number.isFinite(value)) withBox('Move equipment', (q) => { q.at[key] = value; });
      });
    }
    // What goes in one side comes out the other: a new line from the far face.
    equipEditor.querySelector('[data-a="equip-draw"]')?.addEventListener('click', () => host.startFromEquipment(id));
    equipEditor.querySelector('[data-a="delete-equipment"]')?.addEventListener('click', () => {
      host.edit('Delete equipment', (d) => removeEquipment(d, id));
      host.select(null);
    });
  }

  const compEditor = body.querySelector<HTMLElement>('[data-editor="component"]');
  if (compEditor) {
    const id = compEditor.dataset.id!;
    const withComponent = (
      label: string,
      fn: (c: import('../model/types').InlineComponent) => void,
      options?: { keepPanel?: boolean },
    ) => {
      host.edit(label, (d) => {
        for (const run of d.runs) {
          const comp = run.inline.find((c) => c.id === id);
          if (comp) {
            fn(comp);
            run.inline.sort((a, b) => a.offset - b.offset);
            return;
          }
        }
      }, options);
    };
    const field = (name: string) => compEditor.querySelector<HTMLInputElement & HTMLSelectElement>(`[data-f="${name}"]`);
    field('replace')?.addEventListener('change', (e) => {
      const [kind, ends] = (e.target as HTMLSelectElement).value.split('|');
      host.replaceItem(id, kind as ComponentKind, ends === 'SW' || ends === 'THD' ? ends : undefined);
    });
    field('kind')?.addEventListener('change', (e) =>
      withComponent('Change component', (c) => {
        c.kind = (e.target as HTMLSelectElement).value as ComponentKind;
      }),
    );
    // Placed by either distance: set one and the other follows, the run itself
    // never changes length.
    field('offset')?.addEventListener('change', (e) => {
      const value = Number((e.target as HTMLInputElement).value);
      if (Number.isFinite(value)) withComponent('Move component', (c) => { c.offset = Math.max(0, value); });
    });
    field('toend')?.addEventListener('change', (e) => {
      const value = Number((e.target as HTMLInputElement).value);
      const run = drawing.runs.find((r) => r.inline.some((c) => c.id === id));
      if (!run || !Number.isFinite(value)) return;
      const total = runLength(drawing, run);
      withComponent('Move component', (c) => { c.offset = Math.max(0, Math.min(total, total - value)); });
    });
    field('dn')?.addEventListener('change', (e) =>
      withComponent('Change component size', (c) => {
        c.dn = (e.target as HTMLSelectElement).value;
      }),
    );
    const reducerChange = (turn = false) => {
      const large = field('red-large')?.value;
      const small = field('red-small')?.value;
      if (!large || !small) return;
      const flipNow = compEditor.querySelector<HTMLElement>('[data-a="red-flip"]')?.dataset.flip === '1';
      const flip = turn ? !flipNow : flipNow;
      host.edit(turn ? 'Turn reducer round' : 'Set reducer', (d) => applyReducer(d, id, large, small, flip));
    };
    for (const key of ['red-large', 'red-small']) field(key)?.addEventListener('change', () => reducerChange());
    compEditor.querySelector('[data-a="red-flip"]')?.addEventListener('click', () => reducerChange(true));
    field('flip')?.addEventListener('change', (e) =>
      withComponent('Turn item round', (c) => {
        c.flip = (e.target as HTMLSelectElement).value === 'start' ? true : undefined;
      }),
    );
    field('flange-std')?.addEventListener('change', (e) => {
      const value = (e.target as HTMLSelectElement).value;
      host.edit('Flange standard', (d) => setFlangeStd(d, { comp: compEditor.dataset.id! }, value === 'auto' ? undefined : (value as 'ASA' | 'DIN')));
    });
    field('last-flange')?.addEventListener('change', (e) => {
      const value = (e.target as HTMLSelectElement).value as 'flange' | 'none' | 'blind';
      host.edit('Last flange', (d) => setLastFlange(d, compEditor.dataset.id!, value));
    });
    field('ends')?.addEventListener('change', (e) =>
      withComponent('Change end preparation', (c) => {
        const value = (e.target as HTMLSelectElement).value;
        c.ends = value === 'auto' ? undefined : (value as EndType);
      }),
    );
    field('tag')?.addEventListener('change', (e) =>
      withComponent('Tag component', (c) => {
        c.tag = (e.target as HTMLInputElement).value || undefined;
      }, { keepPanel: true }),
    );
    field('support-type')?.addEventListener('change', (e) => {
      const value = (e.target as HTMLSelectElement).value;
      if (value === 'new') {
        host.editSupportType(null, compEditor.dataset.id!);
        return;
      }
      withComponent('Support type', (c) => {
        c.supportType = value || undefined;
      }, { keepPanel: true });
    });
    compEditor.querySelector('[data-a="support-type-edit"]')?.addEventListener('click', () => {
      const comp = host.state.drawing.runs.flatMap((r) => r.inline).find((c) => c.id === compEditor.dataset.id);
      if (comp?.supportType) host.editSupportType(comp.supportType);
    });
    field('note')?.addEventListener('change', (e) =>
      withComponent('Describe support', (c) => {
        const detail = (e.target as HTMLInputElement).value.trim();
        c.note = detail || undefined;
      }, { keepPanel: true }),
    );
    compEditor.querySelector('[data-a="delete-component"]')?.addEventListener('click', () => {
      host.edit('Remove component', (d) => removeComponent(d, id));
      host.select(null);
    });
  }

  // A hand sketch read into a drawing.
  for (const f of ['sketch-file', 'sketch-pdf'])
    body.querySelector<HTMLInputElement>(`[data-f="${f}"]`)?.addEventListener('change', (e) => {
      const file = (e.target as HTMLInputElement).files?.[0];
      if (file) host.setSketchImage(file);
    });
  body.querySelector<HTMLInputElement>('[data-f="claude-key"]')?.addEventListener('change', (e) => {
    host.setClaudeKey((e.target as HTMLInputElement).value);
  });
  body.querySelector('[data-a="claude-key-change"]')?.addEventListener('click', () => host.setClaudeKey(''));
  body.querySelector('[data-a="sketch-draw"]')?.addEventListener('click', () => {
    const key = body.querySelector<HTMLInputElement>('[data-f="claude-key"]');
    if (key && key.value.trim()) host.setClaudeKey(key.value);
    host.drawFromSketch(body.querySelector<HTMLInputElement>('[data-f="sketch-hint"]')?.value ?? '');
  });

  // Commands.
  body.querySelector('[data-a="run-commands"]')?.addEventListener('click', () => {
    const text = body.querySelector<HTMLTextAreaElement>('#command-text')?.value ?? '';
    host.applyCommands(text);
  });
  body.querySelector('[data-a="clear-commands"]')?.addEventListener('click', () => {
    const area = body.querySelector<HTMLTextAreaElement>('#command-text');
    if (area) area.value = '';
    host.state.commandText = '';
    host.state.commandErrors = [];
    host.touch();
  });
  body.querySelector<HTMLTextAreaElement>('#command-text')?.addEventListener('input', (e) => {
    host.state.commandText = (e.target as HTMLTextAreaElement).value;
  });

  // Exports.
  const bomCsv = () => {
    const rows = [['Item', 'Description', 'Size', 'Schedule', 'Quantity', 'Unit']];
    host.state.analysis.bom.forEach((line, i) => {
      rows.push([
        String(i + 1),
        line.description,
        sizeLabel(line.dn),
        line.schedule,
        line.unit === 'm' ? line.quantity.toFixed(2) : String(Math.round(line.quantity)),
        line.unit,
      ]);
    });
    return toCsv(rows);
  };
  const weldCsv = () => {
    const rows = [['Weld', 'Size', 'Preparation', 'Joins', 'Pipe net mm']];
    for (const w of host.state.analysis.welds) {
      rows.push([w.number, sizeLabel(w.dn), w.joint, w.joins, pipeNetAt(host.state.analysis, w.key)]);
    }
    return toCsv(rows);
  };

  body.querySelector('[data-a="copy-bom"]')?.addEventListener('click', () => {
    host.copy('Bill of materials', bomCsv());
  });
  // Where an item's balloon is: on a place picked, where there is room, or none.
  body.querySelectorAll<HTMLSelectElement>('[data-balloon-at]').forEach((select) => {
    select.addEventListener('change', () => {
      const line = select.dataset.balloonAt!;
      const value = select.value;
      host.edit('Place balloon', (d) => {
        const next = { ...d.balloons };
        if (value === 'auto') delete next[line];
        else if (value === 'none') next[line] = { hidden: true };
        else next[line] = { at: value };
        d.balloons = next;
      });
    });
  });
  body.querySelectorAll<HTMLElement>('[data-a="balloon-here"]').forEach((button) => {
    button.addEventListener('click', () => {
      const line = button.dataset.line!;
      const key = button.dataset.key!;
      host.edit('Place balloon', (d) => {
        d.balloons = { ...d.balloons, [line]: { at: key } };
        if (d.itemOverrides) delete d.itemOverrides[key];
      });
    });
  });
  body.querySelectorAll<HTMLElement>('[data-a="balloon-off"]').forEach((button) => {
    button.addEventListener('click', () => {
      const line = button.dataset.line!;
      host.edit('Take balloon off', (d) => {
        d.balloons = { ...d.balloons, [line]: { hidden: true } };
      });
    });
  });
  // A list line's name, typed over: kept with the drawing and printed as typed.
  body.querySelectorAll<HTMLElement>('[data-bom-name]').forEach((cell) => {
    const key = cell.dataset.bomName!;
    const own = key.split('|')[1] ?? '';
    const shown = cell.textContent ?? '';
    const commit = () => {
      const value = (cell.textContent ?? '').trim().toUpperCase();
      if (value === shown.trim()) return;
      host.edit('Rename list item', (d) => {
        if (value && value !== own) d.bomNames = { ...d.bomNames, [key]: value };
        else if (d.bomNames) delete d.bomNames[key];
      });
    };
    cell.addEventListener('blur', commit);
    cell.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        cell.blur();
      }
    });
  });
  // Weld numbers, typed either on the list or against the picked weld.
  const renumber = (key: string, value: string) => {
    host.edit('Renumber weld', (d) => {
      const number = value.trim();
      if (number) d.weldOverrides[key] = { ...d.weldOverrides[key], number };
      else delete d.weldOverrides[key];
    }, { keepPanel: true });
    // The numbers after it run on from it: show them without rebuilding
    // the list under the field being typed in.
    const jointOf = new Map(host.state.analysis.joints.map((j) => [j.key, j]));
    body.querySelectorAll<HTMLInputElement>('[data-weld-no]').forEach((other) => {
      const joint = jointOf.get(other.dataset.weldNo!);
      if (other !== document.activeElement) other.value = joint?.number ?? other.value;
      // A number naming another size than the weld's pipe is shown so.
      other.classList.toggle('size-mismatch', !!joint?.sizeMismatch);
    });
    const typed = jointOf.get(key);
    if (typed?.sizeMismatch) host.notify(`${typed.number} reads ${typed.sizeMismatch.replace('-', ' ')}", but this weld is on ${sizeLabel(typed.dn)} pipe. The ${sizeLabel(typed.dn)} welds after it keep their numbers.`);
  };
  body.querySelectorAll<HTMLInputElement>('[data-weld-no]').forEach((input) => {
    input.addEventListener('change', () => renumber(input.dataset.weldNo!, input.value));
  });
  body.querySelectorAll<HTMLElement>('[data-restore-weld]').forEach((button) => {
    button.addEventListener('click', () => {
      const key = button.dataset.restoreWeld!;
      host.edit('Weld here', (d) => {
        if (d.weldOverrides[key]) delete d.weldOverrides[key].skip;
      });
    });
  });
  body.querySelectorAll<HTMLElement>('[data-weld-row]').forEach((row) => {
    row.addEventListener('click', (event) => {
      if ((event.target as HTMLElement).tagName === 'INPUT') return;
      host.select({ kind: 'weld', key: row.dataset.weldRow! });
    });
  });
  const weldEditor = body.querySelector<HTMLElement>('[data-editor="weld"]');
  if (weldEditor) {
    weldEditor.querySelector<HTMLInputElement>('[data-f="number"]')?.addEventListener('change', (e) => {
      renumber(weldEditor.dataset.key!, (e.target as HTMLInputElement).value);
    });
  }
  body.querySelector<HTMLSelectElement>('[data-f="weld-scheme"]')?.addEventListener('change', (e) => {
    const project = (e.target as HTMLSelectElement).value === 'project';
    host.setProjectWeldCode(project ? host.state.drawing.meta.weldCode || suggestWeldCode(host.state.drawing.meta.project || '') : null);
  });
  body.querySelector('[data-a="flow-number"]')?.addEventListener('click', () => {
    const point = flowPoint(host);
    if (point) host.numberFrom(point);
  });
  body.querySelector('[data-a="flow-reset"]')?.addEventListener('click', () => host.numberFrom(null));
  body.querySelector<HTMLInputElement>('[data-f="weld-code"]')?.addEventListener('change', (e) => {
    const value = (e.target as HTMLInputElement).value.trim();
    if (value) host.setProjectWeldCode(value);
  });
  body.querySelector('[data-a="copy-welds"]')?.addEventListener('click', () => {
    host.copy('Weld schedule', weldCsv());
  });
  // A butt weld every 6 m on every length over the stock (his ask, 2026-10-26).
  body.querySelector('[data-a="stock-welds"]')?.addEventListener('click', () => {
    const count = addStockWelds(JSON.parse(JSON.stringify(host.state.drawing)));
    if (count === 0) {
      host.notify('No length of butt-welded pipe on this sheet is over 6 m.');
      return;
    }
    host.edit('Weld every 6 m', (d) => {
      addStockWelds(d);
    });
    host.notify(`${count} weld${count === 1 ? '' : 's'} put in, pipe to pipe, so no length of butt-welded pipe is over 6 m. Undo takes ${count === 1 ? 'it' : 'them'} out.`);
  });

  // Pipe and fitting thickness.
  const lineEditor = body.querySelector<HTMLElement>('[data-editor="line"]');
  if (lineEditor) {
    lineEditor.querySelector<HTMLSelectElement>('[data-f="pipesch"]')?.addEventListener('change', (e) => {
      const value = (e.target as HTMLSelectElement).value;
      host.edit('Set pipe schedule', (d) => {
        d.options.pipeSchedule = value;
        // The schedule is a property of the line, so it carries to every run.
        for (const run of d.runs) {
          if (schedulesFor(run.dn).includes(value)) run.schedule = value;
        }
      });
    });
    lineEditor.querySelector<HTMLSelectElement>('[data-f="fitthk"]')?.addEventListener('change', (e) => {
      const value = (e.target as HTMLSelectElement).value;
      host.edit('Set fitting thickness', (d) => {
        d.options.fittingThickness = value;
      });
    });
  }

  // Logo.
  body.querySelector('[data-a="pick-logo"]')?.addEventListener('click', () => host.pickLogo());
  body.querySelector('[data-a="clear-logo"]')?.addEventListener('click', () => {
    host.edit('Restore default logo', (d) => {
      d.meta.logo = DEFAULT_LOGO;
    });
  });

  // Title block.
  body.querySelectorAll<HTMLInputElement>('[data-meta]').forEach((input) => {
    input.addEventListener('change', () => {
      const key = input.dataset.meta as keyof import('../model/types').Meta;
      host.edit('Edit title block', (d) => {
        if (key === 'notes') d.meta.notes = input.value.trim() ? input.value : undefined;
        else d.meta[key] = input.value;
      }, { keepPanel: true });
    });
  });
}

export function fileStem(host: Host): string {
  const meta = host.state.drawing.meta;
  const base = meta.lineNumber || meta.drawingNo || meta.project || 'isometric';
  return base.replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase() || 'isometric';
}

export function toCsv(rows: string[][]): string {
  return rows
    .map((row) => row.map((cell) => (/[",\n]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell)).join(','))
    .join('\n');
}
