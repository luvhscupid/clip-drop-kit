// The four things this server asks Google.
import { Refusal } from "./refusal.mjs";

const DRIVE = "https://www.googleapis.com/auth/drive.file";
const YOUTUBE = "https://www.googleapis.com/auth/youtube.upload";

export function makeGoogle({ clientId, clientSecret, folderId, origin, fetch }) {
  const ask = async (url, init) => {
    try {
      const answer = await fetch(url, { ...init, signal: AbortSignal.timeout(10_000) });
      return { ok: answer.ok, status: answer.status, body: await answer.json().catch(() => ({})) };
    } catch {
      throw new Refusal(502, "google_down");
    }
  };
  const token = (fields) => ask("https://oauth2.googleapis.com/token", { method: "POST", body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, ...fields }) });
  const pass = ({ access_token, expires_in, scope = "" }) => ({ token: access_token, expiresIn: expires_in, drive: scope.split(" ").includes(DRIVE), youtube: scope.split(" ").includes(YOUTUBE) });
  // Not the owner's mistake: the secret in Vercel is wrong, or Google is having trouble.
  const trouble = ({ status, body }) => {
    if (body.error === "invalid_client" || body.error === "unauthorized_client") throw new Refusal(503, "wrong_secret");
    if (status >= 500 || status === 429) throw new Refusal(502, "google_down");
  };

  return {
    // The code from Google's pop-up. Its return address is "postmessage" by long custom and the page's own address in today's docs.
    async exchange(code) {
      for (const redirect_uri of ["postmessage", origin]) {
        const answer = await token({ grant_type: "authorization_code", code, redirect_uri });
        if (answer.ok) return { ...pass(answer.body), refresh: answer.body.refresh_token ?? null };
        trouble(answer);
        if (answer.body.error !== "redirect_uri_mismatch") break;
      }
      throw new Refusal(403, "google_refused");
    },
    // A new pass, good for an hour. null when Google has ended the lasting access.
    async renew(refresh) {
      const answer = await token({ grant_type: "refresh_token", refresh_token: refresh });
      if (answer.ok) return pass(answer.body);
      trouble(answer);
      if (answer.body.error === "invalid_grant") return null;
      throw new Refusal(502, "google_down");
    },
    // Only the Google account that owns the clips folder may set this server up.
    async ownsFolder(access) {
      const { ok, body } = await ask(`https://www.googleapis.com/drive/v3/files/${folderId}?fields=ownedByMe,capabilities(canAddChildren)`, { headers: { Authorization: `Bearer ${access}` } });
      return ok && body.ownedByMe === true && body.capabilities?.canAddChildren === true;
    },
    async revoke(any) {
      const answer = await ask("https://oauth2.googleapis.com/revoke", { method: "POST", body: new URLSearchParams({ token: any }) });
      return answer.ok || answer.body.error === "invalid_token"; // gone already is fine too
    },
  };
}
