/**
 * Every timer and timestamp goes through here. In production the scale is 1. The simulator
 * raises it, so a 25 minute hold can be tested in seconds with the real timers and arithmetic.
 */
let scale = 1;
let realStart = Date.now();
let virtualStart = realStart;

export const clock = {
  setScale(next: number) {
    virtualStart = clock.ms();
    realStart = Date.now();
    scale = next;
  },
  /** Jumps ahead. For the simulator, where nobody waits five working days. */
  skip(ms: number) { virtualStart += ms; },
  ms: (): number => virtualStart + (Date.now() - realStart) * scale,
  now: (): Date => new Date(clock.ms()),
  after(ms: number, fn: () => void): NodeJS.Timeout {
    return setTimeout(fn, ms / scale);
  },
  every(ms: number, fn: () => void): NodeJS.Timeout {
    return setInterval(fn, ms / scale);
  },
  sleep: (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms / scale)),
};

/** A named timer that replaces itself, so no caller can leak a second copy. */
export class Timers {
  private map = new Map<string, NodeJS.Timeout>();
  set(name: string, ms: number, fn: () => void) {
    this.clear(name);
    this.map.set(name, clock.after(ms, () => { this.map.delete(name); fn(); }));
  }
  has = (name: string) => this.map.has(name);
  clear(name: string) {
    const t = this.map.get(name);
    if (t) clearTimeout(t);
    this.map.delete(name);
  }
  clearAll() {
    for (const t of this.map.values()) clearTimeout(t);
    this.map.clear();
  }
}
