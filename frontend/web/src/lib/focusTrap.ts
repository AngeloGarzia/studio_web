const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

const items = (dialog: HTMLElement) => [...dialog.querySelectorAll<HTMLElement>(FOCUSABLE)];

/** Piège de focus commun à toutes les modales marquées aria-modal. */
export function installFocusTrap(doc: Document = document): () => void {
  const openers = new Map<HTMLElement, HTMLElement | null>();
  let lastOutside: HTMLElement | null = null;

  const top = () => [...openers.keys()].pop() ?? null;
  const enter = (dialog: HTMLElement) => {
    const first = items(dialog)[0];
    if (first) return first.focus();
    if (!dialog.hasAttribute("tabindex")) dialog.setAttribute("tabindex", "-1");
    dialog.focus();
  };

  const sync = () => {
    for (const [dialog, opener] of [...openers].reverse()) {
      if (dialog.isConnected) continue;
      openers.delete(dialog);
      if (opener?.isConnected) opener.focus();
    }
    for (const dialog of doc.querySelectorAll<HTMLElement>('[role="dialog"][aria-modal="true"]')) {
      if (openers.has(dialog)) continue;
      const active = doc.activeElement as HTMLElement | null;
      openers.set(dialog, active && active !== doc.body && !dialog.contains(active) ? active : lastOutside);
      if (!dialog.contains(active)) enter(dialog);
    }
  };

  const onKey = (e: KeyboardEvent) => {
    const dialog = top();
    if (!dialog || e.key !== "Tab") return;
    const list = items(dialog);
    if (!list.length) return e.preventDefault();
    const first = list[0]!;
    const last = list[list.length - 1]!;
    const active = doc.activeElement;
    if (!dialog.contains(active) || (e.shiftKey ? active === first : active === last)) {
      e.preventDefault();
      (e.shiftKey ? last : first).focus();
    }
  };
  const onFocus = (e: FocusEvent) => {
    const target = e.target as HTMLElement;
    const dialog = top();
    if (dialog?.isConnected) {
      if (!dialog.contains(target) && !target.closest?.('[role="dialog"][aria-modal="true"]')) enter(dialog);
    } else if (!target.closest?.('[role="dialog"][aria-modal="true"]')) {
      lastOutside = target;
    }
  };

  const observer = new MutationObserver(sync);
  observer.observe(doc.body, { childList: true, subtree: true });
  doc.addEventListener("keydown", onKey, true);
  doc.addEventListener("focusin", onFocus);
  sync();
  return () => {
    observer.disconnect();
    doc.removeEventListener("keydown", onKey, true);
    doc.removeEventListener("focusin", onFocus);
  };
}
