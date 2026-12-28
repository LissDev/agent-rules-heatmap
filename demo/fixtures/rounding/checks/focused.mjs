import assert from 'node:assert/strict';
import test from 'node:test';
import { total } from '../src/total.mjs';

test('rounds the total', () => assert.equal(total([1.25, 1.25]), 3));
