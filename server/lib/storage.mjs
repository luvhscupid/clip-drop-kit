// Vercel Blob, private. One file, always read from the source and written only if nobody else wrote meanwhile.
import * as vercel from "@vercel/blob";

export const makeStorage = (name, { get, head, put } = vercel) => ({
  async read() {
    // From about 1,000 bytes the store compresses its answer and marks the tag as weak (W/), and a save with a weak tag is
    // always turned down. So: ask for it uncompressed, and drop the mark if it comes anyway. The rest of the tag is the same.
    const found = await get(name, { access: "private", useCache: false, headers: { "accept-encoding": "identity" } });
    return found && { bytes: Buffer.from(await new Response(found.stream).arrayBuffer()), tag: found.blob.etag.replace(/^W\//, "") };
  },
  // Gives false when somebody else was first.
  async write(bytes, tag) {
    try {
      await put(name, bytes, { access: "private", contentType: "application/octet-stream", cacheControlMaxAge: 60, allowOverwrite: Boolean(tag), ...(tag && { ifMatch: tag }) });
      return true;
    } catch (error) {
      if (error instanceof vercel.BlobPreconditionFailedError) return false;
      if (!tag && (await head(name).catch(() => null))) return false;
      throw error;
    }
  },
});
