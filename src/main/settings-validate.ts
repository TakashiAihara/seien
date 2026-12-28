import type { ConnectionUpdate } from "../shared/settings-api";
import { kaneoApiRoot } from "./kaneo";

/** Checks what the user typed; returns a message for the first problem, or undefined. */
export function validateUpdate(update: ConnectionUpdate): string | undefined {
  if (update.kaneoUrl.trim() !== "") {
    try {
      kaneoApiRoot(update.kaneoUrl);
    } catch {
      return "The kaneo address is not a valid http(s) URL.";
    }

    if (update.kaneoProjectId.trim() === "") {
      return "Enter the kaneo project ID.";
    }
  }

  try {
    const decider = new URL(update.deciderUrl.trim());

    if (decider.protocol !== "https:" && decider.protocol !== "http:") {
      return "The decision model address must start with https:// or http://.";
    }
  } catch {
    return "The decision model address is not a valid URL.";
  }

  if (
    !Number.isInteger(update.intervalMinutes) ||
    update.intervalMinutes < 1 ||
    update.intervalMinutes > 24 * 60
  ) {
    return "The interval must be a whole number of minutes from 1 to 1440.";
  }

  return undefined;
}
