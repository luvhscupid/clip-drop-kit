// What the owner writes at a clip: a note under its title, and comments at moments on the play bar.
// Both are one small file beside the clip, like the subtitles: { note, comments: [{ at, text }] }.
const NOTES_FILE = /^[\w-]+\.notes\.json$/;
export const NOTE = 200;
export const COMMENT = 120;
export const STAYS = 4; // seconds a comment stays when playback has reached it
export const notesName = (id) => `${id}.notes.json`;
export const isNotes = (file) => NOTES_FILE.test(file.name);
export const notesOf = (files, id) => files.find((file) => file.name === notesName(id));

const oneLine = (text, most) => String(text ?? "").replace(/\s+/g, " ").trim().slice(0, most);
// Whatever is in the file, what comes out is safe to show.
export function tidyNotes(notes) {
  const comments = (Array.isArray(notes?.comments) ? notes.comments : [])
    .map((one) => ({ at: Math.round(Number(one?.at) * 10) / 10, text: oneLine(one?.text, COMMENT) }))
    .filter(({ at, text }) => at >= 0 && at < 1e6 && text)
    .sort((a, b) => a.at - b.at);
  return { note: oneLine(notes?.note, NOTE), comments: comments.slice(0, 200) };
}
export const readNotes = (text) => tidyNotes(JSON.parse(text));

// The comment that playback is at. Of two close together, the later one, once it is reached.
export const commentAt = (comments, now) => comments.findLast(({ at }) => at <= now + 0.05 && now < at + STAYS);
// The comment whose mark is closest to a place on the bar, no more than reach pixels away.
export function commentNear(comments, part, length, width, reach = 11) {
  let best;
  let least = reach;
  for (const one of comments) {
    const far = Math.abs((one.at / length - part) * width);
    if (far <= least) [best, least] = [one, far];
  }
  return best;
}
// Whatever was written meanwhile on another device stays: the new one is added to what is there now.
export const withComment = (notes, comment) => {
  const [one] = tidyNotes({ comments: [comment] }).comments;
  if (!one || notes.comments.some(({ at, text }) => at === one.at && text === one.text)) return tidyNotes(notes);
  return tidyNotes({ ...notes, comments: [...notes.comments, one] });
};
// "0:07", "1:02.5" or "7" in seconds, NaN for anything else.
export function secondsOf(text) {
  const found = /^(?:(\d+):)?(\d{1,2}(?:[.,]\d)?)$/.exec(text.trim());
  return found ? Number(found[1] ?? 0) * 60 + Number(found[2].replace(",", ".")) : NaN;
}
