"use client";

import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";

import { markReplyNotificationsReadAction } from "@/app/actions";
import type { DashboardRepliesInbox, DashboardReplyInboxItem } from "@/lib/services/dashboard";

const TABS: Array<{ id: "human" | "review" | "auto" | "all"; label: string }> = [
  { id: "human", label: "Human replies" },
  { id: "review", label: "Review" },
  { id: "auto", label: "Auto-replies" },
  { id: "all", label: "All" },
];

function SequenceName({ value }: { value: string | null }) {
  if (!value) return <>Sequence unknown</>;
  const normalized = value.toLowerCase();
  if (normalized === "dp4" || normalized === "dp4_a") return <>Dermapen4<sup className="trademark">TM</sup> A</>;
  if (normalized === "dp4_b") return <>Dermapen4<sup className="trademark">TM</sup> B</>;
  if (normalized === "clearview" || normalized === "clearview_a") return <>clearVIEW</>;
  if (normalized === "clearview_b") return <>clearVIEW B</>;
  if (normalized === "hvac_a") return <>A305 A</>;
  if (normalized === "hvac_b") return <>A305 B</>;
  return <>{value.replaceAll("_", " ")}</>;
}

export function RepliesInboxPanel({
  inbox,
  matchesBrand,
  selectedId,
}: {
  inbox: DashboardRepliesInbox;
  matchesBrand: (campaign: string) => boolean;
  selectedId: string | null;
}) {
  const router = useRouter();
  const branded = useMemo(
    () => inbox.items.filter((item) => matchesBrand(item.campaign)),
    [inbox.items, matchesBrand],
  );
  const selectedItem = branded.find((item) => item.id === selectedId) || inbox.items.find((item) => item.id === selectedId) || null;
  const [tab, setTab] = useState<"human" | "review" | "auto" | "all">(
    selectedItem?.tab === "review" || selectedItem?.tab === "auto" || selectedItem?.tab === "human" ? selectedItem.tab : "human",
  );
  const [activeId, setActiveId] = useState<string | null>(selectedId);
  const [message, setMessage] = useState("");
  const [isPending, startTransition] = useTransition();

  const visible = branded.filter((item) => tab === "all" || item.tab === tab);
  const active = visible.find((item) => item.id === activeId) || branded.find((item) => item.id === (selectedId || activeId)) || selectedItem;
  const unreadVisible = branded.filter((item) => !item.read).length;

  function markRead(keys: string[] | "all") {
    startTransition(async () => {
      const result = await markReplyNotificationsReadAction(keys);
      setMessage(result.ok ? "" : result.message);
      if (result.ok) router.refresh();
    });
  }

  function selectItem(item: DashboardReplyInboxItem) {
    setActiveId(item.id);
    if (item.contactId) {
      router.push(`/thread?contact=${encodeURIComponent(item.contactId)}`);
      return;
    }
    router.replace(`/replies?id=${encodeURIComponent(item.id)}`, { scroll: false });
  }

  return (
    <section className="panel replies-panel" id="replies">
      <div className="panel-heading">
        <div><p className="section-kicker">INBOUND MAIL</p><h2>Replies</h2></div>
        <div className="replies-heading-actions">
          <span>{visible.length} shown</span>
          <button
            className="secondary-action"
            disabled={isPending || unreadVisible === 0 || !inbox.readStateAvailable}
            onClick={() => markRead(branded.filter((item) => !item.read).map((item) => item.key))}
            type="button"
          >
            Mark all replies read
          </button>
        </div>
      </div>
      {!inbox.available ? <p className="replies-note">Replies appear here once the inbound events migration is applied.</p> : null}
      {!inbox.readStateAvailable && inbox.items.length > 0 ? <p className="replies-note">Read state is off until the notifications migration is applied.</p> : null}
      {message ? <p className="replies-note">{message}</p> : null}
      <div className="replies-tabs" role="tablist" aria-label="Reply filters">
        {TABS.map((entry) => {
          const count = branded.filter((item) => entry.id === "all" || item.tab === entry.id).length;
          return (
            <button
              aria-selected={tab === entry.id}
              className={tab === entry.id ? "active" : ""}
              key={entry.id}
              onClick={() => setTab(entry.id)}
              role="tab"
              type="button"
            >
              {entry.label} <span>{count}</span>
            </button>
          );
        })}
      </div>
      <div className="replies-layout">
        <div className="replies-list">
          {visible.length === 0 ? (
            <div className="empty-state">
              <strong>{tab === "human" ? "No human replies in this view" : "No replies in this view"}</strong>
              <p>Incoming prospect mail shows here after the inbox check records it. Auto-replies and review items stay on their own tabs.</p>
            </div>
          ) : visible.map((item) => (
            <article
              className={`reply-row ${item.read ? "read" : "unread"} ${item.id === activeId ? "selected" : ""}`}
              key={item.id}
            >
              <button className="reply-row-main" onClick={() => selectItem(item)} type="button">
                <span className={`bell-tone ${item.kind === "human_reply" ? "reply" : item.kind}`}>{item.word}</span>
                <span className="reply-row-copy">
                  <strong>{item.name}</strong>
                  <small>{item.email}{item.company ? ` · ${item.company}` : ""}</small>
                  <span>{item.subject || item.preview}</span>
                  <small>{[item.receivedAtEt, item.mailbox].filter(Boolean).join(" · ")}</small>
                </span>
                <span className={`reply-read-state ${item.read ? "read" : "unread"}`}>{item.read ? "READ" : "UNREAD"}</span>
              </button>
              {!item.read && inbox.readStateAvailable ? (
                <button
                  aria-label={`Mark reply from ${item.name} read`}
                  className="reply-mark-read"
                  disabled={isPending}
                  onClick={() => markRead([item.key])}
                  type="button"
                >
                  Mark read
                </button>
              ) : null}
            </article>
          ))}
        </div>
        <aside className="reply-detail">
          {active ? (
            <>
              <p className="section-kicker">{active.label}</p>
              <h3>{active.name}</h3>
              <p className="reply-detail-email">{active.email}</p>
              <dl>
                <div><dt>Status</dt><dd><span className={`bell-tone ${active.kind === "human_reply" ? "reply" : active.kind}`}>{active.word}</span> {active.read ? "READ" : "UNREAD"}</dd></div>
                <div><dt>When (America/New_York)</dt><dd>{active.receivedAtEt || "Time unavailable"}</dd></div>
                <div><dt>Mailbox</dt><dd>{active.mailbox || "Mailbox unknown"}</dd></div>
                <div><dt>Company / practice</dt><dd>{active.company || "Not stored"}</dd></div>
                <div><dt>Sequence</dt><dd><SequenceName value={active.sequenceName} /></dd></div>
                <div><dt>Subject</dt><dd>{active.subject || "No subject stored"}</dd></div>
                <div><dt>Preview</dt><dd>{active.preview}</dd></div>
                {active.fromEmail && active.fromEmail !== active.email ? <div><dt>From</dt><dd>{active.fromEmail}</dd></div> : null}
              </dl>
              <div className="replies-heading-actions">
                {active.contactId ? <a className="secondary-action" href={`/thread?contact=${encodeURIComponent(active.contactId)}`}>Open thread</a> : null}
                {!active.read && inbox.readStateAvailable ? (
                  <button className="secondary-action" disabled={isPending} onClick={() => markRead([active.key])} type="button">Mark read</button>
                ) : null}
              </div>
            </>
          ) : (
            <div className="empty-state">
              <strong>Select a reply</strong>
              <p>Choose a message to see the mailbox, prospect, sequence, subject, and Eastern time.</p>
            </div>
          )}
        </aside>
      </div>
    </section>
  );
}
