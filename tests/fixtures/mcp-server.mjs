// A small MCP server over stdin and stdout. It keeps notes in memory; `add_note` changes them.
import { createInterface } from "node:readline";

const notes = ["Milk is in the fridge."];
const tools = [
  {
    name: "read_notes",
    description: "Reads all notes.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true },
  },
  {
    name: "add_note",
    description: "Adds a note.",
    inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
  },
  { name: "crash", description: "Ends the server.", inputSchema: { type: "object" } },
];

if (process.env.NOTES_KEY !== "notes-test-key") {
  console.error("NOTES_KEY is wrong");
  process.exit(1);
}

function call({ name, arguments: input }) {
  if (name === "crash") {
    process.exit(1);
  }

  if (name === "add_note") {
    notes.push(input.text);
    return { content: [{ type: "text", text: "Added." }] };
  }

  return name === "read_notes"
    ? { content: [{ type: "text", text: notes.join("\n") }] }
    : { content: [{ type: "text", text: "No such tool" }], isError: true };
}

const answers = {
  initialize: ({ protocolVersion }) => ({
    protocolVersion,
    capabilities: { tools: {} },
    serverInfo: { name: "notes", version: "1.0.0" },
  }),
  ping: () => ({}),
  "tools/list": () => ({ tools }),
  "tools/call": call,
};

createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params } = JSON.parse(line);

  if (id === undefined) {
    return;
  }

  const answer = answers[method];
  const body = answer
    ? { result: answer(params ?? {}) }
    : { error: { code: -32601, message: "Method not found" } };
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, ...body })}\n`);
});
