import type { Metadata } from "next";
import { DoctorDirectory } from "@/components/consultations";

export const metadata: Metadata = { title: "Consult a Doctor" };
export const dynamic = "force-dynamic";

export default function DoctorsPage() {
  return <DoctorDirectory />;
}
