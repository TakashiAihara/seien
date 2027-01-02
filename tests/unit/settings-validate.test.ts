import { expect, test } from "bun:test";
import { validateUpdate } from "../../src/main/settings-validate";
import type { ConnectionUpdate } from "../../src/shared/settings-api";

const valid: ConnectionUpdate = {
  kaneoUrl: "https://kaneo.example.com",
  kaneoProjectId: "p1",
  llmApi: "anthropic",
  llmUrl: "https://api.anthropic.com",
  llmModel: "claude-opus-5-5",
  name: "",
  instructions: "",
  remembers: true,
  decidesItself: false,
  deciderUrl: "https://api.typesafe.ai/v1/systemone",
  deciderModel: "jev-latest",
  intervalMinutes: 60,
  strength: "normal",
  togetherMinutes: 25,
  looksForUpdates: true,
  takesCandidates: false,
  idleAmount: "normal",
  lively: true,
  judges: true,
  sharesApp: false,
  looks: false,
  looksAt: [],
  cheers: true,
  picks: true,
  diary: true,
  quietFrom: "",
  quietTo: "",
  quietInCalls: true,
  notCalls: [],
  quietInAppointments: true,
  tellsDay: true,
  tellsNext: true,
  tellsMail: true,
  stopsMail: true,
  sortsMail: false,
  calendars: ["primary"],
  diaryAt: "21:00",
  diaryFolder: "",
  learnsFromDiary: true,
  forgetHistory: false,
  keys: { kaneo: "", llm: null, decider: "" },
};

test("accepts usable settings, including no kaneo at all", () => {
  expect(validateUpdate(valid)).toBeUndefined();
  expect(validateUpdate({ ...valid, kaneoUrl: "", kaneoProjectId: "" })).toBeUndefined();
  expect(
    validateUpdate({ ...valid, llmUrl: "http://localhost:11434/v1/", llmModel: "qwen" }),
  ).toBeUndefined();
  expect(validateUpdate({ ...valid, llmUrl: "", llmModel: "" })).toBeUndefined();
});

test.each([
  [{ kaneoUrl: "kaneo.example.com" }, "The kaneo address is not a valid URL."],
  [
    { kaneoUrl: "http://kaneo.example.com" },
    "The kaneo address must start with https:// outside your own network.",
  ],
  [{ kaneoUrl: "", keys: { kaneo: "k", llm: "", decider: "" } }, "Enter the kaneo address."],
  [
    { deciderUrl: "http://models.example.com/v1/systemone" },
    "The decision model address must start with https:// outside your own network.",
  ],
  [
    { llmUrl: "http://models.example.com", llmModel: "qwen" },
    "The model server's address must start with https:// outside your own network.",
  ],
  [{ llmUrl: "http://localhost:11434" }, "Enter the name of the model on your server."],
  [
    { llmUrl: "http://localhost:11434", llmModel: " " },
    "Enter the name of the model on your server.",
  ],
  [{ kaneoProjectId: " " }, "Enter the kaneo project ID."],
  [{ deciderUrl: "ftp://x" }, "The decision model address must start with https:// or http://."],
  [{ deciderUrl: "" }, "The decision model address is not a valid URL."],
  [{ instructions: "x".repeat(4001) }, "The instructions can have at most 4000 characters."],
  [{ diaryAt: "9pm" }, "Enter the time for the diary, such as 21:00."],
  [{ quietFrom: "22:00" }, "Enter when the quiet hours begin and end, or leave both empty."],
  [
    { quietFrom: "22:00", quietTo: "22:00" },
    "Enter when the quiet hours begin and end, or leave both empty.",
  ],
  [
    { quietFrom: "20:00", quietTo: "07:00" },
    "The time for the diary is within the quiet hours, so seien would never offer it.",
  ],
  [{ diaryFolder: "notes" }, "The folder for the diary does not exist."],
  [{ diaryFolder: "/no/such/folder" }, "The folder for the diary does not exist."],
  [{ intervalMinutes: 0 }, "The interval must be a whole number of minutes from 1 to 1440."],
  [{ intervalMinutes: 1.5 }, "The interval must be a whole number of minutes from 1 to 1440."],
  [{ intervalMinutes: 1441 }, "The interval must be a whole number of minutes from 1 to 1440."],
])("refuses %o", (change, message) => {
  expect(validateUpdate({ ...valid, ...change })).toBe(message);
});
