// OBS cannot run here, so this only checks the script's text.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const lua = fs.readFileSync(new URL("../obs/clip-drop.lua", import.meta.url), "utf8").replace(/--.*$/gm, "");

test("each saved replay stays on the PC, and goes to the uploader only where that box is ticked", () => {
  assert.match(lua, /event == obs\.OBS_FRONTEND_EVENT_REPLAY_BUFFER_SAVED then replay_saved\(\)/);
  assert.match(lua, /libobs\.bfree\(pointer\)/);
  assert.match(lua, /uploader\/post\.mjs" %s', script_path\(\), args\)\), nil, 0\)/);
  assert.ok(lua.indexOf("if not post_all then") < lua.indexOf("if start_uploader(args)"));
  assert.match(lua, /if not post_all then(?:(?!\bend\b)[\s\S])*return\s+end/);
  assert.match(lua, /local post_all = false/);
  assert.match(lua, /set_default_bool\(settings, "post_all", false\)/);
  assert.equal(lua.match(/start_uploader\(/g).length, 3, "the function, a saved clip, and what was left");
  assert.match(lua, /if obs\.obs_data_get_bool\(settings, "post_all"\) then start_uploader\("/);
});

test("who switches it on is told what that means", () => {
  assert.match(lua, /YouTube Terms of Service/);
  assert.match(lua, /"unlisted"\)[\s\S]*"public"\)[\s\S]*"private"\)/);
});

test("a sound says whether the clip was saved", () => {
  assert.match(lua, /ffi\.cdef \[\[[^\]]*MessageBeep\(unsigned int/);
  assert.match(lua, /if pointer == nil then(?:(?!\breturn\b)[\s\S])*user32\.MessageBeep\(0x10\)/);
  assert.match(lua, /fresh = fresh \+ 1\s+user32\.MessageBeep\(0x40\)/);
});

test("the page opens after the game, once, only with new clips, and through Explorer", () => {
  assert.match(lua, /if not post_all and open_after and fresh > 0 then open_page\(\) end\s+fresh = 0/);
  assert.match(lua, /REPLAY_BUFFER_STOPPED then game_over\(\)/);
  assert.match(lua, /function script_unload\(\) game_over\(\) end/);
  assert.match(lua, /wide\("explorer\.exe"\)/);
  // The script finds the page's address in the page's own settings.
  const pattern = /siteUrl:\s*"(https:\/\/[\w.\-/]+)"/;
  assert.match(fs.readFileSync(new URL("../docs/config.js", import.meta.url), "utf8"), pattern);
});
