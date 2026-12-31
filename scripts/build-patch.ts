// Builds dist/seien-patch.exe from the app that `bun run dist` left in dist/win-unpacked.
import { existsSync, globSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

const app = resolve("dist/win-unpacked");
const size = (file: string) => statSync(join(app, file)).size;

/** NSIS as installed on the machine, or the copy electron-builder downloads for the full installer. */
function findMakensis(): string {
  const installed = join(
    process.env["ProgramFiles(x86)"] ?? "C:/Program Files (x86)",
    "NSIS/makensis.exe",
  );

  if (existsSync(installed)) {
    return installed;
  }

  const cache = join(process.env.LOCALAPPDATA ?? "", "electron-builder/Cache");
  const [found] = globSync("**/makensis.exe", { cwd: cache });

  if (found === undefined) {
    throw new Error("makensis.exe was not found; run `bun run dist` on Windows first");
  }

  return join(cache, found);
}

const defines = {
  OUT: resolve("dist/seien-patch.exe"),
  ASAR: join(app, "resources/app.asar"),
  SNAPSHOT_SIZE: size("v8_context_snapshot.bin"),
  GLES_SIZE: size("libGLESv2.dll"),
  PAK_SIZE: size("resources.pak"),
};

const { exitCode } = Bun.spawnSync(
  [
    findMakensis(),
    "/V3",
    "/INPUTCHARSET",
    "UTF8",
    ...Object.entries(defines).map(([name, value]) => `/D${name}=${value}`),
    resolve("installer/patch.nsi"),
  ],
  { stdout: "inherit", stderr: "inherit" },
);

process.exit(exitCode);
