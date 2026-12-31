import {
  type MemoryForm,
  type MemorySaveResult,
  type Notebook,
  notebooks,
  noteLimits,
} from "../shared/memory-api";
import { looksSecret } from "./memory";

/** The same text, whichever way its lines end. */
const same = (a: string, b: string) =>
  a.replaceAll("\r\n", "\n").trimEnd() === b.replaceAll("\r\n", "\n").trimEnd();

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
