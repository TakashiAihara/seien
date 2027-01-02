import type { ConnectionUpdate } from "../../../shared/settings-api";
import {
  type ConnectionForm,
  type GoogleAction,
  type GoogleState,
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

/** The calendars that count, as saved. The boxes take over once Google has sent the list. */
let chosen: string[] = [];
/** Counts the presses of the buttons for Google. */
let googleCalls = 0;

const googleWords: Record<GoogleState["status"], string> = {
  none: "Not connected.",
  ready: "Not connected. The file from Google is saved.",
  connected: "Connected.",
  expired: "Google no longer lets seien in. Connect again.",
  unreadable: "Connected, but this system cannot read the saved access right now.",
};

function renderGoogle({ status: standing, problem, calendars, mail }: GoogleState): void {
  const text = document.getElementById("googleStatus") as HTMLParagraphElement;
  text.textContent = [googleWords[standing], problem].filter(Boolean).join(" ");
  text.dataset.state = problem ? "error" : standing === "connected" ? "ok" : "";
  document.getElementById("googleSteps")!.hidden = standing === "connected";

  const shown: Partial<Record<GoogleAction, boolean>> = {
    connect: standing === "ready" || standing === "expired",
    disconnect: standing === "connected",
    mail: standing === "connected" && !mail,
  };

  document.getElementById("mailStatus")!.textContent = mail
    ? "seien can see who wrote to you."
    : "seien cannot see your mail.";

  for (const [action, show] of Object.entries(shown)) {
    form.querySelector<HTMLButtonElement>(`[data-google="${action}"]`)!.hidden = !show;
  }

  // Ticks that are not saved yet outlast the list.
  chosen = calendarsChosen();
  document.getElementById("calendars")!.hidden = calendars.length === 0;
  document.getElementById("calendarList")!.replaceChildren(
    ...calendars.map(({ id, name }) => {
      const label = document.createElement("label");
      const box = document.createElement("input");
      label.className = "check";
      box.type = "checkbox";
      box.name = "calendar";
      box.value = id;
      box.checked = chosen.includes(id);
      label.append(box, ` ${name}`);

      return label;
    }),
  );
}

function calendarsChosen(): string[] {
  const boxes = [...form.querySelectorAll<HTMLInputElement>('input[name="calendar"]')];

  return boxes.length === 0 ? chosen : boxes.filter((box) => box.checked).map((box) => box.value);
}

for (const button of form.querySelectorAll<HTMLButtonElement>("[data-google]")) {
  button.addEventListener("click", () => {
    const text = document.getElementById("googleStatus") as HTMLParagraphElement;
    const action = button.dataset.google as GoogleAction;
    text.dataset.state = "";

    if (action === "choose" || action === "connect" || action === "mail") {
      text.textContent = "Go on in your browser, where Google asks whether you allow it.";
    }

    googleCalls += 1;
    const call = googleCalls;
    void window.seienSettings.google(action).then((state) => {
      // An earlier press that was given up must not write over the later one.
      if (call === googleCalls) {
        renderGoogle(state);
      }
    });
  });
}

function render(current: ConnectionForm): void {
  chosen = current.calendars;
  field("quietInAppointments").checked = current.quietInAppointments;
  field("tellsDay").checked = current.tellsDay;
  field("tellsNext").checked = current.tellsNext;
  field("tellsMail").checked = current.tellsMail;
  field("stopsMail").checked = current.stopsMail;
  field("sortsMail").checked = current.sortsMail;

  for (const box of form.querySelectorAll<HTMLInputElement>('input[name="calendar"]')) {
    box.checked = chosen.includes(box.value);
  }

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
      quietInAppointments: field("quietInAppointments").checked,
      tellsDay: field("tellsDay").checked,
      tellsNext: field("tellsNext").checked,
      tellsMail: field("tellsMail").checked,
      stopsMail: field("stopsMail").checked,
      sortsMail: field("sortsMail").checked,
      calendars: calendarsChosen(),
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

void window.seienSettings
  .load()
  .then(render)
  .then(() => window.seienSettings.google())
  .then((state) => {
    if (googleCalls === 0) {
      renderGoogle(state);
    }
  });
