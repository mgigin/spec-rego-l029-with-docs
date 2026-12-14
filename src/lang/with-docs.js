// L029-with-docs: `with input as …` and `with data.… as …`: replaced documents, several modifiers, the merge error.
// Its row is in DESIGN.md "Leaves".
//
// Every modifier's value is read in the environment outside the literal, in order, so a replacement never feeds
// another replacement's value (`with input.foo as input` keeps the original input). The replacements then apply
// in order under a derived context with a fresh rule cache, and the outer context is restored on every answer,
// so a later literal sees the original documents again and a nested `with` stacks on the outer replacements.
//
// An `input` replacement is written into the input document itself: a path through a non-object replaces that
// non-object with an object holding the rest of the path. A `data` replacement cannot be written into the base
// document, because it must also shadow rules and package extents, so the derived context carries it in
// `overrides.data`, the list of `{path, value}` replacements in application order, and a `data` ref read under
// such a context is answered here: an exact or ancestor replacement stands in place of the document below it
// (the mocked rule is never evaluated), a descendant replacement is merged into the document at the read path,
// and merging into a document that is not an object is OPA's merge error. A read no replacement touches, and a
// read of the very document being materialised for a merge, go to the evaluators below this one, so rule bodies
// still run under the replaced documents and only the extent a merge needs is built here.
//
// A target that names a function or a builtin is L030-with-functions': when its hook has landed the replacement
// is handed to it and what it returns is kept in `overrides.functions`; until then a builtin target makes the
// literal undefined and a function target is replaced as a document, as the seed's core did.

import { catalogueEntry } from '../core/catalogue.js';
import { CODES, regoError } from '../core/errors.js';
import { evalLiteral, evaluate, intercept, match } from '../core/eval.js';
import { isInteger, num, toBigInt } from '../core/number.js';
import { defineNode, hookOf } from '../core/registry.js';
import { nodeAt } from '../core/rule-tree.js';
import { arrayOf, equal, isArray, isNumber, isObject, isSet, isString, keyOf, objectOf } from '../core/value.js';
import { valueStep } from '../eval/eval/lookup.js';

const mergeError = () => regoError(CODES.evalWithMerge, 'real and replacement data could not be merged');

// The document `doc` with `value` written at `path`: an object keeps its other keys, an array keeps its other
// elements when the key is an index into it, and anything else on the way is replaced by an object.
function setInInput(doc, path, value) {
  if (path.length === 0) return value;
  const [head, ...rest] = path;
  if (isArray(doc) && isNumber(head) && isInteger(head)) {
    const index = toBigInt(head);
    if (index !== null && index >= 0n && index < BigInt(doc.length)) {
      const items = [...doc];
      items[Number(index)] = setInInput(items[Number(index)], rest, value);
      return arrayOf(items);
    }
  }
  const pairs = isObject(doc) ? doc.entries().filter(([k]) => !equal(k, head)) : [];
  pairs.push([head, setInInput(isObject(doc) ? doc.get(head) : undefined, rest, value)]);
  return objectOf(pairs);
}

// The document `doc` with `value` merged in at `path` below it, for a `data` replacement: the document on the
// way must be an object (or absent), never a scalar, array or set, or the merge fails as OPA's does.
function mergeInto(doc, path, value) {
  if (path.length === 0) return value;
  if (doc !== undefined && !isObject(doc)) throw mergeError();
  const [head, ...rest] = path;
  const pairs = doc === undefined ? [] : doc.entries().filter(([k]) => !equal(k, head));
  pairs.push([head, mergeInto(doc?.get(head), rest, value)]);
  return objectOf(pairs);
}

const isPrefix = (prefix, path) => prefix.length <= path.length
  && prefix.every((key, i) => equal(key, path[i]));

// The value at `path` in the plain document `doc`, or undefined.
function stepInto(doc, path) {
  let value = doc;
  for (const key of path) {
    if (value === undefined) return undefined;
    value = valueStep(value, key);
  }
  return value;
}

const pathId = (path) => path.map(keyOf).join('\n');

// The document at the ground `data` path `keys` under the replacements of `env`'s context, as {doc}, or
// {untouched: true} when no replacement touches it and the read belongs to the evaluators below this one.
function documentAt(keys, env) {
  const { data: replacements, reading } = env.ctx.overrides;
  let base;
  let from = 0;
  replacements.forEach(({ path, value }, i) => {
    if (isPrefix(path, keys)) {
      base = stepInto(value, keys.slice(path.length));
      from = i + 1;
    }
  });
  const below = replacements.slice(from).filter(({ path }) => path.length > keys.length && isPrefix(keys, path));
  if (from === 0) {
    if (below.length === 0) return { untouched: true };
    const ref = {
      kind: 'Ref',
      text: '',
      head: { kind: 'Var', name: 'data', text: 'data' },
      path: keys.map((value) => ({ kind: 'Scalar', value, text: '' })),
    };
    reading.add(pathId(keys));
    try {
      base = evaluate(ref, env)[Symbol.iterator]().next().value?.[0];
    } finally {
      reading.delete(pathId(keys));
    }
  }
  let doc = base;
  for (const { path, value } of below) doc = mergeInto(doc, path.slice(keys.length), value);
  return { doc };
}

// The [key, value] pairs a variable ranges over in `doc`.
function entriesOf(doc) {
  if (isArray(doc)) return doc.map((value, i) => [num(i), value]);
  if (isObject(doc)) return doc.entries();
  if (isSet(doc)) return doc.values().map((value) => [value, value]);
  return [];
}

// Whether `term` holds a variable `env` leaves unbound, so it is a pattern to match rather than a key to read.
function isPattern(term, env) {
  if (term.kind === 'Var') return !env.isBound(term.name);
  if (term.kind === 'ArrayTerm' || term.kind === 'SetTerm') return term.items.some((t) => isPattern(t, env));
  if (term.kind === 'ObjectTerm') return term.entries.flat().some((t) => isPattern(t, env));
  return false;
}

// The [value, env] pairs of the plain document `doc` walked along `path` from `at` on.
function* walkValue(doc, path, at, env) {
  if (doc === undefined) return;
  if (at === path.length) {
    yield [doc, env];
    return;
  }
  const seg = path[at];
  if (isPattern(seg, env)) {
    for (const [key, value] of entriesOf(doc)) {
      for (const e of match(seg, key, env)) yield* walkValue(value, path, at + 1, e);
    }
    return;
  }
  for (const [key, e] of evaluate(seg, env)) {
    yield* walkValue(valueStep(doc, key), path, at + 1, e);
  }
}

// The [value, env] pairs of a `data` ref under a context carrying replacements: ground segments accumulate
// until a pattern segment, where the document at the ground prefix is materialised and walked as a value.
function* evalDataRef(ref, env, next) {
  function* walk(keys, at, e) {
    if (at === ref.path.length || isPattern(ref.path[at], e)) {
      const { doc, untouched } = documentAt(keys, e);
      if (untouched) yield* next();
      else yield* walkValue(doc, ref.path, at, e);
      return;
    }
    for (const [key, e2] of evaluate(ref.path[at], e)) yield* walk([...keys, key], at + 1, e2);
  }
  yield* walk([], 0, env);
}

intercept('node', 'Ref', (ref, env, next) => {
  const overrides = env.ctx.overrides;
  const isData = ref.head.kind === 'Var' && ref.head.name === 'data' && !env.isBound('data');
  if (!isData || overrides?.data === undefined || overrides.data.length === 0) return next();
  const ground = ref.path.every((seg) => seg.kind === 'Scalar');
  if (ground && overrides.reading.has(pathId(ref.path.map((seg) => seg.value)))) return next();
  return evalDataRef(ref, env, next);
});

// The ground keys of a modifier target's path under `env`, each with the env its segment bound: a segment that
// is undefined there gives no key, and so no replacement.
function* targetKeys(path, env, at = 0, keys = []) {
  if (at === path.length) {
    yield [keys, env];
    return;
  }
  for (const [key, e] of evaluate(path[at], env)) yield* targetKeys(path, e, at + 1, [...keys, key]);
}

// The dotted builtin name a target names (`count`, `object.union`), or null when it names no builtin.
function builtinName(target) {
  if (target.head.kind !== 'Var') return null;
  const parts = [target.head.name];
  for (const seg of target.path) {
    if (seg.kind !== 'Scalar' || !isString(seg.value)) return null;
    parts.push(seg.value);
  }
  const name = parts.join('.');
  return catalogueEntry(name) === undefined ? null : name;
}

const hookLanded = () => {
  const hook = hookOf('with-function');
  return hook !== undefined && hook.name !== 'stub' ? hook : null;
};

function overridesOf(ctx, changes) {
  return {
    ...ctx.overrides,
    data: ctx.overrides?.data ?? [],
    reading: ctx.overrides?.reading ?? new Set(),
    ...changes,
  };
}

// The context of `env` with the `data` replacement at `keys` added to the ones it already carries.
function dataContext(env, keys, value) {
  const data = [...(env.ctx.overrides?.data ?? []), { path: keys, value }];
  return env.ctx.derive({ overrides: overridesOf(env.ctx, { data }) });
}

// The context of `env` with one replacement applied, or null when the target names a builtin or another name
// the documents do not hold and L030's hook has not landed to take it.
function replacedContext(env, target, keys, value) {
  const ctx = env.ctx;
  const head = target.head.kind === 'Var' ? target.head.name : null;
  const isFunction = head === 'data' && nodeAt(ctx.program.tree, keys)?.rules?.kind === 'function';
  if (head === 'input') return ctx.derive({ input: setInInput(ctx.input, keys, value) });
  if (head === 'data' && !isFunction) return dataContext(env, keys, value);
  const hook = hookLanded();
  if (hook === null) return head === 'data' ? dataContext(env, keys, value) : null;
  if (head !== 'data' && builtinName(target) === null) return null;
  const functions = hook(target, value, ctx);
  return ctx.derive({ overrides: overridesOf(ctx, { functions }) });
}

// The answers of `literal` with its modifiers applied: each value read outside, in order, then the literal
// itself under the replaced documents, its answers restored to the outer context.
function* evalWith(literal, env) {
  function* apply(mods, e, ctx) {
    if (mods.length === 0) {
      const inner = { ...literal, with: [] };
      for (const e2 of evalLiteral(inner, e.withContext(ctx))) yield e2.withContext(env.ctx);
      return;
    }
    const [{ target, value }, ...rest] = mods;
    for (const [keys, e1] of targetKeys(target.path, e)) {
      for (const [v, e2] of evaluate(value, e1)) {
        const next = replacedContext(e2.withContext(ctx), target, keys, v);
        if (next !== null) yield* apply(rest, e2, next);
      }
    }
  }
  yield* apply(literal.with, env, env.ctx);
}

defineNode('With', evalWith);
intercept('literal', 'With', (literal, env) => evalWith(literal, env));
