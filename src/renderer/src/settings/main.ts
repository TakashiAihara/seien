import type { ConnectionForm } from "../../../shared/settings-api";

const form = document.getElementById("form") as HTMLFormElement;
const status = document.getElementById("status") as HTMLParagraphElement;
const storage = document.getElementById("storage") as HTMLParagraphElement;

function field(name: string): HTMLInputElement {
  const element = form.elements.namedItem(name);

  if (!(element instanceof HTMLInputElement)) {
    throw new Error(`The settings form has no ${name} field`);
  }

  return element;
}

function render(current: ConnectionForm): void {
  field("kaneoUrl").value = current.kaneoUrl;
  field("kaneoProjectId").value = current.kaneoProjectId;
  field("llmModel").value = current.llmModel;
  field("deciderUrl").value = current.deciderUrl;
  field("deciderModel").value = current.deciderModel;
  field("intervalMinutes").value = String(current.intervalMinutes);

  for (const name of ["kaneoKey", "llmKey", "deciderKey"]) {
    field(name).value = "";
  }

  for (const [name, saved] of Object.entries(current.saved)) {
    const note = form.querySelector<HTMLParagraphElement>(`[data-saved="${name}"]`);

    if (note) {
      note.textContent = saved ? "A key is saved. Leave the field empty to keep it." : "";
    }
  }

  storage.textContent = current.encrypted
    ? ""
    : "This system offers no key encryption, so keys are saved as plain text in seien's settings folder.";
}

form.addEventListener("submit", (event) => {
  event.preventDefault();
  status.textContent = "Saving…";
  status.dataset.state = "";

  void window.seienSettings
    .save({
      kaneoUrl: field("kaneoUrl").value,
      kaneoProjectId: field("kaneoProjectId").value,
      llmModel: field("llmModel").value,
      deciderUrl: field("deciderUrl").value,
      deciderModel: field("deciderModel").value,
      intervalMinutes: Number(field("intervalMinutes").value),
      keys: {
        kaneo: field("kaneoKey").value,
        llm: field("llmKey").value,
        decider: field("deciderKey").value,
      },
    })
    .then(async (result) => {
      if (!result.ok) {
        status.textContent = result.error;
        status.dataset.state = "error";
        return;
      }

      render(await window.seienSettings.load());
      status.textContent = "Saved.";
      status.dataset.state = "ok";
    });
});

void window.seienSettings.load().then(render);
