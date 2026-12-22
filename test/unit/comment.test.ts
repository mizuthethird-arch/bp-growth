import { describe, expect, it } from 'vitest';
import { cleanComment } from '../../src/domain/comment.js';

describe('cleanComment', () => {
  it.each([
    ['trims the ends', '  Muy rico  ', 'Muy rico'],
    ['strips HTML tags', '<b>Muy</b> rico<img src=x onerror=alert(1)>', 'Muy rico'],
    ['strips control characters', 'Muy\u0000 ri\u0007co\u007f', 'Muy rico'],
    ['turns a newline into a space', 'Muy rico\nVolveremos', 'Muy rico Volveremos'],
    ['strips the bidi overrides', '\u202aa\u202bb\u202cc\u202dd\u202ee', 'abcde'],
    ['strips the bidi isolates', '\u2066a\u2067b\u2068c\u2069d', 'abcd'],
    ['keeps accents and emoji', '¡Qué ñam! Está riquísimo 👩‍🍳🐙', '¡Qué ñam! Está riquísimo 👩‍🍳🐙'],
  ])('%s', (_name, value, expected) => {
    expect(cleanComment(value)).toBe(expected);
  });

  it.each([
    ['null', null],
    ['undefined', undefined],
    ['an empty text', ''],
    ['only spaces and newlines', ' \n \r\n '],
    ['only tags', '<p></p>'],
    ['only hidden characters', '\u0000\u202e\u2066'],
  ])('answers null for %s', (_name, value) => {
    expect(cleanComment(value)).toBeNull();
  });
});
