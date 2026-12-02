import { type RefObject, useEffect, useLayoutEffect, useRef } from "react";

/** Within this many pixels of the bottom counts as "reading the latest". */
const NEAR_BOTTOM_PX = 160;

const atBottom = (box: HTMLElement | null) =>
  box ? box.clientHeight + box.scrollTop >= box.scrollHeight - NEAR_BOTTOM_PX : window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - NEAR_BOTTOM_PX;
const toBottom = (box: HTMLElement | null) => (box ? (box.scrollTop = box.scrollHeight) : window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "auto" }));

/**
 * Keeps the page scrolled to the newest message, like a chat: it jumps to the bottom when
 * `ready` first turns true, then follows each change of `signal` (a new message, a status) only
 * while Dave is at the bottom. Scrolled up to read something earlier, he stays where he is.
 * `box`: a scrolling element to keep at its bottom instead of the page (a chat beside other things).
 */
export function useStickToBottom(signal: unknown, ready = true, box?: RefObject<HTMLElement | null>) {
  const following = useRef(true);
  const jumped = useRef(false);

  useEffect(() => {
    const target: HTMLElement | Window = box?.current ?? window;
    const onScroll = () => {
      following.current = atBottom(box?.current ?? null);
    };
    target.addEventListener("scroll", onScroll, { passive: true });
    return () => target.removeEventListener("scroll", onScroll);
  }, [box?.current]);

  useLayoutEffect(() => {
    if (!ready) return;
    if (!jumped.current || following.current) {
      jumped.current = true;
      toBottom(box?.current ?? null);
      // Images, video posters and fonts can grow the page after this paint.
      const again = setTimeout(() => following.current && toBottom(box?.current ?? null), 120);
      return () => clearTimeout(again);
    }
  }, [signal, ready]);
}
