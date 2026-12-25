// Swaps in the live calls once a second. Feeds stay pinned to the newest line unless you scroll up.
const live = document.getElementById('live');
const pinned = new Map();
const pin = () => document.querySelectorAll('.feed').forEach((f) => { if (pinned.get(f.dataset.id) !== false) f.scrollTop = f.scrollHeight; });
live.addEventListener('scroll', (ev) => {
  const f = ev.target;
  if (f.classList?.contains('feed')) pinned.set(f.dataset.id, f.scrollHeight - f.scrollTop - f.clientHeight < 24 ? true : false);
}, true);
pin();
let last = '';
async function tick() {
  try {
    const r = await fetch('/console/live');
    if (r.ok) {
      const d = await r.json();
      const busy = live.contains(document.activeElement);
      if (d.html !== last && !busy) {
        const tops = new Map([...document.querySelectorAll('.feed')].map((f) => [f.dataset.id, f.scrollTop]));
        live.innerHTML = last = d.html;
        document.querySelectorAll('.feed').forEach((f) => { if (pinned.get(f.dataset.id) === false) f.scrollTop = tops.get(f.dataset.id) ?? 0; });
        pin();
      }
      document.getElementById('n').textContent = d.n;
      document.getElementById('spent').textContent = d.spent;
    }
  } catch { /* the next tick will try again */ }
  setTimeout(tick, 1000);
}
tick();
