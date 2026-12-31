import { type MemoryForm, type Notebook, notebooks, noteLimits } from "../../../shared/memory-api";

const off = document.getElementById("off") as HTMLParagraphElement;
const growth = document.getElementById("growth") as HTMLParagraphElement;
const review = document.getElementById("review") as HTMLButtonElement;
const folder = document.getElementById("folder") as HTMLButtonElement;
const status = document.getElementById("status") as HTMLParagraphElement;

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

function render(form: MemoryForm): void {
  off.hidden = form.remembers;
  growth.textContent = form.status;
  review.disabled = !form.remembers || form.reviewing;
  review.textContent = form.reviewing ? "Going over it…" : "Go over it now";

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
