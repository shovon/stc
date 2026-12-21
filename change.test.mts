import { test } from "node:test";
import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import * as surface from "./change.ts";
import { at, inOrder, nothing, restores, type Change, type Undo } from "./change.ts";

// Three contexts with nothing in common but that they can be changed: a
// counter, a table keyed by name, and a list, where order matters. A whole
// context holds one of each.
type Table = Readonly<Record<string, string>>;
type List = readonly string[];
type Whole = { readonly count: number; readonly table: Table; readonly list: List };

// Changes to the parts.

/** Add to the counter. The undo takes the same amount off, whatever the count is by then. */
const add =
  (n: number): Change<number> =>
  (count) => [count + n, (later) => later - n];

/** Set the counter to zero. The undo puts back the count it replaced: a way back made from where the change began. */
const reset: Change<number> = (count) => [0, () => count];

/** Put an entry in the table. The undo takes that name out again, or puts back the entry it replaced. */
const put =
  (name: string, value: string): Change<Table> =>
  (table) => {
    const replaced = table[name];
    return [
      { ...table, [name]: value },
      (later) => {
        const { [name]: _, ...others } = later;
        return replaced === undefined ? others : { ...others, [name]: replaced };
      },
    ];
  };

/** Add an item to the end of the list. The undo drops the last item, whichever that is by then. */
const push =
  (item: string): Change<List> =>
  (list) => [[...list, item], (later) => later.slice(0, -1)];

/** A change whose undo does not undo it. */
const broken: Change<number> = (count) => [count + 1, (later) => later];

// The same changes, made to a whole context.
const addTwo: Change<Whole> = at("count", add(2));
const zero: Change<Whole> = at("count", reset);
const putA: Change<Whole> = at("table", put("a", "one"));
const putB: Change<Whole> = at("table", put("b", "two"));
const pushX: Change<Whole> = at("list", push("x"));
const pushY: Change<Whole> = at("list", push("y"));

const changes: readonly Change<Whole>[] = [nothing, addTwo, zero, putA, putB, pushX];

const empty: Whole = { count: 0, table: {}, list: [] };
const full: Whole = { count: 3, table: { a: "old" }, list: ["p", "q"] };
const contexts: readonly Whole[] = [empty, full, { count: -1, table: { b: "old", c: "kept" }, list: ["p"] }];

/**
 * Two changes are the same if, from each context here, they reach the same
 * context, and their undos lead the same way from every context here and
 * from the one they reached.
 */
const sameChange = (a: Change<Whole>, b: Change<Whole>): boolean =>
  contexts.every((context) => {
    const [afterA, undoA] = a(context);
    const [afterB, undoB] = b(context);
    return (
      isDeepStrictEqual(afterA, afterB) &&
      [...contexts, afterA].every((later) => isDeepStrictEqual(undoA(later), undoB(later)))
    );
  });

/** Every order the items can be put in. */
const orders = <T,>(items: readonly T[]): readonly (readonly T[])[] =>
  items.length === 0
    ? [[]]
    : items.flatMap((item, i) => orders(items.filter((_, j) => j !== i)).map((rest) => [item, ...rest]));

/** The changes made one at a time from `start`: the context reached, and each change's own undo. */
const made = (start: Whole, steps: readonly Change<Whole>[]): { reached: Whole; undos: readonly Undo<Whole>[] } => {
  const undos: Undo<Whole>[] = [];
  let reached = start;
  for (const step of steps) {
    const [after, undo] = step(reached);
    undos.push(undo);
    reached = after;
  }
  return { reached, undos };
};

test("a change returns the context after it, and leaves the one it was given as it was", () => {
  const before = structuredClone(full);
  const [after, undo] = inOrder(addTwo, putB, pushX)(full);
  assert.deepEqual(after, { count: 5, table: { a: "old", b: "two" }, list: ["p", "q", "x"] });
  assert.deepEqual(full, before);

  const kept = structuredClone(after);
  assert.deepEqual(undo(after), full);
  assert.deepEqual(after, kept);
});

test("the undo of every change here restores, from every context (Definition 8)", () => {
  for (const change of changes)
    for (const context of contexts) assert.ok(restores(change, context, isDeepStrictEqual));
});

test("restores() tells apart a change whose undo does not undo it", () => {
  assert.equal(restores(add(1), 3, Object.is), true);
  assert.equal(restores(broken, 3, Object.is), false);
  // `same` is the caller's: by a looser one, the same undo counts as restoring.
  assert.equal(
    restores(broken, 3, (a, b) => Math.abs(a - b) <= 1),
    true,
  );
});

test("nothing changes nothing, and its undo undoes nothing", () => {
  const [after, undo] = nothing(full);
  assert.equal(after, full);
  assert.equal(undo(empty), empty);
});

test("inOrder() applies its changes first to last, and undoes them last to first", () => {
  const [after, undo] = inOrder(addTwo, zero, pushX)(full);
  assert.deepEqual(after, { ...full, count: 0, list: ["p", "q", "x"] });
  // Last to first is the only order that works here: `zero` puts back the 5
  // it replaced, and only then does `addTwo` take its 2 off.
  assert.deepEqual(undo(after), full);
  // First to last matters too: the other order ends somewhere else.
  assert.equal(inOrder(zero, addTwo)(full)[0].count, 2);
});

test("inOrder() of no changes is nothing, and of one change is that change (Theorem 10)", () => {
  assert.ok(sameChange(inOrder(), nothing));
  for (const a of changes) {
    assert.ok(sameChange(inOrder(a), a));
    assert.ok(sameChange(inOrder(nothing, a), a));
    assert.ok(sameChange(inOrder(a, nothing), a));
  }
});

test("inOrder() comes out the same however its changes are grouped (Theorem 10)", () => {
  for (const a of changes)
    for (const b of changes)
      for (const c of changes) {
        const flat = inOrder(a, b, c);
        assert.ok(sameChange(inOrder(a, inOrder(b, c)), flat));
        assert.ok(sameChange(inOrder(inOrder(a, b), c), flat));
      }
});

test("changes whose undos restore still restore when put in order (Theorem 11)", () => {
  for (const a of changes)
    for (const b of changes)
      for (const c of changes)
        for (const context of contexts) assert.ok(restores(inOrder(a, b, c), context, isDeepStrictEqual));
});

test("undone last first, each undo gives back the context its own change was applied to (Theorem 16)", () => {
  for (const start of contexts) {
    const steps: { before: Whole; undo: Undo<Whole> }[] = [];
    let now = start;
    for (const change of changes) {
      const [after, undo] = change(now);
      steps.push({ before: now, undo });
      now = after;
    }
    for (const { before, undo } of steps.reverse()) {
      now = undo(now);
      assert.deepEqual(now, before);
    }
  }
});

test("at() changes one property and leaves the others as they were, and so does its undo", () => {
  const [after, undo] = addTwo(full);
  assert.equal(after.count, 5);
  assert.equal(after.table, full.table); // the same table, not a copy
  assert.equal(after.list, full.list);

  // Undone later, after another part has moved on.
  const later: Whole = { ...after, list: ["elsewhere"] };
  const undone = undo(later);
  assert.equal(undone.count, 3);
  assert.equal(undone.list, later.list);
  assert.equal(undone.table, later.table);
});

test("at() carries nothing to nothing, and changes in order to changes in order", () => {
  assert.ok(sameChange(at("count", nothing), nothing));
  assert.ok(sameChange(at("count", inOrder(add(2), reset)), inOrder(addTwo, zero)));
  assert.ok(sameChange(at("list", inOrder(push("x"), push("y"))), inOrder(pushX, pushY)));
  assert.ok(sameChange(at("table", inOrder()), nothing));
});

test("changes at different keys can be undone in any order (Theorems 43 and 45)", () => {
  for (const steps of [
    [addTwo, putA, pushX],
    [pushY, zero, putB],
  ])
    for (const start of contexts) {
      const { reached, undos } = made(start, steps);
      for (const order of orders(undos))
        assert.deepEqual(
          order.reduce((now, undo) => undo(now), reached),
          start,
        );
    }
});

test("one of them undone alone leaves what the others would have made without it (Theorem 43)", () => {
  const steps = [zero, putA, pushX];
  for (const start of contexts) {
    const { reached, undos } = made(start, steps);
    for (const [i, undo] of undos.entries()) {
      const without = made(
        start,
        steps.filter((_, j) => j !== i),
      ).reached;
      assert.deepEqual(undo(reached), without);
    }
  }
});

test("changes at one key are independent where each has an entry of its own", () => {
  // Two names in one table. Either may go while the other stays.
  for (const start of contexts) {
    const { reached, undos } = made(start, [putA, putB]);
    const [undoA, undoB] = undos as [Undo<Whole>, Undo<Whole>];
    assert.deepEqual(undoA(reached), putB(start)[0]);
    assert.deepEqual(undoB(reached), putA(start)[0]);
    assert.deepEqual(undoB(undoA(reached)), start);
    assert.deepEqual(undoA(undoB(reached)), start);
  }
});

test("changes at one key are not independent where order matters", () => {
  // Two items on one list. Undoing the first alone drops the second.
  const pushed = made(empty, [pushX, pushY]);
  const [undoX] = pushed.undos as [Undo<Whole>, Undo<Whole>];
  assert.deepEqual(undoX(pushed.reached).list, ["x"]);
  assert.deepEqual(pushY(empty)[0].list, ["y"]); // what it would have had to leave

  // An undo made from where its change began, used out of turn: `zero` puts
  // back the 3 it replaced, and then `addTwo` takes 2 off a count it never added to.
  const counted = made(full, [zero, addTwo]);
  const [undoZero, undoAdd] = counted.undos as [Undo<Whole>, Undo<Whole>];
  assert.equal(undoAdd(undoZero(counted.reached)).count, 1);
  assert.equal(undoZero(undoAdd(counted.reached)).count, 3); // last first, as it should be
});

test("at() takes only a key the context has, and a change to what is kept there", () => {
  // Nothing here fails when run. `npm run typecheck` is what holds these lines.
  // @ts-expect-error the context has no such key
  const noSuchKey: Change<Whole> = at("nope", add(1));
  // @ts-expect-error the list is not a number
  const wrongPart: Change<Whole> = at("list", add(1));
  // @ts-expect-error a change that may return any number is no change to a context that holds only 1
  const tooNarrow: Change<{ readonly count: 1 }> = at("count", add(1));
  assert.equal(typeof noSuchKey, typeof wrongPart);
  assert.equal(typeof tooNarrow, "function");
});

test("the module exports these values and no others", () => {
  // Its two types, Change and Undo, are not values and so are not listed.
  assert.deepEqual(Object.keys(surface).sort(), ["at", "inOrder", "nothing", "restores"]);
  // No export may be named `then`: `await import()` would take the module for a promise.
  assert.equal("then" in surface, false);
});
