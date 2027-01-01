import type { ConnectionUpdate } from "../../../shared/settings-api";
import {
  type ConnectionForm,
  type KeyState,
  maxInstructionsLength,
} from "../../../shared/settings-api";

const form = document.getElementById("form") as HTMLFormElement;
const status = document.getElementById("status") as HTMLParagraphElement;
const storage = document.getElementById("storage") as HTMLParagraphElement;

const instructions = form.elements.namedItem("instructions") as HTMLTextAreaElement;

const llmApi = form.elements.namedItem("llmApi") as HTMLSelectElement;
const looksAt = form.elements.namedItem("looksAt") as HTMLTextAreaElement;
const strength = form.elements.namedItem("strength") as HTMLSelectElement;
const idleAmount = form.elements.namedItem("idleAmount") as HTMLSelectElement;
const notCalls = form.elements.namedItem("notCalls") as HTMLTextAreaElement;
const seenCalls = document.getElementById("seenCalls") as HTMLParagraphElement;
const seenApps = document.getElementById("seenApps") as HTMLParagraphElement;

instructions.maxLength = maxInstructionsLength;

const savedNote: Record<KeyState, string> = {
  none: "",
  saved: "A key is saved. Leave the field empty to keep it.",
  unreadable:
    "A key is saved, but this system cannot read it right now. Leave the field empty to keep it, or enter it again.",
};

function field(name: string): HTMLInputElement {
  const element = form.elements.namedItem(name);

  if (!(element instanceof HTMLInputElement)) {
    throw new Error(`The settings form has no ${name} field`);
  }

  return element;
}

const linesOf = (area: HTMLTextAreaElement) =>
  area.value
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");

/** What to do with a key: null removes it, an empty text keeps it, anything else replaces it. */
function keyUpdate(name: "kaneo" | "llm" | "decider"): string | null {
  return field(`${name}Remove`).checked ? null : field(`${name}Key`).value;
}

function render(current: ConnectionForm): void {
  field("kaneoUrl").value = current.kaneoUrl;
  field("kaneoProjectId").value = current.kaneoProjectId;
  llmApi.value = current.llmApi;
  field("llmUrl").value = current.llmUrl;
  field("llmModel").value = current.llmModel;
  field("name").value = current.name;
  instructions.value = current.instructions;
  field("remembers").checked = current.remembers;
  field("decidesItself").checked = current.decidesItself;
  field("deciderUrl").value = current.deciderUrl;
  field("deciderModel").value = current.deciderModel;
  field("intervalMinutes").value = String(current.intervalMinutes);
  strength.value = current.strength;
  field("quietFrom").value = current.quietFrom;
  field("quietTo").value = current.quietTo;
  field("togetherMinutes").value = String(current.togetherMinutes);
  field("looksForUpdates").checked = current.looksForUpdates;
  field("takesCandidates").checked = current.takesCandidates;
  idleAmount.value = current.idleAmount;
  field("lively").checked = current.lively;
  field("judges").checked = current.judges;
  field("sharesApp").checked = current.sharesApp;
  field("looks").checked = current.looks;
  looksAt.value = current.looksAt.join("\n");
  field("cheers").checked = current.cheers;
  field("picks").checked = current.picks;
  field("diary").checked = current.diary;
  field("diaryAt").value = current.diaryAt;
  field("diaryFolder").value = current.diaryFolder;
  field("learnsFromDiary").checked = current.learnsFromDiary;
  seenApps.textContent =
    current.seenApps.length > 0 ? `Used since seien started: ${current.seenApps.join(", ")}` : "";
  field("quietInCalls").checked = current.quietInCalls;
  notCalls.value = current.notCalls.join("\n");
  seenCalls.textContent =
    current.seenCalls.length > 0
      ? `Used one of them since seien started: ${current.seenCalls.join(", ")}`
      : "";
  field("forgetHistory").checked = false;

  for (const name of ["kaneoKey", "llmKey", "deciderKey"]) {
    field(name).value = "";
  }

  for (const [name, saved] of Object.entries(current.saved)) {
    const note = form.querySelector<HTMLParagraphElement>(`[data-saved="${name}"]`);

    if (note) {
      note.textContent = savedNote[saved];
    }

    const remove = form.querySelector<HTMLLabelElement>(`[data-remove="${name}"]`);

    if (remove) {
      remove.hidden = saved === "none";
    }

    field(`${name}Remove`).checked = false;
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
      llmApi: llmApi.value === "openai" ? "openai" : "anthropic",
      llmUrl: field("llmUrl").value,
      llmModel: field("llmModel").value,
      name: field("name").value,
      instructions: instructions.value,
      remembers: field("remembers").checked,
      decidesItself: field("decidesItself").checked,
      deciderUrl: field("deciderUrl").value,
      deciderModel: field("deciderModel").value,
      intervalMinutes: Number(field("intervalMinutes").value),
      strength: strength.value as ConnectionUpdate["strength"],
      quietFrom: field("quietFrom").value,
      quietTo: field("quietTo").value,
      togetherMinutes: Number(field("togetherMinutes").value),
      looksForUpdates: field("looksForUpdates").checked,
      takesCandidates: field("takesCandidates").checked,
      idleAmount: idleAmount.value as ConnectionUpdate["idleAmount"],
      lively: field("lively").checked,
      judges: field("judges").checked,
      sharesApp: field("sharesApp").checked,
      looks: field("looks").checked,
      looksAt: linesOf(looksAt),
      quietInCalls: field("quietInCalls").checked,
      notCalls: linesOf(notCalls),
      cheers: field("cheers").checked,
      picks: field("picks").checked,
      diary: field("diary").checked,
      diaryAt: field("diaryAt").value,
      diaryFolder: field("diaryFolder").value,
      learnsFromDiary: field("learnsFromDiary").checked,
      forgetHistory: field("forgetHistory").checked,
      keys: {
        kaneo: keyUpdate("kaneo"),
        llm: keyUpdate("llm"),
        decider: keyUpdate("decider"),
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

document.getElementById("chooseDiaryFolder")!.addEventListener("click", () => {
  void window.seienSettings.chooseFolder().then((folder) => {
    if (folder !== undefined) {
      field("diaryFolder").value = folder;
    }
  });
});

void window.seienSettings.load().then(render);
