import { type BubbleView, maxTalkLength } from "../../../shared/bubble-api";

const bubble = document.getElementById("bubble") as HTMLDivElement;
const text = document.getElementById("text") as HTMLParagraphElement;
const note = document.getElementById("note") as HTMLParagraphElement;
const buttons = document.getElementById("buttons") as HTMLDivElement;
const talk = document.getElementById("talk") as HTMLFormElement;
const say = document.getElementById("say") as HTMLInputElement;
const close = document.getElementById("close") as HTMLButtonElement;
const send = talk.querySelector("button") as HTMLButtonElement;
const graphemes = new Intl.Segmenter();
/** Letters come one after another at this pace, and faster when a long line would take too long. */
const letterMs = 28;
const longestRevealMs = 1400;
let current: BubbleView | undefined;

say.maxLength = maxTalkLength;

function reportSize(): void {
  // The bubble's margin holds the tail, so the window covers it too.
  const margin = 14;
  // Unlike getBoundingClientRect, the style leaves out the scale of the pop; unlike offsetWidth, it
  // keeps the fraction of a pixel without which the last letter would wrap.
  const { width, height } = getComputedStyle(bubble);
  window.seienBubble.resize(
    Number.parseFloat(width) + margin * 2,
    Number.parseFloat(height) + margin * 2,
  );
}

function focusField(): void {
  if (!talk.hidden) {
    say.focus();
  }
}

/** Lets the bubble spring out of its tail. */
function pop(): void {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
    return;
  }

  const origin = { bottom: "50% 100%", left: "0% 33px", right: "100% 33px" };
  bubble.style.transformOrigin = origin[bubble.dataset.tail as keyof typeof origin];
  bubble.animate(
    [
      { opacity: 0, transform: "scale(0.7)" },
      { opacity: 1, transform: "scale(1.02)", offset: 0.65 },
      { opacity: 1, transform: "scale(1)" },
    ],
    { duration: 260, easing: "ease-out" },
  );
}

/** Puts the whole line in place at once, so that the bubble has its size, and reveals it. */
function write(line: string): void {
  const letters = Array.from(graphemes.segment(line), ({ segment }) => segment);
  const step = Math.min(letterMs, longestRevealMs / letters.length);
  text.replaceChildren(
    ...letters.map((letter, index) => {
      const span = document.createElement("span");
      span.textContent = letter;
      span.style.animationDelay = `${Math.round(index * step)}ms`;
      return span;
    }),
  );
}

function think(): void {
  text.replaceChildren(...Array.from({ length: 3 }, () => document.createElement("i")));
}

function show(view: BubbleView): void {
  const sameLine = current?.text === view.text && !bubble.hidden;
  current = view;
  text.ariaLabel = view.thinking ? view.text : null;

  if (view.thinking) {
    think();
  } else if (!sameLine) {
    write(view.text);
  }

  text.scrollTop = 0;
  note.hidden = view.note === undefined;
  note.textContent = view.note ?? "";
  talk.hidden = view.input === undefined;
  say.value = view.input?.value ?? "";
  say.placeholder = view.input?.placeholder ?? "";
  send.textContent = view.input?.send ?? "";
  buttons.replaceChildren(
    ...view.buttons
      .filter(({ action }) => action !== "close")
      .map(({ action, label }) => {
        const button = document.createElement("button");
        button.type = "button";
        button.dataset.action = action;
        button.textContent = label;
        button.addEventListener("click", () => window.seienBubble.answer(view.id, action));
        return button;
      }),
  );
  const closing = view.buttons.find(({ action }) => action === "close");
  close.hidden = closing === undefined;
  close.ariaLabel = closing?.label ?? null;
  close.title = closing?.label ?? "";

  bubble.hidden = false;

  // Right away: a hidden window may get no animation frame, and it stays hidden until it has a size.
  reportSize();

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

close.addEventListener("click", () => {
  if (current) {
    window.seienBubble.answer(current.id, "close");
  }
});

/** Whether a press here is meant for something in the bubble, and not for the bubble itself. */
function isControl(event: PointerEvent): boolean {
  const target = event.target as Element;

  return (
    target.closest("button, input") !== null ||
    // The scroll bar of a long text.
    (target === text && event.offsetX >= text.clientWidth)
  );
}

let dragPointerId: number | undefined;

bubble.addEventListener("pointerdown", (event) => {
  if (event.button === 0 && dragPointerId === undefined && !isControl(event)) {
    dragPointerId = event.pointerId;
    bubble.setPointerCapture(event.pointerId);
    window.seienBubble.dragStart();
  }
});

bubble.addEventListener("pointermove", (event) => {
  if (event.pointerId === dragPointerId) {
    window.seienBubble.dragMove();
  }
});

// Follows a let-go button as well as a drag that was cut off.
bubble.addEventListener("lostpointercapture", (event) => {
  if (event.pointerId === dragPointerId) {
    dragPointerId = undefined;
    window.seienBubble.dragEnd();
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
window.seienBubble.onAppear(pop);
window.seienBubble.onMood((mood) => {
  bubble.dataset.mood = mood;
});
