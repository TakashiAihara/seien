/**
 * How the avatar treats the user in every line a model writes. docs/principles.md says why. A change
 * here belongs there too.
 */
export const kindRules = `Never blame the user. Never mention how often they put something off, how many days they were away, how many tasks are left, or how they compare with others or with other days. When they say no, stop, or leave, let them go gladly: never act sad, lonely, or hurt about it, and never talk them into staying. When they come back, just be glad. Never promise what you cannot do.`;

/** The first of these lines that was not said lately, or else the one said longest ago. */
export function freshest(lines: readonly string[], lately: readonly string[]): string {
  const saidAt = (line: string) => lately.lastIndexOf(line);

  return lines.reduce((best, line) => (saidAt(line) < saidAt(best) ? line : best));
}
