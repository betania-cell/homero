/** Vocabulário de acordes, templates harmônicos, nomes e tonalidade. */

const SHARPS = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const FLATS = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];

/**
 * Qualidades de acorde. `penalty` desfavorece levemente acordes mais complexos,
 * para que uma tríade simples não vire "7M" só por causa de harmônicos.
 */
export const QUALITIES = {
  maj: { intervals: [0, 4, 7], penalty: 0, br: '', intl: '' },
  min: { intervals: [0, 3, 7], penalty: 0, br: 'm', intl: 'm' },
  '7': { intervals: [0, 4, 7, 10], penalty: 0.012, br: '7', intl: '7' },
  maj7: { intervals: [0, 4, 7, 11], penalty: 0.012, br: '7M', intl: 'maj7' },
  m7: { intervals: [0, 3, 7, 10], penalty: 0.012, br: 'm7', intl: 'm7' },
  dim: { intervals: [0, 3, 6], penalty: 0.04, br: '°', intl: 'dim' },
  sus4: { intervals: [0, 5, 7], penalty: 0.05, br: 'sus4', intl: 'sus4' },
  '7sus4': { intervals: [0, 5, 7, 10], penalty: 0.05, br: '7sus4', intl: '7sus4' },
};

export const VOCABULARIES = {
  basico: ['maj', 'min'],
  completo: ['maj', 'min', '7', 'maj7', 'm7', 'dim', 'sus4', '7sus4'],
};

/** Perfil de uma nota com seus harmônicos (1..6), dobrado em classes de altura. */
function noteProfile(pc) {
  const v = new Float64Array(12);
  const decay = 0.6;
  for (let h = 1; h <= 6; h++) {
    const offset = Math.round(12 * Math.log2(h)) % 12;
    v[(pc + offset) % 12] += decay ** (h - 1);
  }
  return v;
}

function normalize(v) {
  let s = 0;
  for (let i = 0; i < v.length; i++) s += v[i] * v[i];
  s = Math.sqrt(s) || 1;
  for (let i = 0; i < v.length; i++) v[i] /= s;
  return v;
}

/**
 * Monta a lista de acordes candidatos com seus templates normalizados.
 * O último candidato é sempre "N" (sem acorde / silêncio / ruído).
 */
export function buildCandidates(vocabulary = 'completo') {
  const qualities = VOCABULARIES[vocabulary] ?? VOCABULARIES.completo;
  const list = [];
  for (const q of qualities) {
    const { intervals, penalty } = QUALITIES[q];
    for (let root = 0; root < 12; root++) {
      const t = new Float64Array(12);
      intervals.forEach((iv, idx) => {
        const p = noteProfile((root + iv) % 12);
        const w = idx === 0 ? 1.15 : 1; // fundamental um pouco mais forte
        for (let i = 0; i < 12; i++) t[i] += w * p[i];
      });
      list.push({ root, quality: q, intervals, penalty, template: normalize(t) });
    }
  }
  list.push({ root: -1, quality: 'N', intervals: [], penalty: 0, template: normalize(new Float64Array(12).fill(1)) });
  return list;
}

const FLAT_MAJOR = new Set([5, 10, 3, 8, 1, 6]); // F Bb Eb Ab Db Gb
const FLAT_MINOR = new Set([2, 7, 0, 5, 10, 3]); // Dm Gm Cm Fm Bbm Ebm

/** true se a tonalidade costuma ser escrita com bemóis. */
export function prefersFlats(key) {
  if (!key) return false;
  return key.mode === 'major' ? FLAT_MAJOR.has(key.tonic) : FLAT_MINOR.has(key.tonic);
}

export function noteName(pc, flats = false) {
  return (flats ? FLATS : SHARPS)[((pc % 12) + 12) % 12];
}

/**
 * Nome do acorde. notation: 'br' (C7M, C°) ou 'intl' (Cmaj7, Cdim).
 */
export function chordName(root, quality, bass, { flats = false, notation = 'br' } = {}) {
  if (quality === 'N' || root < 0) return 'N';
  const q = QUALITIES[quality];
  const suffix = notation === 'intl' ? q.intl : q.br;
  let name = noteName(root, flats) + suffix;
  if (bass != null && bass !== root) name += '/' + noteName(bass, flats);
  return name;
}

const MAJOR_PROFILE = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MINOR_PROFILE = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

function correlation(a, b) {
  const n = a.length;
  let ma = 0, mb = 0;
  for (let i = 0; i < n; i++) { ma += a[i]; mb += b[i]; }
  ma /= n; mb /= n;
  let num = 0, da = 0, db = 0;
  for (let i = 0; i < n; i++) {
    const x = a[i] - ma, y = b[i] - mb;
    num += x * y; da += x * x; db += y * y;
  }
  return num / (Math.sqrt(da * db) || 1);
}

/**
 * Estima a tonalidade (Krumhansl-Schmuckler) a partir de um perfil de 12 classes.
 * @returns {{tonic:number, mode:'major'|'minor', score:number}}
 */
export function estimateKey(profile) {
  let best = { tonic: 0, mode: 'major', score: -Infinity };
  for (let tonic = 0; tonic < 12; tonic++) {
    for (const [mode, ref] of [['major', MAJOR_PROFILE], ['minor', MINOR_PROFILE]]) {
      const rotated = profile.map((_, i) => profile[(i + tonic) % 12]);
      const score = correlation(rotated, ref);
      if (score > best.score) best = { tonic, mode, score };
    }
  }
  return best;
}
