import { describe, expect, test } from "bun:test";

import { type Answer, assemble, choices, offered } from "../../src/main/motion-choice";
import { emotions, partNames, parts } from "../../src/shared/performance";

const pick = (answers: Record<string, string | Answer>, event: "ask" | "done" | "diary" = "ask") =>
  assemble((name) => {
    const answer = answers[name] ?? {};

    return typeof answer === "string" ? { choice: answer } : answer;
  }, event);

const plain = { arms: "down", head: "still", body: "still", size: "normal", speed: "normal" };

describe("assemble", () => {
  test("puts one choice per part together", () => {
    const chosen = { arms: "raised", head: "up", body: "bounce", size: "big", speed: "quick" };
    expect(pick({ emotion: "happy", ...chosen }, "done")).toEqual({
      emotion: "happy",
      motion: chosen,
    } as never);
  });

  test("takes the next likely choice when the first does not go with the face", () => {
    const arms = {
      choice: "raised",
      probabilities: { raised: 0.6, clap: 0.2, heart: 0.15, down: 0.05 },
    };
    expect(pick({ emotion: "sad", arms })).toMatchObject({ motion: { ...plain, arms: "heart" } });
    // A server that gives no probabilities: rather nothing than something odd.
    expect(pick({ emotion: "sad", arms: "raised", body: "bounce" })).toMatchObject({
      motion: plain,
    });
  });

  test("does nothing loud in a calm moment, even when a model says so", () => {
    expect(
      pick(
        { emotion: "happy", arms: "clap", body: "bounce", size: "big", speed: "quick" },
        "diary",
      ),
    ).toMatchObject({ motion: plain });
    expect(pick({ emotion: "happy", arms: "down", body: "march" }, "diary")).toMatchObject({
      motion: plain,
    });
  });

  test("lets the body and the head give way to the arms and a bow", () => {
    expect(pick({ emotion: "happy", arms: "raised", body: "bow", head: "nod" })).toMatchObject({
      motion: { ...plain, arms: "raised", head: "nod" },
    });
    expect(pick({ emotion: "sad", arms: "together", body: "bow", head: "down" })).toMatchObject({
      motion: { ...plain, arms: "together", body: "bow" },
    });
  });

  test("takes the stance only when it goes with the face and the moment", () => {
    const stanceOf = (emotion: string, stance: string, event: "ask" | "diary" = "ask") =>
      pick({ emotion, arms: "down", stance }, event)?.stance;
    expect(stanceOf("happy", "behind")).toBe("behind");
    expect(stanceOf("sad", "hips")).toBeUndefined();
    expect(stanceOf("happy", "hips", "diary")).toBeUndefined();
    expect(stanceOf("relaxed", "front", "diary")).toBe("front");
    expect(stanceOf("happy", "toString")).toBeUndefined();
  });

  test("stands still where an answer is missing, and gives up without a face or any part", () => {
    expect(pick({ emotion: "happy", head: "tilt", arms: "dance" })).toMatchObject({
      motion: { ...plain, head: "tilt" },
    });
    expect(pick({ emotion: "angry", ...plain })).toBeUndefined();
    expect(pick({ emotion: "happy", gesture: "wave" })).toBeUndefined();
  });
});

test("every face has something to do in every moment, and the fallback always fits", () => {
  for (const part of partNames) {
    const [first] = parts[part];
    const { with: faces, loud } = (
      choices[part] as Record<string, { with?: unknown; loud?: true }>
    )[first]!;
    expect([faces, loud]).toEqual([undefined, undefined]);
    expect(offered(part, "ask")).toEqual([...parts[part]] as never);
    expect(offered(part, "diary").length).toBeGreaterThan(1);
  }

  for (const emotion of emotions) {
    const arms = Object.values(choices.arms).filter((one) =>
      (one.with ?? emotions).includes(emotion),
    );
    expect(arms.length).toBeGreaterThan(2);
  }
});
