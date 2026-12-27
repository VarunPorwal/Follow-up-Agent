import { NextRequest, NextResponse } from "next/server";
import { allowed, COOKIE } from "@/lib/session";

export async function proxy(req: NextRequest) {
  if (await allowed(req.cookies.get(COOKIE)?.value)) return NextResponse.next();
  if (req.nextUrl.pathname.startsWith("/api/")) return NextResponse.json({ detail: "Enter the passcode first." }, { status: 401 });
  const url = req.nextUrl.clone();
  url.pathname = "/enter";
  url.search = "";
  return NextResponse.redirect(url);
}

export const config = { matcher: ["/((?!enter|_next/|icon.svg).*)"] };
