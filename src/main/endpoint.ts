const localSuffixes = [".localhost", ".local", ".lan", ".internal", ".home.arpa"];

/** Whether a URL's host is this computer or a machine on the user's own network. */
export function isLocalHost(hostname: string): boolean {
  const ipv4 = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(hostname);

  if (ipv4) {
    const a = Number(ipv4[1]);
    const b = Number(ipv4[2]);

    return (
      a === 127 ||
      a === 10 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 169 && b === 254) ||
      // Shared address space, which mesh VPNs such as Tailscale use.
      (a === 100 && b >= 64 && b <= 127)
    );
  }

  if (hostname.startsWith("[")) {
    return hostname === "[::1]" || /^\[(f[cd]|fe[89ab])/.test(hostname);
  }

  return !hostname.includes(".") || localSuffixes.some((suffix) => hostname.endsWith(suffix));
}

/**
 * What is wrong with an address seien would send keys and task titles to, or undefined. Plain http
 * is accepted only on the user's own network, because anyone on the way could read the request.
 */
export function endpointProblem(url: string): "invalid" | "scheme" | "insecure" | undefined {
  let parsed: URL;

  try {
    parsed = new URL(url);
  } catch {
    return "invalid";
  }

  if (parsed.protocol === "https:") {
    return undefined;
  }

  if (parsed.protocol !== "http:") {
    return "scheme";
  }

  return isLocalHost(parsed.hostname) ? undefined : "insecure";
}
