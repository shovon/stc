# Working in this repo

A library of changes that carry their own undo: plain functions, with laws.

## Scope

- Everything here is generic. No export, type, test, example or comment names or assumes a use for the library.
- Tests and examples use contexts with no meaning of their own: a counter, a table keyed by name, a list.
- Code that puts the library to a use belongs in the project that has the use, not here.
- A new export is the owner's decision. `change.test.mts` and `core.test.mts` pin the lists of exports. Do not add to those lists unasked.

## Shape

- No dependencies, no state, no I/O. Every function is pure and returns new values.
- Each law a function keeps is said in its doc comment and held by a test.
- Where a definition comes from the paper (arXiv:2608.25512), the test names the result it comes from. A copy of the paper's text may be in `notes/`, which is not tracked.
- Public names are words a non-programmer knows.
- No export is named `then`: `await import()` would take the module for a promise.

## Checks

```sh
npm test
npm run typecheck
npm run build
```

The `bunnyhug` skill in `.claude/skills` says how code here is designed. Use it when writing, changing or reviewing code.
