// What the page calls itself, from docs/config.js. owner: "Sam" makes "Sam's clips".
export const siteName = ({ owner }, what = "clips") => (owner ? `${owner}'s ${what}` : what[0].toUpperCase() + what.slice(1));

// The issues page of the repository behind a GitHub Pages address.
export function issuesUrl({ siteUrl }) {
  const { hostname, pathname } = new URL(siteUrl);
  return `https://github.com/${hostname.split(".")[0]}/${pathname.split("/")[1] || hostname}/issues`;
}
