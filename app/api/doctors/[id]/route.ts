import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { doctors } from "@/db/schema";
import { db } from "@/lib/db";
import { errorResponse } from "@/lib/api";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id: slug } = await params;
    const [doctor] = await db.select({
      id: doctors.id, slug: doctors.slug, name: doctors.name, photoUrl: doctors.photoUrl,
      qualification: doctors.qualification, specialisation: doctors.specialisation,
      registrationNumber: doctors.registrationNumber, registrationCouncil: doctors.registrationCouncil,
      experienceYears: doctors.experienceYears, languages: doctors.languages,
      description: doctors.description, isFree: doctors.isFree, price: doctors.price,
      durationMinutes: doctors.durationMinutes,
    }).from(doctors).where(eq(doctors.slug, slug)).limit(1);
    if (!doctor) return NextResponse.json({ error: "Doctor not found." }, { status: 404 });
    const [visible] = await db.select({ isVisible: doctors.isVisible }).from(doctors).where(eq(doctors.id, doctor.id)).limit(1);
    if (!visible?.isVisible) return NextResponse.json({ error: "Doctor not found." }, { status: 404 });
    return NextResponse.json({ doctor });
  } catch (error) {
    return errorResponse(error);
  }
}
