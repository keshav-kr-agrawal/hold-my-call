/** Writes assets/hold.mp3: fifteen seconds of original hold music that loops. No samples, no licence. Needs ffmpeg. */
import { execFileSync } from 'node:child_process';
import { rmSync, writeFileSync } from 'node:fs';

const RATE = 16_000; const SECONDS = 15; const BEAT = SECONDS / 32;
const out = new Float64Array(RATE * SECONDS);
const hz = (midi: number) => 440 * 2 ** ((midi - 69) / 12);

function note(midi: number, beat: number, beats: number, gain: number, bright: number) {
  const from = Math.round(beat * BEAT * RATE); const length = Math.round((beats * BEAT + 0.9) * RATE);
  for (let i = 0; i < length; i++) {
    const t = i / RATE; const w = 2 * Math.PI * hz(midi) * t;
    const env = Math.min(1, t / 0.008) * Math.exp(-t * 2.1) * Math.min(1, (length - i) / (RATE * 0.05));
    out[(from + i) % out.length]! += gain * env * (Math.sin(w) + bright * Math.sin(2 * w) * Math.exp(-t * 3) + bright * 0.4 * Math.sin(4 * w) * Math.exp(-t * 8)); // wraps, so it loops cleanly
  }
}
const chords = [[53, 57, 60, 64], [50, 53, 57, 60], [55, 58, 62, 65], [48, 52, 58, 62], [53, 57, 60, 64], [57, 60, 64, 67], [58, 62, 65, 69], [48, 52, 58, 64]];
const melody: [number, number][][] = [
  [[0, 72], [1.5, 76], [2, 77], [3, 76]], [[0, 74], [2, 72], [3, 69]], [[0, 70], [1, 74], [2, 77], [3.5, 79]], [[0, 76], [2, 74]],
  [[0, 72], [1.5, 76], [2, 77], [3, 81]], [[0, 79], [2, 76], [3, 72]], [[0, 74], [1, 77], [2, 81], [3, 79]], [[0, 76], [1.5, 74], [2.5, 70]],
];
chords.forEach((c, bar) => {
  const b = bar * 4;
  note(c[0]! - 12, b, 2, 0.3, 0.2); note(c[0]! - 5, b + 2, 2, 0.24, 0.2);
  for (const [i, m] of c.entries()) { note(m, b + 0.5 + i * 0.03, 1, 0.11, 0.35); note(m, b + 2.5 + i * 0.03, 1, 0.09, 0.35); }
  for (const [at, m] of melody[bar]!) note(m, b + at, 1, 0.2, 0.3);
});
const peak = out.reduce((p, v) => Math.max(p, Math.abs(v)), 0);
const wav = Buffer.alloc(44 + out.length * 2);
wav.write('RIFF', 0); wav.writeUInt32LE(36 + out.length * 2, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
wav.writeUInt32LE(RATE, 24); wav.writeUInt32LE(RATE * 2, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(out.length * 2, 40);
out.forEach((v, i) => wav.writeInt16LE(Math.round((v / peak) * 0.7 * 32767), 44 + i * 2));
writeFileSync('hold.tmp.wav', wav);
execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', 'hold.tmp.wav', '-b:a', '48k', 'assets/hold.mp3']);
rmSync('hold.tmp.wav');
console.log('assets/hold.mp3 written');
