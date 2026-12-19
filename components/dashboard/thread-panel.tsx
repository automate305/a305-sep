"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";

import { sendManualReplyAction } from "@/app/actions";
import type { DashboardContactThread } from "@/lib/services/dashboard";

export function ThreadPanel({ thread }: { thread: DashboardContactThread | null }) {
  const router = useRouter();
  const [body, setBody] = useState("");
  const [message, setMessage] = useState("");
  const [isPending, startTransition] = useTransition();

  if (!thread?.available || !thread.contact) {
    return (
      <section className="panel thread-panel" id="thread">
        <div className="panel-heading"><div><p className="section-kicker">CONVERSATION</p><h2>Thread</h2></div></div>
        <p className="replies-note">Open a contact from Replies or Sent to see the full thread.</p>
      </section>
    );
  }

  function sendReply() {
    if (!thread?.contact || !thread.mailbox) return;
    const confirmed = window.confirm(`Send this reply to ${thread.contact.email} from ${thread.mailbox}?`);
    if (!confirmed) return;
    startTransition(async () => {
      const result = await sendManualReplyAction({
        body,
        confirm: "send-manual-reply",
        contactId: thread.contact!.id,
        mailbox: thread.mailbox!,
        subject: thread.lastSubject || "your note",
        threadMessageId: thread.lastInboundMessageId,
      });
      setMessage(result.message);
      if (result.ok) {
        setBody("");
        router.refresh();
      }
    });
  }

  return (
    <section className="panel thread-panel" id="thread">
      <div className="panel-heading">
        <div>
          <p className="section-kicker">CONVERSATION</p>
          <h2>{thread.contact.name}</h2>
        </div>
        <span>{thread.items.length} messages</span>
      </div>
      <p className="thread-meta">{thread.contact.email}{thread.contact.company ? ` · ${thread.contact.company}` : ""}{thread.mailbox ? ` · ${thread.mailbox}` : ""}</p>
      <div className="thread-list">
        {thread.items.length === 0 ? <p className="replies-note">No sent mail or inbound events are stored for this contact yet.</p> : null}
        {thread.items.map((item) => (
          <article className={`thread-item ${item.kind}`} key={item.id}>
            <header>
              <span className={`bell-tone ${item.tone}`}>{item.word}</span>
              <strong>{item.label}</strong>
              <time dateTime={item.occurredAt || undefined}>{item.occurredAtEt || "Time unavailable"}</time>
            </header>
            <p className="thread-item-meta">{[item.mailbox, item.subject].filter(Boolean).join(" · ")}</p>
            {item.body ? <pre>{item.body}</pre> : <p className="thread-missing">No message body is stored for this item.</p>}
            {item.bodyNote ? <small>{item.bodyNote}</small> : null}
          </article>
        ))}
      </div>
      <form
        className="thread-composer"
        onSubmit={(event) => {
          event.preventDefault();
          sendReply();
        }}
      >
        <label htmlFor="thread-reply">Reply from {thread.mailbox || "the thread mailbox"}</label>
        <textarea
          id="thread-reply"
          onChange={(event) => setBody(event.target.value)}
          placeholder="Write a reply. Nothing is sent until you click Send and confirm."
          value={body}
        />
        <div className="thread-composer-actions">
          <button disabled={isPending || !body.trim() || !thread.mailbox} type="submit">Send</button>
          {message ? <p className="replies-note">{message}</p> : null}
        </div>
      </form>
    </section>
  );
}
