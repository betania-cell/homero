import { detectChords } from './detector/detector.js';

export type ChordSegment = {
  startSeconds: number;
  chord: string | null;
  confidence: number;
  /** Compasso (1, 2, 3…) e tempo dentro do compasso (1–4); só quando o andamento é confiável. */
  bar?: number;
  beat?: number;
};

export type WavAnalysis = {
  durationSeconds: number;
  sampleRate: number;
  /** Tonalidade estimada (ex.: "G", "Am"), ou null se não houver acordes. */
  key: string | null;
  /** Andamento estimado em BPM, ou null se não for confiável. */
  bpm: number | null;
  chords: ChordSegment[];
};

function readFourCC(view: DataView, offset: number): string {
  return String.fromCharCode(
    view.getUint8(offset),
    view.getUint8(offset + 1),
    view.getUint8(offset + 2),
    view.getUint8(offset + 3)
  );
}

function decodePcmSample(view: DataView, offset: number, format: number, bits: number): number {
  if (format === 3 && bits === 32) return view.getFloat32(offset, true);
  if (format !== 1) throw new Error('O WAV deve usar PCM ou ponto flutuante de 32 bits.');

  if (bits === 8) return (view.getUint8(offset) - 128) / 128;
  if (bits === 16) return view.getInt16(offset, true) / 32768;
  if (bits === 24) {
    let value = view.getUint8(offset) | (view.getUint8(offset + 1) << 8) | (view.getUint8(offset + 2) << 16);
    if (value & 0x800000) value |= 0xff000000;
    return value / 8388608;
  }
  if (bits === 32) return view.getInt32(offset, true) / 2147483648;
  throw new Error(`WAV PCM de ${bits} bits não é suportado.`);
}

export function analyzePcmWav(buffer: ArrayBuffer): WavAnalysis {
  const view = new DataView(buffer);
  if (view.byteLength < 44 || readFourCC(view, 0) !== 'RIFF' || readFourCC(view, 8) !== 'WAVE') {
    throw new Error('O arquivo não é um WAV RIFF válido.');
  }

  let format = 0;
  let channels = 0;
  let sampleRate = 0;
  let bitsPerSample = 0;
  let blockAlign = 0;
  let dataOffset = -1;
  let dataLength = 0;

  for (let offset = 12; offset + 8 <= view.byteLength;) {
    const chunkName = readFourCC(view, offset);
    const chunkLength = view.getUint32(offset + 4, true);
    const chunkStart = offset + 8;
    const chunkEnd = chunkStart + chunkLength;
    if (chunkEnd > view.byteLength) throw new Error('O arquivo WAV está incompleto ou corrompido.');

    if (chunkName === 'fmt ' && chunkLength >= 16) {
      format = view.getUint16(chunkStart, true);
      channels = view.getUint16(chunkStart + 2, true);
      sampleRate = view.getUint32(chunkStart + 4, true);
      blockAlign = view.getUint16(chunkStart + 12, true);
      bitsPerSample = view.getUint16(chunkStart + 14, true);
    } else if (chunkName === 'data') {
      dataOffset = chunkStart;
      dataLength = chunkLength;
    }

    offset = chunkEnd + (chunkLength % 2);
  }

  if (dataOffset < 0 || !sampleRate || !channels || !blockAlign || !bitsPerSample) {
    throw new Error('O WAV não contém dados de áudio PCM válidos.');
  }
  if (channels > 8 || blockAlign < channels * Math.ceil(bitsPerSample / 8)) {
    throw new Error('O formato de canais do WAV não é suportado.');
  }
  if (![1, 3].includes(format) || (format === 3 && bitsPerSample !== 32)) {
    throw new Error('Compatível com WAV PCM ou ponto flutuante de 32 bits.');
  }
  if (dataLength < blockAlign) throw new Error('O WAV não contém amostras de áudio.');

  const sampleCount = Math.floor(dataLength / blockAlign);
  const durationSeconds = sampleCount / sampleRate;
  const bytesPerSample = Math.ceil(bitsPerSample / 8);

  // Mistura os canais em mono para o detector.
  const mono = new Float32Array(sampleCount);
  for (let frame = 0; frame < sampleCount; frame += 1) {
    let sample = 0;
    for (let channel = 0; channel < channels; channel += 1) {
      sample += decodePcmSample(view, dataOffset + frame * blockAlign + channel * bytesPerSample, format, bitsPerSample);
    }
    mono[frame] = sample / channels;
  }

  const result = detectChords(mono, sampleRate, { vocabulary: 'completo', notation: 'br' });
  type Timed = { bar?: number; beat?: number }; // campos extras do detector (JavaScript)
  const chords: ChordSegment[] = (result.chords as Array<(typeof result.chords)[number] & Timed>).map((segment) => ({
    startSeconds: segment.start,
    chord: segment.chord === 'N' ? null : segment.chord,
    confidence: segment.confidence,
    ...(segment.bar != null ? { bar: segment.bar, beat: segment.beat } : {}),
  }));

  const tempo = result.tempo as { bpm?: number; quantized: boolean } | null;
  const bpm = tempo && tempo.quantized && tempo.bpm ? Math.round(tempo.bpm) : null;
  return { durationSeconds, sampleRate, key: result.key ? result.key.name : null, bpm, chords };
}
