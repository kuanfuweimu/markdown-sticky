import test from 'node:test';
import assert from 'node:assert/strict';
import { palette, clampTone, flipTone } from '../src/tone.js';
test('light/dark switch mirrors the tone and always flips', () => {
  assert.equal(flipTone(0), 100); assert.equal(flipTone(100), 0);
  assert.equal(flipTone(18), 82); assert.equal(flipTone(82), 18); assert.equal(flipTone(6), 94);
  for (let t = 0; t <= 100; t++) assert.notEqual(palette(flipTone(t)).dark, palette(t).dark, 'tone ' + t);
});
test('tone maps white to black and flips ink for dark paper', () => {
  assert.equal(palette(0).vars.paper, 'hsl(0 0% 100%)');
  assert.equal(palette(100).vars.paper, 'hsl(0 0% 0%)');
  assert.equal(palette(30).dark, false);
  assert.equal(palette(70).dark, true);
  assert.equal(palette(undefined).vars.paper, 'hsl(0 0% 100%)');
  assert.equal(clampTone(-5), 0); assert.equal(clampTone(250), 100); assert.equal(clampTone('42.6'), 43);
});

test('所有深色便签保持灰阶 / Dark notes stay neutral at every tone', () => {
  for (let tone = 56; tone <= 100; tone++) {
    const { paper, bar, surface, ink } = palette(tone).vars;
    assert.equal(paper, 'hsl(0 0% ' + (100 - tone) + '%)');
    assert.equal(bar, 'hsl(0 0% ' + (105 - tone) + '%)');
    assert.equal(surface, 'hsl(0 0% ' + (108 - tone) + '%)');
    assert.equal(ink, '#f2f2f2');
  }
});
