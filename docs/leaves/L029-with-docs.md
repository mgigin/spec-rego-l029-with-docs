# L029-with-docs

`with input as …` and `with data.… as …`: replaced documents, several
modifiers, the merge error. Weight 5, layer lang, parents L007-complete
and L019-virtual-docs.

Registers: node `With`, and intercepts on the `With` literal and on `Ref`
evaluation, so no shared core file changes.

## Shape

- `src/lang/with-docs.js` — the whole leaf. Every modifier's value is read
  in the environment outside the literal, in order, so a replacement never
  feeds another replacement's value (`with input.foo as input` keeps the
  original input). The replacements apply in order under a derived context
  with a fresh rule cache; answers are restored to the outer context, and a
  nested `with` stacks on the outer replacements.

## Evaluation

An `input` replacement is written into the input document: an object keeps
its other keys, an array element is replaced at its index, and a non-object
on the path is replaced by an object holding the rest of the path.

A `data` replacement must shadow base data, rules and package extents
alike, so it is carried in the derived context's `overrides.data`, the list
of `{path, value}` replacements in application order, and a `data` ref read
under that context is answered from the list: the last exact or ancestor
replacement stands in place of the document below it (a mocked rule is
never evaluated), descendant replacements merge into the document at the
read path, and merging into a document that is not an object — a scalar,
array or set in the real data, or an earlier replacement — is
`eval_with_merge_error`, `real and replacement data could not be merged`,
raised on the read that merges. A read no replacement touches goes to the
evaluators below, so rule bodies still run under the replaced documents;
only the extent a merge needs is materialised, under the replaced context,
so a sibling rule in that extent sees the replacement too. A pattern
segment in a ref materialises the document at its ground prefix and walks
it as a value, so iteration sees the merged keys.

A target naming a function or a builtin is L030-with-functions': when its
hook has landed, the replacement is handed to
`hookOf('with-function')(target, value, ctx)` and what it returns is kept
in `overrides.functions`. Until then a builtin target makes the literal
undefined and a function target is replaced as a document, as the seed's
core did.

## Evidence

`examples/L029-with-docs.json`: 50/53 pass on this tree (38/53 on the
base). The three that do not are dependency-bound, none is this leaf's
surface: ex1 needs L024-some-in (the core fallback gives no `some k, v in`
answers), ex18 needs L021-not (`not false` under the core fallback), ex50
needs L027-set-compr and L028-object-compr (still stubs, parse error).
All 2,172 examples: 604 → 617 pass, no file regressing.
`test/L029-with-docs.js` covers the edges around the examples: modifier
order and restoration, values read outside, input paths through
non-objects and array indices, shadowing and merging over extents, a
mocked conflicting rule never evaluated, iteration over a merged document,
the merge error and the reads that do not raise it, and `with` in the
query, under negation and on `every`.
