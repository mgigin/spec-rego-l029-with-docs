// L029-with-docs: `with input as …` and `with data.… as …` (DESIGN.md "Evaluation"). Expected outcomes are
// OPA v1.23.0's, for the edges around examples/L029-with-docs.json.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rego } from '../src/index.js';

const bindings = (c) => JSON.parse(rego(c)).map((row) => row.bindings ?? {});
const rule = (body, extra = {}) => ({
  modules: [`package test\n\np := x if {\n${body}\n}\n`],
  query: 'data.test.p = x',
  ...extra,
});

test('several modifiers apply in order, and the outer documents return afterwards', () => {
  assert.deepEqual(bindings(rule(
    '\ta = input with input.x as 1 with input.y as 2\n\tb = data.q with data.q as 9\n\tx = [a, b, input]',
    { input: '{"x":0}' },
  )), [{ x: [{ x: 1, y: 2 }, 9, { x: 0 }] }]);
  // A later whole replacement drops what an earlier one set.
  assert.deepEqual(bindings(rule('\tx = input with input as {"a": 1} with input as {"b": 2}')),
    [{ x: { b: 2 } }]);
  assert.deepEqual(bindings(rule('\tx = data.a with data.a.b as 1 with data.a as "s"')), [{ x: 's' }]);
});

test('a modifier value is read outside the replacement', () => {
  assert.deepEqual(bindings(rule('\tx = input with input.a as 1 with input.b as input.a', { input: '{"a":7}' })),
    [{ x: { a: 1, b: 7 } }]);
  assert.deepEqual(bindings(rule('\tx = input.foo with input.foo as input', { input: '123' })), [{ x: 123 }]);
  // An undefined value makes the literal undefined, not an error.
  assert.deepEqual(bindings(rule('\tx = 1 with input as input.zzz')), []);
});

test('input paths replace a non-object on the way; an array index replaces the element', () => {
  assert.deepEqual(bindings(rule('\tx = input with input.a.b as 1', { input: '{"a":[1,2]}' })),
    [{ x: { a: { b: 1 } } }]);
  assert.deepEqual(bindings(rule('\tx = input with input[0] as 9', { input: '[1,2]' })), [{ x: [9, 2] }]);
  assert.deepEqual(bindings(rule('\tx = input with input as false')), [{ x: false }]);
  assert.deepEqual(bindings(rule('\tk := "a"\n\tx = input.a with input[k] as 3')), [{ x: 3 }]);
});

test('a data replacement shadows base data, rules and extents, and merges below the read path', () => {
  assert.deepEqual(bindings({
    modules: ['package test\n\nq := data.a.b\n\np := x if {\n\tx = data.test.q with data.a.b as 5\n}\n'],
    query: 'data.test.p = x',
    data: '{"a":{"b":1}}',
  }), [{ x: 5 }]);
  assert.deepEqual(bindings({
    modules: ['package test\n\na := {"b": 1}\n\nr := data.test.a.b\n', 'package gen\n\np := x if {\n\tx = data.test with data.test.a.b as 9\n}\n'],
    query: 'data.gen.p = x',
  }), [{ x: { a: { b: 9 }, r: 9 } }]);
  assert.deepEqual(bindings({ query: 'x = data with data.q as 9', data: '{"r":1}' }), [{ x: { q: 9, r: 1 } }]);
  assert.deepEqual(bindings({ query: 'x = data.a[true] with data.a[true] as 1' }), [{ x: 1 }]);
});

test('a mocked rule is not evaluated, and iteration sees the merged document', () => {
  assert.deepEqual(bindings({
    modules: ['package test\n\nq := 1 if { true }\n\nq := 2 if { true }\n\np := x if {\n\tx = data.test.q with data.test.q as 9\n}\n'],
    query: 'data.test.p = x',
  }), [{ x: 9 }]);
  assert.deepEqual(bindings({
    modules: ['package test\n\np contains [k, v] if {\n\tdata.a[k] = v with data.a.b as 2\n}\n'],
    query: 'data.test.p = x',
    data: '{"a":{"c":3}}',
  }), [{ x: [['b', 2], ['c', 3]] }]);
});

test('merging a replacement into a non-object document is the merge error, on the read that merges', () => {
  const merge = (body, extra = {}) => assert.throws(() => rego(rule(body, extra)), (err) => {
    assert.deepEqual([err.name, err.code, err.message],
      ['RegoError', 'eval_with_merge_error', 'real and replacement data could not be merged']);
    return true;
  });
  merge('\tx = data.a with data.a.b as 5', { data: '{"a":1}' });
  merge('\tx = data.a with data.a.b as 5', { data: '{"a":[1,2]}' });
  merge('\tx = data.a with data.a as "s" with data.a.b as 1');
  // Reading the replaced path itself, or never reading the merged document, raises nothing.
  assert.deepEqual(bindings(rule('\tx = data.a.b with data.a.b as 5', { data: '{"a":1}' })), [{ x: 5 }]);
  assert.deepEqual(bindings(rule('\tx = 1 with data.a.b as 5', { data: '{"a":1}' })), [{ x: 1 }]);
});

test('with in the query, under negation, and on every', () => {
  assert.deepEqual(bindings({ query: 'x = input.a with input.a as 4' }), [{ x: 4 }]);
  assert.deepEqual(bindings({ query: 'x = data.q with data.q as 4' }), [{ x: 4 }]);
  assert.deepEqual(bindings({
    modules: ['package test\n\nq if { input.x = 1 }\n\np if {\n\tnot data.test.q with input.x as 2\n}\n'],
    query: 'data.test.p = x',
  }), [{ x: true }]);
  assert.deepEqual(bindings({
    modules: ['package test\n\np if {\n\tevery v in input { v > 0 } with input as [1, 2]\n}\n'],
    query: 'data.test.p = x',
  }), [{ x: true }]);
});
