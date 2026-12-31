import {
  type JournalRow,
  type MemoryForm,
  type MemorySaveResult,
  type Notebook,
  notebooks,
  noteLimits,
} from "../shared/memory-api";
import type { JournalEntry } from "./journal";
import { looksSecret, notesIn, type Notes } from "./memory";

/** The same text, whichever way its lines end. */
const same = (a: string, b: string) =>
  a.replaceAll("\r\n", "\n").trimEnd() === b.replaceAll("\r\n", "\n").trimEnd();

/** The journal as the window shows it, newest first. */
export function journalRows(
  entries: readonly JournalEntry[],
  texts: Notes,
  wayText: (file: string) => string | undefined = () => undefined,
): JournalRow[] {
  const there = {
    user: new Set(notesIn(texts.user)),
    self: new Set(notesIn(texts.self)),
    days: new Set(notesIn(texts.days)),
  };

  return entries.toReversed().map(({ added, removed, file, before, after, ...entry }) => {
    if (entry.about === "ways") {
      const current = file !== undefined && wayText(file) === after;

      return {
        ...entry,
        changed: before !== undefined,
        added: added.map((text) => ({ text, there: current })),
        removed,
        undoable: current,
      };
    }

    const now = there[entry.about];

    return {
      ...entry,
      added: added.map((text) => ({ text, there: now.has(text) })),
      removed,
      undoable: added.every((text) => now.has(text)) && removed.every((text) => !now.has(text)),
    };
  });
}

/** Checks and writes what the user made of a file in the window. */
export function saveNotes(
  page: { form(): Pick<MemoryForm, "texts">; write(about: Notebook, text: string): void },
  about: unknown,
  shown: unknown,
  text: unknown,
): MemorySaveResult {
  const file = notebooks.find((notebook) => notebook === about);

  if (!file || typeof shown !== "string" || typeof text !== "string") {
    return { ok: false, error: "This could not be saved." };
  }

  if (!same(page.form().texts[file], shown)) {
    const error =
      "seien learned something while you were editing. Save again to replace it with your text.";

    return { ok: false, error, changed: true };
  }

  const over = text.trim().length - noteLimits[file];

  if (over > 0) {
    return { ok: false, error: `This is ${over} characters too long.` };
  }

  if (looksSecret(text)) {
    return {
      ok: false,
      error:
        "This looks like it holds a key or a card number. All of it would go to the model every time.",
    };
  }

  try {
    page.write(file, text);
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }

  return { ok: true };
}
