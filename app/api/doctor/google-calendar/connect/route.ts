import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { requireDoctor } from "@/lib/auth";
import { getEnv } from "@/lib/env";

export async function GET(request: Request) {
  try {
    const doctor = await requireDoctor();
    const env = getEnv();
    if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) {
      return NextResponse.json({ error: "Google Calendar is not configured." }, { status: 503 });
    }
    const url = new URL(request.url);
    const state = randomBytes(32).toString("base64url");
    const response = NextResponse.redirect(
      `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({
        client_id: env.GOOGLE_CLIENT_ID,
        redirect_uri: `${url.origin}/api/doctor/google-calendar/callback`,
        response_type: "code",
        scope: "openid email https://www.googleapis.com/auth/calendar.events",
        state,
        access_type: "offline",
        prompt: "consent select_account",
      })}`,
    );
    response.cookies.set("decotrin_google_calendar_state", `${state}.${doctor.doctorId}`, {
      httpOnly: true, secure: process.env.NODE_ENV === "production",
      sameSite: "lax", path: "/api/doctor/google-calendar", maxAge: 600,
    });
    return response;
  } catch (error) {
    const message = error instanceof Error && error.message === "FORBIDDEN" ? "Sign in as a doctor to connect a calendar." : "Google Calendar could not be connected.";
    return NextResponse.json({ error: message }, { status: error instanceof Error && error.message === "FORBIDDEN" ? 403 : 500 });
  }
}
