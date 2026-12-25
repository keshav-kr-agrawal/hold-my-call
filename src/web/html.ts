export class Html { constructor(readonly s: string) {} toString() { return this.s; } }
const esc = (v: unknown) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
export type Part = Html | string | number | null | undefined | false | Part[];
const render = (p: Part): string => (Array.isArray(p) ? p.map(render).join('') : p instanceof Html ? p.s : p === false || p == null ? '' : esc(p));
/** Everything interpolated is escaped unless it is already Html. */
export const h = (t: TemplateStringsArray, ...parts: Part[]): Html => new Html(t.map((s, i) => s + (i < parts.length ? render(parts[i]) : '')).join(''));

export interface PageOptions {
  cls: string;
  /** Set on pages meant to be found and shared. Everything else is kept out of search engines. */
  share?: { url: string; description: string; image: string };
  /** Reloads this often for browsers without JavaScript. */
  refresh?: number;
}
export function page(title: string, body: Html, o: PageOptions): string {
  return h`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title><meta name="theme-color" content="#1b2547"><link rel="icon" href="/assets/icon.svg" type="image/svg+xml"><link rel="apple-touch-icon" href="/assets/icon-180.png">
<link rel="preload" href="/assets/archivo.woff2" as="font" type="font/woff2" crossorigin><link rel="stylesheet" href="/assets/site.css">
${o.share ? h`<meta name="description" content="${o.share.description}"><link rel="canonical" href="${o.share.url}"><meta property="og:type" content="website"><meta property="og:title" content="${title}"><meta property="og:description" content="${o.share.description}"><meta property="og:url" content="${o.share.url}"><meta property="og:image" content="${o.share.image}"><meta name="twitter:card" content="summary_large_image">` : h`<meta name="robots" content="noindex">`}
${o.refresh ? h`<noscript><meta http-equiv="refresh" content="${o.refresh}"></noscript>` : ''}</head><body class="${o.cls}"><a class="skip" href="#main">Skip to content</a>${body}<script src="/assets/site.js" defer></script></body></html>`.s;
}
