// Decides the version that the Release workflow publishes and writes it into package.json, where the
// build takes it from. The change is not committed: the tags say what was published.
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { isCandidate, isNewer, versionParts } from "../src/main/updates";

export type Tag = { name: string; commit: string };
export type Next = {
  version: string;
  /** Where the release notes of a final version start; GitHub finds that itself for a candidate. */
  since?: string;
};

/**
 * `declared` is the version in package.json. The next final version is the one it names, or the next
 * minor version once that is out, so it needs a change only for another step, such as to 1.0.0.
 */
export function nextVersion(
  kind: "rc" | "stable",
  declared: string,
  tags: Tag[],
  commit: string,
): Next {
  const sorted = tags
    .filter(({ name }) => versionParts(name))
    .toSorted((a, b) => (isNewer(a.name, b.name) ? 1 : -1));
  const final = sorted.findLast(({ name }) => !isCandidate(name));
  let target = declared.replace(/-rc\.\d+$/, "");

  if (!versionParts(target)) {
    throw new Error(`package.json has no version this can follow: ${declared}`);
  }

  if (final && !isNewer(target, final.name)) {
    const [major, minor] = versionParts(final.name)!;
    target = `${major}.${minor! + 1}.0`;
  }

  const candidates = sorted.filter(({ name }) => name.startsWith(`v${target}-rc.`));
  const newest = candidates.at(-1);

  if (kind === "rc") {
    return { version: `${target}-rc.${newest ? versionParts(newest.name)![3]! + 1 : 1}` };
  }

  // What becomes final is what people tried, and nothing that was merged after it.
  if (newest?.commit !== commit) {
    throw new Error(
      `${target} can only be published from the commit of its newest candidate, ${newest?.name ?? "and it has none yet"}`,
    );
  }

  const since = final ?? sorted[0];

  return { version: target, ...(since ? { since: since.name } : {}) };
}

if (import.meta.main) {
  const kind = process.argv[2];

  if (kind !== "rc" && kind !== "stable") {
    throw new Error("usage: bun scripts/next-version.ts rc|stable");
  }

  const git = (...args: string[]) => {
    const { stdout, exitCode } = Bun.spawnSync(["git", ...args], { stderr: "inherit" });

    if (exitCode !== 0) {
      throw new Error(`git ${args[0]} failed`);
    }

    return stdout.toString().trim();
  };
  const tags = git("ls-remote", "--tags", "--refs", "origin")
    .split("\n")
    .map((line) => line.split("\t"))
    .flatMap(([commit, ref]) =>
      commit && ref ? [{ commit, name: ref.replace("refs/tags/", "") }] : [],
    );
  const text = readFileSync("package.json", "utf8");
  const declared = (JSON.parse(text) as { version: string }).version;
  const { version, since = "" } = nextVersion(kind, declared, tags, git("rev-parse", "HEAD"));
  writeFileSync(
    "package.json",
    text.replace(`"version": "${declared}"`, `"version": "${version}"`),
  );
  console.log(`${version}${since && `, notes since ${since}`}`);

  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `version=${version}\nsince=${since}\n`);
  }
}
