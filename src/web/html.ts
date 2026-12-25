export class Html { constructor(readonly s: string) {} toString() { return this.s; } }
const esc = (v: unknown) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
type Part = Html | string | number | null | undefined | false | Part[];
const render = (p: Part): string => (Array.isArray(p) ? p.map(render).join('') : p instanceof Html ? p.s : p === false || p == null ? '' : esc(p));
/** Everything interpolated is escaped unless it is already Html. */
export const h = (t: TemplateStringsArray, ...parts: Part[]): Html => new Html(t.map((s, i) => s + (i < parts.length ? render(parts[i]) : '')).join(''));

export function page(title: string, body: Html, o: { cls: string; refresh?: number } ): string {
  return h`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title><meta name="robots" content="noindex"><link rel="icon" href="/assets/icon.svg"><link rel="stylesheet" href="/assets/site.css">
${o.refresh ? h`<meta http-equiv="refresh" content="${o.refresh}">` : ''}</head><body class="${o.cls}">${body}</body></html>`.s;
}
