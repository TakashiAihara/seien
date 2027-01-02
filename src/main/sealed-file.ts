import { readFileSync } from "node:fs";

import { writeJsonFile } from "./json-file";
import type { Cipher } from "./secrets";

/** Encrypts the text where the system allows it, and writes it as the whole file. */
export function writeSealed(file: string, cipher: Cipher, plain: string): void {
  const encrypted = cipher.isEncryptionAvailable();
  const value = encrypted ? cipher.encryptString(plain).toString("base64") : plain;
  writeJsonFile(file, { encrypted, value }, { secret: true });
}

/** The text of such a file; undefined when there is none. Throws when it cannot be read right now. */
export function readSealed(file: string, cipher: Cipher): string | undefined {
  let content: string;

  try {
    content = readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return undefined;
    }

    throw error;
  }

  const { encrypted, value } = JSON.parse(content) as { encrypted?: unknown; value?: unknown };

  if (typeof value !== "string") {
    return undefined;
  }

  return encrypted === true ? cipher.decryptString(Buffer.from(value, "base64")) : value;
}
