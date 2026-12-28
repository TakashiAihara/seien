import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export const secretNames = ["kaneo", "llm", "decider"] as const;
export type SecretName = (typeof secretNames)[number];
export type Secrets = Partial<Record<SecretName, string>>;

/** The part of Electron's safeStorage this module uses. */
export type Cipher = {
  isEncryptionAvailable(): boolean;
  encryptString(plain: string): Buffer;
  decryptString(encrypted: Buffer): string;
};

type SecretsFile = { encrypted: boolean; values: Partial<Record<SecretName, string>> };

/**
 * Reads the saved keys. Values written encrypted are decrypted; a value that no longer decrypts
 * (for example after the OS keyring changed) is dropped rather than failing the whole file.
 */
export function loadSecrets(file: string, cipher: Cipher): Secrets {
  let parsed: unknown;

  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return {};
  }

  if (typeof parsed !== "object" || parsed === null) {
    return {};
  }

  const source = parsed as { encrypted?: unknown; values?: unknown };

  if (typeof source.values !== "object" || source.values === null) {
    return {};
  }

  const values = source.values as Record<string, unknown>;
  const secrets: Secrets = {};

  for (const name of secretNames) {
    const value = values[name];

    if (typeof value !== "string" || value.length === 0) {
      continue;
    }

    if (source.encrypted === true) {
      try {
        secrets[name] = cipher.decryptString(Buffer.from(value, "base64"));
      } catch {
        // The key can no longer be read; the user enters it again.
      }
    } else {
      secrets[name] = value;
    }
  }

  return secrets;
}

/** Writes the keys, encrypted when the operating system offers it. Returns whether they were encrypted. */
export function saveSecrets(file: string, secrets: Secrets, cipher: Cipher): boolean {
  const encrypted = cipher.isEncryptionAvailable();
  const content: SecretsFile = { encrypted, values: {} };

  for (const name of secretNames) {
    const value = secrets[name];

    if (value === undefined || value.length === 0) {
      continue;
    }

    content.values[name] = encrypted ? cipher.encryptString(value).toString("base64") : value;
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

  return encrypted;
}
