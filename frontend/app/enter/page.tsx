import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { COOKIE, passToken, same } from "@/lib/session";

async function enter(form: FormData) {
  "use server";
  const pass = process.env.DEMO_PASSCODE ?? "";
  await new Promise((r) => setTimeout(r, 600)); // slows down guessing
  const given = await passToken(String(form.get("passcode") || " "));
  if (!pass || !same(given, await passToken(pass))) redirect("/enter?wrong=1");
  (await cookies()).set(COOKIE, given, { httpOnly: true, sameSite: "strict", secure: !!process.env.VERCEL, path: "/", maxAge: 60 * 60 * 24 * 7 });
  redirect("/");
}

export default async function Enter({ searchParams }: { searchParams: Promise<{ wrong?: string }> }) {
  const { wrong } = await searchParams;
  return (
    <main className="grid min-h-dvh place-items-center px-6">
      <form action={enter} className="w-full max-w-xs">
        <h1 className="text-[17px] font-semibold tracking-tight">Follow-Up Agent</h1>
        <p className="mt-1 text-mute">This demo can send real email, so it needs a passcode.</p>
        <label className="mt-6 block text-[13px] font-medium" htmlFor="passcode">Passcode</label>
        <input id="passcode" name="passcode" type="password" autoComplete="current-password" autoFocus required aria-invalid={!!wrong} aria-describedby={wrong ? "wrong" : undefined} className="field mt-1.5 w-full" />
        {wrong && <p id="wrong" role="alert" className="mt-2 text-[13px] text-disputed">That passcode is wrong. Try again.</p>}
        <button className="btn btn-primary mt-4 w-full">Open the workspace</button>
      </form>
    </main>
  );
}
