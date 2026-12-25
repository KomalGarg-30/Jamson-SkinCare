import type { Metadata } from "next";
import { DoctorConsultations } from "@/components/doctor-consultations";

export const metadata: Metadata = { title: "Doctor workspace" };
export const dynamic = "force-dynamic";

export default function DoctorPage() {
  return <DoctorConsultations />;
}
