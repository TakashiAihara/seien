import type { MailForm, MailRow, Sort } from "../../../shared/mail-api";

const problem = document.getElementById("problem") as HTMLParagraphElement;
const sorts: readonly Sort[] = ["ignore", "gather", "tell"];

function button(label: string, press: () => void): HTMLButtonElement {
  const element = document.createElement("button");
  element.type = "button";
  element.textContent = label;
  element.addEventListener("click", press);

  return element;
}

function line(name: string, text: string): HTMLSpanElement {
  const element = document.createElement("span");
  element.className = name;
  element.textContent = text;
  element.title = text;

  return element;
}

function rowOf({ id, from, address, subject, at, sort, opened }: MailRow): HTMLLIElement {
  const row = document.createElement("li");
  const mail = document.createElement("div");
  const when = new Date(at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
  const who = from === address ? address : `${from} (${address})`;
  row.dataset.id = id;
  mail.className = opened ? "mail opened" : "mail";
  mail.append(line("subject", subject || "No subject"), line("from", `${who}, ${when}`));
  row.append(
    mail,
    button("Open", () => void window.seienMail.open(id)),
    sort === "ignore"
      ? button("Bring back", () => void window.seienMail.judge(id, "wanted"))
      : button("Not needed", () => void window.seienMail.judge(id, "unwanted")),
  );

  return row;
}

function render(form: MailForm): void {
  problem.textContent = form.problem ?? "";
  problem.hidden = form.problem === undefined;

  for (const sort of sorts) {
    const section = document.getElementById(sort)!;
    const rows = form.rows.filter((row) => row.sort === sort);
    section.querySelector("ul")!.replaceChildren(...rows.map(rowOf));
    section.querySelector<HTMLElement>(".empty")!.hidden = rows.length > 0;
  }
}

window.seienMail.onChange(render);
void window.seienMail.load().then(render);
