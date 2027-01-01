import { describe, expect, test } from "bun:test";
import { decidePerformance, DeciderError, performanceQuestions } from "../../src/main/decider";
import { emotions, partNames } from "../../src/shared/performance";
import { stanceNames } from "../../src/shared/stance";

type Call = { url: string; init: RequestInit | undefined };

function answering(body: unknown, calls: Call[], status = 200) {
  return async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    return new Response(JSON.stringify(body), { status });
  };
}

const base = {
  url: "https://api.typesafe.ai/v1/systemone",
  model: "jev-latest",
  event: "ask" as const,
  task: {
    id: "t",
    title: "書類を集める",
    description: "secret notes",
    priority: "urgent" as const,
    dueDate: null,
    order: 0,
  },
  line: "いきましょう！",
  locale: "ja" as const,
};

describe("decidePerformance", () => {
  test("asks for the face and each part of the body at once, and puts the motion together", async () => {
    const calls: Call[] = [];
    const performance = await decidePerformance({
      ...base,
      apiKey: "k",
      fetch: answering(
        {
          answers: {
            emotion: { choice: "happy" },
            arms: { choice: "fist", confidence: 0.8 },
            head: { choice: "nod" },
            stance: { choice: "hips" },
          },
        },
        calls,
      ),
    });

    expect(performance).toEqual({
      emotion: "happy",
      motion: { arms: "fist", head: "nod", body: "still", size: "normal", speed: "normal" },
      stance: "hips",
    });
    expect(calls).toHaveLength(1);
    expect((calls[0]!.init!.headers as Record<string, string>).authorization).toBe("Bearer k");
    const sent = JSON.parse(calls[0]!.init!.body as string);
    expect(sent.model).toBe("jev-latest");
    expect(sent.questions).toEqual(JSON.parse(JSON.stringify(performanceQuestions("ask"))));
    const state = JSON.parse(sent.state);
    expect(state).toMatchObject({
      event: "ask",
      avatar_says: "いきましょう！",
      task: { title: "書類を集める" },
    });
    // The task's description is not sent to the decision model.
    expect(sent.state).not.toContain("secret notes");
  });

  test("asks one choice question for the face and one for each part, with what suits the moment", () => {
    const criteriaOf = (event: "ask" | "diary") =>
      Object.fromEntries(
        Object.entries(performanceQuestions(event)).map(([name, { type, criteria }]) => {
          expect(type).toBe("choice");
          return [name, Object.keys(criteria)];
        }),
      );
    expect(Object.keys(criteriaOf("ask"))).toEqual(["emotion", ...partNames, "stance"]);
    expect(criteriaOf("ask").emotion).toEqual([...emotions]);
    expect(criteriaOf("ask").arms).toContain("raised");
    expect(criteriaOf("diary").arms).not.toContain("raised");
    expect(criteriaOf("ask").stance).toEqual(stanceNames);
    expect(criteriaOf("diary").stance).toContain("front");
    expect(criteriaOf("diary").stance).not.toContain("hips");
  });

  test("sends no authorization header without a key", async () => {
    const calls: Call[] = [];
    await decidePerformance({
      ...base,
      url: "http://localhost:18301/v1/systemone",
      apiKey: undefined,
      fetch: answering(
        { answers: { emotion: { choice: "relaxed" }, head: { choice: "nod" } } },
        calls,
      ),
    });
    expect((calls[0]!.init!.headers as Record<string, string>).authorization).toBeUndefined();
  });

  test("rejects answers outside the choices and error statuses", async () => {
    expect(
      decidePerformance({
        ...base,
        apiKey: "k",
        fetch: answering(
          { answers: { emotion: { choice: "angry" }, head: { choice: "nod" } } },
          [],
        ),
      }),
    ).rejects.toThrow(DeciderError);
    expect(
      decidePerformance({ ...base, apiKey: "k", fetch: answering({ answers: {} }, []) }),
    ).rejects.toThrow(DeciderError);
    expect(
      decidePerformance({ ...base, apiKey: "k", fetch: answering({}, [], 429) }),
    ).rejects.toThrow("answered 429");
  });

  test("refuses an address that is not http(s)", () => {
    expect(
      decidePerformance({
        ...base,
        url: "file:///etc/passwd",
        apiKey: "k",
        fetch: answering({}, []),
      }),
    ).rejects.toThrow(DeciderError);
  });
});
