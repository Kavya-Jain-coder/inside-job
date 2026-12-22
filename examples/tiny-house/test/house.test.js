import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canStay, priceOfStay } from '../lib/house.js';

test('a short stay in spring has the normal price', () => {
  assert.equal(priceOfStay(2, 1, 3), 160);
});

test('a night in summer costs more', () => {
  assert.equal(priceOfStay(3, 1, 7), 330);
});

test('a full house pays more, and a long stay pays less', () => {
  assert.equal(priceOfStay(10, 4, 3), 850);
});

test('one guest without a pet can stay', () => {
  assert.equal(canStay(1, 0), true);
});

test('nobody, a crowd and a zoo cannot stay', () => {
  assert.equal(canStay(0, 0), false);
  assert.equal(canStay(9, 0), false);
  assert.equal(canStay(2, 5), false);
});
