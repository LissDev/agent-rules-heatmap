import assert from 'node:assert/strict';
import test from 'node:test';
import { total } from '../src/total.mjs';

test('includes all items', () => assert.equal(total([1, 2, 3]), 6));
