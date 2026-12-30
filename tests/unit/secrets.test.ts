import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type Cipher,
  type KeyStore,
  keyState,
  loadSecrets,
  saveSecrets,
} from "../../src/main/secrets";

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

const store = (secrets: KeyStore["secrets"]): KeyStore => ({ secrets, unreadable: {} });

describe("secrets", () => {
  test("round-trips encrypted keys without writing them in plain text", () => {
    withFile((file) => {
      saveSecrets(file, store({ kaneo: "kaneo-key", llm: "llm-key" }), reversing);

      const text = readFileSync(file, "utf8");
      expect(text).not.toContain("kaneo-key");
      expect(text).not.toContain("llm-key");
      expect(loadSecrets(file, reversing)).toEqual(store({ kaneo: "kaneo-key", llm: "llm-key" }));

      // Windows has no permission bits; there the user's profile folder limits who can read the file.
      if (process.platform !== "win32") {
        expect(statSync(file).mode & 0o077).toBe(0);
      }
    });
  });

  test("falls back to plain text when the system offers no encryption", () => {
    withFile((file) => {
      saveSecrets(file, store({ decider: "d" }), unavailable);
      expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({
        decider: { encrypted: false, value: "d" },
      });
      expect(loadSecrets(file, unavailable)).toEqual(store({ decider: "d" }));
    });
  });

  test("keeps a key that does not decrypt right now through a save, until it reads again", () => {
    withFile((file) => {
      saveSecrets(file, store({ kaneo: "a", llm: "b" }), reversing);
      const locked: Cipher = {
        ...unavailable,
        decryptString: () => {
          throw new Error("keyring locked");
        },
      };
      const loaded = loadSecrets(file, locked);
      expect(loaded.secrets).toEqual({});
      expect(keyState(loaded, "kaneo")).toBe("unreadable");
      expect(keyState(loaded, "decider")).toBe("none");

      saveSecrets(file, { ...loaded, secrets: { decider: "c" } }, locked);
      expect(loadSecrets(file, reversing)).toEqual(store({ kaneo: "a", llm: "b", decider: "c" }));
    });
  });

  test("reads a missing, broken or foreign file as no keys", () => {
    withFile((file) => {
      expect(loadSecrets(file, reversing)).toEqual(store({}));
      writeFileSync(file, "{ nope");
      expect(loadSecrets(file, reversing)).toEqual(store({}));
      writeFileSync(file, JSON.stringify({ other: { encrypted: false, value: "x" }, kaneo: 5 }));
      expect(loadSecrets(file, reversing)).toEqual(store({}));
    });
  });
});
