import { type ChildProcess, spawn } from "node:child_process";
import { createInterface } from "node:readline";

export type Foreground = {
  /** The app in front, such as "Visual Studio Code"; null when Windows does not tell. */
  app: string | null;
  /** The number Windows gives the window, to take a picture of it; undefined when there is none. */
  window?: number | undefined;
  /** Something fills the screen: a game, a video, a presentation. */
  fullScreen: boolean;
  /** Programs that use the microphone or the camera, or did until a moment ago. */
  calls?: Call[];
};

export type Call = { app: string; ended: boolean };

/** Where Windows writes down, for the current user, which programs use the microphone and the camera, and since when. */
const consentStore =
  "Software\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore";

export type ForegroundReader = {
  /** Undefined where this cannot be found out: on another system, or when Windows does not answer. */
  read(): Promise<Foreground | undefined>;
  stop(): void;
};

/** The first answer waits for PowerShell to start and to compile, which takes long on a busy computer. */
const firstAnswerWithinMs = 60_000;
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
 *
 * Whether there is a call comes from the list that Windows shows under "Recent activity" in its
 * privacy settings. It says that a program uses the microphone or the camera; what they pick up is
 * out of reach. A use that never ended is left over from a program that crashed, unless it runs.
 */
const scriptFor = (ownProcessId: number, store: string) => `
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
function Calls {
  $now = [DateTime]::UtcNow
  foreach ($place in 'microphone', 'microphone\\NonPackaged', 'webcam', 'webcam\\NonPackaged') {
    $list = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('${store}\\' + $place)
    if ($null -eq $list) { continue }
    foreach ($id in $list.GetSubKeyNames()) {
      try {
        $key = $list.OpenSubKey($id)
        $start = $key.GetValue('LastUsedTimeStart')
        $stop = $key.GetValue('LastUsedTimeStop')
        $key.Close()
        if (-not $start -or $null -eq $stop) { continue }
        $name = ($id -split '#')[-1] -replace '\\.exe$', ''
        if ($stop -eq 0) {
          if ($place -like '*NonPackaged' -and [Diagnostics.Process]::GetProcessesByName($name).Length -eq 0) { continue }
          @{ app = $name; ended = $false }
        } else {
          $end = [DateTime]::FromFileTimeUtc($stop)
          if (($now - $end).TotalMinutes -lt 5 -and ($end - [DateTime]::FromFileTimeUtc($start)).TotalMinutes -ge 2) {
            @{ app = $name; ended = $true }
          }
        }
      } catch { }
    }
    $list.Close()
  }
}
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
  [Console]::Out.WriteLine((ConvertTo-Json -Compress -Depth 4 @{ app = $app; name = $name; window = $window.ToInt64(); state = $state; calls = @(Calls) }))
}
`;

/** Full screen, a full-screen game, or a presentation, as SHQueryUserNotificationState counts. */
const fullScreenStates = [2, 3, 4];

/** Programs by name, once each. A package is named after its family, as in "MSTeams_8wekyb3d8bbwe". */
function callsOf(value: unknown): Call[] {
  const calls = new Map<string, boolean>();

  for (const call of Array.isArray(value) ? (value as Partial<Call>[]) : []) {
    const app = typeof call?.app === "string" ? call.app.replace(/_[a-z0-9]{13}$/, "").trim() : "";

    if (app !== "") {
      // One that is still going on counts more than one that ended.
      calls.set(app, (calls.get(app) ?? true) && call.ended === true);
    }
  }

  return [...calls].map(([app, ended]) => ({ app: app.slice(0, 100), ended }));
}

export function foregroundOf(line: string): Foreground | undefined {
  try {
    const { app, name, window, state, calls } = JSON.parse(line) as Record<string, unknown>;
    // Not every program describes itself; its file name does then.
    const named = [app, name].find((text) => typeof text === "string" && text.trim() !== "");

    return {
      app: typeof named === "string" ? named.trim().slice(0, 100) : null,
      ...(typeof window === "number" && window !== 0 ? { window } : {}),
      fullScreen: fullScreenStates.includes(state as number),
      ...(Array.isArray(calls) && calls.length > 0 ? { calls: callsOf(calls) } : {}),
    };
  } catch {
    return undefined;
  }
}

/** Starts the process that answers. Only tests look for calls in another place. */
export const startPowerShell = (store: string = consentStore): ChildProcess | undefined =>
  process.platform === "win32"
    ? spawn(
        "powershell.exe",
        ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", scriptFor(process.pid, store)],
        { windowsHide: true, stdio: ["pipe", "pipe", "ignore"] },
      )
    : undefined;

export function createForegroundReader(
  start: () => ChildProcess | undefined = () => startPowerShell(),
): ForegroundReader {
  let child: ChildProcess | undefined;
  let answered: ((line: string | undefined) => void) | undefined;
  /** Whoever asks while an answer is on its way gets the same one. */
  let reading: Promise<Foreground | undefined> | undefined;
  let failures = 0;
  /** The process that has answered before, and has nothing left to prepare. */
  let warm: ChildProcess | undefined;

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
      const timer = setTimeout(drop, warm === process ? answerWithinMs : firstAnswerWithinMs);
      answered = (value) => {
        clearTimeout(timer);
        answered = undefined;
        resolve(value);
      };
      process.stdin?.write("\n");
    });
    const foreground = line === undefined ? undefined : foregroundOf(line);
    failures = foreground ? 0 : failures + 1;

    if (foreground) {
      warm = process;
    }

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
