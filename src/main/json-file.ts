import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/**
 * Writes the whole file or, when that fails, throws and leaves the old one as it was. A `secret` one
 * can only be read by the user it belongs to.
 */
export function writeWholeFile(file: string, text: string, { secret = false } = {}): void {
  const temporary = `${file}.tmp`;
  mkdirSync(dirname(file), { recursive: true });

  try {
    if (secret) {
      // The mode only counts for a new file.
      rmSync(temporary, { force: true });
    }

    writeFileSync(temporary, text, secret ? { mode: 0o600 } : {});
    renameSync(temporary, file);
  } catch (error) {
    try {
      rmSync(temporary, { force: true });
    } catch {
      // Preserve the original write or rename failure.
    }

    throw error;
  }
}

export function writeJsonFile(file: string, value: unknown, options?: { secret: boolean }): void {
  writeWholeFile(file, JSON.stringify(value), options);
}

/** Reads a file that `check` understands. One it does not is set aside, so that nothing is lost. */
export function readJsonFile<T>(file: string, check: (value: unknown) => T, empty: T): T {
  let content: string;

  try {
    content = readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      console.warn(`Failed to read ${file}`, error);
    }

    return empty;
  }

  try {
    return check(JSON.parse(content));
  } catch (error) {
    console.warn(`Could not make sense of ${file}`, error);

    try {
      renameSync(file, `${file}.unreadable`);
    } catch (renameError) {
      console.warn("Failed to set it aside", renameError);
    }

    return empty;
  }
}
