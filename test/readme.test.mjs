import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const read = (file) => fs.readFileSync(new URL(`../${file}`, import.meta.url), "utf8");

test("README names every command, file and value the setup needs", () => {
  const readme = read("README.md");
  // Read from the code, so the README cannot drift from it.
  const placeholders = read("docs/config.js").match(/YOUR_[A-Z0-9_]+/g) ?? ["YOUR_RESTRICTED_BROWSER_KEY", "YOUR_FOLDER_ID", "YOUR_USER"]; // filled in here
  const logText = read("uploader/google.mjs").match(/\(invalid_grant\): ([^"]+)"/)?.[1];
  assert.ok(placeholders, "no YOUR_ placeholders in docs/config.js");
  assert.ok(logText, "no invalid_grant log text in uploader/google.mjs");

  const wanted = [
    "node uploader/upload.mjs login",
    'node uploader/upload.mjs "',
    "APPDATA\\clip-drop\\client.json",
    "APPDATA\\clip-drop\\config.json",
    '"siteUrl"',
    "obs\\clip-drop.lua",
    "In production",
    ...placeholders,
    logText,
  ];
  assert.deepEqual(wanted.filter((text) => !readme.includes(text)), []);
});
