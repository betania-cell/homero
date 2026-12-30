const assert = require('node:assert/strict');
const { test } = require('node:test');
const { analyzePcmWav } = require('../node_modules/.cache/homero-tests/chordAnalyzer.js');

function createWav(samples, sampleRate = 44100) {
  const data = Buffer.alloc(samples.length * 2);
  samples.forEach((sample, index) => data.writeInt16LE(Math.round(sample * 32767), index * 2));
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(data.length, 40);
  const wav = Buffer.concat([header, data]);
  return wav.buffer.slice(wav.byteOffset, wav.byteOffset + wav.byteLength);
}

test('detects a synthetic C-major chord from PCM WAV', () => {
  const sampleRate = 44100;
  const samples = Array.from({ length: sampleRate * 2 }, (_, index) => {
    const time = index / sampleRate;
    return (
      Math.sin(2 * Math.PI * 261.63 * time) +
      Math.sin(2 * Math.PI * 329.63 * time) +
      Math.sin(2 * Math.PI * 392 * time)
    ) / 3;
  });

  const analysis = analyzePcmWav(createWav(samples, sampleRate));
  assert.equal(analysis.durationSeconds, 2);
  assert.equal(analysis.chords[0].chord, 'C');
  assert.ok(analysis.chords[0].confidence > 0.8);
});

function chordSamples(progression, sampleRate = 22050, secondsEach = 2) {
  // progression: lista de listas de frequências (Hz); cada nota com 4 harmônicos
  const out = [];
  for (const freqs of progression) {
    for (let i = 0; i < sampleRate * secondsEach; i += 1) {
      const t = i / sampleRate;
      let v = 0;
      for (const f of freqs) for (let h = 1; h <= 4; h += 1) v += Math.sin(2 * Math.PI * f * h * t) / h;
      out.push(v / (freqs.length * 2));
    }
  }
  return out;
}

const hz = (midi) => 440 * 2 ** ((midi - 69) / 12);

test('detects seventh chords instead of simplifying them', () => {
  // G7 (G2 baixo + G3 B3 D4 F4) -> C (C2 + C3 E3 G3) -> G7 -> C
  const g7 = [43, 55, 59, 62, 65].map(hz);
  const c = [36, 48, 52, 55].map(hz);
  const analysis = analyzePcmWav(createWav(chordSamples([g7, c, g7, c]), 22050));
  assert.deepEqual(analysis.chords.map((s) => s.chord), ['G7', 'C', 'G7', 'C']);
  assert.equal(analysis.key, 'C');
});

test('reports the bass of an inversion (D/F#)', () => {
  const g = [43, 55, 59, 62].map(hz);
  const dOverFSharp = [42, 50, 54, 57].map(hz); // F#2 no baixo + D3 F#3 A3
  const analysis = analyzePcmWav(createWav(chordSamples([g, dOverFSharp, g, dOverFSharp]), 22050));
  assert.ok(analysis.chords.some((s) => s.chord === 'D/F#'), analysis.chords.map((s) => s.chord).join(' '));
});

test('estimates BPM and places chords in bars', () => {
  const sampleRate = 22050;
  const beat = 0.5; // 120 BPM, um acorde por compasso (2 s)
  const g = [43, 55, 59, 62].map(hz);
  const c = [36, 48, 52, 55].map(hz);
  const out = chordSamples([g, c, g, c, g, c], sampleRate, 2);
  // bumbo em cada batida
  for (let t = 0; t < out.length / sampleRate - 0.25; t += beat) {
    for (let i = 0; i < 0.2 * sampleRate; i += 1) {
      out[Math.floor(t * sampleRate) + i] += 0.5 * Math.sin(2 * Math.PI * (50 + 70 * Math.exp(-i / (0.03 * sampleRate))) * (i / sampleRate)) * Math.exp(-i / (0.06 * sampleRate));
    }
  }
  let peak = 0;
  for (const v of out) peak = Math.max(peak, Math.abs(v));
  const analysis = analyzePcmWav(createWav(out.map((v) => v / peak * 0.9), sampleRate));
  assert.ok(analysis.bpm !== null && Math.abs(analysis.bpm - 120) <= 2, String(analysis.bpm));
  const real = analysis.chords.filter((s) => s.chord);
  assert.deepEqual(real.slice(0, 4).map((s) => [s.bar, s.beat]), [[1, 1], [2, 1], [3, 1], [4, 1]]);
});

test('keeps silence unclassified', () => {
  const analysis = analyzePcmWav(createWav(new Array(44100).fill(0)));
  assert.equal(analysis.chords[0].chord, null);
});

test('rejects invalid WAV input', () => {
  assert.throws(() => analyzePcmWav(new ArrayBuffer(16)), /WAV RIFF válido/);
});
