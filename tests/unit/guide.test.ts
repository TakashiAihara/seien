import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import { guideOf, setupOf } from "../../src/main/guide";
import { type Llm, writeReply } from "../../src/main/llm";

const guide = guideOf(readFileSync("README.md", "utf8"));
const flat = (text: string) => text.replaceAll(/\s+/g, " ");
const everything = flat([...guide.values()].join("\n"));

test("the guide has the topics of the README, and nothing for those who build seien", () => {
  expect([...guide.keys()]).toEqual([
    "Start and look",
    "Tasks and asks",
    "When it stays quiet",
    "Talking",
    "Models",
    "Memory",
    "Diary",
    "Looking at your screen",
    "Extensions",
    "Google calendar",
    "Gmail",
    "Keys and the log",
    "Settings",
    "New versions",
  ]);
  expect([...guide.values()].every((text) => text.length > 100)).toBe(true);
  expect(everything).not.toContain("push a tag");
  expect(guideOf("## Usage\r\n\r\n### Talking\r\n\r\nClick it.\r\n").get("Talking")).toBe(
    "Click it.",
  );
});

test("the guide names every field of the settings as the window shows it", () => {
  const page = readFileSync("src/renderer/settings.html", "utf8");
  const settings = flat(guide.get("Settings")!);
  const labels = [...page.matchAll(/<label\b[^>]*>(.*?)<\/label/gs)].map(([, label]) =>
    flat(label!.replaceAll(/<select.*?<\/select>/gs, "").replaceAll(/<[^>]*>/g, "")).trim(),
  );
  expect(labels.length).toBeGreaterThan(20);
  expect(labels.filter((label) => !settings.includes(`\`${label}\``))).toEqual([]);
});

test("the guide names every item of the menu", () => {
  const source = readFileSync("src/main/index.ts", "utf8");
  const menu = source.slice(
    source.indexOf("Menu.buildFromTemplate"),
    source.indexOf("function createTray"),
  );
  const labels = [...menu.matchAll(/label: ["`]([^"`$(]+)(?: \(|["`])/g)].map(
    ([, label]) => label!,
  );
  expect(labels).toContain("Come back");
  expect(labels.filter((label) => !everything.includes(label))).toEqual([]);
});

const setup = setupOf({
  settings: {
    avatarPath: "/home/me/secret/avatar.vrm",
    coach: {
      kaneo: { url: "https://kaneo.home.example", projectId: "p1" },
      llmUrl: "http://10.0.0.5/v1",
      diaryFolder: "/home/me/vault",
      looks: true,
      looksAt: ["Code"],
      instructions: "Be a pirate",
      quietHours: { from: "22:00", to: "07:00" },
    },
  },
  model: { model: "m", own: true },
  decides: "a decision model",
  tools: 2,
  system: "Windows",
  version: "1.2.3",
  calendar: "not connected",
  mail: "not connected",
  quietBecause: ["these are the quiet hours"],
});

test("the setup says what is on, and no address, folder or file", () => {
  expect(setup).toMatchObject({
    app: "seien 1.2.3",
    kaneo: "connected",
    quietHours: { from: "22:00", to: "07:00" },
    staysQuietRightNowBecause: ["these are the quiet hours"],
  });
  expect(JSON.stringify(setup)).not.toMatch(/example|10\.0|vault|secret|pirate/);
});

function ownModel(
  answers: ((body: { tools?: unknown; messages: { content: string }[] }) => Response)[],
) {
  const bodies: {
    tools?: { function: { name: string } }[];
    messages: { role: string; content: string }[];
  }[] = [];
  const llm: Llm & { fetch: typeof fetch } = {
    api: "openai",
    url: "https://own/v1",
    model: "m",
    fetch: (async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      bodies.push(body);

      return answers[bodies.length - 1]!(body);
    }) as unknown as typeof fetch,
  };

  return { bodies, llm };
}

const said = (content: string) =>
  Response.json({ choices: [{ message: { content }, finish_reason: "stop" }] });
const talk = {
  history: [],
  text: "How do I make you quiet?",
  context: "",
  notes: undefined,
  guide: { topics: guide, setup: () => setup },
};

test("the model reads a topic of the guide and the setup when it asks for them", async () => {
  const { bodies, llm } = ownModel([
    () =>
      Response.json({
        choices: [
          {
            message: {
              content: null,
              tool_calls: [
                {
                  id: "1",
                  type: "function",
                  function: { name: "read_guide", arguments: '{"topic":"When it stays quiet"}' },
                },
              ],
            },
            finish_reason: "tool_calls",
          },
        ],
      }),
    () => said("Right-click me."),
  ]);
  const { line } = await writeReply({ ...llm, ...talk });
  expect(line).toBe("Right-click me.");
  expect(bodies[0]!.tools?.map((tool) => tool.function.name)).toContain("read_guide");
  expect(bodies[0]!.messages[0]!.content).not.toContain("Be quiet for 1 hour");
  const result = bodies[1]!.messages.at(-1)!;
  expect(result.role).toBe("tool");
  expect(result.content).toContain("`Be quiet for 1 hour`");
  expect(result.content).toContain("these are the quiet hours");
});

test("a model without tools answers from the short list", async () => {
  const { bodies, llm } = ownModel([
    () => new Response('{"error":"this model does not support tools"}', { status: 400 }),
    () => said("Right-click me."),
  ]);
  await writeReply({ ...llm, ...talk });
  expect(bodies[1]!.tools).toBeUndefined();
  expect(bodies[1]!.messages[0]!.content).toContain("README of seien on GitHub");
  expect(bodies[1]!.messages[0]!.content).not.toContain("read_guide");
});
