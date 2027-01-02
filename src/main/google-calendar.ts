import type { Appointment, AppointmentSource } from "./appointments";
import { type Google, GoogleError } from "./google";

const root = "https://www.googleapis.com/calendar/v3";
/** More pages than this are not a day of one person. */
const mostPages = 10;

/** Google's name for the calendar that carries the name of the account. */
export const ownCalendar = "primary";

type Page = { items?: unknown; nextPageToken?: unknown };
type Reader = Pick<Google, "read">;

async function all(google: Reader, path: string, query: Record<string, string>) {
  const items: Record<string, unknown>[] = [];
  let next: string | undefined;

  for (let page = 0; page < mostPages; page += 1) {
    const address = new URL(`${root}${path}`);
    address.search = new URLSearchParams({
      ...query,
      ...(next ? { pageToken: next } : {}),
    }).toString();
    const answer = (await google.read(address)) as Page;

    if (Array.isArray(answer.items)) {
      items.push(...(answer.items as Record<string, unknown>[]));
    }

    if (typeof answer.nextPageToken !== "string") {
      break;
    }

    next = answer.nextPageToken;
  }

  return items;
}

/** The calendars the user sees at Google, their own first. */
export async function listCalendars(google: Reader): Promise<{ id: string; name: string }[]> {
  const items = await all(google, "/users/me/calendarList", {
    fields: "items(id,summary,summaryOverride,primary),nextPageToken",
  });

  return items
    .filter(({ id }) => typeof id === "string")
    .sort((a, b) => Number(b.primary === true) - Number(a.primary === true))
    .map(({ id, summary, summaryOverride, primary }) => ({
      id: primary === true ? ownCalendar : String(id),
      name: String(summaryOverride ?? summary ?? id),
    }));
}

/** Kinds of entries that say where the user is or whose birthday it is, not that they are taken. */
const notAppointments = new Set(["workingLocation", "birthday"]);
const answers = new Map<unknown, Appointment["answer"]>([
  ["tentative", "maybe"],
  ["needsAction", "none"],
  ["declined", "no"],
]);

function toAppointment(item: Record<string, unknown>): Appointment | undefined {
  const { status, transparency, eventType, attendees } = item;
  const time = (value: unknown) => (value ?? {}) as { date?: string; dateTime?: string };
  // A day without a time is the user's own day, wherever they are.
  const dateOf = ({ date, dateTime }: ReturnType<typeof time>) =>
    new Date(dateTime ?? (date === undefined ? "" : `${date}T00:00:00`));
  const [from, to] = [time(item.start), time(item.end)];
  const start = dateOf(from);
  const end = dateOf(to);

  if (
    status === "cancelled" ||
    notAppointments.has(String(eventType)) ||
    Number.isNaN(start.getTime()) ||
    Number.isNaN(end.getTime())
  ) {
    return undefined;
  }

  const self = (Array.isArray(attendees) ? attendees : []).find(
    (attendee: { self?: unknown }) => attendee.self === true,
  ) as { responseStatus?: unknown } | undefined;

  return {
    start,
    end,
    allDay: from.dateTime === undefined,
    free: transparency === "transparent",
    answer: answers.get(self?.responseStatus) ?? "yes",
    ...(typeof item.summary === "string" ? { title: item.summary } : {}),
  };
}

/**
 * Appointments from Google Calendar. It asks for times and answers, and for titles only when the user
 * wants to hear them. Places, descriptions and other people never arrive here.
 */
export function createGoogleCalendar(
  google: Reader,
  calendars: string[],
  { titles }: { titles: boolean },
): AppointmentSource {
  async function read(calendar: string, from: Date, to: Date): Promise<Appointment[]> {
    try {
      const items = await all(google, `/calendars/${encodeURIComponent(calendar)}/events`, {
        timeMin: from.toISOString(),
        timeMax: to.toISOString(),
        singleEvents: "true",
        orderBy: "startTime",
        // Of those invited, only the user.
        maxAttendees: "1",
        fields: `items(${titles ? "summary," : ""}status,transparency,eventType,start,end,attendees(self,responseStatus)),nextPageToken`,
      });

      return items.map(toAppointment).filter((appointment) => appointment !== undefined);
    } catch (error) {
      // A calendar that the user has removed since must not hide the others.
      if (error instanceof GoogleError && error.status === 404) {
        return [];
      }

      throw error;
    }
  }

  return {
    async between(from, to) {
      return (await Promise.all(calendars.map((calendar) => read(calendar, from, to)))).flat();
    },
  };
}
