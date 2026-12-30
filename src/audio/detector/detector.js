import { createFFT } from './fft.js';
import { estimateTempo, snapToBars } from './tempo.js';
import { buildCandidates, chordName, estimateKey, noteName, prefersFlats } from './chords.js';

const TARGET_RATE = 11025;
const FRAME_SIZE = 4096; // ~0,37 s a 11 kHz
const HOP_SIZE = 1024; // ~0,09 s

/** Filtro passa-baixa (sinc janelado) + decimação para ~11 kHz. */
function downsample(input, sampleRate) {
  const factor = Math.max(1, Math.floor(sampleRate / TARGET_RATE));
  if (factor === 1) return { data: Float32Array.from(input), rate: sampleRate };
  const half = 8 * factor;
  const fc = 0.45 / factor;
  const taps = new Float64Array(2 * half + 1);
  let sum = 0;
  for (let k = -half; k <= half; k++) {
    const x = 2 * fc * k;
    const sinc = k === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
    const hamming = 0.54 + 0.46 * Math.cos((Math.PI * k) / half);
    taps[k + half] = 2 * fc * sinc * hamming;
    sum += taps[k + half];
  }
  for (let i = 0; i < taps.length; i++) taps[i] /= sum;

  const outLen = Math.floor(input.length / factor);
  const out = new Float32Array(outLen);
  for (let o = 0; o < outLen; o++) {
    const c = o * factor;
    let acc = 0;
    const start = Math.max(0, c - half);
    const end = Math.min(input.length - 1, c + half);
    for (let i = start; i <= end; i++) acc += input[i] * taps[i - c + half];
    out[o] = acc;
  }
  return { data: out, rate: sampleRate / factor };
}

/** Picos espectrais com interpolação parabólica (frequência e amplitude). */
function findPeaks(mag, rate, n, fMin, fMax) {
  const kMin = Math.max(2, Math.floor((fMin * n) / rate));
  const kMax = Math.min(n / 2 - 2, Math.ceil((fMax * n) / rate));
  let max = 0;
  for (let k = kMin; k <= kMax; k++) if (mag[k] > max) max = mag[k];
  const peaks = [];
  if (max <= 0) return { peaks, max };
  const floor = max * 0.01;
  for (let k = kMin; k <= kMax; k++) {
    const m = mag[k];
    if (m > floor && m > mag[k - 1] && m >= mag[k + 1]) {
      const a = Math.log(mag[k - 1] + 1e-12);
      const b = Math.log(m + 1e-12);
      const c = Math.log(mag[k + 1] + 1e-12);
      const denom = a - 2 * b + c;
      const p = denom === 0 ? 0 : (0.5 * (a - c)) / denom;
      const freq = ((k + p) * rate) / n;
      const amp = Math.exp(b - 0.25 * (a - c) * p);
      peaks.push(freq, amp);
    }
  }
  return { peaks, max };
}

/**
 * Detecta acordes num áudio mono.
 *
 * @param {Float32Array|number[]} samples amostras mono (-1..1)
 * @param {number} sampleRate taxa de amostragem (ex.: 44100)
 * @param {object} [options]
 * @param {'basico'|'completo'} [options.vocabulary='completo'] só maiores/menores, ou também 7, 7M, m7, °, sus4
 * @param {'br'|'intl'} [options.notation='br'] C7M / C° (br) ou Cmaj7 / Cdim (intl)
 * @param {boolean} [options.detectBass=true] indica inversões (ex.: D/F#)
 * @param {number} [options.minDuration=0.5] duração mínima de um acorde, em segundos
 * @param {number} [options.stickiness=0.95] 0..1; maior = menos trocas de acorde
 * @param {boolean} [options.tempo=true] estima o BPM e encaixa os acordes em compassos
 * @param {number} [options.beatsPerBar=4] tempos por compasso
 * @param {number} [options.keyPrior=0] bônus (ex.: 0.03) aos acordes do tom, usando o tom da 1ª passada; desligado por padrão (não melhorou na música real testada)
 * @param {number} [options.bpm] BPM já conhecido (pula a estimativa)
 * @param {number} [options.firstBeat=0] instante (s) de uma batida conhecida, usado junto com bpm
 * @param {number} [options.smoothing=1.0] janela (s) do filtro de mediana; maior ignora mais a melodia
 * @param {(fraction:number)=>void} [options.onProgress]
 */
export function detectChords(samples, sampleRate, options = {}) {
  const {
    vocabulary = 'completo',
    notation = 'br',
    detectBass = true,
    minDuration = 0.5,
    stickiness = 0.95,
    smoothing = 1.0,
    tempo: useTempo = true,
    beatsPerBar = 4,
    bpm: bpmHint,
    firstBeat: firstBeatHint = 0,
    keyPrior = 0,
    key: keyHint = null,
    onProgress,
  } = options;

  const { data, rate } = downsample(samples, sampleRate);
  const n = FRAME_SIZE;
  const hop = HOP_SIZE;
  const frameCount = Math.max(0, Math.floor((data.length - n) / hop) + 1);
  const hopSeconds = hop / rate;
  const duration = samples.length / sampleRate;

  if (frameCount === 0) {
    return { chords: [], key: null, tempo: null, tuning: 0, duration };
  }

  // ---- 1ª passada: espectro, picos e energia de cada quadro ----
  const fft = createFFT(n);
  const window = new Float64Array(n);
  for (let i = 0; i < n; i++) window[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1));
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  const mag = new Float64Array(n / 2);

  const framePeaks = new Array(frameCount);
  const energy = new Float64Array(frameCount);
  let tunSin = 0, tunCos = 0;

  for (let f = 0; f < frameCount; f++) {
    const offset = f * hop;
    let e = 0;
    for (let i = 0; i < n; i++) {
      const s = data[offset + i];
      e += s * s;
      re[i] = s * window[i];
      im[i] = 0;
    }
    energy[f] = Math.sqrt(e / n);
    fft(re, im);
    for (let k = 0; k < n / 2; k++) mag[k] = Math.hypot(re[k], im[k]);
    const { peaks, max } = findPeaks(mag, rate, n, 45, 2400);
    framePeaks[f] = { peaks, max };

    // afinação global: média circular do desvio em cents dos picos fortes
    for (let i = 0; i < peaks.length; i += 2) {
      const freq = peaks[i];
      const amp = peaks[i + 1];
      if (freq < 100 || amp < max * 0.1) continue;
      const midi = 69 + 12 * Math.log2(freq / 440);
      const ang = 2 * Math.PI * (midi - Math.round(midi));
      tunSin += amp * Math.sin(ang);
      tunCos += amp * Math.cos(ang);
    }
    if (onProgress && f % 64 === 0) onProgress(0.7 * (f / frameCount));
  }
  const tuning = Math.atan2(tunSin, tunCos) / (2 * Math.PI); // em semitons, -0,5..0,5

  // ---- 2ª passada: cromagramas (agudo e grave) ----
  const treble = new Array(frameCount);
  const bass = new Array(frameCount);
  for (let f = 0; f < frameCount; f++) {
    const { peaks, max } = framePeaks[f];
    const t = new Float64Array(12);
    const b = new Float64Array(12);
    for (let i = 0; i < peaks.length; i += 2) {
      const freq = peaks[i];
      const amp = peaks[i + 1];
      const midi = 69 + 12 * Math.log2(freq / 440) - tuning;
      const nearest = Math.round(midi);
      const dev = midi - nearest;
      const w = Math.cos(Math.PI * dev) ** 2; // pico afinado pesa mais
      const v = Math.sqrt(amp / max) * w; // compressão suave: harmônico fraco não vira nota
      const pc = ((nearest % 12) + 12) % 12;
      if (freq >= 90 && freq <= 2400) t[pc] += v;
      if (freq >= 55 && freq <= 300) b[pc] += v * (freq < 200 ? 1 : 0.5);
    }
    treble[f] = t;
    bass[f] = b;
  }

  // Filtro de mediana no tempo: notas que duram menos que metade da janela
  // (melodia, notas de passagem, batidas) somem; as do acorde, sustentadas, ficam.
  // A mediana preserva o instante exato das trocas de acorde.
  const medianHalf = Math.max(1, Math.round((smoothing / hopSeconds) / 2));
  const normalizeFrame = (v) => {
    let s = 0;
    for (let i = 0; i < 12; i++) s += v[i] * v[i];
    s = Math.sqrt(s);
    const out = new Float64Array(12);
    if (s > 0) for (let i = 0; i < 12; i++) out[i] = v[i] / s;
    return out;
  };
  const median = (arr) => {
    const normed = arr.map(normalizeFrame);
    const buf = [];
    return normed.map((_, f) => {
      const out = new Float64Array(12);
      const a = Math.max(0, f - medianHalf);
      const b = Math.min(frameCount - 1, f + medianHalf);
      for (let i = 0; i < 12; i++) {
        buf.length = 0;
        for (let g = a; g <= b; g++) buf.push(normed[g][i]);
        buf.sort((x, y) => x - y);
        const m = buf.length >> 1;
        out[i] = buf.length % 2 ? buf[m] : 0.5 * (buf[m - 1] + buf[m]);
      }
      return normalizeFrame(out);
    });
  };
  const chroma = median(treble);
  const bassChroma = median(bass);

  // ---- pontuação de cada acorde candidato por quadro ----
  const candidates = buildCandidates(vocabulary);
  const K = candidates.length;
  const N_INDEX = K - 1;
  // bônus aos acordes do tom (graus diatônicos), quando o tom já é conhecido
  const DIATONIC = {
    major: { 0: ['maj'], 2: ['min', 'm7'], 4: ['min', 'm7'], 5: ['maj'], 7: ['maj', '7'], 9: ['min', 'm7'], 11: ['dim'] },
    minor: { 0: ['min', 'm7'], 3: ['maj'], 5: ['min', 'm7'], 7: ['min', 'm7'], 8: ['maj'], 10: ['maj', '7'] },
  };
  const prior = candidates.map((cand) => {
    if (!keyHint || cand.root < 0 || !keyPrior) return 0;
    const degree = (((cand.root - keyHint.tonic) % 12) + 12) % 12;
    return DIATONIC[keyHint.mode][degree]?.includes(cand.quality) ? keyPrior : 0;
  });
  let maxEnergy = 0;
  for (let f = 0; f < frameCount; f++) if (energy[f] > maxEnergy) maxEnergy = energy[f];
  const silence = maxEnergy * 0.03; // ~ -30 dB

  const scores = new Array(frameCount);
  for (let f = 0; f < frameCount; f++) {
    const c = chroma[f];
    const row = new Float64Array(K);
    let empty = true;
    for (let i = 0; i < 12; i++) if (c[i] > 0) { empty = false; break; }
    for (let k = 0; k < K; k++) {
      const cand = candidates[k];
      let dot = 0;
      for (let i = 0; i < 12; i++) dot += c[i] * cand.template[i];
      row[k] = dot - cand.penalty + prior[k];
    }
    if (empty || energy[f] < silence) row[N_INDEX] = 2; // silêncio
    else row[N_INDEX] = Math.min(row[N_INDEX], 0.75); // ruído "chapado"
    scores[f] = row;
  }

  // ---- Viterbi: escolhe a sequência mais provável, evitando trocas espúrias ----
  const temperature = 0.04;
  const viterbi = (rows, stayProb, temp = temperature) => {
    const len = rows.length;
    const stay = Math.log(Math.min(0.999, Math.max(0.5, stayProb)));
    const change = Math.log((1 - Math.exp(stay)) / (K - 1));
    let prev = new Float64Array(K);
    for (let k = 0; k < K; k++) prev[k] = rows[0][k] / temp;
    const back = new Array(len);
    for (let f = 1; f < len; f++) {
      let bestPrev = 0;
      for (let k = 1; k < K; k++) if (prev[k] > prev[bestPrev]) bestPrev = k;
      const cur = new Float64Array(K);
      const bp = new Int32Array(K);
      for (let k = 0; k < K; k++) {
        const viaStay = prev[k] + stay;
        const viaChange = prev[bestPrev] + change;
        if (viaStay >= viaChange || bestPrev === k) { cur[k] = viaStay; bp[k] = k; }
        else { cur[k] = viaChange; bp[k] = bestPrev; }
        cur[k] += rows[f][k] / temp;
      }
      prev = cur;
      back[f] = bp;
      if (onProgress && f % 256 === 0) onProgress(0.7 + 0.25 * (f / len));
    }
    const out = new Int32Array(len);
    let last = 0;
    for (let k = 1; k < K; k++) if (prev[k] > prev[last]) last = k;
    out[len - 1] = last;
    for (let f = len - 1; f > 0; f--) out[f - 1] = back[f][out[f]];
    return out;
  };

  // ---- andamento: se for confiável, a decisão de troca de acorde é batida a batida ----
  const tempoEst = !useTempo ? null
    : bpmHint > 0
      ? { bpm: bpmHint, confidence: 1, period: 60 / bpmHint, phase: (((firstBeatHint % (60 / bpmHint)) + 60 / bpmHint) % (60 / bpmHint)) }
      : estimateTempo(samples, sampleRate);
  const gridMode = !!tempoEst && tempoEst.confidence >= 0.2;
  const frameTime = (f) => Math.min(duration, f * hopSeconds + (n / rate) / 2 - hopSeconds / 2);
  const frameAt = (t) => (t - (n / rate) / 2 + hopSeconds / 2) / hopSeconds;
  const clampFrame = (f) => Math.max(0, Math.min(frameCount - 1, f));

  let segments = [];
  if (gridMode) {
    const P = tempoEst.period;
    const ph = tempoEst.phase;
    const k0 = ph > P / 2 ? -1 : 0;
    const beatStarts = [];
    for (let k = k0; ph + k * P < duration - 0.3 * P; k++) beatStarts.push(ph + k * P);
    const beatRows = [];
    const buf = [];
    // energia de cada batida no tempo (sem o borrão dos quadros)
    const beatEnergy = beatStarts.map((t0) => {
      const a = Math.max(0, Math.floor((t0 + 0.1 * P) * rate));
      const b = Math.min(data.length, Math.floor((t0 + P) * rate));
      let e = 0;
      for (let i = a; i < b; i++) e += data[i] * data[i];
      return b > a ? Math.sqrt(e / (b - a)) : 0;
    });
    const sortedEnergy = [...beatEnergy].sort((x, y) => x - y);
    const beatSilence = Math.max(silence, 0.15 * sortedEnergy[sortedEnergy.length >> 1]);
    let beatIndex = -1;
    for (const t0 of beatStarts) {
      beatIndex++;
      // só quadros cuja janela de análise cabe (quase toda) dentro da batida
      const L = n / rate;
      let f0 = clampFrame(Math.ceil(frameAt(t0 + L / 2 - 0.05)));
      let f1 = clampFrame(Math.floor(frameAt(t0 + P - L / 2 + 0.05)));
      if (f1 < f0) f0 = f1 = clampFrame(Math.round(frameAt(t0 + Math.min(P, L) / 2 + 0.02)));
      // mediana por nota dentro da batida: uma nota de melodia curta não decide o acorde
      const v = new Float64Array(12);
      for (let i = 0; i < 12; i++) {
        buf.length = 0;
        for (let f = f0; f <= f1; f++) buf.push(normalizeFrame(treble[f])[i]);
        buf.sort((x, y) => x - y);
        v[i] = buf[buf.length >> 1];
      }
      const c = normalizeFrame(v);
      const en = beatEnergy[beatIndex];
      const row = new Float64Array(K);
      let empty = true;
      for (let i = 0; i < 12; i++) if (c[i] > 0) { empty = false; break; }
      // o baixo costuma tocar a fundamental: dá um bônus ao acorde cuja raiz é a nota grave da batida
      const bc = new Float64Array(12);
      for (let f = f0; f <= f1; f++) for (let i = 0; i < 12; i++) bc[i] += bassChroma[f][i];
      const bcn = normalizeFrame(bc);
      for (let k = 0; k < K; k++) {
        let dot = 0;
        for (let i = 0; i < 12; i++) dot += c[i] * candidates[k].template[i];
        row[k] = dot - candidates[k].penalty + prior[k] + (candidates[k].root >= 0 ? 0.15 * bcn[candidates[k].root] : 0);
      }
      if (empty || en < beatSilence) row[N_INDEX] = 2;
      else row[N_INDEX] = Math.min(row[N_INDEX], 0.75);
      beatRows.push(row);
    }
    const bpath = viterbi(beatRows, Math.min(0.9, stickiness - 0.2), 0.03);
    for (let i = 0; i < bpath.length; i++) {
      const sf = clampFrame(Math.round(frameAt(beatStarts[i])));
      const ef = clampFrame(Math.round(frameAt(beatStarts[i] + P)) - 1);
      const lastSeg = segments[segments.length - 1];
      if (lastSeg && lastSeg.k === bpath[i]) lastSeg.endFrame = Math.max(lastSeg.endFrame, ef);
      else segments.push({ k: bpath[i], startFrame: Math.min(sf, ef), endFrame: Math.max(sf, ef) });
    }
    // garante que os trechos não se sobreponham nem deixem buracos de quadros
    for (let i = 1; i < segments.length; i++) {
      segments[i].startFrame = Math.min(segments[i].endFrame, segments[i - 1].endFrame + 1);
    }
    segments[0].startFrame = 0;
    segments[segments.length - 1].endFrame = frameCount - 1;
  } else {
    const path = viterbi(scores, stickiness);
    for (let f = 0; f < frameCount; f++) {
      const k = path[f];
      const lastSeg = segments[segments.length - 1];
      if (lastSeg && lastSeg.k === k) lastSeg.endFrame = f;
      else segments.push({ k, startFrame: f, endFrame: f });
    }
  }

  // remove acordes curtos demais (junta ao vizinho); no modo grade, cada acorde já dura ao menos 1 batida
  const minFrames = Math.max(1, Math.round(minDuration / hopSeconds));
  let changed = true;
  while (!gridMode && changed && segments.length > 1) {
    changed = false;
    for (let i = 0; i < segments.length; i++) {
      const s = segments[i];
      if (s.endFrame - s.startFrame + 1 >= minFrames) continue;
      const left = segments[i - 1];
      const right = segments[i + 1];
      const target = !left ? right : !right ? left
        : (left.endFrame - left.startFrame >= right.endFrame - right.startFrame ? left : right);
      if (target === left) left.endFrame = s.endFrame;
      else right.startFrame = s.startFrame;
      segments.splice(i, 1);
      changed = true;
      break;
    }
    // junta vizinhos iguais
    segments = segments.reduce((acc, s) => {
      const p = acc[acc.length - 1];
      if (p && p.k === s.k) p.endFrame = s.endFrame;
      else acc.push(s);
      return acc;
    }, []);
  }

  // ---- reavalia cada trecho pela média do cromagrama no trecho inteiro ----
  // (notas de passagem pesam pouco na média; o acorde sustentado domina)
  for (const s of segments) {
    if (candidates[s.k].quality === 'N') continue;
    const avg = new Float64Array(12);
    for (let f = s.startFrame; f <= s.endFrame; f++) for (let i = 0; i < 12; i++) avg[i] += chroma[f][i];
    const v = normalizeFrame(avg);
    let best = s.k, bestScore = -Infinity;
    for (let k = 0; k < N_INDEX; k++) {
      let dot = 0;
      for (let i = 0; i < 12; i++) dot += v[i] * candidates[k].template[i];
      const sc = dot - candidates[k].penalty;
      if (sc > bestScore) { bestScore = sc; best = k; }
    }
    s.k = best;
  }
  segments = segments.reduce((acc, s) => {
    const p = acc[acc.length - 1];
    if (p && p.k === s.k) p.endFrame = s.endFrame;
    else acc.push(s);
    return acc;
  }, []);

  // ---- tonalidade (a partir dos acordes, ponderado pela duração) ----
  const keyProfile = new Array(12).fill(0);
  const real = segments.filter((s) => candidates[s.k].quality !== 'N');
  for (const s of real) {
    const cand = candidates[s.k];
    // músicas costumam começar e terminar na tônica: esses acordes pesam mais
    const edge = s === real[0] || s === real[real.length - 1] ? 2 : 1;
    const len = (s.endFrame - s.startFrame + 1) * edge;
    cand.intervals.forEach((iv, idx) => {
      keyProfile[(cand.root + iv) % 12] += len * (idx === 0 ? 2 : 1);
    });
  }
  const hasChords = keyProfile.some((v) => v > 0);
  const keyRaw = hasChords ? estimateKey(keyProfile) : null;
  const flats = prefersFlats(keyRaw);
  const key = keyRaw
    ? {
        tonic: keyRaw.tonic,
        mode: keyRaw.mode,
        name: noteName(keyRaw.tonic, flats) + (keyRaw.mode === 'minor' ? 'm' : ''),
      }
    : null;

  // ---- nomes, baixo (inversões) e confiança ----
  const chords = segments.map((s) => {
    const cand = candidates[s.k];
    let bassPc = null;
    let conf = 0;
    const frames = s.endFrame - s.startFrame + 1;
    for (let f = s.startFrame; f <= s.endFrame; f++) conf += Math.max(0, scores[f][s.k]);
    conf = Math.min(1, conf / frames);

    if (detectBass && cand.quality !== 'N') {
      const avg = new Float64Array(12);
      for (let f = s.startFrame; f <= s.endFrame; f++) for (let i = 0; i < 12; i++) avg[i] += bassChroma[f][i];
      let top = 0;
      for (let i = 1; i < 12; i++) if (avg[i] > avg[top]) top = i;
      const tones = cand.intervals.map((iv) => (cand.root + iv) % 12);
      if (top !== cand.root && tones.includes(top) && avg[top] > 1.3 * avg[cand.root]) bassPc = top;
    }

    return {
      start: round3(frameTime(s.startFrame)),
      end: round3(s.endFrame === frameCount - 1 ? duration : frameTime(s.endFrame + 1)),
      chord: chordName(cand.root, cand.quality, bassPc, { flats, notation }),
      root: cand.root,
      quality: cand.quality,
      bass: bassPc,
      confidence: round3(conf),
    };
  });
  if (chords.length) chords[0].start = 0;

  // ---- compassos ----
  let tempo = null;
  if (tempoEst) {
    const quantized = gridMode && chords.some((c) => c.chord !== 'N');
    let downbeat = 0;
    if (quantized) ({ downbeat } = snapToBars(chords, tempoEst, { beatsPerBar }));
    tempo = { bpm: tempoEst.bpm, confidence: tempoEst.confidence, beatsPerBar, downbeat, firstBeat: round3(tempoEst.phase), quantized };
  }

  // 2ª passada: com o tom conhecido, os acordes do tom ganham um pequeno bônus
  if (keyPrior && !keyHint && keyRaw) {
    return detectChords(samples, sampleRate, { ...options, key: { tonic: keyRaw.tonic, mode: keyRaw.mode } });
  }

  onProgress?.(1);
  return { chords, key, tempo, tuning: round3(tuning * 100) /* cents */, duration: round3(duration) };
}

function round3(x) {
  return Math.round(x * 1000) / 1000;
}

/** Converte um AudioBuffer (Web Audio) em mono. */
export function audioBufferToMono(buffer) {
  const len = buffer.length;
  const out = new Float32Array(len);
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const ch = buffer.getChannelData(c);
    for (let i = 0; i < len; i++) out[i] += ch[i] / buffer.numberOfChannels;
  }
  return out;
}
