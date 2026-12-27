/** The passcode cookie holds a keyed hash, never the passcode itself. */
export const COOKIE = "followup_pass";

export async function passToken(passcode: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(passcode), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode("followup-workspace-v1"));
  return Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, "0")).join("");
}

export function same(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** No passcode is fine on a laptop. On a public host it means the site stays shut. */
export async function allowed(cookie: string | undefined): Promise<boolean> {
  const pass = process.env.DEMO_PASSCODE ?? "";
  if (!pass) return !process.env.VERCEL;
  return !!cookie && same(cookie, await passToken(pass));
}
