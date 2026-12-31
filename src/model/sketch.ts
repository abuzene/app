import Anthropic from '@anthropic-ai/sdk';
import { betaJSONSchemaOutputFormat } from '@anthropic-ai/sdk/helpers/beta/json-schema.mjs';
import type { Drawing } from './types';
import { initialCommandState, runCommands, type CommandError } from './commands';
import { addStockWelds, autoCouplings } from './edit';
import { uid } from './drawing';

/**
 * A hand sketch read into a drawing (his ask, 2026-12-28: "a place in the
 * app to upload a hand drawing as a picture, then with a button turn it
 * into a drawing in the app"). The photo goes to Claude with the rules
 * learned from his CHAM sheet; what comes back is the route in the Command
 * tab's own language, so it can be read, corrected and applied again by
 * hand, plus the title block, his notes and what was guessed.
 */

/** Where the key to the Claude API is kept, on this device only. */
export const CLAUDE_KEY = 'iso-draw.claude.key';
/** The model that reads the sketch. */
export const SKETCH_MODEL = 'claude-opus-5-6';

export interface SketchReading {
  /** The route as Command tab lines. */
  commands: string;
  project: string;
  lineNumber: string;
  /** The letters before the size in his weld numbers ("CHAM" of "CHAM 6.1"); empty for W1, W2… */
  weldCode: string;
  /** Notes for the sheet, in capitals: field welds, allowances, what the sketch says in words. */
  notes: string[];
  /** A pipe-to-pipe weld drawn along a run longer than 6 m: cut every 6 m. */
  stockWelds: boolean;
  /** What could not be read for certain, for him to check. */
  assumptions: string[];
}

const SHEET_SCHEMA = {
  type: 'object',
  properties: {
    commands: { type: 'string' },
    project: { type: 'string' },
    lineNumber: { type: 'string' },
    weldCode: { type: 'string' },
    notes: { type: 'array', items: { type: 'string' } },
    stockWelds: { type: 'boolean' },
    assumptions: { type: 'array', items: { type: 'string' } },
  },
  required: ['commands', 'project', 'lineNumber', 'weldCode', 'notes', 'stockWelds', 'assumptions'],
  additionalProperties: false,
} as const;

/**
 * One entry a sheet: a scan of several sketches is drawn as several sheets
 * of one project (his ask, 2026-12-31: "I got the first drawing — what
 * about the rest?").
 */
const SCHEMA = {
  type: 'object',
  properties: { sheets: { type: 'array', items: SHEET_SCHEMA } },
  required: ['sheets'],
  additionalProperties: false,
} as const;

export const SKETCH_PROMPT = `You read a fabricator's hand-drawn piping isometric (a photo of a sheet of isometric paper) and write it out for a piping isometric app, in the app's routing command language.

THE SHEET
- It may come as a photo or as a scanned PDF of one or more pages. Every separate sketch (usually a page of its own, with its own title block or line number) is a sheet of its own: give one entry in sheets for each, in the order of the pages, and leave none out. A page that is only a closer view or a second photo of a sketch already read is not a sheet of its own: read it with that sketch.
- Sketches that carry on from one another (CONT., continuation or match marks, the last weld number of one going on in the next) are still one sheet each: end the first with END CONT where it goes on, and start the next from that point (with END CONT right after ORIGIN when it starts from another sheet), its welds numbered on as written.
- The photo may be turned or upside down. Find the sheet's upright from the title block (bottom right when upright, with the PLATINUM logo) and from the writing, and read the directions on the upright sheet.
- Isometric directions on the upright sheet: North = up and to the right (30 degrees above horizontal), East = down and to the right, Up = straight up. South = down-left, West = up-left, Down = straight down.
- The sketch is NOT to scale. Lengths come only from the figures written beside the lines, in millimetres. Never measure a line.
- Writing may be in Hebrew. Hebrew notes say things like "existing" (קיים), "connection" (חיבור), "support" (תמיכה), "height" (גובה), "between" (בין). Scribbled-out writing is struck off: ignore it.

WHAT IS DRAWN
- Runs are single lines; a corner is a 90 degree elbow. A figure along a run is the length of the run from elbow centre to elbow centre, or to the end of the line.
- Weld numbers sit at dots on the line, numbered in order along the route, e.g. "6.1, 6.2 ...", "CHAM 6.1" or "W1". Letters before the number (CHAM) are the project's weld code; the number before the point is the pipe size in inches (6.1 = a 6 inch line, weld 1). Two welds close together at a corner are the elbow's two welds.
- A short bar drawn across the very end of a line, with a weld number there, is a weld neck flange welded to the pipe at that end: END FLG. Write it on both ends that have one; the first end with END FLG right after ORIGIN.
- "FW" (an arrow to a weld) marks a field weld: put "FW = FIELD WELD: <numbers>" in notes.
- "1080 + 10" means the run is 1080 with 10 mm extra left for fitting on site: route 1080 and add a note.
- A dot with no corner along a long run, numbered as a weld, is a pipe-to-pipe weld: set stockWelds true when a run is over 6000 mm and such a weld is drawn on it (the app cuts it every 6 m itself; do not split the run in the commands).
- A support is a small symbol on the pipe with a leg to the floor (often with its height, e.g. a vertical line marked 2620, or "H=2620"). Place each with +SUP <mm from the run's start> H=<height>, or +SUP H=<height> when its place is not given (middle of the run). A figure between two supports (e.g. "3000 between supports") places the second one from the first.
- Valves, flanges in the line, reducers and branches: use the commands below; a branch off the line is a tee: MARK the point, route on, then GOTO it and route the branch.

THE COMMAND LANGUAGE (one per line)
6"              the pipe size (1/2", 3/4", 1", 1 1/2", 2", 3", 4", 6", 8"...) before the first run
STD             the schedule (STD, SCH40, XS, SCH80); STD unless written
ORIGIN 0 0 0    always the third line
END FLG         right after ORIGIN: a flange on the line's first end; at the end: on the last end (also END CAP, END BLIND)
S 900           a run of 900 mm south from the current point (N S E W U D)
+SUP 500 H=2620 a support 500 mm along the last run
+BALL 400       a flanged ball valve 400 mm along the last run (+GATE, +GLOBE, +CHECK, +BUTTERFLY)
+FLG 200        a flanged joint 200 mm along the last run
+RED            a concentric reducer in the middle of the last run (+ECC for eccentric); write the new size after it
MARK t1 / GOTO t1   remember a point / carry on from it (a tee)

Start the route at the end where weld 1 is, so the app numbers the welds in the sketch's order.

ANSWER (for each sheet)
- commands: the whole route, size and schedule first, ORIGIN 0 0 0 third.
- project: the project name if written (else the weld code, else empty); the same on every sheet of one project. lineNumber: e.g. 6" CHAM. weldCode: the letters before the weld numbers, else empty.
- notes: short notes for the printed sheet, in capitals.
- assumptions: every point you were not sure of, one short sentence each, in English, so the fabricator can check it.`;

/**
 * What is sent to be read: a photo (made a JPEG) or a scanned PDF as it is
 * (his ask, 2026-12-31: "add the option to upload a scanned PDF file").
 * `url` is the photo's thumbnail; a PDF has none, only its name and pages.
 */
export interface SketchSource {
  kind: 'image' | 'pdf';
  data: string;
  url: string;
  name: string;
  pages: number;
}

/** The most a PDF may be: the request is capped at 32 MB, base64 adds a third. */
export const SKETCH_PDF_MAX = 20 * 1024 * 1024;

/** A photo, or a scanned PDF, ready to send. */
export async function sketchSource(file: File): Promise<SketchSource> {
  const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
  if (!isPdf) {
    const img = await sketchImage(file);
    return { kind: 'image', ...img, name: file.name, pages: 1 };
  }
  if (file.size > SKETCH_PDF_MAX) throw new Error('too big');
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (String.fromCharCode(...bytes.subarray(0, 5)) !== '%PDF-') throw new Error('not a PDF');
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return { kind: 'pdf', data: btoa(bin), url: '', name: file.name, pages: pdfPages(bin) };
}

/** Pages in a PDF, counted from its page objects (0 when they are packed away). */
function pdfPages(bin: string): number {
  return (bin.match(/\/Type\s*\/Page(?![s\w])/g) ?? []).length;
}

/** A photo made small enough to send: at most 1568 px on its long side, as JPEG. */
export async function sketchImage(file: Blob): Promise<{ data: string; url: string }> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const k = Math.min(1, 1568 / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(img.naturalWidth * k));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * k));
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('No canvas to read the picture');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const jpeg = canvas.toDataURL('image/jpeg', 0.86);
    return { data: jpeg.slice(jpeg.indexOf(',') + 1), url: jpeg };
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * Sends the photo or PDF to Claude and returns what it read, a sheet a
 * sketch. Streamed, so a scan of many sketches has room to be written out.
 */
export async function readSketch(apiKey: string, source: Pick<SketchSource, 'kind' | 'data'>, hint = ''): Promise<SketchReading[]> {
  const client = new Anthropic({ apiKey, dangerouslyAllowBrowser: true });
  const stream = client.beta.messages.stream({
    model: SKETCH_MODEL,
    max_tokens: 64000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    output_config: { effort: 'high', format: betaJSONSchemaOutputFormat(SCHEMA) },
    system: SKETCH_PROMPT,
    messages: [
      {
        role: 'user',
        content: [
          source.kind === 'pdf'
            ? { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: source.data } }
            : { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: source.data } },
          { type: 'text', text: `Read this ${source.kind === 'pdf' ? 'scanned sketch (PDF), every sketch in it,' : 'sketch'} into the app's commands.${hint.trim() ? `\nThe fabricator adds: ${hint.trim()}` : ''}` },
        ],
      },
    ],
  });
  const response = await stream.finalMessage();
  if (response.stop_reason === 'refusal') throw new Error('Claude declined to read this picture.');
  if (response.stop_reason !== 'end_turn') {
    throw new Error(`The sketch could not be read (${response.stop_reason ?? 'no answer'}). Try again.`);
  }
  // After a fallback the answer is the text past the last fallback block.
  const blocks = response.content as { type: string; text?: string }[];
  const from = blocks.map((b) => b.type).lastIndexOf('fallback') + 1;
  const text = blocks.slice(from).filter((b) => b.type === 'text').map((b) => b.text ?? '').join('');
  let parsed: { sheets?: SketchReading[] };
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('The answer came back broken. Try again.');
  }
  const sheets = (parsed.sheets ?? []).filter((r) => r.commands?.trim());
  if (!sheets.length) throw new Error('No line was found in it.');
  return sheets;
}

/**
 * Lays what was read on to an empty drawing: the route, not to scale, its
 * title block and notes, and a weld every 6 m where the sketch has one. A
 * run cut by those welds keeps its whole length as a dimension by hand.
 */
export function applySketch(
  drawing: Drawing,
  reading: SketchReading,
  dn: string,
  schedule: string,
): { errors: CommandError[]; dn: string; schedule: string } {
  drawing.options.schematic = true;
  const result = runCommands(drawing, reading.commands, initialCommandState(dn, schedule));
  autoCouplings(drawing);
  const clean = (s: string) => s.trim().toUpperCase();
  if (reading.project.trim()) drawing.meta.project = clean(reading.project);
  if (reading.lineNumber.trim()) drawing.meta.lineNumber = clean(reading.lineNumber);
  if (reading.weldCode.trim()) drawing.meta.weldCode = clean(reading.weldCode);
  const notes = reading.notes.map(clean).filter(Boolean);
  if (notes.length) drawing.meta.notes = notes.join('\n');
  if (reading.stockWelds) {
    const ends = new Map(drawing.runs.map((r) => [r.id, r.to]));
    if (addStockWelds(drawing) > 0) {
      for (const run of drawing.runs) {
        const to = ends.get(run.id);
        if (to && to !== run.to) (drawing.measures ??= []).push({ id: uid('m'), a: run.from, b: to });
      }
    }
  }
  return { errors: result.errors, dn: result.state.dn, schedule: result.state.schedule };
}
