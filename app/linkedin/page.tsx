import { DashboardPage } from "@/components/dashboard/dashboard-page";

export const dynamic = "force-dynamic";

export default async function LinkedInPage() {
  return <DashboardPage view="linkedin" />;
}
