"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

type Position = { top?: number; bottom?: number; left: number; width: number; maxHeight: number; placement: "below" | "above" };

const GAP = 4;
const VIEWPORT_MARGIN = 8;

/**
 * A dropdown panel that renders in a portal with fixed positioning, anchored
 * to its parent element (the cell / wrapper it is placed in).
 *
 * Why: the order-lines grid sits in a horizontally scrolling table; an
 * absolutely-positioned list inside it widened the scroll area and made users
 * scroll sideways to read results. Portalled, the list always opens as a plain
 * vertical list over the page, as wide as it needs (min `minWidth`), flips
 * above the field when there is no room below, and follows the field on
 * scroll/resize.
 */
export function AnchoredDropdown({
  children,
  minWidth = 420,
  maxHeight = 420,
  className = "",
  id,
  role,
  ariaLabel,
}: {
  children: ReactNode;
  minWidth?: number;
  maxHeight?: number;
  className?: string;
  id?: string;
  role?: string;
  ariaLabel?: string;
}) {
  const markerRef = useRef<HTMLSpanElement | null>(null);
  const [position, setPosition] = useState<Position | null>(null);

  useEffect(() => {
    let frame = 0;
    const measure = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const anchor = markerRef.current?.parentElement;
        if (!anchor) return;
        const rect = anchor.getBoundingClientRect();
        const viewportWidth = window.innerWidth;
        const viewportHeight = window.innerHeight;
        const width = Math.min(Math.max(rect.width, minWidth), viewportWidth - VIEWPORT_MARGIN * 2);
        const left = Math.min(Math.max(rect.left, VIEWPORT_MARGIN), viewportWidth - width - VIEWPORT_MARGIN);
        const spaceBelow = viewportHeight - rect.bottom - GAP - VIEWPORT_MARGIN;
        const spaceAbove = rect.top - GAP - VIEWPORT_MARGIN;
        const placement = spaceBelow >= Math.min(240, maxHeight) || spaceBelow >= spaceAbove ? "below" : "above";
        const room = placement === "below" ? spaceBelow : spaceAbove;
        const height = Math.max(120, Math.min(maxHeight, room));
        // Above: pin the panel's bottom edge to the field so a short list sits right on it.
        if (placement === "below") setPosition({ top: rect.bottom + GAP, left, width, maxHeight: height, placement });
        else setPosition({ bottom: viewportHeight - rect.top + GAP, left, width, maxHeight: height, placement });
      });
    };
    measure();
    window.addEventListener("scroll", measure, true);
    window.addEventListener("resize", measure);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", measure, true);
      window.removeEventListener("resize", measure);
    };
  }, [minWidth, maxHeight]);

  return (
    <>
      <span ref={markerRef} hidden />
      {position &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            id={id}
            role={role}
            // The field keeps the cursor while the list is clicked or scrolled (header, scrollbar, gaps), so its blur
            // means the person really left. A box inside the list still takes the cursor.
            onMouseDown={(event) => {
              if (!(event.target instanceof HTMLElement && event.target.closest("input, textarea, select"))) event.preventDefault();
            }}
            aria-label={ariaLabel}
            style={{
              position: "fixed",
              top: position.top,
              bottom: position.bottom,
              left: position.left,
              width: position.width,
              maxHeight: position.maxHeight,
            }}
            className={`z-[60] overflow-x-hidden overflow-y-auto overscroll-contain rounded-lg border border-gray-200 bg-white shadow-xl ring-1 ring-black/5 ${className}`}
          >
            {children}
          </div>,
          document.body
        )}
    </>
  );
}
