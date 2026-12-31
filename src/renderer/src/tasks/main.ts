import {
  maxTitleLength,
  type OwnTask,
  type TaskChange,
  type TaskDetails,
  taskPriorities,
  type TaskPriority,
} from "../../../shared/tasks-api";

const add = document.getElementById("add") as HTMLFormElement;
const status = document.getElementById("status") as HTMLParagraphElement;
const openList = document.getElementById("open") as HTMLUListElement;
const doneList = document.getElementById("done") as HTMLUListElement;
const empty = document.getElementById("empty") as HTMLParagraphElement;
const finished = document.getElementById("finished") as HTMLDetailsElement;

const labels: Record<TaskPriority, string> = {
  urgent: "Urgent",
  high: "High",
  medium: "Medium",
  low: "Low",
  none: "No priority",
};

type Fields = { title: HTMLInputElement; dueDate: HTMLInputElement; priority: HTMLSelectElement };

const newTask: Fields = {
  title: add.elements.namedItem("title") as HTMLInputElement,
  dueDate: add.elements.namedItem("dueDate") as HTMLInputElement,
  priority: add.elements.namedItem("priority") as HTMLSelectElement,
};

function offerPriorities(select: HTMLSelectElement, chosen: TaskPriority): void {
  select.replaceChildren(
    ...taskPriorities.map((priority) => new Option(labels[priority], priority)),
  );
  select.value = chosen;
}

const detailsOf = ({ title, dueDate, priority }: Fields): TaskDetails => ({
  title: title.value,
  dueDate: dueDate.value || null,
  priority: priority.value as TaskPriority,
});

/** Sends a change; the list comes back through `onChange`. False when it was refused. */
async function change(request: TaskChange): Promise<boolean> {
  const result = await window.seienTasks.change(request);
  status.textContent = result.ok ? "" : result.error;
  status.dataset.state = result.ok ? "" : "error";

  return result.ok;
}

function button(label: string, press: () => void): HTMLButtonElement {
  const element = document.createElement("button");
  element.type = "button";
  element.textContent = label;
  element.addEventListener("click", press);

  return element;
}

function openRow(task: OwnTask): HTMLLIElement {
  const row = document.createElement("li");
  const fields: Fields = {
    title: document.createElement("input"),
    dueDate: document.createElement("input"),
    priority: document.createElement("select"),
  };
  row.dataset.id = task.id;
  fields.title.name = "title";
  fields.title.value = task.title;
  fields.title.maxLength = maxTitleLength;
  fields.title.ariaLabel = "What to do";
  fields.dueDate.type = "date";
  fields.dueDate.value = task.dueDate ?? "";
  fields.dueDate.ariaLabel = "Due";
  fields.priority.ariaLabel = "Priority";
  offerPriorities(fields.priority, task.priority);

  for (const field of Object.values(fields)) {
    field.addEventListener("change", () => {
      void change({ kind: "edit", id: task.id, task: detailsOf(fields) }).then(async (ok) => {
        if (!ok) {
          render(await window.seienTasks.load());
        }
      });
    });
  }

  row.append(
    fields.title,
    fields.dueDate,
    fields.priority,
    button("Done", () => void change({ kind: "finish", id: task.id })),
    button("Delete", () => void change({ kind: "remove", id: task.id })),
  );

  return row;
}

function doneRow(task: OwnTask): HTMLLIElement {
  const row = document.createElement("li");
  const title = document.createElement("span");
  title.textContent = task.title;
  row.append(
    title,
    button("Reopen", () => void change({ kind: "reopen", id: task.id })),
    button("Delete", () => void change({ kind: "remove", id: task.id })),
  );

  return row;
}

/** Shows the same open tasks with new values, without touching the field the user is in. */
function refill(open: OwnTask[]): boolean {
  const rows = [...openList.children] as HTMLLIElement[];

  if (rows.length !== open.length || rows.some((row, i) => row.dataset.id !== open[i]!.id)) {
    return false;
  }

  for (const [index, row] of rows.entries()) {
    const { title, dueDate, priority } = open[index]!;
    const values = [title, dueDate ?? "", priority];
    row.querySelectorAll<HTMLInputElement | HTMLSelectElement>("input, select").forEach((f, i) => {
      if (f !== document.activeElement) {
        f.value = values[i]!;
      }
    });
  }

  return true;
}

function render(tasks: OwnTask[]): void {
  const open = tasks.filter((task) => task.doneAt === undefined);
  const done = tasks.filter((task) => task.doneAt !== undefined);

  if (!refill(open)) {
    openList.replaceChildren(...open.map(openRow));
  }

  doneList.replaceChildren(...done.toReversed().map(doneRow));
  empty.hidden = open.length > 0;
  finished.hidden = done.length === 0;
}

newTask.title.maxLength = maxTitleLength;
offerPriorities(newTask.priority, "none");

add.addEventListener("submit", (event) => {
  event.preventDefault();
  void change({ kind: "add", task: detailsOf(newTask) }).then((ok) => {
    if (ok) {
      add.reset();
      newTask.priority.value = "none";
      newTask.title.focus();
    }
  });
});

window.seienTasks.onChange(render);
void window.seienTasks.load().then(render);
