import { describe, expect, it } from 'vitest';
import { addStamp, removeStamp } from '../../src/domain/stamps.js';

describe('addStamp', () => {
  it('adds one stamp below the card size', () => {
    expect(addStamp({ stamps: 3, rewards_available: 0 }, 10)).toEqual({ stamps: 4, rewards_available: 0 });
  });

  it('turns the tenth stamp into one reward and starts again', () => {
    expect(addStamp({ stamps: 9, rewards_available: 1 }, 10)).toEqual({ stamps: 0, rewards_available: 2 });
  });
});

describe('removeStamp', () => {
  it('takes back one stamp', () => {
    expect(removeStamp({ stamps: 4, rewards_available: 1 }, 10)).toEqual({ stamps: 3, rewards_available: 1 });
  });

  it('takes back the unused reward that stamp completed', () => {
    expect(removeStamp({ stamps: 0, rewards_available: 1 }, 10)).toEqual({ stamps: 9, rewards_available: 0 });
  });

  it('changes nothing on an empty card, when the reward was already used', () => {
    expect(removeStamp({ stamps: 0, rewards_available: 0 }, 10)).toEqual({ stamps: 0, rewards_available: 0 });
  });
});
