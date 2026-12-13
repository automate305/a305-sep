"use client";

import { useState, useTransition } from "react";

import { handLinkedInToOutbox, markLinkedInSent, reviewLinkedInMessage } from "@/app/li-actions";
import { linkedinProfileUrl } from "@/lib/li/copy.js";

export type LinkedInQueueMessage = {
  body: string;
  channel: string;
  id: string;
  status: string;
  subject: string | null;
};

export type LinkedInQueueItem = {
  client_slug: string;
  company: string;
  email: string;
  icp_name: string;
  linkedin_url: string;
  messages: LinkedInQueueMessage[];
  name: string;
  prospect_id: string;
  score: number | null;
  score_reason: string;
  signal: string;
  status: string;
  title: string;
};

const CHANNEL_LABELS: Record<string, string> = {
  email: "Email",
  linkedin_dm: "LinkedIn DM",
  linkedin_invite: "Invite note",
};

function MessageCard({
  item,
  message,
  pending,
  run,
}: {
  item: LinkedInQueueItem;
  message: LinkedInQueueMessage;
  pending: boolean;
  run: (task: () => Promise<{ message: string }>) => void;
}) {
  const [body, setBody] = useState(message.body);
  const [sequence, setSequence] = useState("");
  const profile = linkedinProfileUrl(item.linkedin_url);
  const linkedin = message.channel === "linkedin_invite" || message.channel === "linkedin_dm";

  async function copyBody() {
    const text = message.channel === "email" && message.subject ? `${message.subject}\n\n${body}` : body;
    await navigator.clipboard.writeText(text);
    run(async () => ({ message: "Copied. Paste it into LinkedIn or your mail client." }));
  }

  return (
    <div className="li-message">
      <div className="li-message-head">
        <strong>{CHANNEL_LABELS[message.channel] || message.channel}</strong>
        <span>{message.status}</span>
      </div>
      {message.subject ? <p className="li-subject">{message.subject}</p> : null}
      <label>
        Draft
        <textarea onChange={(event) => setBody(event.target.value)} rows={5} value={body} />
      </label>
      <div className="hold-actions">
        <button disabled={pending} onClick={() => run(() => reviewLinkedInMessage(message.id, "edit", body))} type="button">Save edit</button>
        <button disabled={pending || message.status !== "draft"} onClick={() => run(() => reviewLinkedInMessage(message.id, "approve", body))} type="button">Approve</button>
        <button className="skip" disabled={pending || message.status !== "draft"} onClick={() => run(() => reviewLinkedInMessage(message.id, "reject"))} type="button">Reject</button>
        <button className="skip" disabled={pending} onClick={copyBody} type="button">Copy</button>
        {profile ? <a href={profile} rel="noreferrer" target="_blank">Open LinkedIn</a> : null}
        {linkedin && message.status === "approved" ? (
          <button disabled={pending} onClick={() => run(() => markLinkedInSent(message.id))} type="button">Mark sent</button>
        ) : null}
      </div>
      {message.channel === "email" && message.status === "approved" && item.email ? (
        <form className="li-handoff" onSubmit={(event) => {
          event.preventDefault();
          run(() => handLinkedInToOutbox(item.prospect_id, sequence));
        }}>
          <label>
            Outbox sequence
            <input onChange={(event) => setSequence(event.target.value)} placeholder="hvac_a" value={sequence} />
          </label>
          <button disabled={pending || !sequence.trim()} type="submit">Hand to Outbox hold queue</button>
        </form>
      ) : null}
    </div>
  );
}

export function LinkedInReviewPanel({
  error,
  items,
}: {
  error: string | null;
  items: LinkedInQueueItem[];
}) {
  const [notice, setNotice] = useState("");
  const [client, setClient] = useState("all");
  const [isPending, startTransition] = useTransition();
  const clients = [...new Set(items.map((item) => item.client_slug).filter(Boolean))];
  const visible = client === "all" ? items : items.filter((item) => item.client_slug === client);

  function run(task: () => Promise<{ message: string }>) {
    startTransition(async () => {
      const result = await task();
      setNotice(result.message);
    });
  }

  return (
    <section className="panel hold-panel" id="linkedin">
      <div className="panel-heading">
        <div>
          <p className="section-kicker">LINKEDIN INTENT</p>
          <h2>Review queue</h2>
        </div>
        <span className={visible.length ? "attention-count" : ""}>{visible.length} waiting</span>
      </div>
      <p className="li-note">LinkedIn is never sent from Outbox. Copy a note, send it yourself, then mark it sent. Approved email goes into the Outbox hold queue and still needs a separate approval before any send.</p>
      {error ? <div className="configuration-banner" role="status"><strong>LinkedIn queue unavailable</strong><span>{error}</span></div> : null}
      {notice ? <div className="readiness-result ready" role="status"><strong>{notice}</strong></div> : null}
      {clients.length > 1 ? (
        <label className="li-filter">
          Client
          <select onChange={(event) => setClient(event.target.value)} value={client}>
            <option value="all">All clients</option>
            {clients.map((slug) => <option key={slug} value={slug}>{slug}</option>)}
          </select>
        </label>
      ) : null}
      <div className="li-list">
        {visible.map((item) => (
          <article className="li-card" key={item.prospect_id}>
            <header>
              <div>
                <strong>{item.name}</strong>
                <span>{[item.title, item.company].filter(Boolean).join(" · ") || "No title yet"}</span>
              </div>
              <div>
                <span>{item.icp_name}</span>
                <span>{item.score == null ? "Unscored" : `Score ${item.score}`}</span>
              </div>
            </header>
            {item.signal ? <p>{item.signal}</p> : null}
            {item.score_reason ? <p className="li-reason">{item.score_reason}</p> : null}
            {item.messages.map((message) => (
              <MessageCard item={item} key={message.id} message={message} pending={isPending} run={run} />
            ))}
          </article>
        ))}
        {visible.length === 0 && !error ? <p className="li-empty">No drafts waiting. The daily scan leaves new prospects here until you approve them.</p> : null}
      </div>
    </section>
  );
}
