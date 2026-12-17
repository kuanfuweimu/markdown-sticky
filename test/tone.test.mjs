import test from 'node:test';
import assert from 'node:assert/strict';
import { palette, clampTone, flipTone } from '../src/tone.js';
test('light/dark switch mirrors the tone and always flips', () => {
  assert.equal(flipTone(0), 100); assert.equal(flipTone(100), 0);
  assert.equal(flipTone(18), 82); assert.equal(flipTone(82), 18); assert.equal(flipTone(6), 94);
  for (let t = 0; t <= 100; t++) assert.notEqual(palette(flipTone(t)).dark, palette(t).dark, 'tone ' + t);
});
test('tone maps white to dark plum and flips ink for dark paper', () => {
  assert.equal(palette(0).vars.paper, 'hsl(0 0% 100%)');
  assert.equal(palette(100).vars.paper, '#20162b');
  assert.equal(palette(30).dark, false);
  assert.equal(palette(70).dark, true);
  assert.equal(palette(undefined).vars.paper, 'hsl(0 0% 100%)');
  assert.equal(clampTone(-5), 0); assert.equal(clampTone(250), 100); assert.equal(clampTone('42.6'), 43);
});

test('plum tones keep readable type and respond to every slider step', () => {
  const luminance = hex => hex.slice(1).match(/../g).map(c => parseInt(c,16)/255)
    .map(c => c <= .04045 ? c/12.92 : ((c+.055)/1.055)**2.4)
    .reduce((s,c,i) => s+c*[.2126,.7152,.0722][i], 0);
  let previous = 1;
  for (let t=56;t<=100;t++) {
    const { paper, bar, surface, ink } = palette(t).vars;
    assert.ok(luminance(paper)<previous);
    previous=luminance(paper);
    for(const bg of [paper,bar,surface]) assert.ok((luminance(ink)+.05)/(luminance(bg)+.05)>4.5);
  }
});
