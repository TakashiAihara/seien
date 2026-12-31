import type { Rect } from "./placement";

/** The avatar window at 100 %. Taller than the avatar so that raised arms stay inside. */
const fullSize = { width: 400, height: 720 };

/** The sizes the menu offers, in percent. */
export const avatarPercents = [50, 75, 100, 125, 150, 200];
/** How much one notch of the wheel changes. */
export const percentStep = 5;

export function isAvatarPercent(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 40 && value <= 300;
}

export function sizeAt(percent: number): { width: number; height: number } {
  return {
    width: Math.round((fullSize.width * percent) / 100),
    height: Math.round((fullSize.height * percent) / 100),
  };
}

/** The nearest size that is allowed: not taller than the screen, except that 100 % always is. */
export function fitPercent(percent: number, workArea: Rect): number {
  const tallest = Math.max(100, Math.floor((workArea.height / fullSize.height) * 100));

  return Math.min(Math.max(Math.round(percent), 40), tallest, 300);
}

/** The window's place at another size, with the avatar's feet where they were. */
export function resizeAtFeet(window: Rect, percent: number): Rect {
  const size = sizeAt(percent);

  return {
    x: Math.round(window.x + (window.width - size.width) / 2),
    y: window.y + window.height - size.height,
    ...size,
  };
}
