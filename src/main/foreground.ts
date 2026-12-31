import { type ChildProcess, spawn } from "node:child_process";
import { createInterface } from "node:readline";

export type Foreground = {
  /** The app in front, such as "Visual Studio Code"; null when Windows does not tell. */
  app: string | null;
  /** Something fills the screen: a game, a video, a presentation. */
  fullScreen: boolean;
};

export type ForegroundReader = {
  /** Undefined where this cannot be found out: on another system, or when Windows does not answer. */
  read(): Promise<Foreground | undefined>;
  stop(): void;
};

/** The first answer waits for PowerShell to start and to compile the declarations. */
const answerWithinMs = 20_000;
/** After this many failures in a row, seien no longer tries until it is started again. */
const givesUpAfter = 3;

/**
 * Electron cannot tell which app is in front, and a native module would not fit into the small
 * update that replaces only app.asar. So one PowerShell process answers a line for each line it
 * gets, and ends when seien does, because its input ends then. It reads the name of the program,
 * never the title of the window, which can hold the name of a document or a person.
 */
const script = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false
Add-Type -Namespace Seien -Name Native -MemberDefinition '
[DllImport("user32.dll")] public static extern System.IntPtr GetForegroundWindow();
[DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(System.IntPtr window, out uint processId);
[DllImport("shell32.dll")] public static extern int SHQueryUserNotificationState(out int state);
'
while ($null -ne [Console]::In.ReadLine()) {
  $app = $null
  [uint32]$id = 0
  [int]$state = 0
  [void][Seien.Native]::GetWindowThreadProcessId([Seien.Native]::GetForegroundWindow(), [ref]$id)
  [void][Seien.Native]::SHQueryUserNotificationState([ref]$state)
  if ($id -ne 0) {
    try {
      $process = Get-Process -Id $id
      $app = $process.ProcessName
      $described = $process.MainModule.FileVersionInfo.FileDescription
      if ($described) { $app = $described }
    } catch { }
  }
  [Console]::Out.WriteLine((ConvertTo-Json -Compress @{ app = $app; state = $state }))
}
`;

/** Full screen, a full-screen game, or a presentation, as SHQueryUserNotificationState counts. */
const fullScreenStates = [2, 3, 4];

export function foregroundOf(line: string): Foreground | undefined {
  try {
    const { app, state } = JSON.parse(line) as { app?: unknown; state?: unknown };

    return {
      app: typeof app === "string" && app.trim() !== "" ? app.trim().slice(0, 100) : null,
      fullScreen: fullScreenStates.includes(state as number),
    };
  } catch {
    return undefined;
  }
}

export function createForegroundReader(
  start: () => ChildProcess | undefined = () =>
    process.platform === "win32"
      ? spawn("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script], {
          windowsHide: true,
          stdio: ["pipe", "pipe", "ignore"],
        })
      : undefined,
): ForegroundReader {
  let child: ChildProcess | undefined;
  let answered: ((line: string | undefined) => void) | undefined;
  let failures = 0;

  function drop(): void {
    const dropped = child;
    child = undefined;
    dropped?.kill();
    answered?.(undefined);
  }

  function running(): ChildProcess | undefined {
    if (child || failures >= givesUpAfter) {
      return child;
    }

    const started = start();

    if (!started) {
      return undefined;
    }

    child = started;
    const ended = (error?: unknown) => {
      if (child === started) {
        console.warn("The foreground reader ended", error ?? "");
        drop();
      }
    };
    started.on("error", ended);
    started.on("exit", ended);
    started.stdin?.on("error", ended);
    createInterface({ input: started.stdout! }).on("line", (line) => answered?.(line));

    return started;
  }

  return {
    async read() {
      // One question at a time, so that an answer cannot be taken for another one.
      const process = answered ? undefined : running();

      if (!process) {
        return undefined;
      }

      const line = await new Promise<string | undefined>((resolve) => {
        const timer = setTimeout(drop, answerWithinMs);
        answered = (value) => {
          clearTimeout(timer);
          answered = undefined;
          resolve(value);
        };
        process.stdin?.write("\n");
      });
      const foreground = line === undefined ? undefined : foregroundOf(line);
      failures = foreground ? 0 : failures + 1;

      return foreground;
    },

    stop() {
      failures = givesUpAfter;
      drop();
    },
  };
}
