import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Cipher, loadSecrets, saveSecrets } from "../../src/main/secrets";

const reversing: Cipher = {
  isEncryptionAvailable: () => true,
  encryptString: (plain) => Buffer.from([...plain].reverse().join("")),
  decryptString: (encrypted) => [...encrypted.toString()].reverse().join(""),
};

const unavailable: Cipher = { ...reversing, isEncryptionAvailable: () => false };

function withFile(run: (file: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "seien-secrets-"));

  try {
    run(join(dir, "secrets.json"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("secrets", () => {
  test("round-trips encrypted keys without writing them in plain text", () => {
    withFile((file) => {
      expect(saveSecrets(file, { kaneo: "kaneo-key", llm: "llm-key" }, reversing)).toBe(true);

      const text = readFileSync(file, "utf8");
      expect(text).not.toContain("kaneo-key");
      expect(text).not.toContain("llm-key");
      expect(loadSecrets(file, reversing)).toEqual({ kaneo: "kaneo-key", llm: "llm-key" });

      // Windows has no permission bits; there the user's profile folder limits who can read the file.
      if (process.platform !== "win32") {
        expect(statSync(file).mode & 0o077).toBe(0);
      }
    });
  });

  test("falls back to plain text when the system offers no encryption", () => {
    withFile((file) => {
      expect(saveSecrets(file, { decider: "d" }, unavailable)).toBe(false);
      expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({
        encrypted: false,
        values: { decider: "d" },
      });
      expect(loadSecrets(file, unavailable)).toEqual({ decider: "d" });
    });
  });

  test("drops a key that no longer decrypts and keeps the rest", () => {
    withFile((file) => {
      saveSecrets(file, { kaneo: "a", llm: "b" }, reversing);
      let calls = 0;
      const flaky: Cipher = {
        ...reversing,
        decryptString: (encrypted) => {
          calls += 1;
          if (calls === 1) throw new Error("keyring changed");
          return reversing.decryptString(encrypted);
        },
      };
      expect(loadSecrets(file, flaky)).toEqual({ llm: "b" });
    });
  });

  test("reads a missing, broken or foreign file as no keys", () => {
    withFile((file) => {
      expect(loadSecrets(file, reversing)).toEqual({});
      writeFileSync(file, "{ nope");
      expect(loadSecrets(file, reversing)).toEqual({});
      writeFileSync(file, JSON.stringify({ encrypted: false, values: { other: "x", kaneo: 5 } }));
      expect(loadSecrets(file, reversing)).toEqual({});
    });
  });
});
