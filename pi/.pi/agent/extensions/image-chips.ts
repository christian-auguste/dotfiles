/**
 * image-chips — omp-style colored chips for pasted images in the composer
 *
 * Pasting an image (pi inserts its file path via insertTextAtCursor) shows
 * a short chip such as `[🖼#1]` instead of the path. Backspace or Delete
 * anywhere in the chip removes all of it.
 *
 * The editor text holds only the plain token. Its color is added while
 * drawing, so escape codes never affect wrapping or reach the model. The
 * file path lives in a map keyed by chip number.
 *
 * On submit, each chip becomes "Image N" and the file is attached. If the
 * file can't be read, its path is sent as text and the user is told.
 *
 * Terminals cannot be queried for their font, so the glyph is chosen with
 * $PI_CHIP_PRESET (emoji, nerd, ascii) or cycled with /chips.
 */
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { extname, isAbsolute } from "node:path";
import { CustomEditor, type ExtensionAPI, type InputEvent } from "@earendil-works/pi-coding-agent";

type ImageContent = NonNullable<InputEvent["images"]>[number];

const GLYPHS = { emoji: "\u{1F5BC}", nerd: "\u{f03e}", ascii: "img" } as const;
type Preset = keyof typeof GLYPHS;
const PRESETS: Preset[] = ["emoji", "nerd", "ascii"];

/** 256-color cycle: red, blue, green, violet, gold. */
const CHIP_COLORS = [203, 75, 114, 176, 215];

const MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
};

const BACKSPACE = "\x7f";
const DELETE = "\x1b[3~";

/** Matches every preset's glyph, so chips survive a /chips change. */
const CHIP = new RegExp(`\\[(?:${Object.values(GLYPHS).join("|")})#(\\d+)\\]`, "gu");

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const graphemeCount = (s: string): number => [...graphemes.segment(s)].length;

function isImageFile(path: string): boolean {
  return isAbsolute(path) && extname(path).toLowerCase() in MIME && existsSync(path);
}

export default function (pi: ExtensionAPI) {
  let preset = PRESETS.find((p) => p === process.env.PI_CHIP_PRESET) ?? "emoji";
  // Kept after submit so a message recalled from history still has its images.
  const chipPaths = new Map<number, string>();

  function chipFor(path: string): string {
    const id = chipPaths.size + 1;
    chipPaths.set(id, path);
    return `[${GLYPHS[preset]}#${id}]`;
  }

  /** Replace image paths in pasted text. A whole line may be one path with spaces. */
  function chipify(text: string): string {
    return text
      .split(/(\r?\n)/)
      .map((line) => {
        const path = line.trim();
        if (isImageFile(path)) return line.replace(path, () => chipFor(path));
        return line.replace(/\S+/g, (word) => (isImageFile(word) ? chipFor(word) : word));
      })
      .join("");
  }

  class ChipEditor extends CustomEditor {
    override insertTextAtCursor(text: string): void {
      // Shell commands need the real path.
      const isBash = this.getText().trimStart().startsWith("!");
      super.insertTextAtCursor(isBash ? text : chipify(text));
    }

    override render(width: number): string[] {
      return super.render(width).map((line) =>
        line.replace(CHIP, (chip, id: string) => {
          if (!chipPaths.has(Number(id))) return chip;
          const color = CHIP_COLORS[(Number(id) - 1) % CHIP_COLORS.length];
          return `\x1b[1;38;5;${color}m${chip}\x1b[22;39m`;
        }),
      );
    }

    /** Send one delete key per character on each side of the cursor. */
    private deleteChipAtCursor(backward: boolean): boolean {
      const { line, col } = this.getCursor();
      const text = this.getLines()[line] ?? "";
      for (const match of text.matchAll(CHIP)) {
        const start = match.index;
        const end = start + match[0].length;
        const touches = backward ? col > start && col <= end : col >= start && col < end;
        if (!touches || !chipPaths.has(Number(match[1]))) continue;
        for (let i = graphemeCount(text.slice(start, col)); i > 0; i -= 1) super.handleInput(BACKSPACE);
        for (let i = graphemeCount(text.slice(col, end)); i > 0; i -= 1) super.handleInput(DELETE);
        return true;
      }
      return false;
    }

    override handleInput(data: string): void {
      if (data === BACKSPACE || data === "\b") {
        if (this.deleteChipAtCursor(true)) return;
      } else if (data === DELETE) {
        if (this.deleteChipAtCursor(false)) return;
      }
      super.handleInput(data);
    }
  }

  pi.on("session_start", async (_event, ctx) => {
    if (!ctx.hasUI) return;
    ctx.ui.setEditorComponent(
      // Pi's default editor shows working status in its border, so keep that.
      (tui, theme, keybindings) => new ChipEditor(tui, theme, keybindings, { embedWorkingStatus: true }),
    );
  });

  pi.on("input", async (event, ctx) => {
    const images: ImageContent[] = [...(event.images ?? [])];
    const missing: string[] = [];
    let text = "";
    let last = 0;

    for (const match of event.text.matchAll(CHIP)) {
      const path = chipPaths.get(Number(match[1]));
      if (path === undefined) continue;
      text += event.text.slice(last, match.index);
      last = match.index + match[0].length;
      try {
        const data = (await readFile(path)).toString("base64");
        images.push({ type: "image", data, mimeType: MIME[extname(path).toLowerCase()] });
        text += `Image ${images.length}`;
      } catch {
        missing.push(path);
        text += path;
      }
    }

    if (last === 0) return { action: "continue" };
    if (missing.length > 0 && ctx.hasUI) {
      ctx.ui.notify(`Could not attach ${missing.join(", ")}`, "warning");
    }
    return { action: "transform", text: text + event.text.slice(last), images };
  });

  pi.registerCommand("chips", {
    description: "Cycle the image-chip glyph preset (emoji / nerd / ascii)",
    handler: async (_args, ctx) => {
      preset = PRESETS[(PRESETS.indexOf(preset) + 1) % PRESETS.length];
      ctx.ui.notify(`Image chips now use the ${preset} glyph preset`, "info");
    },
  });
}
