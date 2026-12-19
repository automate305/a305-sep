import { DashboardPage } from "@/components/dashboard/dashboard-page";

export const dynamic = "force-dynamic";

const contactIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export default async function ThreadPage({
  searchParams,
}: {
  searchParams: Promise<{ contact?: string | string[] }>;
}) {
  const params = await searchParams;
  const rawId = Array.isArray(params.contact) ? params.contact[0] : params.contact;
  const threadContactId = rawId && contactIdPattern.test(rawId) ? rawId : null;
  return <DashboardPage threadContactId={threadContactId} view="thread" />;
}
