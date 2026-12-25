import { and, asc, eq, ilike, or } from "drizzle-orm";
import { NextResponse } from "next/server";
import { doctors } from "@/db/schema";
import { db } from "@/lib/db";
import { errorResponse } from "@/lib/api";

export async function GET(request: Request) {
  try {
    const search = new URL(request.url).searchParams.get("q")?.trim();
    const rows = await db.select({
      id: doctors.id, slug: doctors.slug, name: doctors.name, photoUrl: doctors.photoUrl,
      qualification: doctors.qualification, specialisation: doctors.specialisation,
      experienceYears: doctors.experienceYears, languages: doctors.languages,
      description: doctors.description, isFree: doctors.isFree, price: doctors.price,
      durationMinutes: doctors.durationMinutes,
    }).from(doctors).where(and(
      eq(doctors.isVisible, true),
      search ? or(ilike(doctors.name, `%${search}%`), ilike(doctors.specialisation, `%${search}%`)) : undefined,
    ))
      .orderBy(asc(doctors.position), asc(doctors.name));
    return NextResponse.json({ doctors: rows });
  } catch (error) {
    return errorResponse(error);
  }
}
