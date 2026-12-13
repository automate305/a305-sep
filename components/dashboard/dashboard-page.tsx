import { DashboardLock } from "@/components/dashboard/dashboard-lock";
import { type LinkedInQueueItem } from "@/components/dashboard/linkedin-review-panel";
import { OutreachDashboard, type DashboardView } from "@/components/dashboard/outreach-dashboard";
import { linkedInReviewQueue } from "@/lib/li/actions.js";
import {
  dashboardAccessIsConfigured,
  hasDashboardAccess,
} from "@/lib/services/dashboard-auth";
import { getContactsData, getDashboardData, getNotificationsData } from "@/lib/services/dashboard";

export async function DashboardPage({ view }: { view: DashboardView }) {
  if (!(await hasDashboardAccess())) return <DashboardLock configured={dashboardAccessIsConfigured()} />;

  const [dashboardData, notifications] = await Promise.all([getDashboardData(), getNotificationsData()]);
  const contacts = view === "contacts" ? await getContactsData() : [];
  let linkedinItems: LinkedInQueueItem[] = [];
  let linkedinError: string | null = null;
  if (view === "linkedin") {
    const queue = await linkedInReviewQueue({});
    linkedinItems = (queue.body.items || []) as LinkedInQueueItem[];
    linkedinError = queue.body.error || null;
  }
  const dashboardDate = new Intl.DateTimeFormat("en-US", {
    day: "numeric", month: "long", timeZone: "America/New_York", weekday: "long",
  }).format(new Date(dashboardData.generatedAt)).toUpperCase();

  return <OutreachDashboard contacts={contacts} dashboardData={dashboardData} dashboardDate={dashboardDate} linkedinError={linkedinError} linkedinItems={linkedinItems} notifications={notifications} view={view} />;
}
