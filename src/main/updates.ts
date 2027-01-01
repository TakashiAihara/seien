import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

const repository = "TakashiAihara/seien";
const releasesUrl = `https://api.github.com/repos/${repository}/releases`;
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

/** The numbers of "1.2.3" or "1.2.3-rc.4", with or without a v. The final version follows all its rcs. */
export function versionParts(version: string): number[] | undefined {
  const [, major, minor, patch, candidate] =
    /^v?(\d+)\.(\d+)\.(\d+)(?:-rc\.(\d+))?$/.exec(version) ?? [];

  return major === undefined
    ? undefined
    : [major, minor, patch, candidate ?? Number.POSITIVE_INFINITY].map(Number);
}

/** Whether this is a release candidate, such as "0.2.0-rc.1". */
export const isCandidate = (version: string) =>
  Number.isFinite(versionParts(version)?.[3] ?? Number.NaN);

export function isNewer(version: string, than: string): boolean {
  const [a, b] = [versionParts(version), versionParts(than)];

  if (!a || !b) {
    return false;
  }

  const first = a.findIndex((part, index) => part !== b[index]);

  return first !== -1 && a[first]! > b[first]!;
}

/** The names of the files in a release. The Release workflow names them with this too. */
export const fileNames = (version: string, electron: string) => ({
  patch: `seien-patch-${version}-electron-${electron}.exe`,
  installer: `seien-setup-${version}.exe`,
});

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

  const names = fileNames(version, running.electron);

  for (const kind of ["patch", "installer"] as const) {
    const file = files.find((asset) => asset.name === names[kind]);
    const url = file?.browser_download_url;
    const sha256 = /^sha256:([0-9a-f]{64})$/.exec(String(file?.digest))?.[1];

    // Without its hash there is no telling whether the download is whole.
    if (typeof url === "string" && url.startsWith(downloads) && sha256) {
      return { version, kind, url, bytes: Number(file?.size), sha256 };
    }
  }

  throw new Error(`Release ${tag} holds nothing that fits this seien`);
}

/** The newest of the releases, in the order of their numbers and not of their dates. */
function newestOf(releases: unknown): unknown {
  let newest: { tag_name: string } | undefined;

  for (const release of Array.isArray(releases) ? releases : []) {
    const { tag_name: tag, draft } = release as { tag_name?: unknown; draft?: unknown };

    if (typeof tag !== "string" || draft === true || !versionParts(tag)) {
      continue;
    }

    if (!newest || isNewer(tag, newest.tag_name)) {
      newest = release as { tag_name: string };
    }
  }

  return newest;
}

/**
 * Asks GitHub for the newest release, among the release candidates too if the user takes them. It is
 * told nothing but that someone asks.
 */
export async function findUpdate(
  running: { version: string; electron: string },
  candidates: boolean,
  via: Fetch = fetch,
): Promise<Update | undefined> {
  // What GitHub calls the latest is never a release candidate.
  const response = await via(`${releasesUrl}${candidates ? "?per_page=30" : "/latest"}`, {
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

  const answer: unknown = await response.json();
  const release = candidates ? newestOf(answer) : answer;

  return release === undefined ? undefined : updateIn(release, running);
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
