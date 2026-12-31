import {
  type JournalRow,
  type MemoryForm,
  type MemoryResult,
  type Notebook,
  notebooks,
  noteLimits,
} from "../../../shared/memory-api";

const off = document.getElementById("off") as HTMLParagraphElement;
const growth = document.getElementById("growth") as HTMLParagraphElement;
const review = document.getElementById("review") as HTMLButtonElement;
const folder = document.getElementById("folder") as HTMLButtonElement;
const status = document.getElementById("status") as HTMLParagraphElement;
const growing = document.getElementById("growing") as HTMLElement;
const journal = document.getElementById("journal") as HTMLDivElement;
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
const files: Record<Notebook, string> = { user: "About you", self: "About its own part" };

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
async function act(work: Promise<MemoryResult>): Promise<void> {
  const result = await work;
  journalStatus.textContent = result.ok ? "" : result.error;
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
    const line = element("p", there ? "line" : "line gone", element("span", "text", `+ ${text}`));

    if (there) {
      line.append(
        button("Edit", () => editNote(line, row.about, text)),
        button("Forget", () => void act(window.seienMemory.forget(row.about, text))),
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

function render(form: MemoryForm): void {
  off.hidden = form.remembers;
  growth.textContent = form.status;
  review.disabled = !form.remembers || form.reviewing;
  review.textContent = form.reviewing ? "Going over it…" : "Go over it now";

  // A note the user is editing stays, unless the list itself changed.
  if (JSON.stringify(form.journal) !== JSON.stringify(rows)) {
    rows = form.journal;
    renderJournal();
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
