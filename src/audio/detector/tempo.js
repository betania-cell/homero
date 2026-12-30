/**
 * Andamento (BPM), grade de tempos e compasso.
 * Escrito do zero para este projeto (sem código de terceiros).
 */

const HOP_SECONDS = 0.01; // 10 ms por quadro do envelope de ataques

/** Envelope de ataques: quanto a energia sobe de um quadro para o seguinte. */
function onsetEnvelope(samples, sampleRate) {
  const hop = Math.max(1, Math.round(sampleRate * HOP_SECONDS));
  const n = Math.floor(samples.length / hop);
  const low = new Float64Array(n); // energia total (pega bumbo, baixo, acorde tocado)
  const high = new Float64Array(n); // energia da 1ª diferença (pega chimbal, palhetada)
  for (let i = 0; i < n; i++) {
    const o = i * hop;
    let e = 0;
    let d2 = 0;
    for (let k = 1; k < hop; k++) {
      const x = samples[o + k];
      e += x * x;
      const d = x - samples[o + k - 1];
      d2 += d * d;
    }
    low[i] = Math.log1p(1000 * e);
    high[i] = Math.log1p(1000 * d2);
  }
  const flux = (a) => {
    const out = new Float64Array(n);
    for (let i = 1; i < n; i++) out[i] = Math.max(0, a[i] - a[i - 1]);
    return out;
  };
  const f1 = flux(low);
  const f2 = flux(high);
  const norm = (a) => {
    let s = 0;
    for (let i = 0; i < n; i++) s += a[i];
    s /= n || 1;
    return s || 1;
  };
  const n1 = norm(f1);
  const n2 = norm(f2);
  const mix = (w) => {
    const env = new Float64Array(n);
    for (let i = 0; i < n; i++) env[i] = f1[i] / n1 + w * (f2[i] / n2);
    // suavização leve (tolera ±10 ms de imprecisão)
    const sm = new Float64Array(n);
    for (let i = 0; i < n; i++) sm[i] = 0.5 * env[i] + 0.25 * (env[i - 1] ?? 0) + 0.25 * (env[i + 1] ?? 0);
    return sm;
  };
  // env: para achar o andamento (tudo conta). phase: para achar onde caem as batidas
  // (bumbo, baixo e ataque dos acordes pesam mais que chimbal e palhetada aguda).
  return { env: mix(0.5), phase: mix(0.1) };
}

function at(env, x) {
  const i = Math.floor(x);
  if (i < 0 || i + 1 >= env.length) return 0;
  const f = x - i;
  return env[i] * (1 - f) + env[i + 1] * f;
}

/** Soma do envelope numa grade de batidas (período em quadros, fase em quadros). */
function comb(env, period, phase) {
  let s = 0;
  let count = 0;
  for (let x = phase; x < env.length - 1; x += period) {
    s += at(env, x);
    count++;
  }
  return count ? s / count : 0;
}

/**
 * Estima o andamento e a posição das batidas.
 * @returns {{bpm:number, confidence:number, period:number, phase:number} | null}
 *   period e phase em segundos (a batida k acontece em phase + k * period)
 */
export function estimateTempo(samples, sampleRate, { minBpm = 60, maxBpm = 180 } = {}) {
  const { env, phase: envPhase } = onsetEnvelope(samples, sampleRate);
  const n = env.length;
  if (n < 300) return null; // menos de ~3 s

  let mean = 0;
  for (let i = 0; i < n; i++) mean += env[i];
  mean /= n;
  if (mean <= 0) return null;
  const c = new Float64Array(n);
  for (let i = 0; i < n; i++) c[i] = env[i] - mean;

  // 1) autocorrelação grossa
  const fps = 1 / HOP_SECONDS;
  const lagMin = Math.floor((60 * fps) / maxBpm);
  const lagMax = Math.ceil((60 * fps) / minBpm) * 2 + 2;
  const ac = new Float64Array(lagMax + 2);
  for (let lag = lagMin; lag <= lagMax && lag < n / 2; lag++) {
    let s = 0;
    for (let i = 0; i + lag < n; i++) s += c[i] * c[i + lag];
    ac[lag] = s / (n - lag);
  }
  let zero = 0;
  for (let i = 0; i < n; i++) zero += c[i] * c[i];
  zero /= n;
  if (zero <= 0) return null;

  const prior = (bpm) => Math.exp(-0.5 * (Math.log2(bpm / 115) / 0.9) ** 2);
  let best = { lag: 0, score: -Infinity };
  for (let lag = Math.floor((60 * fps) / maxBpm); lag <= Math.ceil((60 * fps) / minBpm); lag++) {
    const bpm = (60 * fps) / lag;
    const s = (ac[lag] + 0.5 * (ac[lag * 2] ?? 0)) * prior(bpm);
    if (s > best.score) best = { lag, score: s };
  }
  if (!best.lag) return null;
  const bpm0 = (60 * fps) / best.lag;

  // 2) refino: procura andamento e fase que maximizam a soma nas batidas
  let top = { bpm: bpm0, phase: 0, score: -Infinity };
  let sum = 0;
  let cnt = 0;
  for (let bpm = bpm0 * 0.96; bpm <= bpm0 * 1.04; bpm += 0.05) {
    const period = (60 * fps) / bpm;
    for (let phase = 0; phase < period; phase += 0.5) {
      const s = comb(envPhase, period, phase);
      sum += s;
      cnt++;
      if (s > top.score) top = { bpm, phase, score: s };
    }
  }
  let meanPhase = 0;
  for (let i = 0; i < n; i++) meanPhase += envPhase[i];
  meanPhase /= n;
  const ratio = top.score / (meanPhase || 1); // quantas vezes o envelope nas batidas supera a média
  const confidence = Math.max(0, Math.min(1, (ratio - 1) / 2));
  void sum; void cnt;
  return {
    bpm: Math.round(top.bpm * 10) / 10,
    confidence: Math.round(confidence * 1000) / 1000,
    period: (60 / top.bpm),
    phase: (top.phase * HOP_SECONDS) % (60 / top.bpm),
  };
}

/**
 * Encaixa os acordes na grade de batidas e descobre onde começa cada compasso.
 * Altera `chords` no lugar, acrescentando bar, beat, beats e gridStart.
 * @returns {{beatsPerBar:number, downbeat:number}} downbeat = índice da batida (0..beatsPerBar-1) que abre o compasso
 */
export function snapToBars(chords, tempo, { beatsPerBar = 4 } = {}) {
  const { period, phase } = tempo;
  const beatOf = (t) => Math.round((t - phase) / period); // pode ser -1: batida logo antes do início
  const mod = (k) => ((k % beatsPerBar) + beatsPerBar) % beatsPerBar;
  const real = chords.filter((c) => c.chord !== 'N');
  if (!real.length) return { beatsPerBar, downbeat: 0 };

  // Onde começa o compasso? Onde mais acordes trocam em batidas de mesmo "módulo".
  const votes = new Array(beatsPerBar).fill(0);
  real.forEach((c, i) => {
    const k = beatOf(c.start);
    const off = Math.abs(c.start - (phase + k * period)) / period; // 0..0.5
    const w = Math.exp(-((off / 0.25) ** 2)) * (i === 0 ? 1.5 : 1);
    votes[mod(k)] += w;
  });
  let downbeat = 0;
  for (let b = 1; b < beatsPerBar; b++) if (votes[b] > votes[downbeat] + 1e-9) downbeat = b;

  // Encaixa; se dois acordes caem na mesma batida, fica o mais longo.
  const placed = [];
  for (const c of chords) {
    const k = beatOf(c.start);
    const last = placed[placed.length - 1];
    if (last && last.k === k) {
      if (c.end - c.start > last.c.end - last.c.start) placed[placed.length - 1] = { k, c };
    } else placed.push({ k, c });
  }
  const firstK = placed.find((p) => p.c.chord !== 'N')?.k ?? 0;
  const firstBar = Math.floor((firstK - downbeat) / beatsPerBar);
  placed.forEach((p, i) => {
    const barIndex = Math.floor((p.k - downbeat) / beatsPerBar) - firstBar + 1;
    const next = placed[i + 1];
    Object.assign(p.c, {
      bar: Math.max(0, barIndex),
      beat: mod(p.k - downbeat) + 1,
      beats: next ? next.k - p.k : Math.max(1, Math.round((p.c.end - p.c.start) / period)),
      gridStart: Math.max(0, Math.round((phase + p.k * period) * 1000) / 1000),
    });
  });
  const kept = new Set(placed.map((p) => p.c));
  for (let i = chords.length - 1; i >= 0; i--) if (!kept.has(chords[i])) chords.splice(i, 1);
  return { beatsPerBar, downbeat };
}
