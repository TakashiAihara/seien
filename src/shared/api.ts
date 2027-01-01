import type { Performance } from "./performance";

/** A place in pixels, from the top left corner. */
export type Point = { x: number; y: number };

/** How often the avatar moves by itself, as the user chose. */
export const idleAmounts = ["off", "few", "normal", "many"] as const;
export type IdleAmount = (typeof idleAmounts)[number];
export const isIdleAmount = (value: unknown): value is IdleAmount =>
  (idleAmounts as readonly unknown[]).includes(value);

/**
 * How much the avatar moves when nothing happens now: not at all, only in calm ways, or as often as
 * the user chose.
 */
export const livelinesses = ["still", "quiet", "few", "normal", "many"] as const;
export type Liveliness = (typeof livelinesses)[number];

export type SeienApi = {
  /** Bytes of the chosen .vrm, or null when no avatar is chosen. Rejects when the file cannot be read. */
  loadAvatar(): Promise<ArrayBuffer | null>;
  /** Called when the user picks another avatar from the tray menu. */
  onAvatarChanged(listener: () => void): void;
  /** Called when the avatar should change its expression and play a motion. */
  onPerform(listener: (performance: Performance) => void): void;
  /** Called with whether the avatar should doze, because the user wants quiet. */
  onDoze(listener: (dozing: boolean) => void): void;
  /** Called with how much the avatar should move by itself. */
  onLiveliness(listener: (liveliness: Liveliness) => void): void;
  /** Called with where the cursor is in the window's own pixels, or null when it has gone. */
  onGaze(listener: (point: Point | null) => void): void;
  /** The user petted the avatar's head. */
  petted(): void;
  /** Whether the pointer is over a pixel of the avatar. */
  setHit(hit: boolean): void;
  /** A drag of the window has started. */
  dragStart(): void;
  /** The pointer moved during a drag; the window should follow the cursor. */
  dragMove(): void;
  /**
   * The drag is over; the position should be saved. `released` tells a let-go button from a drag
   * that was cut off; only the former can be a click.
   */
  dragEnd(released: boolean): void;
  /** The user turned the wheel on the avatar to make it bigger (positive) or smaller. */
  resizeBy(steps: number): void;
  /** The user asked for the menu on the avatar. */
  openMenu(): void;
};
