import { type ChildProcess, spawn } from "node:child_process";
import { createInterface } from "node:readline";

export type Foreground = {
  /** The app in front, such as "Visual Studio Code"; null when Windows does not tell. */
  app: string | null;
  /** The number Windows gives the window, to take a picture of it; undefined when there is none. */
  window?: number | undefined;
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
 *
 * While the user talks to the avatar, seien itself is in front. Then the window right behind it
 * counts: visible, not minimized, not hidden on another desktop, with a title, no tool window.
 */
const scriptFor = (ownProcessId: number) => `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false
Add-Type -Namespace Seien -Name Native -MemberDefinition '
[DllImport("user32.dll")] static extern System.IntPtr GetForegroundWindow();
[DllImport("user32.dll")] static extern System.IntPtr GetTopWindow(System.IntPtr parent);
[DllImport("user32.dll")] static extern System.IntPtr GetWindow(System.IntPtr window, uint which);
[DllImport("user32.dll")] static extern bool IsWindowVisible(System.IntPtr window);
[DllImport("user32.dll")] static extern bool IsIconic(System.IntPtr window);
[DllImport("user32.dll")] static extern int GetWindowTextLength(System.IntPtr window);
[DllImport("user32.dll")] static extern int GetWindowLong(System.IntPtr window, int index);
[DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(System.IntPtr window, out uint processId);
[DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(System.IntPtr window, int attribute, out int value, int size);
[DllImport("shell32.dll")] public static extern int SHQueryUserNotificationState(out int state);

public static uint ProcessOf(System.IntPtr window) {
  uint id;
  GetWindowThreadProcessId(window, out id);
  return id;
}

static bool Shown(System.IntPtr window) {
  int cloaked = 0;
  DwmGetWindowAttribute(window, 14, out cloaked, 4);
  return IsWindowVisible(window) && !IsIconic(window) && cloaked == 0
    && GetWindowTextLength(window) > 0 && (GetWindowLong(window, -20) & 0x80) == 0;
}

public static System.IntPtr Front(uint own) {
  System.IntPtr window = GetForegroundWindow();
  if (window != System.IntPtr.Zero && ProcessOf(window) != own) return window;
  int left = 2000;
  for (window = GetTopWindow(System.IntPtr.Zero); window != System.IntPtr.Zero && left-- > 0; window = GetWindow(window, 2)) {
    if (ProcessOf(window) != own && Shown(window)) return window;
  }
  return System.IntPtr.Zero;
}
'
while ($null -ne [Console]::In.ReadLine()) {
  $name = $null
  $app = $null
  [int]$state = 0
  $window = [Seien.Native]::Front(${ownProcessId})
  [void][Seien.Native]::SHQueryUserNotificationState([ref]$state)
  if ($window -ne [IntPtr]::Zero) {
    try {
      $process = Get-Process -Id ([Seien.Native]::ProcessOf($window))
      $name = $process.ProcessName
      $app = $process.MainModule.FileVersionInfo.FileDescription
    } catch { }
  }
  [Console]::Out.WriteLine((ConvertTo-Json -Compress @{ app = $app; name = $name; window = $window.ToInt64(); state = $state }))
}
`;

/** Full screen, a full-screen game, or a presentation, as SHQueryUserNotificationState counts. */
const fullScreenStates = [2, 3, 4];

export function foregroundOf(line: string): Foreground | undefined {
  try {
    const { app, name, window, state } = JSON.parse(line) as Record<string, unknown>;
    // Not every program describes itself; its file name does then.
    const named = [app, name].find((text) => typeof text === "string" && text.trim() !== "");

    return {
      app: typeof named === "string" ? named.trim().slice(0, 100) : null,
      ...(typeof window === "number" && window !== 0 ? { window } : {}),
      fullScreen: fullScreenStates.includes(state as number),
    };
  } catch {
    return undefined;
  }
}

export function createForegroundReader(
  start: () => ChildProcess | undefined = () =>
    process.platform === "win32"
      ? spawn(
          "powershell.exe",
          ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", scriptFor(process.pid)],
          {
            windowsHide: true,
            stdio: ["pipe", "pipe", "ignore"],
          },
        )
      : undefined,
): ForegroundReader {
  let child: ChildProcess | undefined;
  let answered: ((line: string | undefined) => void) | undefined;
  /** Whoever asks while an answer is on its way gets the same one. */
  let reading: Promise<Foreground | undefined> | undefined;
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

  async function readOnce(): Promise<Foreground | undefined> {
    const process = running();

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
  }

  return {
    read() {
      reading ??= readOnce().finally(() => {
        reading = undefined;
      });

      return reading;
    },

    stop() {
      failures = givesUpAfter;
      drop();
    },
  };
}
