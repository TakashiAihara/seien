import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import type { KeyState } from "../shared/settings-api";

export const secretNames = ["kaneo", "llm", "decider"] as const;
export type SecretName = (typeof secretNames)[number];
export type Secrets = Partial<Record<SecretName, string>>;

/** One key as the file holds it: base64 of the encrypted bytes, or plain text. */
type StoredSecret = { encrypted: boolean; value: string };

/**
 * The keys in use, and the stored form of those the system could not decrypt. The latter are written
 * back unchanged, so that a keyring that is only temporarily unavailable does not cost the user a key.
 */
export type KeyStore = {
  secrets: Secrets;
  unreadable: Partial<Record<SecretName, StoredSecret>>;
};

/** The part of Electron's safeStorage this module uses. */
export type Cipher = {
  isEncryptionAvailable(): boolean;
  encryptString(plain: string): Buffer;
  decryptString(encrypted: Buffer): string;
};

export function keyState(store: KeyStore, name: SecretName): KeyState {
  if (store.secrets[name] !== undefined) {
    return "saved";
  }

  return store.unreadable[name] === undefined ? "none" : "unreadable";
}

export function loadSecrets(file: string, cipher: Cipher): KeyStore {
  const store: KeyStore = { secrets: {}, unreadable: {} };
  let parsed: unknown;

  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return store;
  }

  if (typeof parsed !== "object" || parsed === null) {
    return store;
  }

  for (const name of secretNames) {
    const entry = (parsed as Record<string, unknown>)[name];

    if (typeof entry !== "object" || entry === null) {
      continue;
    }

    const { encrypted, value } = entry as { encrypted?: unknown; value?: unknown };

    if (typeof encrypted !== "boolean" || typeof value !== "string" || value.length === 0) {
      continue;
    }

    if (!encrypted) {
      store.secrets[name] = value;
      continue;
    }

    try {
      store.secrets[name] = cipher.decryptString(Buffer.from(value, "base64"));
    } catch {
      store.unreadable[name] = { encrypted, value };
    }
  }

  return store;
}

/** Writes the keys, encrypted when the operating system offers it. */
export function saveSecrets(file: string, store: KeyStore, cipher: Cipher): void {
  const encrypted = cipher.isEncryptionAvailable();
  const content: Partial<Record<SecretName, StoredSecret>> = {};

  for (const name of secretNames) {
    const value = store.secrets[name];

    if (value) {
      content[name] = {
        encrypted,
        value: encrypted ? cipher.encryptString(value).toString("base64") : value,
      };
    } else if (store.unreadable[name]) {
      content[name] = store.unreadable[name];
    }
  }

  const temporary = `${file}.tmp`;
  mkdirSync(dirname(file), { recursive: true });

  try {
    writeFileSync(temporary, JSON.stringify(content), { mode: 0o600 });
    renameSync(temporary, file);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
}
