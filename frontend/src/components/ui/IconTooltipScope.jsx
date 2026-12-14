import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import "./IconTooltipScope.css";

// Descendant controls opt in with data-icon-tip, data-tip-position and data-tip-tone.
export default function IconTooltipScope({ children, ...props }) {
  const [anchor, setAnchor] = useState(null);
  const scope = useRef(null);
  const bubble = useRef(null);
  const below = anchor?.dataset.tipPosition === "below";
  const requestedGap = Number(anchor?.dataset.tipGap);
  const gap =
    Number.isFinite(requestedGap) && requestedGap >= 0 ? requestedGap : 11;
  const find = (target) => target?.closest?.("[data-icon-tip]:not(:disabled)");

  // `data-icon-tip` is the canonical tooltip surface inside this scope.
  // Remove a duplicate native `title` while the scope is mounted so the
  // browser cannot show its own tooltip alongside the standardized bubble.
  // Keep the original values and restore them when the scope unmounts.
  useLayoutEffect(() => {
    const root = scope.current;
    if (!root) return undefined;
    const originalTitles = new Map();
    const suppressNativeTitle = (element) => {
      if (!element.matches?.('[data-icon-tip][title]')) return;
      if (!originalTitles.has(element)) originalTitles.set(element, element.getAttribute('title'));
      element.removeAttribute('title');
    };
    root.querySelectorAll('[data-icon-tip][title]').forEach(suppressNativeTitle);
    const titleObserver = typeof MutationObserver === 'function' ? new MutationObserver(records => {
      records.forEach(record => {
        if (record.target.matches?.('[data-icon-tip]') && record.target.hasAttribute('title')) {
          suppressNativeTitle(record.target);
        }
      });
    }) : null;
    titleObserver?.observe(root, { subtree: true, attributes: true, attributeFilter: ['title'] });
    return () => {
      titleObserver?.disconnect();
      originalTitles.forEach((title, element) => {
        if (!element.hasAttribute('title')) element.setAttribute('title', title);
      });
    };
  }, []);

  useLayoutEffect(() => {
    if (!anchor) return;
    const place = () => {
      const rect = anchor.getBoundingClientRect();
      const tip = bubble.current;
      if (!anchor.isConnected || !rect.width) {
        setAnchor(null);
        return;
      }
      if (tip.dataset.wrap === "true") {
        tip.style.maxWidth = `${Math.max(0, document.documentElement.clientWidth - 16)}px`;
      }
      const center = rect.left + rect.width / 2;
      const left = Math.max(
        4,
        Math.min(
          center - tip.offsetWidth / 2,
          document.documentElement.clientWidth - tip.offsetWidth - 4,
        ),
      );
      tip.style.left = left + "px";
      const desiredTop = below
        ? rect.bottom + gap
        : rect.top - gap - tip.offsetHeight;
      const maxTop = Math.max(4, window.innerHeight - tip.offsetHeight - 4);
      tip.style.top = `${Math.max(4, Math.min(desiredTop, maxTop))}px`;
      tip.style.setProperty("--arrow-x", center - left + "px");
    };
    place();
    const observer =
      typeof ResizeObserver === "function" ? new ResizeObserver(place) : null;
    observer?.observe(anchor);
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    return () => {
      observer?.disconnect();
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
    };
  }, [anchor, below, gap]);

  return (
    <div
      {...props}
      ref={scope}
      onPointerOver={(e) => {
        if (e.pointerType !== "touch") setAnchor(find(e.target));
      }}
      onPointerOut={(e) => {
        if (find(e.target) !== find(e.relatedTarget)) setAnchor(null);
      }}
      onFocus={(e) => {
        if (e.target.matches(":focus-visible")) setAnchor(find(e.target));
      }}
      onBlur={() => setAnchor(null)}
      onClickCapture={() => setAnchor(null)}
    >
      {children}
      {anchor &&
        createPortal(
          <span
            key={anchor.dataset.iconTip}
            ref={bubble}
            aria-hidden="true"
            className="icon-action-tooltip"
            data-position={below ? "below" : "above"}
            data-tone={anchor.dataset.tipTone}
            data-wrap={anchor.dataset.tipWrap}
          >
            {anchor.dataset.iconTip}
          </span>,
          document.body,
        )}
    </div>
  );
}
