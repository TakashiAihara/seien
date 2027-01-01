/**
 * How far a body in loose clothes reaches to the front, `out` from its middle, for a person 1.5 m
 * tall: as deep as the shirt of a usual avatar, and an arm's thickness more.
 */
export const clothedDepth = (out: number): number =>
  Math.abs(out) < 0.19 ? 0.17 * Math.sqrt(1 - (out / 0.19) ** 2) : 0;

/** The parts of a lower arm to look at, from where it leaves the sleeve to the fingertips. */
export const alongLowerArm = Array.from({ length: 12 }, (_, i) => 0.3 + (i / 11) * 0.7);
