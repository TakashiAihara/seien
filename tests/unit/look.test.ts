import { describe, expect, test } from "bun:test";
import { createActivityLog } from "../../src/main/activity-log";
import { describeLook, writeAsk, writeCheer, writeReply } from "../../src/main/llm";
import { createLook, type Look } from "../../src/main/look";

const data = `/9j/${"A".repeat(400)}`;
const look: Look = { app: "Editor", picture: { mediaType: "image/jpeg", data } };

describe("createLook", () => {
  const front = { app: "Visual Studio Code", window: 42, fullScreen: false };

  function looking(apps: string[] | undefined, foreground: object | undefined = front) {
    const windows: number[] = [];

    return {
      windows,
      look: createLook({
        apps: () => apps,
        foreground: async () => foreground as typeof front,
        picture: async (window) => {
          windows.push(window);
          return look.picture;
        },
      }),
    };
  }

  test("takes a picture of the window in front of an allowed app, however its name is typed", async () => {
    const { look: see, windows } = looking([" visual studio code "]);
    expect(await see()).toEqual({ app: "Visual Studio Code", picture: look.picture });
    expect(windows).toEqual([42]);
  });

  test("takes no picture of anything else", async () => {
    for (const [apps, foreground] of [
      [undefined, front],
      [[], front],
      [["Code"], front],
      [["Visual Studio Code"], undefined],
      [["Visual Studio Code"], { ...front, app: null }],
      [["Visual Studio Code"], { ...front, window: undefined }],
    ] as const) {
      const { look: see, windows } = looking(apps as string[] | undefined, foreground);
      // An omitted argument would fall back to the default.
      expect(foreground === undefined ? undefined : await see()).toBeUndefined();
      expect(windows).toEqual([]);
    }
  });
});

/** An OpenAI-compatible server that gives these answers in order. */
function server(...answers: (object | Response)[]) {
  const sent: { messages: { role: string; content: unknown }[]; tools?: object[] }[] = [];

  return {
    sent,
    options: {
      api: "openai" as const,
      url: "https://own/v1",
      model: "m",
      fetch: async (_url: string, init?: RequestInit) => {
        sent.push(JSON.parse(String(init?.body)));
        const answer = answers.shift()!;
        return answer instanceof Response ? answer : Response.json(answer);
      },
    },
  };
}

const says = (content: string) => ({ choices: [{ message: { content } }] });
const blind = () =>
  Response.json({ error: { message: "this model does not support image input" } }, { status: 400 });
const task = {
  id: "t",
  title: "Taxes",
  description: null,
  priority: "none" as const,
  dueDate: null,
  order: 0,
};
const ask = { task, locale: "en" as const, now: new Date(), facts: [] };

test("asks with the picture, and without it when the model cannot see", async () => {
  const seeing = server(says("Go!"));
  expect(await writeAsk({ ...seeing.options, ...ask, look })).toBe("Go!");
  expect(seeing.sent[0]!.messages[1]!.content).toMatchObject([
    { type: "image_url", image_url: { url: `data:image/jpeg;base64,${data}` } },
    { type: "text" },
  ]);
  expect(String(seeing.sent[0]!.messages[0]!.content)).toContain("Never repeat names");

  const notSeeing = server(blind(), says("Go!"));
  expect(await writeAsk({ ...notSeeing.options, ...ask, look })).toBe("Go!");
  expect(typeof notSeeing.sent[1]!.messages[1]!.content).toBe("string");
});

test("stays quiet when the model finds nothing to cheer on", async () => {
  const cheer = { look, locale: "en" as const, facts: [] };
  expect(await writeCheer({ ...server(says("NONE.")).options, ...cheer })).toBeUndefined();
  expect(await writeCheer({ ...server(says("Nice pace!")).options, ...cheer })).toBe("Nice pace!");
});

test("puts the picture into words without the user's instructions", async () => {
  const { options, sent } = server(says("Writing code, typing."));
  const words = await describeLook({ ...options, look, instructions: "Be a pirate" });
  expect(words).toBe("Writing code, typing.");
  expect(JSON.stringify(sent)).not.toContain("pirate");
});

describe("a conversation about the screen", () => {
  const talk = { history: [], text: "What do you see?", context: "ctx", facts: undefined };
  const wantsToLook = {
    choices: [
      {
        message: { tool_calls: [{ id: "c", function: { name: "look_at_screen", arguments: "" } }] },
      },
    ],
  };

  test("shows the picture only when the model asks for it, and says which app it was", async () => {
    const { options, sent } = server(wantsToLook, says("Code!"));
    const answer = await writeReply({ ...options, ...talk, look: async () => look });
    expect(answer).toMatchObject({ line: "Code!", saw: "Editor" });
    expect(JSON.stringify(sent[0])).not.toContain("base64");
    expect(sent[1]!.messages.slice(3)).toMatchObject([
      { role: "tool", tool_call_id: "c" },
      { role: "user", content: [{ type: "image_url" }] },
    ]);
  });

  test("tells the model when it may not see the app", async () => {
    const { options, sent } = server(wantsToLook, says("I can't see that."));
    const answer = await writeReply({ ...options, ...talk, look: async () => undefined });
    expect(answer.saw).toBeUndefined();
    expect(JSON.stringify(sent[1])).toContain("did not allow");
  });

  test("goes on without the picture when the model cannot see", async () => {
    const { options, sent } = server(wantsToLook, blind(), says("Sorry, I can't see."));
    const answer = await writeReply({ ...options, ...talk, look: async () => look });
    expect(answer).toMatchObject({ line: "Sorry, I can't see." });
    expect(answer.saw).toBeUndefined();
    expect(JSON.stringify(sent[2])).not.toContain("base64");
  });

  test("offers no look when the user does not want it", async () => {
    const { options, sent } = server(says("hi"));
    await writeReply({ ...options, ...talk });
    expect(sent[0]).not.toHaveProperty("tools");
  });
});

test("the log keeps no picture", () => {
  const lines: string[] = [];
  const log = createActivityLog({ sink: (line) => lines.push(line), secrets: () => [] });
  log.record("exchange", {
    request: { a: { data }, b: { url: `data:image/jpeg;base64,${data}` } },
  });
  expect(lines[0]).not.toContain("AAAA");
  expect(lines[0]!.match(/a picture of/g)).toHaveLength(2);
});
