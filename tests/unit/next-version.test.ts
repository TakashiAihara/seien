import { describe, expect, test } from "bun:test";
import { nextVersion } from "../../scripts/next-version";

const tags = (...names: string[]) => names.map((name) => ({ name, commit: `of ${name}` }));
const rc = (declared: string, ...names: string[]) =>
  nextVersion("rc", declared, tags(...names), "head").version;

describe("nextVersion", () => {
  test("counts the candidates of the version that package.json names", () => {
    expect(rc("0.2.0-rc.0")).toBe("0.2.0-rc.1");
    expect(rc("0.2.0-rc.0", "v0.2.0-rc.9", "v0.2.0-rc.10", "v0.2.0-rc.2")).toBe("0.2.0-rc.11");
    expect(rc("0.2.0-rc.0", "nightly", "v0.1.0", "v0.1.0-rc.4")).toBe("0.2.0-rc.1");
  });

  test("goes on to the next minor version once the final one is out", () => {
    const out = ["v0.2.0-rc.1", "v0.2.0"];
    expect(rc("0.2.0-rc.0", ...out)).toBe("0.3.0-rc.1");
    expect(rc("0.2.0-rc.0", ...out, "v0.3.0-rc.1")).toBe("0.3.0-rc.2");
    expect(rc("1.0.0-rc.0", ...out, "v0.3.0-rc.1")).toBe("1.0.0-rc.1");
  });

  test("makes final only what was the newest candidate", () => {
    const before = tags("v0.2.0-rc.1", "v0.2.0-rc.2");
    const final = (commit: string, more = before) =>
      nextVersion("stable", "0.2.0-rc.0", more, commit);
    expect(final("of v0.2.0-rc.2")).toEqual({ version: "0.2.0", since: "v0.2.0-rc.1" });
    expect(() => final("of v0.2.0-rc.1")).toThrow("v0.2.0-rc.2");
    expect(() => final("of v0.2.0-rc.2", [...before, ...tags("v0.2.0")])).toThrow("0.3.0");
    const later = [...before, ...tags("v0.2.0", "v0.3.0-rc.1")];
    expect(final("of v0.3.0-rc.1", later)).toEqual({ version: "0.3.0", since: "v0.2.0" });
  });
});
