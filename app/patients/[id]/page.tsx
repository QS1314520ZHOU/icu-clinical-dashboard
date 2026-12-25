import { notFound } from "next/navigation";
import DataUnavailable from "@/components/DataUnavailable";
import PatientWorkspace from "@/components/PatientWorkspace";
import { DatasourceUnavailableError } from "@/lib/datasource";
import { loadPatient } from "@/lib/platform-data";

export const dynamic = "force-dynamic";

export default async function PatientPage({
  params, searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ tab?: string; stay?: string }>;
}) {
  const { id } = await params;
  const { tab, stay } = await searchParams;
  let bundle;
  try {
    bundle = await loadPatient(id, stay || undefined);
  } catch (error) {
    if (error instanceof DatasourceUnavailableError) {
      return <DataUnavailable status={error.status} />;
    }
    throw error;
  }
  if (!bundle) notFound();
  return <PatientWorkspace bundle={bundle} initialTab={tab} />;
}
