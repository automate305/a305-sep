"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";

import {
  askClaimsQuestionAction,
  importClaimsPackAction,
  reviewClaimsItemAction,
} from "@/app/claims-actions";

export type ClaimsCitation = { quote: string; source_id: string };

export type ClaimsBoardItem = {
  created_at: string;
  id: string;
  kind: "answer" | "claim";
  origin: string;
  payload: {
    answer?: string;
    basis?: string;
    citation_ok?: boolean;
    citations?: ClaimsCitation[];
    claim?: string;
    product?: string;
    proposed_wording?: string;
    question?: string;
    quote?: string;
    reason?: string;
    recommendation?: string;
    risk?: string;
    source_id?: string;
    topic?: string;
  };
  reviewed_at: string | null;
  reviewed_by: string | null;
  status: string;
};

export type ClaimsBoardData = {
  answers: ClaimsBoardItem[];
  claims: ClaimsBoardItem[];
  error: string | null;
  pack: { imported_at: string; imported_by: string; source_count: number; version: string } | null;
};

function formatWhen(value: string | null): string {
  if (!value) return "";
  return new Intl.DateTimeFormat("en-US", {
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    month: "short",
    timeZone: "America/New_York",
  }).format(new Date(value));
}

function Citations({ citations }: { citations: ClaimsCitation[] }) {
  if (citations.length === 0) return <p className="claims-citation-empty">No verbatim citation kept.</p>;
  return (
    <ul className="claims-citations">
      {citations.map((citation) => (
        <li key={`${citation.source_id}:${citation.quote}`}>
          <strong>{citation.source_id}</strong>
          <q>{citation.quote}</q>
        </li>
      ))}
    </ul>
  );
}

function ReviewControls({
  item,
  onDone,
  pending,
  reviewer,
}: {
  item: ClaimsBoardItem;
  onDone: (message: string) => void;
  pending: boolean;
  reviewer: string;
}) {
  const router = useRouter();
  if (item.status !== "pending_cam_approval") {
    return (
      <p className="claims-reviewed">
        {item.status} by {item.reviewed_by || "unknown"} {item.reviewed_at ? `· ${formatWhen(item.reviewed_at)}` : ""}
      </p>
    );
  }
  return (
    <div className="hold-actions">
      <button
        disabled={pending || !reviewer.trim()}
        onClick={async () => {
          const result = await reviewClaimsItemAction(item.id, "approve", reviewer.trim());
          onDone(result.message);
          if (result.ok) router.refresh();
        }}
        type="button"
      >
        Approve
      </button>
      <button
        className="skip"
        disabled={pending || !reviewer.trim()}
        onClick={async () => {
          const result = await reviewClaimsItemAction(item.id, "reject", reviewer.trim());
          onDone(result.message);
          if (result.ok) router.refresh();
        }}
        type="button"
      >
        Reject
      </button>
    </div>
  );
}

export function ClaimsReviewPanel({ board }: { board: ClaimsBoardData }) {
  const router = useRouter();
  const [reviewer, setReviewer] = useState("Cam");
  const [message, setMessage] = useState("");
  const [pending, startTransition] = useTransition();

  return (
    <div className="claims-board">
      <section className="panel" id="claims-pack">
        <div className="panel-heading">
          <div>
            <p className="section-kicker">AESTHETIC CAMPAIGN</p>
            <h2>Claims and answers</h2>
          </div>
          <span>{board.pack ? `Pack ${board.pack.version}` : "No pack loaded"}</span>
        </div>
        <div className="claims-intro">
          <p>Approving a claim or answer records who decided and when. It does not change live sending, templates, senders, or sequences.</p>
          {board.error ? <p className="lock-error" role="alert">{board.error}</p> : null}
          {board.pack ? (
            <p>
              Loaded by {board.pack.imported_by} · {formatWhen(board.pack.imported_at)} · {board.pack.source_count} sources
            </p>
          ) : (
            <p>Import the private knowledge pack to load stored claims, answers, and sources.</p>
          )}
          <label>
            Reviewer name
            <input onChange={(event) => setReviewer(event.target.value)} value={reviewer} />
          </label>
        </div>
        <form
          className="contact-import-form"
          onSubmit={(event) => {
            event.preventDefault();
            const formData = new FormData(event.currentTarget);
            startTransition(async () => {
              const result = await importClaimsPackAction(formData);
              setMessage(result.message);
              if (result.ok) router.refresh();
            });
          }}
        >
          <input name="importedBy" type="hidden" value={reviewer} />
          <label>
            Knowledge pack JSON
            <input accept="application/json,.json" name="pack" required type="file" />
          </label>
          <button className="claims-submit" disabled={pending} type="submit">{pending ? "Working…" : "Import pack"}</button>
        </form>
      </section>

      <section className="panel" id="claims-ask">
        <div className="panel-heading">
          <div>
            <p className="section-kicker">NEW QUESTION</p>
            <h2>Ask the claims agent</h2>
          </div>
          <span>Always pending</span>
        </div>
        <form
          className="contact-import-form"
          onSubmit={(event) => {
            event.preventDefault();
            const form = event.currentTarget;
            const formData = new FormData(form);
            startTransition(async () => {
              const result = await askClaimsQuestionAction(formData);
              setMessage(result.message);
              if (result.ok) {
                form.reset();
                router.refresh();
              }
            });
          }}
        >
          <label>
            Question
            <textarea name="question" required rows={3} />
          </label>
          <button className="claims-submit" disabled={pending || !board.pack} type="submit">{pending ? "Working…" : "Ask"}</button>
        </form>
      </section>

      {message ? <p className="claims-message" role="status">{message}</p> : null}

      <section className="panel" id="claims-list">
        <div className="panel-heading">
          <div>
            <p className="section-kicker">CLAIMS</p>
            <h2>Product claims</h2>
          </div>
          <span>{board.claims.length} items</span>
        </div>
        <div className="claims-list">
          {board.claims.map((item) => (
            <article className="claims-card" key={item.id}>
              <header>
                <strong>{item.payload.claim}</strong>
                <span>{item.status}</span>
              </header>
              <p>{item.payload.product} · {item.payload.recommendation} · {item.payload.risk}</p>
              <p>{item.payload.proposed_wording}</p>
              <Citations citations={item.payload.quote && item.payload.source_id ? [{ quote: item.payload.quote, source_id: item.payload.source_id }] : []} />
              <ReviewControls item={item} onDone={setMessage} pending={pending} reviewer={reviewer} />
            </article>
          ))}
          {board.claims.length === 0 ? <p className="claims-empty">No claims loaded.</p> : null}
        </div>
      </section>

      <section className="panel" id="answers-list">
        <div className="panel-heading">
          <div>
            <p className="section-kicker">ANSWERS</p>
            <h2>Operating answers</h2>
          </div>
          <span>{board.answers.length} items</span>
        </div>
        <div className="claims-list">
          {board.answers.map((item) => (
            <article className="claims-card" key={item.id}>
              <header>
                <strong>{item.payload.question}</strong>
                <span>{item.status}</span>
              </header>
              <p>{item.payload.answer}</p>
              <p>{item.payload.basis}</p>
              <Citations citations={item.payload.citations || []} />
              <ReviewControls item={item} onDone={setMessage} pending={pending} reviewer={reviewer} />
            </article>
          ))}
          {board.answers.length === 0 ? <p className="claims-empty">No answers loaded.</p> : null}
        </div>
      </section>
    </div>
  );
}
