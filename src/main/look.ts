import type { Foreground } from "./foreground";

export type Picture = { mediaType: "image/jpeg"; data: string };

/** What seien saw: a picture of the window the user is in, and the app it belongs to. */
export type Look = { app: string; picture: Picture };

/** Looks at the window in front, if it belongs to an app the user allowed. */
export function createLook(options: {
  /** Undefined while the user does not want seien to look at all. */
  apps: () => readonly string[] | undefined;
  foreground: () => Promise<Foreground | undefined>;
  picture: (window: number) => Promise<Picture | undefined>;
}): () => Promise<Look | undefined> {
  return async () => {
    const plain = (name: string) => name.normalize("NFKC").trim().toLowerCase();
    const apps = options.apps()?.map(plain);

    if (!apps || apps.length === 0) {
      return undefined;
    }

    const front = await options.foreground();

    if (!front?.app || front.window === undefined || !apps.includes(plain(front.app))) {
      return undefined;
    }

    const picture = await options.picture(front.window);

    return picture ? { app: front.app, picture } : undefined;
  };
}
