// A pretend internet for setup.test.mjs: this copy's own page and server, somebody else's server, and Google.
const world = JSON.parse(process.env.WORLD ?? "{}");
const json = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers });
globalThis.fetch = async (address, init = {}) => {
  const url = new URL(address);
  const headers = new Headers(init.headers);
  const files = world.files ?? {};
  if (url.hostname.endsWith(".vercel.app")) {
    const page = { "mine.vercel.app": "https://sam.github.io", "theirs.vercel.app": "https://other.github.io" }[url.hostname];
    if (url.hostname === "locked.vercel.app") return new Response("sign in", { status: 401 });
    if (!page) return new Response("no", { status: 404 });
    if (headers.get("origin") !== page) return json(403, { error: "wrong_site" });
    return json(200, { ready: world.ready ?? true, setUp: world.setUp ?? false }, { "access-control-allow-origin": page });
  }
  if (url.hostname === "sam.github.io") return url.pathname in files ? new Response(files[url.pathname]) : new Response("no", { status: 404 });
  if (url.hostname === "www.googleapis.com") {
    if (url.pathname.startsWith("/youtube")) return json(world.keyOpensAll ? 200 : 403, {});
    if (headers.get("referer") !== "https://sam.github.io/" && !world.keyAnywhere) return json(403, { error: { message: "referer blocked" } });
    return json(200, url.searchParams.has("q") ? { files: [] } : { mimeType: "application/vnd.google-apps.folder" });
  }
  throw new Error(`unexpected ${url}`);
};
