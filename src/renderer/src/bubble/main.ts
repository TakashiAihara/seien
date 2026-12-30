import { type BubbleView, maxTalkLength } from "../../../shared/bubble-api";

const bubble = document.getElementById("bubble") as HTMLDivElement;
const text = document.getElementById("text") as HTMLParagraphElement;
const buttons = document.getElementById("buttons") as HTMLDivElement;
const talk = document.getElementById("talk") as HTMLFormElement;
const say = document.getElementById("say") as HTMLInputElement;
const send = talk.querySelector("button") as HTMLButtonElement;
let current: BubbleView | undefined;

say.maxLength = maxTalkLength;

function reportSize(): void {
  const box = bubble.getBoundingClientRect();
  // The bubble's margin holds the tail, so the window covers it too.
  const margin = 14;
  window.seienBubble.resize(box.width + margin * 2, box.height + margin * 2);
}

function focusField(): void {
  if (!talk.hidden) {
    say.focus();
  }
}

function show(view: BubbleView): void {
  current = view;
  text.textContent = view.text;
  text.scrollTop = 0;
  talk.hidden = view.input === undefined;
  say.value = view.input?.value ?? "";
  say.placeholder = view.input?.placeholder ?? "";
  send.textContent = view.input?.send ?? "";
  buttons.replaceChildren(
    ...view.buttons.map(({ action, label }) => {
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.action = action;
      button.textContent = label;
      button.addEventListener("click", () => window.seienBubble.answer(view.id, action));
      return button;
    }),
  );
  bubble.hidden = false;
  requestAnimationFrame(reportSize);

  // Only while the user is already in the bubble; an answer must not take the keyboard from
  // another app.
  if (document.hasFocus()) {
    focusField();
  }
}

talk.addEventListener("submit", (event) => {
  event.preventDefault();
  const words = say.value.trim();

  if (current && words !== "") {
    window.seienBubble.talk(current.id, words);
  }
});

window.addEventListener("focus", focusField);
window.addEventListener("keydown", (event) => {
  // Escape during Japanese input belongs to the input method.
  if (event.key === "Escape" && !event.isComposing && current) {
    window.seienBubble.answer(current.id, "close");
  }
});

window.seienBubble.onShow(show);
window.seienBubble.onTail((tail) => {
  bubble.dataset.tail = tail;
});
