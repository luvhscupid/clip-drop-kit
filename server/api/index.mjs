import { makeApp } from "../lib/app.mjs";
import { makeStorage } from "../lib/storage.mjs";

// PAGE_PATH: where the page is under that address. "/" for a repository that is itself called NAME.github.io.
const { PAGE_ORIGIN, PAGE_PATH = "/clip-drop", GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, CLIPS_FOLDER_ID } = process.env;

const app = makeApp({
  origin: PAGE_ORIGIN,
  pagePath: `${PAGE_PATH.replace(/\/+$/, "")}/keys/`, // where devices are added
  rpId: new URL(PAGE_ORIGIN).hostname,
  clientId: GOOGLE_CLIENT_ID,
  clientSecret: GOOGLE_CLIENT_SECRET?.trim(),
  folderId: CLIPS_FOLDER_ID,
  storage: makeStorage("owner.sealed"),
});

export const GET = app;
export const POST = app;
export const OPTIONS = app;
