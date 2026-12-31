import type { Performance } from "./performance";

export type SeienApi = {
  /** Bytes of the chosen .vrm, or null when no avatar is chosen. Rejects when the file cannot be read. */
  loadAvatar(): Promise<ArrayBuffer | null>;
  /** Called when the user picks another avatar from the tray menu. */
  onAvatarChanged(listener: () => void): void;
  /** Called when the avatar should change its expression and play a motion. */
  onPerform(listener: (performance: Performance) => void): void;
  /** Called with whether the avatar should doze, because the user wants quiet. */
  onDoze(listener: (dozing: boolean) => void): void;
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
