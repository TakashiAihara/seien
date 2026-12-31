import {
  type ExtensionsState,
  maxPlaceLength,
  type PluginRow,
  type ServerRow,
  type ToolRow,
} from "../../../shared/extensions-api";

const form = document.getElementById("form") as HTMLFormElement;
const field = form.elements.namedItem("servers") as HTMLTextAreaElement;
const place = form.elements.namedItem("taskPlace") as HTMLTextAreaElement;
const taskStatus = document.getElementById("tasks") as HTMLParagraphElement;
const status = document.getElementById("status") as HTMLParagraphElement;
const list = document.getElementById("servers") as HTMLDivElement;
const none = document.getElementById("none") as HTMLParagraphElement;

const example = `{
  "mcpServers": {
    "name": {
      "command": "npx",
      "args": ["-y", "some-mcp-server"],
      "env": { "API_KEY": "…" }
    }
  }
}`;

const plugins = document.getElementById("plugins") as HTMLDivElement;
const noPlugins = document.getElementById("noPlugins") as HTMLParagraphElement;

const states: Record<ServerRow["state"], (row: ServerRow) => string> = {
  connecting: () => "connecting…",
  ready: ({ tools }) => (tools.length === 1 ? "1 tool" : `${tools.length} tools`),
  failed: () => "not connected",
};

function toolRow(server: string, tool: ToolRow): HTMLLabelElement {
  const row = document.createElement("label");
  const box = document.createElement("input");
  const name = document.createElement("span");
  const about = document.createElement("span");
  row.className = "tool";
  box.type = "checkbox";
  box.checked = tool.free;
  box.addEventListener("change", () => {
    void window.seienExtensions.setFree(server, tool.name, box.checked);
  });
  name.textContent = tool.name;
  about.className = "note";
  about.textContent = tool.description;
  about.title = tool.description;
  row.append(box, name, about);

  return row;
}

function serverRow(row: ServerRow): HTMLElement {
  const section = document.createElement("section");
  const title = document.createElement("h3");
  const state = document.createElement("span");
  section.dataset.state = row.state;
  section.ariaLabel = row.name;
  state.className = "state";
  state.textContent = states[row.state](row);
  title.append(row.name, state);
  section.append(title);

  if (row.state === "failed") {
    const problem = document.createElement("p");
    const retry = document.createElement("button");
    problem.className = "problem";
    problem.textContent = row.problem ?? "";
    retry.type = "button";
    retry.textContent = "Try again";
    retry.addEventListener("click", () => void window.seienExtensions.retry(row.name));
    section.append(problem, retry);
  }

  section.append(...row.tools.map((tool) => toolRow(row.name, tool)));

  return section;
}

function line(className: string, text: string): HTMLParagraphElement {
  const element = document.createElement("p");
  element.className = className;
  element.textContent = text;

  return element;
}

function pluginRow(plugin: PluginRow): HTMLElement {
  const section = document.createElement("section");
  const title = document.createElement("h3");
  const version = document.createElement("span");
  const change = document.createElement("button");
  const problem = line("problem", plugin.problem ?? "");
  const fields = plugin.needs.map(({ name, label, saved }) => {
    const row = document.createElement("label");
    const field = document.createElement("input");
    field.type = "password";
    field.name = name;
    field.placeholder = saved ? "(saved)" : "";
    row.append(label, field);

    return { row, field };
  });
  section.ariaLabel = plugin.name;
  section.dataset.state = plugin.problem === undefined ? "ready" : "failed";
  version.className = "state";
  version.textContent = [plugin.version, plugin.on ? "on" : "off"].filter(Boolean).join(", ");
  title.append(plugin.name, version);
  change.type = "button";
  change.textContent = plugin.on ? "Turn off" : "Turn on";
  change.disabled = !plugin.usable;
  change.addEventListener("click", () => {
    const values = Object.fromEntries(fields.map(({ field }) => [field.name, field.value]));
    void window.seienExtensions.setPlugin(plugin.folder, !plugin.on, values).then((result) => {
      if (!result.ok) {
        problem.textContent = result.error;
      }
    });
  });
  section.append(
    title,
    ...(plugin.description === "" ? [] : [line("note", plugin.description)]),
    ...plugin.starts.map((command) => line("note command", command)),
    ...(plugin.skills.length === 0 ? [] : [line("note", `Skills: ${plugin.skills.join(", ")}`)]),
    ...(plugin.on ? [] : fields.map(({ row }) => row)),
    problem,
    change,
  );

  return section;
}

let shownPlugins = "";

function render({ rows, tasks, plugins: all }: ExtensionsState): void {
  // Left alone while nothing changed, so that a value the user is typing stays.
  if (JSON.stringify(all) !== shownPlugins) {
    shownPlugins = JSON.stringify(all);
    plugins.replaceChildren(...all.map(pluginRow));
    noPlugins.hidden = all.length > 0;
  }

  taskStatus.textContent = tasks;
  list.replaceChildren(...rows.map(serverRow));
  none.hidden = rows.length > 0;
}

async function load(): Promise<void> {
  const { servers, taskPlace, encrypted, unreadable, ...state } =
    await window.seienExtensions.load();
  field.value = servers;
  place.value = taskPlace;
  (document.getElementById("plain") as HTMLElement).hidden = encrypted;
  (document.getElementById("unreadable") as HTMLElement).hidden = !unreadable;
  render(state);
}

form.addEventListener("submit", (event) => {
  event.preventDefault();
  void window.seienExtensions
    .save({ servers: field.value, taskPlace: place.value })
    .then(async (result) => {
      status.textContent = result.ok ? "Saved." : result.error;
      status.dataset.state = result.ok ? "ok" : "error";

      if (result.ok) {
        await load();
      }
    });
});

document.getElementById("openPlugins")!.addEventListener("click", () => {
  void window.seienExtensions.openPlugins();
});
document.getElementById("rescan")!.addEventListener("click", () => {
  void window.seienExtensions.rescan();
});
field.placeholder = example;
place.maxLength = maxPlaceLength;
window.seienExtensions.onChange(render);
void load();
