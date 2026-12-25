import type { Metadata } from "next";
import { MyConsultations } from "@/components/consultations";

export const metadata: Metadata = { title: "My Consultations" };
export const dynamic = "force-dynamic";

export default function MyConsultationsPage() {
  return <MyConsultations />;
}
