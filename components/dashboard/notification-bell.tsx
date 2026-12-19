"use client";

import { useEffect, useLayoutEffect, useRef, useState, useTransition } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { useRouter } from "next/navigation";

import { markNotificationsReadAction } from "@/app/actions";
import type { DashboardNotification, DashboardNotifications } from "@/lib/services/dashboard";

const groups: Array<{ category: DashboardNotification["category"]; title: string }> = [
  { category: "reply", title: "Replies" },
  { category: "auto_reply", title: "Out of office" },
  { category: "review", title: "Needs review" },
  { category: "problem", title: "Not sent or blocked" },
];

// Status word next to every color, per the brand rules.
const toneWord: Record<DashboardNotification["category"], string> = {
  auto_reply: "PAUSED",
  problem: "ISSUE",
  reply: "REPLY",
  review: "REVIEW",
};

function BellIcon() {
  return (
    <svg aria-hidden="true" className="ui-icon" fill="none" viewBox="0 0 24 24">
      <path d="M6 16V11a6 6 0 1 1 12 0v5l1.5 2h-15L6 16Zm4 4a2 2 0 0 0 4 0" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.8" />
    </svg>
  );
}

export function NotificationBell({ notifications }: { notifications: DashboardNotifications }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState("");
  const [isPending, startTransition] = useTransition();
  const [coords, setCoords] = useState({ right: 16, top: 72 });
  const wrapperRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const unread = notifications.unread;

  useLayoutEffect(() => {
    if (!open) return;
    function place() {
      const rect = buttonRef.current?.getBoundingClientRect();
      if (!rect) return;
      setCoords({
        right: Math.max(12, window.innerWidth - rect.right),
        top: rect.bottom + 8,
      });
    }
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    function onPointer(event: MouseEvent) {
      const target = event.target as Node;
      if (wrapperRef.current?.contains(target) || panelRef.current?.contains(target)) return;
      setOpen(false);
    }
    function onKey(event: KeyboardEvent) { if (event.key === "Escape") setOpen(false); }
    document.addEventListener("mousedown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("mousedown", onPointer); document.removeEventListener("keydown", onKey); };
  }, [open]);

  function markRead(keys: string[] | "all") {
    startTransition(async () => {
      const result = await markNotificationsReadAction(keys);
      setMessage(result.ok ? "" : result.message);
      router.refresh();
    });
  }

  const panel = open ? (
    <section
      aria-label="Notifications"
      className="bell-panel bell-panel-portal"
      ref={panelRef}
      role="dialog"
      style={{ right: coords.right, top: coords.top }}
    >
      <header>
        <div><p className="section-kicker">NOTIFICATIONS</p><strong>{unread} unread</strong></div>
        <button disabled={isPending || unread === 0 || !notifications.readStateAvailable} onClick={() => markRead("all")} type="button">Mark all read</button>
      </header>
      {!notifications.readStateAvailable && notifications.items.length > 0 ? <p className="bell-note">Read state is off until the notifications migration is applied.</p> : null}
      {notifications.unavailable.includes("inbound_events") ? <p className="bell-note">Replies show here once the inbound events migration is applied.</p> : null}
      {message ? <p className="bell-note">{message}</p> : null}
      {notifications.items.length === 0 ? <p className="bell-empty">Nothing new in the last 14 days.</p> : null}
      {groups.map((group) => {
        const items = notifications.items.filter((item) => item.category === group.category);
        if (items.length === 0) return null;
        return (
          <div className="bell-group" key={group.category}>
            <p className="bell-group-title">
              {group.category === "reply" ? <Link href="/replies" onClick={() => setOpen(false)}>{group.title}</Link> : group.title}
              {" "}
              <span>{items.filter((item) => !item.read).length} unread</span>
            </p>
            <ul>
              {items.map((item) => (
                <li className={item.read ? "read" : "unread"} key={item.key}>
                  <span className={`bell-tone ${item.category}`}>{toneWord[item.category]}</span>
                  <div>
                    <Link href={item.href} onClick={() => setOpen(false)}><strong>{item.label}</strong>{item.contact ? ` · ${item.contact}` : ""}</Link>
                    {item.reason ? <p>{item.reason}</p> : null}
                    <small>{[item.occurredAtEt, item.mailbox].filter(Boolean).join(" · ")}</small>
                  </div>
                  {!item.read && notifications.readStateAvailable ? <button aria-label={`Mark ${item.label} read`} disabled={isPending} onClick={() => markRead([item.key])} type="button">Mark read</button> : null}
                </li>
              ))}
            </ul>
          </div>
        );
      })}
    </section>
  ) : null;

  return (
    <div className="notification-bell" ref={wrapperRef}>
      <button
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={`Notifications, ${unread} unread`}
        className="bell-trigger"
        onClick={() => setOpen((value) => !value)}
        ref={buttonRef}
        type="button"
      >
        <BellIcon />
        {unread > 0 ? <span className="bell-badge">{unread > 99 ? "99+" : unread}</span> : null}
      </button>
      {panel && typeof document !== "undefined" ? createPortal(panel, document.body) : null}
    </div>
  );
}
