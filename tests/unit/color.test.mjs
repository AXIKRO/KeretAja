import { test } from 'node:test';
import assert from 'node:assert/strict';
import { underWhiteText } from '../../src/lib/color.ts';

const contrastWithWhite = (hex) => {
  const [r, g, b] = [1, 3, 5]
    .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 1.05 / (0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05);
};

test('every line colour becomes readable under white text', () => {
  for (const hex of ['#1F9957', '#1476CB', '#BE6F1D', '#D32287', '#E06B22', '#FFD400']) {
    assert.ok(contrastWithWhite(underWhiteText(hex)) >= 4.5, hex);
  }
});

test('colours that already pass, and non-hex values, are left alone', () => {
  assert.equal(underWhiteText('#0f766e'), '#0f766e');
  assert.equal(underWhiteText('var(--accent-dark)'), 'var(--accent-dark)');
});
