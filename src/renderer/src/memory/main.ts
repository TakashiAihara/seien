import {
  type JournalRow,
  type MemoryForm,
  type MemoryResult,
  type Notebook,
  notebooks,
  noteLimits,
  type WayRow,
} from "../../../shared/memory-api";

const off = document.getElementById("off") as HTMLParagraphElement;
const growth = document.getElementById("growth") as HTMLParagraphElement;
const review = document.getElementById("review") as HTMLButtonElement;
const folder = document.getElementById("folder") as HTMLButtonElement;
const status = document.getElementById("status") as HTMLParagraphElement;
const growing = document.getElementById("growing") as HTMLElement;
const journal = document.getElementById("journal") as HTMLDivElement;
const waySection = document.getElementById("ways") as HTMLElement;
const wayList = document.getElementById("wayList") as HTMLDivElement;
const wayStatus = document.getElementById("wayStatus") as HTMLParagraphElement;
const past = document.getElementById("past") as HTMLElement;
const talks = document.getElementById("talks") as HTMLSpanElement;
const clearTalks = document.getElementById("clearTalks") as HTMLButtonElement;
const talksStatus = document.getElementById("talksStatus") as HTMLParagraphElement;
const journalStatus = document.getElementById("journalStatus") as HTMLParagraphElement;

function editorOf(about: Notebook) {
  const form = document.querySelector<HTMLFormElement>(`form[data-about="${about}"]`)!;
  const area = form.querySelector("textarea")!;
  const count = form.querySelector<HTMLSpanElement>(".count")!;
  const result = form.querySelector<HTMLSpanElement>(".result")!;
  /** The file as it was when the user started to edit, and as it is now. */
  let shown = "";
  let latest = "";

  function countCharacters(): void {
    const length = area.value.trim().length;
    count.textContent = `${length} of ${noteLimits[about]} characters`;
    count.dataset.state = length > noteLimits[about] ? "error" : "";
  }

  function tell(text: string, state: "" | "ok" | "error"): void {
    result.textContent = text;
    result.dataset.state = state;
  }

  area.addEventListener("input", () => {
    countCharacters();
    tell("", "");
  });

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const text = area.value;
    void window.seienMemory.save(about, shown, text).then((saved) => {
      if (saved.ok) {
        shown = text;
        tell("Saved.", "ok");
        return;
      }

      if (saved.changed) {
        // The user knows now, so saving once more goes ahead.
        shown = latest;
      }

      tell(saved.error, "error");
    });
  });

  return (text: string) => {
    latest = text;

    // What the user is typing stays; they hear of the change when they save.
    if (area.value === shown) {
      shown = text;
      area.value = text;
      countCharacters();
    }
  };
}

const editors = notebooks.map((about) => ({ about, show: editorOf(about) }));

const causes: Record<JournalRow["by"], string> = {
  talk: "while you talked",
  review: "going over it later",
  user: "you",
};
const files: Record<JournalRow["about"], string> = {
  user: "About you",
  self: "About its own part",
  days: "From your diary",
  ways: "A way that works",
};

function element<K extends keyof HTMLElementTagNameMap>(
  name: K,
  className: string,
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const made = document.createElement(name);
  made.className = className;
  made.append(...children);

  return made;
}

function button(label: string, press: () => void): HTMLButtonElement {
  const made = element("button", "small", label);
  made.type = "button";
  made.addEventListener("click", press);

  return made;
}

/** Shows what is wrong; when it worked, the new list comes through `onChange`. */
async function act(work: Promise<MemoryResult>, where = journalStatus): Promise<void> {
  const result = await work;
  where.textContent = result.ok ? "" : result.error;
}

/** Turns a note into a field, so that the user can put it in other words. */
function editNote(line: HTMLElement, about: Notebook, text: string): void {
  const field = element("input", "");
  field.value = text;
  field.ariaLabel = "What to remember";
  const save = () => void act(window.seienMemory.amend(about, text, field.value));
  field.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.isComposing) {
      save();
    }
  });
  line.replaceChildren(
    field,
    button("Save", save),
    button("Cancel", () => renderJournal()),
  );
  field.focus();
}

let rows: JournalRow[] = [];

function entryOf(row: JournalRow): HTMLElement {
  const time = new Date(row.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const added = row.added.map(({ text, there }) => {
    const mark = row.changed ? "±" : "+";
    const { about } = row;
    const line = element(
      "p",
      there ? "line" : "line gone",
      element("span", "text", `${mark} ${text}`),
    );

    if (there && about !== "ways") {
      line.append(
        button("Edit", () => editNote(line, about, text)),
        button("Forget", () => void act(window.seienMemory.forget(about, text))),
      );
    }

    return line;
  });
  const removed = row.removed.map((text) =>
    element("p", "line gone", element("span", "text", `− ${text}`)),
  );
  const head = element(
    "p",
    "head note",
    element("span", "text", `${time} · ${files[row.about]} · ${causes[row.by]}`),
    ...(row.undoable ? [button("Undo", () => void act(window.seienMemory.undo(row.id)))] : []),
  );

  return element(
    "article",
    "",
    head,
    ...added,
    ...removed,
    ...(row.why === undefined ? [] : [element("p", "why note", `Because: ${row.why}`)]),
  );
}

function renderJournal(): void {
  growing.hidden = rows.length === 0;
  const parts: HTMLElement[] = [];
  let day = "";

  for (const row of rows) {
    const date = new Date(row.at).toLocaleDateString([], { dateStyle: "medium" });

    if (date !== day) {
      parts.push(element("h3", "", date));
      day = date;
    }

    parts.push(entryOf(row));
  }

  journal.replaceChildren(...parts);
}

let ways: WayRow[] = [];

function wayEntry(way: WayRow): HTMLElement {
  const area = element("textarea", "");
  area.value = way.text;
  area.rows = 10;
  area.spellcheck = false;
  area.ariaLabel = way.name;
  const { saveWay, removeWay, wakeWay } = window.seienMemory;
  const marks = [...(way.resting ? ["resting"] : []), ...(way.yours ? ["changed by you"] : [])];
  const made = element(
    "details",
    "way",
    element(
      "summary",
      "",
      way.name,
      element("span", "note", [way.description, ...marks].map((text) => ` · ${text}`).join("")),
    ),
    area,
    element(
      "p",
      "row",
      button("Save", () => void act(saveWay(way.file, area.value), wayStatus)),
      button("Delete", () => void act(removeWay(way.file), wayStatus)),
      ...(way.resting ? [button("Wake up", () => void act(wakeWay(way.file), wayStatus))] : []),
    ),
  );
  made.dataset.file = way.file;

  return made;
}

function renderWays(): void {
  const open = new Set(
    [...wayList.querySelectorAll<HTMLDetailsElement>("details[open]")].map(
      (one) => one.dataset.file,
    ),
  );
  waySection.hidden = ways.length === 0;
  wayList.replaceChildren(
    ...ways.map((way) => {
      const made = wayEntry(way) as HTMLDetailsElement;
      made.open = open.has(way.file);

      return made;
    }),
  );
}

function renderTalks({ count, since }: MemoryForm["talks"]): void {
  past.hidden = count === 0;
  clearTalks.textContent = "Delete all";
  const start =
    since === undefined
      ? ""
      : ` since ${new Date(since).toLocaleDateString([], { dateStyle: "medium" })}`;
  talks.textContent = `seien can look up ${count} thing${count === 1 ? "" : "s"} you said${start}. After a year they are deleted.`;
}

clearTalks.addEventListener("click", () => {
  // The first press only asks.
  if (clearTalks.textContent === "Delete all") {
    clearTalks.textContent = "Really delete them?";
    return;
  }

  void act(window.seienMemory.clearTalks(), talksStatus).then(async () => {
    render(await window.seienMemory.load());
  });
});

function render(form: MemoryForm): void {
  renderTalks(form.talks);
  off.hidden = form.remembers;
  growth.textContent = form.status;
  review.disabled = !form.remembers || form.reviewing;
  review.textContent = form.reviewing ? "Going over it…" : "Go over it now";

  // A note the user is editing stays, unless the list itself changed.
  if (JSON.stringify(form.journal) !== JSON.stringify(rows)) {
    rows = form.journal;
    renderJournal();
  }

  if (JSON.stringify(form.ways) !== JSON.stringify(ways)) {
    ways = form.ways;
    renderWays();
  }

  for (const { about, show } of editors) {
    show(form.texts[about]);
  }
}

review.addEventListener("click", () => {
  status.textContent = "";
  void window.seienMemory.review().then((result) => {
    status.textContent = result;
  });
});

folder.addEventListener("click", () => void window.seienMemory.openFolder());

window.seienMemory.onChange(render);
void window.seienMemory.load().then(render);
