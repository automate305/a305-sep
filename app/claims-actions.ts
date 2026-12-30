"use server";

import { revalidatePath } from "next/cache";

import { askClaimsQuestion, importKnowledgePack, reviewClaimsItem } from "@/lib/claims/service.js";
import { hasDashboardAccess } from "@/lib/services/dashboard-auth";

export type ClaimsActionResult = { message: string; ok: boolean };

async function denied(): Promise<ClaimsActionResult | null> {
  if (!(await hasDashboardAccess())) {
    return { message: "Dashboard session expired. Unlock it again.", ok: false };
  }
  return null;
}

function fromOutcome(outcome: { body: { error?: string; message?: string }; status: number }, fallback: string): ClaimsActionResult {
  if (outcome.status >= 400) return { message: outcome.body.error || fallback, ok: false };
  return { message: outcome.body.message || fallback, ok: true };
}

export async function importClaimsPackAction(formData: FormData): Promise<ClaimsActionResult> {
  const blocked = await denied();
  if (blocked) return blocked;
  const importedBy = String(formData.get("importedBy") || "").trim();
  const file = formData.get("pack");
  if (!(file instanceof File) || file.size === 0) {
    return { message: "Choose a knowledge pack JSON file.", ok: false };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(await file.text());
  } catch {
    return { message: "The knowledge pack is not valid JSON.", ok: false };
  }
  const outcome = await importKnowledgePack(parsed, { importedBy });
  revalidatePath("/claims");
  return fromOutcome(outcome, "Import failed.");
}

export async function askClaimsQuestionAction(formData: FormData): Promise<ClaimsActionResult> {
  const blocked = await denied();
  if (blocked) return blocked;
  const question = String(formData.get("question") || "");
  const outcome = await askClaimsQuestion({ question });
  revalidatePath("/claims");
  return fromOutcome(outcome, "Question failed.");
}

export async function reviewClaimsItemAction(
  id: string,
  decision: "approve" | "reject",
  reviewedBy: string,
): Promise<ClaimsActionResult> {
  const blocked = await denied();
  if (blocked) return blocked;
  const outcome = await reviewClaimsItem({ decision, id, reviewedBy });
  revalidatePath("/claims");
  return fromOutcome(outcome, "Review failed.");
}
