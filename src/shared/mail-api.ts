/** What became of a mail: seien tells of it at once, at the next break, or not at all. */
export type Sort = "tell" | "gather" | "ignore";

/** One mail as the list shows it. */
export type MailRow = {
  id: string;
  from: string;
  address: string;
  subject: string;
  /** ISO 8601. */
  at: string;
  sort: Sort;
  opened: boolean;
  /** What the user said to it. */
  said?: "wanted" | "unwanted";
};

export type MailForm = {
  /** Why nothing is being sorted, for the user; undefined when it is. */
  problem?: string;
  /** The newest first. */
  rows: MailRow[];
};

export type MailApi = {
  load(): Promise<MailForm>;
  /** Shows the mail in the user's browser. */
  open(id: string): Promise<void>;
  /** The user does not need mail like this, or does after all. */
  judge(id: string, said: "wanted" | "unwanted"): Promise<void>;
  onChange(listener: (form: MailForm) => void): void;
};
