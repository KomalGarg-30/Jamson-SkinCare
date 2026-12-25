import type { Metadata } from "next";
import { DoctorProfileBooking } from "@/components/consultations";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  return { title: `Doctor consultation | ${slug.replaceAll("-", " ")}` };
}

export default async function DoctorProfilePage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  return <DoctorProfileBooking slug={slug} />;
}
