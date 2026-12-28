import type { BubbleView } from "../../../shared/bubble-api";

const bubble = document.getElementById("bubble") as HTMLDivElement;
const text = document.getElementById("text") as HTMLParagraphElement;
const buttons = document.getElementById("buttons") as HTMLDivElement;

function reportSize(): void {
  const box = bubble.getBoundingClientRect();
  // The bubble's margin holds the tail, so the window covers it too.
  const margin = 14;
  window.seienBubble.resize(box.width + margin * 2, box.height + margin * 2);
}

function show(view: BubbleView): void {
  text.textContent = view.text;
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
}

window.seienBubble.onShow(show);
window.seienBubble.onTail((tail) => {
  bubble.dataset.tail = tail;
});
