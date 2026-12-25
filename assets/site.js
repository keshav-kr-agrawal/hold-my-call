// Everything here improves a page that already works without it.
const $$ = (s, root = document) => [...root.querySelectorAll(s)];
const time = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const get = async (url) => { const r = await fetch(url); if (!r.ok) throw new Error(r.status); return r.json(); };
const every = (ms, fn) => { const go = async () => { let again = true; try { again = await fn(); } catch { /* the next try may work */ } if (again !== false) setTimeout(go, document.hidden ? ms * 4 : ms); }; setTimeout(go, ms); };

// A browser that refuses the clipboard still shows something to copy by hand.
const toClipboard = async (text) => { try { await navigator.clipboard.writeText(text); return true; } catch { prompt('Copy this:', text); return false; } };
// Pressing twice must not call a business twice.
document.addEventListener('submit', (ev) => setTimeout(() => $$('button', ev.target).forEach((b) => { b.disabled = true; })));
addEventListener('pageshow', () => $$('button[disabled]').forEach((b) => { b.disabled = false; }));

document.addEventListener('click', async (ev) => {
  const seek = ev.target.closest('[data-seek]');
  if (seek) { const a = document.querySelector('audio'); if (a) { a.currentTime = Number(seek.dataset.seek); a.play(); a.closest('section').scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); } }
  const copy = ev.target.closest('[data-copy]');
  if (copy) { if (await toClipboard(copy.dataset.copy)) { copy.textContent = 'Copied'; setTimeout(() => { copy.textContent = 'Copy'; }, 2000); } }
  const share = ev.target.closest('[data-share]');
  if (share) {
    if (navigator.share) { try { await navigator.share({ title: share.dataset.share, url: location.href.split('?')[0] }); } catch { /* they closed it */ } }
    else if (await toClipboard(location.href.split('?')[0])) { share.textContent = 'Link copied'; setTimeout(() => { share.textContent = 'Share'; }, 2000); }
  }
});
/** The browser's own player works without this. Ours matches the page and can be sent to a moment. */
const player = (a) => {
  const ui = document.createElement('div');
  ui.className = 'player';
  ui.innerHTML = '<button type="button" aria-label="Play"></button><input type="range" min="0" max="100" value="0" step="0.1" aria-label="Position in the recording"><span class="typed">0:00</span>';
  const [play, bar, text] = ui.children;
  a.controls = false; a.after(ui);
  const show = () => { const d = Number.isFinite(a.duration) ? a.duration : 0; bar.max = d || 100; bar.value = a.currentTime; bar.style.setProperty('--at', `${d ? (a.currentTime / d) * 100 : 0}%`); text.textContent = d ? `${time(a.currentTime)} of ${time(d)}` : time(a.currentTime); play.ariaLabel = a.paused ? 'Play' : 'Pause'; play.classList.toggle('on', !a.paused); };
  play.onclick = () => (a.paused ? a.play() : a.pause());
  bar.oninput = () => { a.currentTime = Number(bar.value); };
  for (const e of ['timeupdate', 'loadedmetadata', 'play', 'pause', 'ended']) a.addEventListener(e, show);
  a.addEventListener('error', () => { ui.replaceChildren('The recording is not available right now. Try again in a minute.'); });
  show();
};
const wake = () => { $$('[data-share], [data-seek]').forEach((b) => { b.hidden = false; }); $$('audio[controls]').forEach(player); };
wake();
// After a form comes back with a problem, start at the problem.
document.querySelector('[aria-invalid]')?.focus({ preventScroll: true });

// Hold clocks tick between updates.
setInterval(() => $$('[data-count]').forEach((c) => { c.dataset.count = Number(c.dataset.count) + 1; c.textContent = time(c.dataset.count); }), 1000);

// Waiting for the confirming call.
const watch = document.querySelector('[data-watch]');
if (watch) every(1500, async () => { const s = await get(watch.dataset.watch); if (s.go) { location.replace(s.go); return false; } });

// A live report.
const live = document.querySelector('[data-live]');
if (live) {
  let last = '';
  // Holds are long, so a page left open keeps up for two hours.
  const giveUp = Date.now() + 7_200_000;
  every(1500, async () => {
    const d = await get(live.dataset.live);
    if (d.go) { location.replace(`/r/${d.go}`); return false; }
    // Leave the page alone while someone is using what would be replaced.
    const busy = $$('audio', live).some((a) => !a.paused) || !getSelection().isCollapsed;
    if (d.html !== last && !busy) {
      const open = $$('details', live).map((x) => x.open);
      const focus = document.activeElement?.closest?.('[data-live] form')?.getAttribute('action');
      live.innerHTML = d.html;
      $$('details', live).forEach((x, i) => { if (open[i] !== undefined && !d.done) x.open = open[i]; });
      if (focus) live.querySelector(`form[action="${focus}"] button`)?.focus();
      document.title = d.title; last = d.html; wake();
    }
    return !d.settled && Date.now() < giveUp;
  });
}

// The operator's live calls. Transcripts stay on the newest line unless you scroll up.
const desk = document.querySelector('[data-console]');
if (desk) {
  const free = new Set();
  const pin = () => $$('.feed', desk).forEach((f) => { if (!free.has(f.dataset.id)) f.scrollTop = f.scrollHeight; });
  desk.addEventListener('scroll', (ev) => { const f = ev.target; if (f.classList?.contains('feed')) (f.scrollHeight - f.scrollTop - f.clientHeight < 24 ? free.delete(f.dataset.id) : free.add(f.dataset.id)); }, true);
  pin();
  let last = '';
  every(1000, async () => {
    const d = await get(desk.dataset.console);
    if (d.html !== last && !desk.contains(document.activeElement)) {
      const tops = new Map($$('.feed', desk).map((f) => [f.dataset.id, f.scrollTop]));
      desk.innerHTML = last = d.html;
      $$('.feed', desk).forEach((f) => { if (free.has(f.dataset.id)) f.scrollTop = tops.get(f.dataset.id) ?? 0; });
      pin();
    }
    const n = document.getElementById('n'); n.textContent = d.n; n.hidden = !d.n;
    document.getElementById('spent').textContent = d.spent;
    document.getElementById('meter').style.width = `${d.share}%`;
  });
}
