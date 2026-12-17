import plum from './plum.cjs';
export const clampTone = t => Math.max(0, Math.min(100, Math.round(Number(t) || 0)));
// Light/dark switch: mirror the tone so the shade carries over (Mist 6 ↔ 94, Silver 18 ↔ Violet 82).
// Mid tones whose mirror would land on the same side jump to pure white or black so the switch always flips.
export function flipTone(tone) {
  const t = clampTone(tone), dark = palette(t).dark, next = 100 - t;
  return palette(next).dark !== dark ? next : dark ? 0 : 100;
}
// Tone 0 is white paper, 100 is dark plum. Ink flips to light once the paper is dark enough to keep contrast.
export function palette(tone) {
  const l = 100 - clampTone(tone), dark = l < 45, tint = '0 0 0';
  if (dark) {
    const level = 100 - l;
    return { dark, vars: {
      paper: plum(level), bar: plum(level, 7), surface: plum(level, 14), ink: '#f6effc', tint: '242 222 255',
      line: 'rgb(233 211 255 / .15)', hover: 'rgb(229 202 255 / .08)', press: 'rgb(229 202 255 / .15)',
      muted: 'rgb(242 227 255 / .76)',
    } };
  }
  const gray = v => `hsl(0 0% ${Math.max(0, Math.min(100, v))}%)`;
  return { dark, vars: {
    paper: gray(l), bar: gray(l - 5), surface: gray(l + 3), ink: '#141414', tint,
    line: `rgb(${tint} / .1)`, hover: `rgb(${tint} / .07)`, press: `rgb(${tint} / .13)`, muted: 'rgb(20 20 20 / .55)',
  } };
}
