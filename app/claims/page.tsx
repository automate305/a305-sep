import { DashboardPage } from "@/components/dashboard/dashboard-page";

export const dynamic = "force-dynamic";

export default async function ClaimsPage() {
  return <DashboardPage view="claims" />;
}
