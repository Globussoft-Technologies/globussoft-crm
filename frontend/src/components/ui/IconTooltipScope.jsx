import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import "./IconTooltipScope.css";

// Descendant controls opt in with data-icon-tip, data-tip-position and data-tip-tone.
export default function IconTooltipScope({ children, ...props }) {
  const [anchor, setAnchor] = useState(null);
  const bubble = useRef(null);
  const below = anchor?.dataset.tipPosition === "below";
  const requestedGap = Number(anchor?.dataset.tipGap);
  const gap =
    Number.isFinite(requestedGap) && requestedGap >= 0 ? requestedGap : 11;
  const find = (target) => target?.closest?.("[data-icon-tip]:not(:disabled)");

  useLayoutEffect(() => {
    if (!anchor) return;
    const place = () => {
      const rect = anchor.getBoundingClientRect();
      const tip = bubble.current;
      if (!anchor.isConnected || !rect.width) {
        setAnchor(null);
        return;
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
      tip.style.top =
        (below ? rect.bottom + gap : rect.top - gap - tip.offsetHeight) + "px";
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
