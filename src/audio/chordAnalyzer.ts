export type ChordSegment = {
  startSeconds: number;
  chord: string | null;
  confidence: number;
};

export type WavAnalysis = {
  durationSeconds: number;
  sampleRate: number;
  chords: ChordSegment[];
};

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const FRAME_SIZE = 4096;
const SEGMENT_SECONDS = 2;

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

function fft(real: Float64Array, imaginary: Float64Array): void {
  const size = real.length;
  for (let i = 1, j = 0; i < size; i += 1) {
    let bit = size >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [real[i], real[j]] = [real[j], real[i]];
      [imaginary[i], imaginary[j]] = [imaginary[j], imaginary[i]];
    }
  }

  for (let length = 2; length <= size; length <<= 1) {
    const angle = (-2 * Math.PI) / length;
    const stepReal = Math.cos(angle);
    const stepImaginary = Math.sin(angle);
    for (let start = 0; start < size; start += length) {
      let factorReal = 1;
      let factorImaginary = 0;
      const half = length >> 1;
      for (let offset = 0; offset < half; offset += 1) {
        const even = start + offset;
        const odd = even + half;
        const oddReal = real[odd] * factorReal - imaginary[odd] * factorImaginary;
        const oddImaginary = real[odd] * factorImaginary + imaginary[odd] * factorReal;
        real[odd] = real[even] - oddReal;
        imaginary[odd] = imaginary[even] - oddImaginary;
        real[even] += oddReal;
        imaginary[even] += oddImaginary;
        const nextReal = factorReal * stepReal - factorImaginary * stepImaginary;
        factorImaginary = factorReal * stepImaginary + factorImaginary * stepReal;
        factorReal = nextReal;
      }
    }
  }
}

function detectChord(pitchEnergy: number[]): { chord: string | null; confidence: number } {
  const total = pitchEnergy.reduce((sum, value) => sum + value, 0);
  if (total < 1e-8) return { chord: null, confidence: 0 };

  const norm = Math.sqrt(pitchEnergy.reduce((sum, value) => sum + value * value, 0));
  if (!norm) return { chord: null, confidence: 0 };
  const normalized = pitchEnergy.map((value) => value / norm);
  let best = { chord: null as string | null, confidence: 0 };

  for (let root = 0; root < 12; root += 1) {
    for (const quality of ['major', 'minor'] as const) {
      const third = (root + (quality === 'major' ? 4 : 3)) % 12;
      const fifth = (root + 7) % 12;
      const template = Array.from({ length: 12 }, (_, pitch) =>
        pitch === root ? 1 : pitch === third ? 0.8 : pitch === fifth ? 0.65 : 0.12
      );
      const templateNorm = Math.sqrt(template.reduce((sum, value) => sum + value * value, 0));
      const confidence = normalized.reduce((sum, value, pitch) => sum + value * template[pitch], 0) / templateNorm;
      if (confidence > best.confidence) {
        best = {
          chord: `${NOTE_NAMES[root]}${quality === 'minor' ? 'm' : ''}`,
          confidence,
        };
      }
    }
  }

  return best.confidence >= 0.55 ? best : { ...best, chord: null };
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
  const samplesPerSegment = sampleRate * SEGMENT_SECONDS;
  const bytesPerSample = Math.ceil(bitsPerSample / 8);
  const chords: ChordSegment[] = [];

  for (let segmentStart = 0; segmentStart < sampleCount; segmentStart += samplesPerSegment) {
    const start = Math.max(
      0,
      Math.min(segmentStart + Math.floor(samplesPerSegment / 2) - FRAME_SIZE / 2, sampleCount - FRAME_SIZE)
    );

    const real = new Float64Array(FRAME_SIZE);
    const imaginary = new Float64Array(FRAME_SIZE);
    for (let i = 0; i < FRAME_SIZE; i += 1) {
      const frameSample = start + i;
      if (frameSample >= sampleCount) continue;
      let sample = 0;
      for (let channel = 0; channel < channels; channel += 1) {
        const sampleOffset = dataOffset + frameSample * blockAlign + channel * bytesPerSample;
        sample += decodePcmSample(view, sampleOffset, format, bitsPerSample);
      }
      const window = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (FRAME_SIZE - 1));
      real[i] = (sample / channels) * window;
    }

    fft(real, imaginary);
    const pitchEnergy = Array.from({ length: 12 }, () => 0);
    for (let bin = 1; bin < FRAME_SIZE / 2; bin += 1) {
      const frequency = (bin * sampleRate) / FRAME_SIZE;
      if (frequency < 55 || frequency > 1600) continue;
      const midi = Math.round(69 + 12 * Math.log2(frequency / 440));
      const pitchClass = ((midi % 12) + 12) % 12;
      pitchEnergy[pitchClass] += Math.hypot(real[bin], imaginary[bin]);
    }

    const detected = detectChord(pitchEnergy);
    chords.push({
      startSeconds: segmentStart / sampleRate,
      chord: detected.chord,
      confidence: detected.confidence,
    });
  }

  return { durationSeconds, sampleRate, chords };
}
