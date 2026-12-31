import { desktopCapturer } from "electron";

import type { Picture } from "./look";

/** Enough to read what is on it, and about what a model charges a page of text for. */
const longestSide = 1280;

/** Takes a picture of one window. Nothing else on the screen is on it, and it is never saved. */
export async function pictureOf(window: number): Promise<Picture | undefined> {
  const sources = await desktopCapturer.getSources({
    types: ["window"],
    thumbnailSize: { width: longestSide, height: longestSide },
  });
  const source = sources.find(({ id }) => id.startsWith(`window:${window}:`));

  if (!source || source.thumbnail.isEmpty()) {
    return undefined;
  }

  return { mediaType: "image/jpeg", data: source.thumbnail.toJPEG(75).toString("base64") };
}
