import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, watch } from "node:fs";
import { join } from "node:path";

import { maxWayLength } from "../shared/memory-api";
import type { Journal, JournalEntry } from "./journal";
import { readJsonFile, writeJsonFile, writeWholeFile } from "./json-file";
import { looksSecret } from "./memory";
import { readFrontmatter } from "./plugins";

/** How one kind of work gets done with this user, in the form of a skill. */
export type Way = {
  /** Its file in the folder, which tells it from the others. */
  file: string;
  name: string;
  /** When to use it. */
  description: string;
  body: string;
  /** Not used for so long that the model no longer hears of it. */
  resting: boolean;
  /** Written or changed by the user, so seien leaves it as it is. */
  yours: boolean;
};

export type NewWay = { name: string; description: string; body: string; why: string };

/** Long enough that something done once a month does not go to rest. */
const restAfterMs = 90 * 24 * 60 * 60_000;
const maxAwake = 30;
const maxName = 60;
const maxDescription = 200;

type Records = Record<string, { usedAt: string; written?: string }>;

export type Ways = {
  all(): Way[];
  /** Those the model may use, with a way to read them that counts as a use. */
  awake(): { name: string; description: string; read(): string }[];
  /** Writes what a review learned; returns what is wrong with it, for the model. */
  learn(way: NewWay): string | undefined;
  /** What the user does with them. These throw with a message for them. */
  save(file: string, text: string): void;
  remove(file: string): void;
  wake(file: string): void;
  undo(entry: JournalEntry): void;
  text(file: string): string | undefined;
  onChange(listener: () => void): void;
  directory: string;
};

const digest = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 16);
const oneLine = (text: string, limit: number) =>
  text.replaceAll(/["\\]/g, "").replaceAll(/\s+/g, " ").trim().slice(0, limit).trim();

/** A file name that every system takes. */
export function wayFile(name: string): string {
  const safe = [...name.normalize("NFC")]
    .map((char) => (/[\\/:*?"<>|]/.test(char) || char < " " ? " " : char))
    .join("")
    .replaceAll(/\s+/g, "-")
    .replaceAll(/^[-.]+|[-.]+$/g, "");

  return `${/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(safe) || safe === "" ? `way-${safe}` : safe}.md`;
}

const textOf = ({ name, description, body }: Pick<Way, "name" | "description" | "body">) =>
  `---\nname: "${name}"\ndescription: "${description}"\n---\n\n${body.trim()}\n`;

const isWayFile = (file: string) =>
  file.endsWith(".md") && !/[\\/]/.test(file) && !file.startsWith(".");

function recordsIn(value: unknown): Records {
  if (typeof value !== "object" || value === null) {
    throw new TypeError("The file holds no records");
  }

  return Object.fromEntries(
    Object.entries(value).filter(([, record]) => typeof record?.usedAt === "string"),
  );
}

/** Ways of getting work done that seien wrote down itself, one Markdown file each. */
export function createWays(options: {
  directory: string;
  /** Holds when each was used and what seien wrote last. */
  recordsFile: string;
  journal: Journal;
  /** Told the names of ways the user took out. */
  removed?: (name: string) => void;
  now?: () => Date;
}): Ways {
  const { directory, journal } = options;
  const now = options.now ?? (() => new Date());
  const pathOf = (file: string) => join(directory, file);
  const listeners: (() => void)[] = [];
  let records = readJsonFile(options.recordsFile, recordsIn, {});

  function keep(next: Records): void {
    records = next;

    try {
      writeJsonFile(options.recordsFile, records);
    } catch (error) {
      console.warn("Failed to write down which ways were used", error);
    }
  }

  function text(file: string): string | undefined {
    try {
      return isWayFile(file) ? readFileSync(pathOf(file), "utf8") : undefined;
    } catch {
      return undefined;
    }
  }

  function usedAt(file: string): number {
    try {
      return Date.parse(records[file]?.usedAt ?? "") || statSync(pathOf(file)).mtimeMs;
    } catch {
      return 0;
    }
  }

  function all(): Way[] {
    const files = existsSync(directory) ? readdirSync(directory).filter(isWayFile).sort() : [];
    const found = files.flatMap((file) => {
      const content = text(file);

      if (content === undefined) {
        return [];
      }

      const { fields, body } = readFrontmatter(content);

      return [
        {
          file,
          name: fields.name || file.replace(/\.md$/, ""),
          description: fields.description ?? "",
          body: body.trim(),
          yours: records[file]?.written !== digest(content),
          at: usedAt(file),
        },
      ];
    });
    const awake = new Set(
      found
        .filter(({ at }) => now().getTime() - at < restAfterMs)
        .toSorted((a, b) => b.at - a.at)
        .slice(0, maxAwake)
        .map(({ file }) => file),
    );

    return found.map(({ at: _at, ...way }) => ({ ...way, resting: !awake.has(way.file) }));
  }

  function announce(): void {
    for (const listener of listeners) {
      listener();
    }
  }

  /** Counts a use, and with `written` remembers what seien wrote. */
  const touch = (file: string, written = records[file]?.written) =>
    keep({
      ...records,
      [file]: { usedAt: now().toISOString(), ...(written === undefined ? {} : { written }) },
    });

  function dropRecord(file: string): void {
    const { [file]: _gone, ...rest } = records;
    keep(rest);
  }

  function take(file: string): Way {
    const way = all().find((candidate) => candidate.file === file);

    if (!way) {
      throw new Error("It is no longer there.");
    }

    return way;
  }

  /** Puts a file back to an earlier text, or takes it away. */
  function restore(file: string, content: string | undefined): void {
    if (content === undefined) {
      rmSync(pathOf(file), { force: true });
    } else {
      writeWholeFile(pathOf(file), content);
    }
  }

  return {
    all,
    text,
    directory,

    awake: () =>
      all()
        .filter(({ resting, description }) => !resting && description !== "")
        .map(({ file, name, description, body }) => ({
          name,
          description,
          read() {
            touch(file);
            return body.slice(0, maxWayLength);
          },
        })),

    learn(way) {
      const name = oneLine(way.name, maxName);
      const description = oneLine(way.description, maxDescription);
      const body = way.body.trim();

      if (name === "" || description === "" || body === "") {
        return "It needs a name, a description and the text.";
      }

      if (body.length > maxWayLength) {
        return `The text can have at most ${maxWayLength} characters.`;
      }

      if (looksSecret(`${description}\n${body}`)) {
        return "This looks like it holds a key or a card number, which must not be kept.";
      }

      const there = all().find(
        (candidate) =>
          candidate.name === name || candidate.file.toLowerCase() === wayFile(name).toLowerCase(),
      );

      if (there?.yours) {
        return "The user wrote or changed this one. Leave it as it is.";
      }

      const file = there?.file ?? wayFile(name);
      const before = text(file);
      const after = textOf({ name, description, body });

      if (before === after) {
        return "This is there already.";
      }

      writeWholeFile(pathOf(file), after);
      touch(file, digest(after));
      journal.add({
        by: "review",
        about: "ways",
        added: [name],
        removed: [],
        why: way.why,
        file,
        after,
        ...(before === undefined ? {} : { before }),
      });
      announce();

      return undefined;
    },

    save(file, content) {
      const before = take(file);
      const beforeText = text(file);
      const after = `${content.replaceAll("\r\n", "\n").trimEnd()}\n`;
      const { fields, body } = readFrontmatter(after);

      if (!fields.description || body.trim() === "") {
        throw new Error("Keep the description at the top, and some text below it.");
      }

      if (body.trim().length > maxWayLength) {
        throw new Error(`The text can have at most ${maxWayLength} characters.`);
      }

      if (after === beforeText) {
        return;
      }

      writeWholeFile(pathOf(file), after);
      touch(file);
      journal.add({
        by: "user",
        about: "ways",
        added: [fields.name || before.name],
        removed: [],
        file,
        after,
        ...(beforeText === undefined ? {} : { before: beforeText }),
      });
      announce();
    },

    remove(file) {
      const { name } = take(file);
      rmSync(pathOf(file), { force: true });
      dropRecord(file);
      journal.eraseWay(file);
      options.removed?.(name);
      announce();
    },

    wake(file) {
      take(file);
      touch(file);
      announce();
    },

    undo({ id, by, file, before, after, added }) {
      if (file === undefined || text(file) !== after) {
        throw new Error("It was changed again since then.");
      }

      restore(file, before);
      journal.drop(id);

      if (before === undefined) {
        dropRecord(file);
        options.removed?.(added[0] ?? file);
      } else {
        // Before a change of its own, the text was seien's. What the user wrote stays theirs.
        touch(file, by === "review" ? digest(before) : undefined);
      }

      announce();
    },

    onChange(listener) {
      if (listeners.length === 0) {
        try {
          mkdirSync(directory, { recursive: true });
          let soon: NodeJS.Timeout | undefined;
          watch(directory, { persistent: false }, () => {
            clearTimeout(soon);
            soon = setTimeout(announce, 300);
          }).on("error", (error) => console.warn("Stopped watching the ways", error));
        } catch (error) {
          console.warn("Failed to watch the ways", error);
        }
      }

      listeners.push(listener);
    },
  };
}
