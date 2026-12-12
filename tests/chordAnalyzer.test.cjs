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

test('keeps silence unclassified', () => {
  const analysis = analyzePcmWav(createWav(new Array(44100).fill(0)));
  assert.equal(analysis.chords[0].chord, null);
});

test('rejects invalid WAV input', () => {
  assert.throws(() => analyzePcmWav(new ArrayBuffer(16)), /WAV RIFF válido/);
});
