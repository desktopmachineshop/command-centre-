import { useEffect, useState } from "react";
import type { Api, LinkPreview } from "./api";

/** http(s) addresses and bare "www." ones in typed text. */
const URL_RE = /\b(?:https?:\/\/|www\.)[^\s<>"']+/gi;
/** Punctuation that ends a sentence rather than the address ("see https://x.com/a." or "(https://x.com)"). */
const TRAILING = /[.,;:!?'")\]}]+$/;

export type TextPart = { kind: "text"; text: string } | { kind: "link"; text: string; href: string };

/** Splits words into plain text and the web addresses in them. */
export function splitLinks(text: string): TextPart[] {
  const parts: TextPart[] = [];
  let at = 0;
  for (const m of text.matchAll(URL_RE)) {
    let raw = m[0];
    const trail = raw.match(TRAILING)?.[0] ?? "";
    // Keep a closing bracket that belongs to the address, as in wikipedia's "Foo_(bar)".
    const keep = trail.startsWith(")") && raw.includes("(") ? 1 : 0;
    raw = raw.slice(0, raw.length - trail.length + keep);
    const href = raw.startsWith("www.") ? `https://${raw}` : raw;
    try {
      new URL(href);
    } catch {
      continue;
    }
    if (m.index! > at) parts.push({ kind: "text", text: text.slice(at, m.index) });
    parts.push({ kind: "link", text: raw, href });
    at = m.index! + raw.length;
  }
  if (at < text.length) parts.push({ kind: "text", text: text.slice(at) });
  return parts;
}

/** The distinct addresses in some words, in order. */
export const linksIn = (text: string): string[] => [...new Set(splitLinks(text).flatMap((p) => (p.kind === "link" ? [p.href] : [])))];

/** "webcheckin.aerlingus.com" for an address: its host, without "www.". */
export const shortHost = (href: string) => {
  try {
    return new URL(href).hostname.replace(/^www\./, "");
  } catch {
    return href;
  }
};

/**
 * Words with their web addresses as short links (the site's name, opening in a new tab). Clicks
 * on a link don't reach the words' own click (which on a to-do starts editing it).
 */
export function LinkedText({ text }: { text: string }) {
  return (
    <>
      {splitLinks(text).map((p, n) =>
        p.kind === "text" ? (
          p.text
        ) : (
          <a key={n} className="inline-link" href={p.href} target="_blank" rel="noreferrer noopener" title={p.href} onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
            {shortHost(p.href)}
          </a>
        ),
      )}
    </>
  );
}

const previews = new Map<string, Promise<LinkPreview | null>>();
/** One look-up per address per page load, shared by every card showing it. */
const previewOf = (api: Api, href: string) => {
  let p = previews.get(href);
  if (!p) {
    p = api.linkPreview(href).catch(() => null);
    previews.set(href, p);
  }
  return p;
};

/**
 * A small card for a link: the site's icon, the page's title (looked up by the server) and its
 * address. The whole card opens the page in a new tab.
 */
export function LinkCard({ api, href }: { api: Api; href: string }) {
  const [preview, setPreview] = useState<LinkPreview | null>(null);
  const [icon, setIcon] = useState(true);
  useEffect(() => {
    let live = true;
    void previewOf(api, href).then((p) => live && setPreview(p));
    return () => {
      live = false;
    };
  }, [api, href]);
  let origin = "";
  let path = "";
  try {
    const u = new URL(href);
    origin = u.origin;
    path = (u.pathname === "/" ? "" : u.pathname) + u.search;
  } catch {
    // splitLinks only passes addresses that parse.
  }
  const host = shortHost(href);
  const title = preview?.title || preview?.siteName || host;
  return (
    <a className="link-card" href={href} target="_blank" rel="noreferrer noopener" title={href} onClick={(e) => e.stopPropagation()}>
      <span className="link-card-icon" aria-hidden="true">
        {icon && origin ? <img src={`${origin}/favicon.ico`} alt="" width={16} height={16} loading="lazy" referrerPolicy="no-referrer" onError={() => setIcon(false)} /> : host.charAt(0).toUpperCase()}
      </span>
      <span className="link-card-words">
        <span className="link-card-title">{title}</span>
        <span className="link-card-url">
          {host}
          {path && <span className="link-card-path">{path}</span>}
        </span>
      </span>
      <span className="link-card-open" aria-hidden="true">
        ↗
      </span>
    </a>
  );
}

/** The cards for every link in some words (none when there are none). */
export function LinkCards({ api, text }: { api: Api; text: string }) {
  const links = linksIn(text);
  if (!links.length) return null;
  return (
    <span className="link-cards">
      {links.map((href) => (
        <LinkCard key={href} api={api} href={href} />
      ))}
    </span>
  );
}
