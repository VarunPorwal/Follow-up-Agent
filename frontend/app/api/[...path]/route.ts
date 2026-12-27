import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import { allowed, COOKIE } from "@/lib/session";

/** The browser talks only to this route. The backend key is added here, on the server. */
async function forward(req: NextRequest, { params }: { params: Promise<{ path: string[] }> }) {
  if (!(await allowed((await cookies()).get(COOKIE)?.value))) return NextResponse.json({ detail: "Enter the passcode first." }, { status: 401 });
  if (req.method !== "GET") {
    const origin = req.headers.get("origin");
    if (origin && new URL(origin).host !== req.headers.get("host")) return NextResponse.json({ detail: "Refused." }, { status: 403 });
  }
  const { path } = await params;
  const base = process.env.BACKEND_URL ?? "http://localhost:8000";
  const url = `${base}/api/${path.map(encodeURIComponent).join("/")}${req.nextUrl.search}`;
  try {
    const res = await fetch(url, {
      method: req.method,
      headers: { "X-API-Key": process.env.API_KEY ?? "", "Content-Type": "application/json" },
      body: req.method === "GET" ? undefined : await req.text(),
      cache: "no-store",
      signal: AbortSignal.timeout(30_000),
    });
    return new NextResponse(await res.text(), { status: res.status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ detail: "The agent's backend isn't answering." }, { status: 502 });
  }
}

export { forward as GET, forward as POST };
