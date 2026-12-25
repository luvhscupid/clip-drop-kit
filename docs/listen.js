// Turns speech into text on this device: a worker, so the page stays smooth. The sound never leaves the browser.
// The model (Whisper, open source) comes from Hugging Face once, and the browser keeps it.
import { Tensor, pipeline } from "https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2/dist/transformers.min.js";

const SECOND = 16000;
const START = 50258n; // the token every multilingual Whisper begins with
const SILENT = 50362; // "nobody speaks"

const load = (model) => {
  const files = {};
  return pipeline("automatic-speech-recognition", model, {
    device: "wasm", // the same everywhere, and it leaves the graphics chip alone
    dtype: "q8",
    progress_callback(step) {
      if (step.status !== "progress") return;
      files[step.file] = [step.loaded, step.total];
      const sizes = Object.values(files);
      postMessage({ step: "model", got: sizes.reduce((sum, one) => sum + one[0], 0), of: sizes.reduce((sum, one) => sum + one[1], 0) });
    },
  });
};

// One look at the first moment tells which language it is, and how likely it is that nobody speaks.
async function guess({ model, processor }, sound) {
  const { logits } = await model({ ...(await processor(sound)), decoder_input_ids: new Tensor("int64", [START], [1, 1]) });
  const row = logits.data.slice(0, logits.dims.at(-1));
  const top = row.reduce((a, b) => Math.max(a, b), -Infinity);
  const all = row.reduce((sum, one) => sum + Math.exp(one - top), 0);
  const chance = (id) => Math.exp(row[id] - top) / all;
  const languages = Object.entries(model.generation_config.lang_to_id).map(([name, id]) => ({ name: name.slice(2, -2), chance: chance(id) })).sort((a, b) => b.chance - a.chance);
  return { silent: chance(SILENT), languages: languages.slice(0, 3) };
}

addEventListener("message", async ({ data: { sound, language, model } }) => {
  try {
    const hear = await load(model);
    const chunks = [];
    const guesses = [];
    for (let at = 0; at < sound.length; at += 30 * SECOND) {
      postMessage({ step: "listen", part: at / sound.length });
      const piece = sound.subarray(at, at + 30 * SECOND);
      if (piece.length < SECOND / 2) break;
      const first = await guess(hear, piece);
      guesses.push(first);
      if (first.silent > 0.6) continue;
      // Nobody says more than 180 pieces of words in 30 seconds. Without the limit, plain noise can keep the model writing for minutes.
      const result = await hear(piece, { language: language || first.languages[0].name, task: "transcribe", return_timestamps: "word", no_repeat_ngram_size: 4, max_new_tokens: 180 });
      for (const { timestamp: [from, to], text } of result.chunks) chunks.push({ from: at / SECOND + from, to: to === null ? undefined : at / SECOND + to, text });
    }
    postMessage({ step: "done", words: chunks, guesses });
  } catch (error) {
    postMessage({ step: "failed", why: String(error?.message ?? error) });
  }
});
