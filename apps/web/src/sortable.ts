/**
 * Drag-and-drop for the Today page's lists, with pointer events (mouse, pen and touch alike) and no
 * library. A drag starts from a handle (`dragHandle`), which has `touch-action: none` so a finger
 * drags it instead of scrolling the page. Drop targets are elements marked with `data-drop`:
 *
 *   data-drop="item"      a to-do row: data-id, data-vertical, data-list ("" at the top), data-index
 *   data-drop="section"   a section's header: data-id, data-vertical, data-parent ("" at the top), data-index
 *   data-drop="business"  a business's card header: data-vertical
 *   data-drop="focus"     the Focus card: dropping there makes a to-do due today
 *
 * `resolveDrop` (pure) turns where a drag ended into the move to make.
 */
import type { PointerEvent as ReactPointerEvent } from "react";

export type DragSource =
  | { kind: "item"; id: string; vertical: string; listId: string | null; /** Its place among the open to-dos where it is, or null (Focus). */ index: number | null }
  | { kind: "section"; id: string; vertical: string; parentId: string | null; index: number };

export type DropTarget =
  | { kind: "item"; id: string; vertical: string; listId: string | null; index: number; edge: "before" | "after" }
  | { kind: "section"; id: string; vertical: string; parentId: string | null; index: number; edge: "before" | "into" | "after" }
  | { kind: "business"; vertical: string }
  | { kind: "focus" };

export type DropAction =
  | { type: "item"; id: string; to: { listId: string | null; vertical: string; index?: number } }
  | { type: "due-today"; id: string }
  | { type: "section"; id: string; to: { parentId: string | null; index?: number } };

/** The move a drop asks for, or null when it changes nothing or isn't allowed. Pure. */
export function resolveDrop(source: DragSource, target: DropTarget): DropAction | null {
  if (source.kind === "item") {
    if (target.kind === "focus") return { type: "due-today", id: source.id };
    if (target.kind === "business") return { type: "item", id: source.id, to: { listId: null, vertical: target.vertical } };
    if (target.kind === "section") return target.id === source.listId ? null : { type: "item", id: source.id, to: { listId: target.id, vertical: target.vertical } };
    if (target.id === source.id) return null;
    let index = target.index + (target.edge === "after" ? 1 : 0);
    const samePlace = target.vertical === source.vertical && target.listId === source.listId && source.index !== null;
    // The server places it among the others with it taken out: a later place shifts up by one.
    if (samePlace && source.index! < index) index -= 1;
    if (samePlace && index === source.index) return null;
    return { type: "item", id: source.id, to: { listId: target.listId, vertical: target.vertical, index } };
  }
  if (target.kind === "business") return target.vertical === source.vertical && source.parentId !== null ? { type: "section", id: source.id, to: { parentId: null } } : null;
  if (target.kind !== "section" || target.vertical !== source.vertical || target.id === source.id) return null;
  if (target.edge === "into") return target.id === source.parentId ? null : { type: "section", id: source.id, to: { parentId: target.id } };
  let index = target.index + (target.edge === "after" ? 1 : 0);
  const sameParent = target.parentId === source.parentId;
  if (sameParent && source.index < index) index -= 1;
  if (sameParent && index === source.index) return null;
  return { type: "section", id: source.id, to: { parentId: target.parentId, index } };
}

/** Reads the drop target under the pointer from its `data-drop` element. */
export function readTarget(el: HTMLElement, clientY: number, source: DragSource): DropTarget | null {
  const d = el.dataset;
  const rect = el.getBoundingClientRect();
  const at = rect.height ? (clientY - rect.top) / rect.height : 0.5;
  switch (d.drop) {
    case "item":
      return { kind: "item", id: d.id!, vertical: d.vertical!, listId: d.list || null, index: Number(d.index), edge: at < 0.5 ? "before" : "after" };
    case "section":
      // A section dropped on a header goes before it, into it or after it by where; a to-do always goes into it.
      return {
        kind: "section",
        id: d.id!,
        vertical: d.vertical!,
        parentId: d.parent || null,
        index: Number(d.index),
        edge: source.kind === "item" ? "into" : at < 0.3 ? "before" : at > 0.7 ? "after" : "into",
      };
    case "business":
      return { kind: "business", vertical: d.vertical! };
    case "focus":
      return { kind: "focus" };
    default:
      return null;
  }
}

const MARKS = ["drop-before", "drop-after", "drop-into"];

/**
 * Pointer handlers for a drag handle. `onDrop` gets the resolved move; dropping nowhere, on
 * something that isn't allowed or pressing Escape does nothing.
 */
export function dragHandle(source: () => DragSource, onDrop: (action: DropAction) => void) {
  return {
    "data-drag-handle": "",
    onPointerDown(e: ReactPointerEvent<HTMLElement>) {
      if (e.button !== 0) return;
      e.preventDefault();
      const handle = e.currentTarget;
      const row = handle.closest<HTMLElement>("[data-drag-row]") ?? handle;
      const src = source();
      const start = { x: e.clientX, y: e.clientY };
      let ghost: HTMLElement | null = null;
      let marked: HTMLElement | null = null;
      let target: DropTarget | null = null;
      let scroll = 0;
      let frame = 0;

      const unmark = () => {
        marked?.classList.remove(...MARKS);
        marked = null;
      };
      const move = (x: number, y: number) => {
        if (!ghost) {
          if (Math.hypot(x - start.x, y - start.y) < 4) return;
          const r = row.getBoundingClientRect();
          ghost = row.cloneNode(true) as HTMLElement;
          ghost.classList.add("drag-ghost");
          Object.assign(ghost.style, { width: `${r.width}px`, left: `${r.left}px`, top: `${r.top}px` });
          document.body.append(ghost);
          row.classList.add("dragging");
          document.body.classList.add("is-dragging");
        }
        ghost.style.transform = `translate(${x - start.x}px, ${y - start.y}px)`;
        // Near the top or bottom of the window, scroll it.
        scroll = y < 60 ? -12 : y > window.innerHeight - 60 ? 12 : 0;
        const el = (document.elementFromPoint(x, y) as HTMLElement | null)?.closest<HTMLElement>("[data-drop]") ?? null;
        unmark();
        target = null;
        if (!el || row.contains(el)) return;
        const t = readTarget(el, y, src);
        if (!t || !resolveDrop(src, t)) return;
        target = t;
        marked = el;
        el.classList.add(t.kind === "item" ? `drop-${t.edge}` : t.kind === "section" ? `drop-${t.edge}` : "drop-into");
      };
      const tick = () => {
        if (scroll) window.scrollBy(0, scroll);
        frame = requestAnimationFrame(tick);
      };
      frame = requestAnimationFrame(tick);
      let last = start;
      const onMove = (ev: PointerEvent) => {
        last = { x: ev.clientX, y: ev.clientY };
        move(ev.clientX, ev.clientY);
      };
      const onScroll = () => ghost && move(last.x, last.y);
      const finish = (drop: boolean) => {
        cancelAnimationFrame(frame);
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onCancel);
        window.removeEventListener("keydown", onKey, true);
        window.removeEventListener("scroll", onScroll, true);
        ghost?.remove();
        row.classList.remove("dragging");
        document.body.classList.remove("is-dragging");
        unmark();
        const action = drop && target ? resolveDrop(src, target) : null;
        if (action) onDrop(action);
      };
      const onUp = () => finish(true);
      const onCancel = () => finish(false);
      const onKey = (ev: KeyboardEvent) => {
        if (ev.key === "Escape") {
          ev.preventDefault();
          finish(false);
        }
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onCancel);
      window.addEventListener("keydown", onKey, true);
      window.addEventListener("scroll", onScroll, true);
    },
  };
}
