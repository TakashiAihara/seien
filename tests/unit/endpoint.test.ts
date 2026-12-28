import { expect, test } from "bun:test";
import { endpointProblem } from "../../src/main/endpoint";

test.each([
  "https://kaneo.example.com",
  "http://localhost:5173",
  "http://127.0.0.1:1337/api",
  "http://10.1.2.3",
  "http://172.31.0.1",
  "http://192.168.1.20:18301/v1/systemone",
  "http://100.100.1.1",
  "http://[::1]:8080",
  "http://[fd12:3456::1]",
  "http://homeserver:3000",
  "http://kaneo.home.arpa",
])("accepts %s", (url) => {
  expect(endpointProblem(url)).toBeUndefined();
});

test.each([
  ["not a url", "invalid"],
  ["ftp://kaneo.example.com", "scheme"],
  ["http://kaneo.example.com", "insecure"],
  ["http://8.8.8.8", "insecure"],
  ["http://172.32.0.1", "insecure"],
  ["http://100.128.0.1", "insecure"],
  ["http://10.0.0.1.example.com", "insecure"],
  ["http://evil-local.example", "insecure"],
  ["http://[2001:db8::1]", "insecure"],
] as const)("finds what is wrong with %s", (url, problem) => {
  expect(endpointProblem(url)).toBe(problem);
});
