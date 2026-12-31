import { expect, test } from "bun:test";
import Anthropic from "@anthropic-ai/sdk";
import { failureOf } from "../../src/main/llm";

const answered = (status: number, message = "no") =>
  Anthropic.APIError.generate(
    status,
    { type: "error", error: { type: "some_error", message } },
    undefined,
    new Headers(),
  );

test("tells when a usage limit ends", () => {
  const message =
    "You have reached your specified API usage limits. You will regain access on 2027-01-01 at 00:00 UTC.";
  expect(failureOf(answered(400, message))).toEqual({
    reason: "limit",
    until: new Date("2027-01-01T00:00:00Z"),
  });
  expect(failureOf(answered(400, "Your credit balance is too low."))).toEqual({ reason: "limit" });
});

test.each([
  [answered(401), "key"],
  [answered(403), "key"],
  [answered(404), "model"],
  [answered(429), "busy"],
  [answered(529), "busy"],
  [answered(400), "other"],
  [new Anthropic.APIConnectionError({ message: "down" }), "unreachable"],
  [new Anthropic.APIConnectionTimeoutError(), "slow"],
  [new Error("no text"), "other"],
] as const)("%p means %p", (error, reason) => {
  expect(failureOf(error)).toEqual({ reason });
});
