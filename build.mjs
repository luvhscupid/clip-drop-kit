// Makes docs/index.html, the one file a visitor gets: docs/page.html with the styles and scripts inside it.
// One file can't be half old and half new in someone's cache. Run `node build.mjs` after a change in docs/, then commit both.
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { siteName } from "./docs/site.mjs";

const read = (name) => fs.readFileSync(new URL(`docs/${name}`, import.meta.url), "utf8");
const MODULES = ["site.mjs", "clips.mjs", "glass.mjs", "player.mjs", "stats.mjs", "sound.mjs", "subtitles.mjs", "notes.mjs", "tube.mjs", "turns.mjs", "passkey.mjs", "owner.mjs", "manage.mjs", "fitplan.mjs", "fitter.mjs", "desk.mjs", "app.mjs"]; // each one after those it imports
const LOCAL = /^import (\{[^}]+\}) from "\.\/([\w-]+)\.mjs";$/gm;

// A module becomes a function that gives its exports, so names in different files can't clash.
function wrap(file) {
  const names = [];
  const code = read(file)
    .replace(/^import (\w+) from "\.\/config\.js";\n/m, "") // stays outside: see below
    .replace(LOCAL, (_, what, from) => `const ${what} = in_${from};`)
    .replace(/\bimport\("\.\/([\w-]+)\.mjs"\)/g, "Promise.resolve(in_$1)")
    .replace(/^export ((?:async )?function|const) (\w+)/gm, (_, kind, name) => (names.push(name), `${kind} ${name}`));
  if (/^(import|export)\b/m.test(code)) throw new Error(`${file}: build.mjs can't read one of its import or export lines`);
  return `// ---- ${file}\nconst in_${file.replace(".mjs", "")} = (() => {\n${code}\nreturn { ${names.join(", ")} };\n})();\n`;
}

export function build() {
  const [, owner] = /owner:\s*"([^"<>&]*)"/.exec(read("config.js")) ?? [];
  const script = `import cfg from "./config.js";\n${MODULES.map(wrap).join("\n")}`;
  if (/<\/script/i.test(script)) throw new Error("a script holds a closing script tag");
  const put = (page, mark, text) => {
    if (!page.includes(mark)) throw new Error(`docs/page.html lacks ${mark}`);
    return page.replace(mark, () => text);
  };
  let page = put(read("page.html"), '<link rel="stylesheet" href="style.css">', `<style>\n${read("style.css")}</style>`);
  page = put(page, '<script type="module" src="app.mjs"></script>', `<script type="module">\n${script}</script>`);
  page = page.replaceAll("{{site}}", () => siteName({ owner })); // so the name is there before the script runs
  return page.replace("<!doctype html>", "<!doctype html>\n<!-- Made by build.mjs from page.html, style.css and the .mjs files. Change those, not this. -->");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) fs.writeFileSync(new URL("docs/index.html", import.meta.url), build());
