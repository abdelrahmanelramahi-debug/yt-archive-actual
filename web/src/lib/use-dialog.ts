import { useEffect, useRef } from "react";

// Keyboard behaviour for a pop-up: focus moves into it, Tab stays inside, Escape closes it, and focus goes
// back to where it was. Put the returned ref on the pop-up's outer element.
export function useDialog(open: boolean, onClose: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  });
  useEffect(() => {
    const box = ref.current;
    if (!open || !box) return;
    const before = document.activeElement as HTMLElement | null;
    const stops = () => [...box.querySelectorAll<HTMLElement>("a[href], button:not([disabled]), input, select, textarea")];
    box.tabIndex = -1;
    box.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") return close.current();
      if (e.key !== "Tab") return;
      const all = stops();
      const at = document.activeElement;
      const edge = e.shiftKey ? all[0] : all[all.length - 1];
      if (all.length && (at === edge || at === box || !box.contains(at))) {
        e.preventDefault();
        (e.shiftKey ? all[all.length - 1] : all[0]).focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      before?.focus?.({ preventScroll: true });
    };
  }, [open]);
  return ref;
}
