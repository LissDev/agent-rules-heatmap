import assert from 'node:assert/strict';
import test from 'node:test';
import { total } from '../src/total.mjs';

test('returns zero for an empty list', () => assert.equal(total([]), 0));
