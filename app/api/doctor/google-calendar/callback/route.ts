import { and, eq } from "drizzle-orm";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { doctors } from "@/db/schema";
import { requireDoctor } from "@/lib/auth";
import { connectDoctorGoogleCalendar } from "@/lib/google-calendar";
import { db } from "@/lib/db";
import { getEnv } from "@/lib/env";

function finish(request: Request, result: "connected" | "failed") {
  const response = NextResponse.redirect(new URL(`/doctor?calendar=${result}`, request.url));
  response.cookies.set("decotrin_google_calendar_state", "", {
    httpOnly: true, secure: process.env.NODE_ENV === "production",
    sameSite: "lax", path: "/api/doctor/google-calendar", maxAge: 0,
  });
  return response;
}

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    if (url.searchParams.get("error")) return finish(request, "failed");
    const code = url.searchParams.get("code");
    const returnedState = url.searchParams.get("state");
    const cookieState = (await cookies()).get("decotrin_google_calendar_state")?.value;
    if (!code || !returnedState || !cookieState) return finish(request, "failed");
    const [state, expectedDoctorId] = cookieState.split(".", 2);
    const doctor = await requireDoctor();
    if (!state || state !== returnedState || expectedDoctorId !== doctor.doctorId) {
      return finish(request, "failed");
    }
    const env = getEnv();
    if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) return finish(request, "failed");
    const tokenResponse = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code,
        client_id: env.GOOGLE_CLIENT_ID,
        client_secret: env.GOOGLE_CLIENT_SECRET,
        redirect_uri: `${url.origin}/api/doctor/google-calendar/callback`,
        grant_type: "authorization_code",
      }),
      signal: AbortSignal.timeout(12_000),
    });
    if (!tokenResponse.ok) return finish(request, "failed");
    const token = await tokenResponse.json() as { access_token?: string; refresh_token?: string };
    if (!token.access_token || !token.refresh_token) return finish(request, "failed");
    const profileResponse = await fetch("https://openidconnect.googleapis.com/v1/userinfo", {
      headers: { authorization: `Bearer ${token.access_token}` },
      signal: AbortSignal.timeout(12_000),
    });
    if (!profileResponse.ok) return finish(request, "failed");
    const profile = await profileResponse.json() as { email?: string; email_verified?: boolean };
    const email = profile.email?.trim().toLowerCase();
    if (!email || profile.email_verified !== true) return finish(request, "failed");
    const [doctorProfile] = await db.select({ id: doctors.id }).from(doctors)
      .where(and(eq(doctors.id, doctor.doctorId), eq(doctors.userId, doctor.id))).limit(1);
    if (!doctorProfile) return finish(request, "failed");
    await connectDoctorGoogleCalendar({
      doctorId: doctorProfile.id, actorUserId: doctor.id,
      refreshToken: token.refresh_token, email,
    });
    return finish(request, "connected");
  } catch (error) {
    console.error("Doctor Google Calendar authorization failed.", {
      name: error instanceof Error ? error.name : "UnknownError",
    });
    return finish(request, "failed");
  }
}
