"use client";

import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";

import { brandCode, type BrandOption } from "@/lib/brands";

type BrandChoice = {
  id: string;
  label: string;
};

function BrandBadge({ campaign }: { campaign: string }) {
  return <span className={`brand-badge ${campaign}`}>{brandCode(campaign)}</span>;
}

export function BrandSwitcher({
  activeBrand,
  brands,
  onChange,
}: {
  activeBrand: string;
  brands: BrandOption[];
  onChange: (brandId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const choices: BrandChoice[] = [{ id: "all", label: "All brands" }, ...brands];
  const activeLabel = choices.find((choice) => choice.id === activeBrand)?.label ?? "All brands";

  useEffect(() => {
    if (!open) return;
    const index = Math.max(choices.findIndex((choice) => choice.id === activeBrand), 0);
    optionRefs.current[index]?.focus();

    const closeOnOutside = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", closeOnOutside);
    return () => document.removeEventListener("pointerdown", closeOnOutside);
    // Focus the current choice once, when the menu opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  function closeMenu(focusTrigger = false) {
    setOpen(false);
    if (focusTrigger) triggerRef.current?.focus();
  }

  function choose(brandId: string) {
    onChange(brandId);
    closeMenu(true);
  }

  function onMenuKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      optionRefs.current[(index + 1) % choices.length]?.focus();
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      optionRefs.current[(index - 1 + choices.length) % choices.length]?.focus();
    } else if (event.key === "Home") {
      event.preventDefault();
      optionRefs.current[0]?.focus();
    } else if (event.key === "End") {
      event.preventDefault();
      optionRefs.current[choices.length - 1]?.focus();
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeMenu(true);
    } else if (event.key === "Tab") {
      setOpen(false);
    }
  }

  return (
    <div className="brand-switcher" ref={rootRef}>
      <button
        aria-controls={menuId}
        aria-expanded={open}
        aria-haspopup="listbox"
        className="brand-switcher-trigger"
        onClick={() => setOpen((value) => !value)}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            setOpen(true);
          } else if (event.key === "Escape" && open) {
            event.preventDefault();
            event.stopPropagation();
            closeMenu(false);
          }
        }}
        ref={triggerRef}
        type="button"
      >
        {activeBrand !== "all" ? <BrandBadge campaign={activeBrand} /> : null}
        <span>{activeLabel}</span>
        <svg aria-hidden="true" className={open ? "brand-chevron open" : "brand-chevron"} fill="none" viewBox="0 0 24 24">
          <path d="m6 9 6 6 6-6" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.8" />
        </svg>
      </button>
      {open ? (
        <ul aria-label="Filter dashboard by brand" className="brand-menu" id={menuId} role="listbox">
          {choices.map((choice, index) => {
            const selected = choice.id === activeBrand;
            return (
              <li key={choice.id} role="presentation">
                <button
                  aria-selected={selected}
                  className={selected ? "active" : ""}
                  onClick={() => choose(choice.id)}
                  onKeyDown={(event) => onMenuKeyDown(event, index)}
                  ref={(node) => { optionRefs.current[index] = node; }}
                  role="option"
                  tabIndex={-1}
                  type="button"
                >
                  <span aria-hidden="true" className="brand-check">{selected ? "✓" : ""}</span>
                  {choice.id !== "all" ? <BrandBadge campaign={choice.id} /> : null}
                  {choice.label}
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}
