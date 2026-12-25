/**
 * Tells music from silence from speech on a forked call. 8 kHz mu-law, 20 ms frames.
 * Speech is full of tiny gaps between syllables; music is not. The share of quiet frames in a
 * window separates the two well enough to label a hold. It is never used to decide who is human.
 */
const DECODE = Int16Array.from({ length: 256 }, (_, i) => {
  const u = ~i & 0xff;
  const magnitude = (((u & 0x0f) << 3) + 0x84) << ((u >> 4) & 7);
  return u & 0x80 ? 0x84 - magnitude : magnitude - 0x84;
});
export type Sound = 'silence' | 'speech' | 'music';

export function frameLevel(mulaw: Uint8Array): number {
  let sum = 0;
  for (const b of mulaw) { const s = DECODE[b]!; sum += s * s; }
  return Math.sqrt(sum / Math.max(1, mulaw.length));
}
export function classifyWindow(levels: number[]): Sound {
  const mean = levels.reduce((a, b) => a + b, 0) / Math.max(1, levels.length);
  if (mean < 90) return 'silence';
  const gaps = levels.filter((l) => l < mean * 0.35).length / levels.length;
  return gaps > 0.2 ? 'speech' : 'music';
}

export class HoldListener {
  private levels: number[] = [];
  private votes: Sound[] = [];
  private current: Sound | null = null;
  constructor(private onChange: (s: Sound) => void) {}
  feed(mulaw: Uint8Array) {
    for (let i = 0; i < mulaw.length; i += 160) this.levels.push(frameLevel(mulaw.subarray(i, i + 160)));
    while (this.levels.length >= 50) {
      this.votes.push(classifyWindow(this.levels.splice(0, 50)));
      if (this.votes.length < 3) continue;
      this.votes = this.votes.slice(-3);
      const [a, b, c] = this.votes; // three seconds must agree before the label changes
      if (a === b && b === c && a !== this.current) { this.current = a!; this.onChange(a!); }
    }
  }
}
