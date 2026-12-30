import type { BubbleApi } from "../../../shared/bubble-api";

declare global {
  var seienBubble: BubbleApi & {
    onTail(listener: (tail: "bottom" | "left" | "right") => void): void;
  };
}

export {};
