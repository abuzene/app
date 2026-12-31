import type { Analysis } from '../model/drawing';
import type { CommandState } from '../model/commands';
import type { Axis, ComponentKind, Drawing, JointType } from '../model/types';
import type { Preview, Selection, ViewBox } from '../render/renderer';
import type { LibraryEntry } from '../model/library';
import type { DriveStatus } from '../model/drive';
import type { FolderStatus } from '../model/folder';

export type TabId = 'route' | 'command' | 'items' | 'welds' | 'supports' | 'title' | 'projects';

export interface AppState {
  drawing: Drawing;
  analysis: Analysis;
  selection: Selection;
  preview: Preview | null;
  /** A dimension by hand being put in: the point it starts from. */
  measureFrom: string | null;
  /** An open end being joined to another: the end it starts from. */
  joinFrom: string | null;
  /** An item on a line to be replaced by the next one picked in the palette. */
  replacing?: string | null;
  commandState: CommandState;
  commandText: string;
  commandErrors: { line: number; text: string; message: string }[];
  tab: TabId;
  currentDn: string;
  currentSchedule: string;
  view: ViewBox;
  /** The Projects tab shows the five most recent unless asked for all. */
  showAllProjects?: boolean;
}

/** The surface the tool rail and side panels use to talk back to the app. */
export interface Host {
  state: AppState;
  /**
   * Applies an edit, recording it for undo and recomputing the analysis.
   *
   * Text fields pass `keepPanel` so that committing one field does not rebuild
   * the panel underneath the field the user has just moved to.
   */
  edit(label: string, mutator: (drawing: Drawing) => void, options?: { keepPanel?: boolean }): void;
  /** Changes view-only state without touching the undo history. */
  touch(): void;
  select(selection: Selection): void;
  setTab(tab: TabId): void;
  applyCommands(text: string): void;
  /** A hand sketch to read into a drawing: the photo or scanned PDF picked, the key, how it went. */
  sketchState(): { image: { kind: 'image' | 'pdf'; url: string; name: string; pages: number } | null; busy: boolean; hasKey: boolean; assumptions: string[]; message: string };
  setSketchImage(file: File): void;
  setClaudeKey(key: string): void;
  drawFromSketch(hint: string): void;
  download(filename: string, content: string, mime: string): void;
  /** Puts text on the clipboard, falling back to showing it for manual copying. */
  copy(label: string, content: string): void;
  notify(message: string): void;
  /** Asks for an image file and stores it in the title block. */
  pickLogo(): void;
  /** Leaves the route ready to carry on from this point. */
  continueFrom(nodeId: string): void;
  /** Puts a point on the far side of an equipment box and arms the pencil there. */
  startFromEquipment(id: string): void;
  /** Opens a dimension on the drawing for typing: the run and which piece of it. */
  /** Opens a dimension's figure to be typed over: "runId:index", "hdr:chainId:index|all" or "meas:id". */
  editDimension(key: string): void;
  /** Puts the pencil down: nothing is armed to draw from. */
  stopDrawing(): void;
  /** Every drawing kept on this device, newest first. */
  library(): LibraryEntry[];
  /** Brings a kept drawing back on screen. */
  openFromLibrary(id: string): void;
  removeFromLibrary(id: string): void;
  /** A sheet removed lately put back in its place in its project. */
  putBackSheet(binId: string): void;
  /** Copy the points in a box (Copy area), or paste what was copied. */
  startCopyArea(): void;
  paste(): void;
  hasClipboard(): boolean;
  /**
   * Starts the next sheet of the project on screen: same title block, same
   * pipe, the sheet count moved on. Picked on an open end, that end is marked
   * as continuing on the new sheet, and the new sheet starts from it.
   */
  newSheetInProject(): void;
  /** Ends the sheet at a pipe; all beyond it goes to a new sheet after this one. */
  splitSheetHere(runId: string): void;
  /** Numbers the welds along the flow from this point (weld 1 nearest it); null goes back to the line's own start. */
  numberFrom(nodeId: string | null): void;
  /** Divides the drawing on screen into as few sheets as read clearly. */
  divideIntoSheets(): void;
  /** Puts the project's sheets back as they were before the last division. */
  undoDivision(): void;
  /** Whether the project on screen has a division to undo. */
  canUndoDivision(): boolean;
  /** Takes the length of pipe picked out, the items either side meeting; false when none is picked. */
  closePickedPiece(): boolean;
  /** The print dialog for a project, all its sheets picked. */
  printProject(name: string): void;
  /**
   * The support type editor: an existing type by id, or a new one (of a
   * shape, else the first), given on saving to the support `forComp`.
   */
  editSupportType(id: string | null, forComp?: string, shape?: import('../model/supports').SupportShape): void;
  /** The print dialog with the support detail sheets picked. */
  printSupports(): void;
  /** The support detail sheets, to arrange by hand. */
  arrangeSupports(): void;
  /** Welds numbered across the project with this code ("HYF 1/2.1"), or per sheet (null). */
  setProjectWeldCode(code: string | null): void;
  /** Google Drive: whether the app is signed in, and what the last sync moved. */
  driveStatus(): DriveStatus;
  /** Keeps the OAuth client id and goes to Google's sign-in page. */
  driveConnect(clientId: string): void;
  /** Moves the newer copy of every sheet each way between this device and Drive. */
  driveSync(): void;
  driveSignOut(): void;
  /** A folder on this computer: whether this browser can, which one, and the last sync. */
  folderStatus(): FolderStatus;
  /** Asks for a folder and syncs with it. */
  folderConnect(): void;
  /** Allows the folder kept from before again, after a restart. */
  folderAllow(): void;
  folderSync(): void;
  folderForget(): void;
  /**
   * Asks how a reducer goes in: its two sizes, which way round, and whether
   * to carry on drawing from its far end. Null when the box is dismissed.
   */
  reducerDialog(ask: ReducerAsk): Promise<ReducerChoice | null>;
  /** Asks which way an olet's branch goes and what size it is. */
  oletDialog(ask: OletAsk): Promise<OletChoice | null>;
  /** Asks which way a 45° elbow on an end turns, and how long its pipe is. */
  elbow45Dialog(ask: { ways: Axis[]; dn: string }): Promise<{ turn: Axis; length: number } | null>;
  /** The point the pencil is armed at, if any. */
  drawingFrom(): string | null;
  /** Makes this the size the next runs are drawn with. */
  setCurrentSize(dn: string): void;
  /** Puts another item in the place of one on a line; says why not when it cannot. */
  replaceItem(compId: string, kind: ComponentKind, ends?: 'SW' | 'THD'): void;
  /** The next pen drag draws a box round part of the drawing, to move what it holds. */
  startArea(): void;
  /** The next pen drag draws a circle, then a note is written on it. */
  startCircle(): void;
  /** Starts a dimension by hand from a point; the next point tapped ends it. */
  measureFrom(nodeId: string): void;
  /** Starts joining an open end to another; the next end tapped is joined to it. */
  joinFrom(nodeId: string): void;
}

export interface ReducerAsk {
  kind: 'RED_CONC' | 'RED_ECC';
  large: string;
  small: string;
  /** Where it goes: on the end of the line, or along a run. */
  atEnd: boolean;
  /** Whether drawing can carry on from it: an open end, not one wearing a flange. */
  drawOn: boolean;
  /** The end piece it sits against, when the end wears one: "WELD NECK FLANGE". */
  against?: string;
  /** What the picture shows either side, left then right, when not the usual. */
  sides?: [string, string];
  /** The large end on the right of the picture to begin with. */
  largeRight?: boolean;
}

export interface OletAsk {
  /** An olet (the default), or a tee: a tee's branch way is where it is drawn, so only its size is asked. */
  kind?: 'olet' | 'tee';
  joint: JointType;
  /** A half coupling rather than an olet (asked the same way). */
  half?: boolean;
  /** The header's size. */
  header: string;
  /** The header's direction, which the branch cannot share. */
  along: Axis | null;
  /** Ways already taken by olets on the same point. */
  taken?: Axis[];
}

export interface OletChoice {
  dn: string;
  dir: Axis;
}

export interface ReducerChoice {
  large: string;
  small: string;
  /** The large end away from the open end, or towards the run's end. */
  largeOutward: boolean;
  drawOn: boolean;
}
