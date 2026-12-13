"use server";

import { revalidatePath } from "next/cache";

import { HANDOFF_CONFIRM, MARK_SENT_CONFIRM } from "@/lib/li/constants.js";
import { linkedInMarkSent, linkedInReview, linkedInToOutbox } from "@/lib/li/actions.js";
import { hasDashboardAccess } from "@/lib/services/dashboard-auth";

export type LinkedInActionResult = { message: string; ok: boolean };

async function denied(): Promise<LinkedInActionResult | null> {
  if (!(await hasDashboardAccess())) {
    return { message: "Dashboard session expired. Unlock it again.", ok: false };
  }
  return null;
}

function failed(outcome: { body: { error?: string }; status: number }, fallback: string): LinkedInActionResult | null {
  if (outcome.status < 400) return null;
  return { message: outcome.body.error || fallback, ok: false };
}

export async function reviewLinkedInMessage(
  messageId: string,
  decision: "approve" | "edit" | "reject",
  body?: string,
): Promise<LinkedInActionResult> {
  const blocked = await denied();
  if (blocked) return blocked;
  const outcome = await linkedInReview({
    body,
    decision,
    editor: "dashboard",
    message_id: messageId,
  });
  revalidatePath("/linkedin");
  return failed(outcome, "Review failed.") || {
    message: decision === "approve" ? "Approved. Nothing was sent." : decision === "reject" ? "Rejected." : "Draft saved.",
    ok: true,
  };
}

export async function markLinkedInSent(messageId: string): Promise<LinkedInActionResult> {
  const blocked = await denied();
  if (blocked) return blocked;
  const outcome = await linkedInMarkSent({
    confirm: MARK_SENT_CONFIRM,
    editor: "dashboard",
    message_id: messageId,
  });
  revalidatePath("/linkedin");
  return failed(outcome, "Could not mark that message sent.") || {
    message: "Recorded as sent by hand. LinkedIn was not contacted.",
    ok: true,
  };
}

export async function handLinkedInToOutbox(prospectId: string, sequence: string): Promise<LinkedInActionResult> {
  const blocked = await denied();
  if (blocked) return blocked;
  const outcome = await linkedInToOutbox({
    confirm: HANDOFF_CONFIRM,
    editor: "dashboard",
    prospect_id: prospectId,
    sequence,
  });
  revalidatePath("/linkedin");
  revalidatePath("/approvals");
  return failed(outcome, "Could not hand this email to Outbox.") || {
    message: "Enrolled in Outbox. The first touch stays held until you approve it there.",
    ok: true,
  };
}
