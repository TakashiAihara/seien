// Looks for a published version the way an installed seien does, and downloads the patch. The Release
// workflow runs it last, because nobody gets a version that the updater cannot find.
import { tmpdir } from "node:os";
import { join } from "node:path";
import { downloadUpdate, findUpdate, isCandidate } from "../src/main/updates";

const [version, electron] = process.argv.slice(2);

if (!version || !electron) {
  throw new Error("usage: bun scripts/check-release.ts <version> <electron version>");
}

// Machines of GitHub Actions share addresses, which have used up what GitHub allows without a token.
const token = process.env.GH_TOKEN;
const ask = (url: string, init?: RequestInit) =>
  fetch(url, {
    ...init,
    headers: {
      ...(init?.headers as object),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
  });

async function check(candidates: boolean): Promise<void> {
  const patch = await findUpdate({ version: "0.0.0", electron: electron! }, candidates, ask);
  const installer = await findUpdate({ version: "0.0.0", electron: "0.0.0" }, candidates, ask);

  if (patch?.version !== version || patch?.kind !== "patch" || installer?.kind !== "installer") {
    throw new Error(`found ${patch?.kind} ${patch?.version} and ${installer?.kind} instead`);
  }

  await downloadUpdate(patch, join(tmpdir(), "seien-check-release"));
  console.log(`ok: found ${candidates ? "with" : "without"} candidates, and the patch is whole`);
}

for (const candidates of isCandidate(version) ? [true] : [true, false]) {
  // GitHub may take a moment to show a new release.
  for (let left = 5; ; left -= 1) {
    try {
      await check(candidates);
      break;
    } catch (error) {
      if (left === 0) {
        throw error;
      }

      console.log(`not yet: ${error}`);
      await Bun.sleep(10_000);
    }
  }
}
