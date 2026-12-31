import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

const repository = "TakashiAihara/seien";
const latestUrl = `https://api.github.com/repos/${repository}/releases/latest`;
const downloads = `https://github.com/${repository}/releases/download/`;
/** A slow line may take long, but not say nothing for this long. */
const silentForMs = 60_000;

export type Update = {
  version: string;
  /** The small patch when this Electron stays, or the whole installer. */
  kind: "patch" | "installer";
  url: string;
  bytes: number;
  sha256: string;
};

const parts = (version: string) => /^v?(\d+)\.(\d+)\.(\d+)$/.exec(version)?.slice(1).map(Number);

function isNewer(version: string, than: string): boolean {
  const [a, b] = [parts(version), parts(than)];

  if (!a || !b) {
    return false;
  }

  const first = a.findIndex((part, index) => part !== b[index]);

  return first !== -1 && a[first]! > b[first]!;
}

/** What to download from a release, as GitHub describes it; undefined when there is nothing newer. */
export function updateIn(
  release: unknown,
  running: { version: string; electron: string },
): Update | undefined {
  const { tag_name: tag, assets } = release as { tag_name?: unknown; assets?: unknown };

  if (typeof tag !== "string" || !isNewer(tag, running.version)) {
    return undefined;
  }

  const files = (Array.isArray(assets) ? assets : []) as Record<string, unknown>[];
  const version = tag.replace(/^v/, "");

  for (const [kind, name] of [
    ["patch", `seien-patch-electron-${running.electron}.exe`],
    ["installer", `seien-setup-${version}.exe`],
  ] as const) {
    const file = files.find((asset) => asset.name === name);
    const url = file?.browser_download_url;
    const sha256 = /^sha256:([0-9a-f]{64})$/.exec(String(file?.digest))?.[1];

    // Without its hash there is no telling whether the download is whole.
    if (typeof url === "string" && url.startsWith(downloads) && sha256) {
      return { version, kind, url, bytes: Number(file?.size), sha256 };
    }
  }

  throw new Error(`Release ${tag} holds nothing that fits this seien`);
}

/** Asks GitHub for the latest release. It is told nothing but that someone asks. */
export async function findUpdate(
  running: { version: string; electron: string },
  via: Fetch = fetch,
): Promise<Update | undefined> {
  const response = await via(latestUrl, {
    headers: { accept: "application/vnd.github+json" },
    signal: AbortSignal.timeout(20_000),
  });

  // No release yet.
  if (response.status === 404) {
    return undefined;
  }

  if (!response.ok) {
    throw new Error(`GitHub answered ${response.status}`);
  }

  return updateIn(await response.json(), running);
}

/** Downloads the file and checks it against the hash in the release. Leaves nothing on failure. */
export async function downloadUpdate(
  update: Update,
  directory: string,
  via: Fetch = fetch,
): Promise<string> {
  // Whatever an earlier update left there is no longer needed.
  await rm(directory, { recursive: true, force: true });
  await mkdir(directory, { recursive: true });
  const file = join(directory, `seien-${update.kind}-${update.version}.exe`);
  const silence = new AbortController();
  const giveUp = () => silence.abort(new Error("The download stopped"));
  let timer = setTimeout(giveUp, silentForMs);

  try {
    const response = await via(update.url, { signal: silence.signal });

    if (!response.ok || !response.body) {
      throw new Error(`GitHub answered ${response.status} to the download`);
    }

    const hash = createHash("sha256");
    await pipeline(
      Readable.fromWeb(response.body as unknown as Parameters<typeof Readable.fromWeb>[0]),
      async function* (chunks: AsyncIterable<Uint8Array>) {
        for await (const chunk of chunks) {
          clearTimeout(timer);
          timer = setTimeout(giveUp, silentForMs);
          hash.update(chunk);
          yield chunk;
        }
      },
      createWriteStream(file),
      { signal: silence.signal },
    );

    if (hash.digest("hex") !== update.sha256) {
      throw new Error("The download is not the file that was released");
    }

    return file;
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Starts the update, which closes seien, replaces it, and starts it again. So this settles only when
 * the update ended without closing seien: it changed nothing then.
 */
export function installUpdate(file: string, kind: Update["kind"]): Promise<never> {
  const how = kind === "patch" ? ["/S"] : ["/S", "--updated", "--force-run"];

  return new Promise((_resolve, reject) => {
    const child = spawn(file, how, { detached: true, stdio: "ignore" });
    child.on("error", reject);
    child.on("exit", (code) => reject(new Error(`The update ended with ${code}`)));
    child.unref();
  });
}
