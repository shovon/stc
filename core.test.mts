import { test } from "node:test";
import assert from "node:assert/strict";
import * as surface from "./core.ts";
import {
  type Action,
  type Component,
  type Effect,
  type Name,
  type Op,
  type State,
  andThen,
  empty,
  enabled,
  get,
  provide,
  provider,
  reduce,
  relied,
  seq,
  settle,
  target,
  update,
  use,
} from "./core.ts";

// Three keys with nothing in common but that they can be changed: a counter,
// a table keyed by name, and a list, where order matters. Each has a
// component that provides it and does nothing else.
const counter: Component = { name: "counter", needs: [], provides: ["count"], effect: seq(provide("count", 0)) };
const table: Component = { name: "table", needs: [], provides: ["table"], effect: seq(provide("table", {})) };
const list: Component = { name: "list", needs: [], provides: ["list"], effect: seq(provide("list", [])) };

// Operations on what those keys hold.

/** Add to the counter. The undo takes the same amount off, whatever the count is by then. */
const add =
  (n: number): Op =>
  (count: number) => ({ value: count + n, undo: (later: number) => later - n });

/** Put an entry in the table. The undo takes that name out again. */
const put =
  (name: string, value: unknown): Op =>
  (entries: Readonly<Record<string, unknown>>) => ({
    value: { ...entries, [name]: value },
    undo: (later: Readonly<Record<string, unknown>>) => {
      const { [name]: _, ...others } = later;
      return others;
    },
  });

/** Add an item to the end of the list. The undo drops the last item, whichever that is by then. The outcome is where the item went. */
const push =
  (item: string): Op =>
  (items: readonly string[]) => ({
    value: [...items, item],
    undo: (later: readonly string[]) => later.slice(0, -1),
    outcome: items.length,
  });

/** A component that needs one key and performs one operation on it. */
const user = (name: string, key: string, op: Op): Component => ({
  name,
  needs: [key],
  provides: [],
  effect: seq(update(key, op)),
});

// Reading and driving a state.

const inserted = (s: State, ...components: readonly Component[]): State =>
  components.reduce((now, component) => reduce(now, { type: "insert", component }), s);

const nameOf = (s: State, component: Component): Name => {
  const found = [...s.fibers].find(([, f]) => f.component === component);
  assert.ok(found, `no fiber of ${component.name}`);
  return found[0];
};

const retired = (s: State, component: Component): State =>
  reduce(s, { type: "retire", name: nameOf(s, component) });

const at = (s: State, component: Component): string => s.fibers.get(nameOf(s, component))!.life.at;

/** What a key is bound to, in whichever fiber's table holds it. */
const bound = (s: State, key: string): unknown =>
  [...s.fibers.values()].find((f) => Object.hasOwn(f.table, key))?.table[key];

/**
 * A state as it can be seen without its names: each fiber under the name of
 * its component. Two states seen the same differ at most in which number
 * each fiber was given.
 */
const seen = (s: State) =>
  Object.fromEntries(
    [...s.fibers.values()].map((f) => [f.component.name, { at: f.life.at, retired: f.retired, table: f.table }]),
  );

/** A source of numbers in [0, 1) that gives the same ones each run. */
const numbers = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const oneOf = <T,>(next: () => number, items: readonly T[]): T => items[Math.floor(next() * items.length)]!;

const anyStep = (next: () => number) => (choices: Action[]) => oneOf(next, choices);

const shuffled = <T,>(next: () => number, items: readonly T[]): T[] => {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
};

/** Settle as `settle` does, keeping each step taken and the state it was taken from. */
const walked = (s: State, pick: (choices: Action[]) => Action) => {
  const steps: { from: State; action: Action }[] = [];
  for (let choices = enabled(s); choices.length > 0; choices = enabled(s)) {
    const action = pick(choices);
    steps.push({ from: s, action });
    s = reduce(s, action);
  }
  return { state: s, steps };
};

const when = (steps: readonly { action: Action }[], type: Action["type"], name: Name): number =>
  steps.findIndex(({ action }) => action.type === type && "name" in action && action.name === name);

/**
 * A family of components that keep what the laws rest on. Each binds a key
 * of its own to one more than the sum of the keys it needs, all of them made
 * before it, so none needs another in a cycle. Each puts an entry of its own
 * in the table and adds to the counter, both of which commute. Some load a
 * child, which puts an entry of its own too. The table and the counter are
 * in the family, and may come and go like the rest.
 */
const family = (next: () => number, count: number): Component[] => {
  const reading = (keys: readonly string[], done: (values: number[]) => Effect, values: number[] = []): Effect =>
    keys.length === 0
      ? done(values)
      : andThen(get(keys[0]!), (value: number) => reading(keys.slice(1), done, [...values, value]));

  const made: Component[] = [table, counter];
  for (let i = 0; i < count; i++) {
    const below: string[] = [];
    for (let j = 0; j < i; j++) if (next() < 0.3) below.push(`k${j}`);
    const child = user(`c${i}.child`, "table", put(`c${i}.child`, i));
    const loads = next() < 0.4;
    made.push({
      name: `c${i}`,
      needs: [...below, "table", "count"],
      provides: [`k${i}`],
      effect: reading(below, (values) => {
        const value = 1 + values.reduce((sum, v) => sum + v, 0);
        return seq(
          provide(`k${i}`, value),
          update("table", put(`c${i}`, value)),
          update("count", add(value)),
          ...(loads ? [use(child)] : []),
        );
      }),
    });
  }
  return made;
};

/** Whether the registry is well formed, as Definition 63 has it. */
const wellFormed = (s: State): boolean =>
  [...s.fibers].every(([n, { parent, component, life }]) => {
    const parentIsThere = parent === null || s.fibers.has(parent);
    const providesAlone = [...s.fibers].every(
      ([m, other]) => m === n || !component.provides.some((key) => other.component.provides.includes(key)),
    );
    const needsAreHeld =
      life.at === "Inactive" ||
      component.needs.every((key) => {
        const held = Object.hasOwn(life.view, key) ? s.fibers.get(life.view[key]!) : undefined;
        return held !== undefined && held.life.at !== "Inactive";
      });
    return parentIsThere && providesAlone && needsAreHeld;
  });

/** Whether every fiber rests where it should: Active against its target, or Inactive without one (Definition 53). */
const quiet = (s: State): boolean =>
  [...s.fibers].every(([n, { component, life }]) => {
    const goal = target(s, n);
    if (life.at === "Inactive") return goal === null;
    return life.at === "Active" && goal !== null && component.needs.every((key) => goal[key] === life.view[key]);
  });

test("a fiber waits for what it needs, starts when it is there, stops when it goes, and comes back with it", () => {
  const writer = user("writer", "table", put("a", "one"));

  // Inserted alone, it has nothing to start against, and nothing is left to do.
  let s = settle(inserted(empty, writer));
  assert.equal(at(s, writer), "Inactive");
  assert.deepEqual(enabled(s), []);
  const alone = seen(s);

  // The table arrives: the writer starts by itself, and its entry is in the table.
  s = settle(inserted(s, table));
  assert.equal(at(s, writer), "Active");
  assert.deepEqual(bound(s, "table"), { a: "one" });

  // The table is retired: the writer takes its entry back and waits again.
  s = settle(retired(s, table));
  assert.deepEqual(seen(s), alone);

  // A new table arrives: the writer comes back without being asked.
  s = settle(inserted(s, table));
  assert.equal(at(s, writer), "Active");
  assert.deepEqual(bound(s, "table"), { a: "one" });
});

test("reduce returns a new state, and leaves the one it was given as it was", () => {
  const start = inserted(empty, table, user("writer", "table", put("a", "one")));
  const before = seen(start);
  const end = settle(start);
  assert.notDeepEqual(seen(end), before);
  assert.deepEqual(seen(start), before);
  assert.equal(empty.fibers.size, 0);
});

test("stages run in order, and a later stage may depend on what an earlier one gave back (Definition 30)", () => {
  const child = user("child", "table", put("child", "here"));
  const parent: Component = {
    name: "parent",
    needs: ["count", "list", "table"],
    provides: [],
    // What `get` reads, where `push` put its item, and the name `use` gave the child.
    effect: andThen(get("count"), (count: number) =>
      andThen(update("list", push("x")), (index: number) =>
        andThen(use(child), (name: Name) => seq(update("table", put("parent", { count, index, name })))),
      ),
    ),
  };
  const s = settle(inserted(empty, counter, list, table, parent));
  assert.deepEqual(bound(s, "table"), { child: "here", parent: { count: 0, index: 0, name: nameOf(s, child) } });
});

test("a component may touch only the keys it declares, and bind only the ones it provides (Definition 55)", () => {
  const providers = settle(inserted(empty, table, counter));
  const refused = (effect: Effect, provides: readonly string[], message: RegExp) => {
    const start = inserted(providers, { name: "stray", needs: ["table"], provides, effect });
    assert.throws(() => settle(start), message);
  };
  refused(seq(get("count")), [], /stray touched "count" without declaring it/);
  refused(seq(update("count", add(1))), [], /stray touched "count" without declaring it/);
  refused(seq(provide("other", 1)), [], /stray does not provide "other"/);
  // A key is bound once (Definition 20), and reading or updating needs it bound.
  refused(seq(provide("other", 1), provide("other", 2)), ["other"], /"other" is already bound/);
  refused(seq(get("other")), ["other"], /"other" is not bound/);
  refused(seq(update("other", add(1))), ["other"], /"other" is not bound/);
});

test("a key has one provider: a second component that provides it is not let in (O-Insert)", () => {
  const second: Component = { ...table, name: "second" };
  const s = inserted(empty, table);
  assert.throws(() => inserted(s, second), /"table" already has a provider/);
  // Once the first is retired and gone, the key is free again.
  assert.equal(at(settle(inserted(settle(retired(s, table)), second)), second), "Active");
});

test("a step is taken only where enabled() lists it", () => {
  const s = inserted(empty, table);
  const name = nameOf(s, table);
  assert.deepEqual(enabled(s), [{ type: "begin", name }]);
  for (const type of ["iter", "finish", "divert", "leave", "unload", "remove"] as const)
    assert.throws(() => reduce(s, { type, name }));
  assert.throws(() => reduce(s, { type: "begin", name: name + 1 }), /no fiber/);
});

test("every step keeps the registry well formed (Theorem 64)", () => {
  const next = numbers(64);
  for (let run = 0; run < 50; run++) {
    const components = family(next, 5);
    let s = empty;
    for (let tick = 0; tick < 80; tick++) {
      const roll = next();
      const absent = components.filter((c) => ![...s.fibers.values()].some((f) => f.component === c));
      const roots = [...s.fibers].filter(([, f]) => f.parent === null && !f.retired);
      const choices = enabled(s);
      if (roll < 0.25 && absent.length > 0) s = inserted(s, oneOf(next, absent));
      else if (roll < 0.4 && roots.length > 0) s = reduce(s, { type: "retire", name: oneOf(next, roots)[0] });
      else if (choices.length > 0) s = reduce(s, oneOf(next, choices));
      assert.ok(wellFormed(s));
    }
  }
});

test("a fiber starts after what it needs is provided, and is unloaded before it is taken away (Theorem 70)", () => {
  const next = numbers(70);
  const writer = user("writer", "table", put("a", "one"));
  for (let run = 0; run < 50; run++) {
    const start = inserted(empty, ...shuffled(next, [writer, table]));
    const [w, t] = [nameOf(start, writer), nameOf(start, table)];

    const up = walked(start, anyStep(next));
    assert.ok(when(up.steps, "finish", t) < when(up.steps, "begin", w));
    assert.equal(provider(up.state, "table"), t);
    assert.deepEqual(target(up.state, w), { table: t });
    assert.equal(relied(up.state, t), true);

    const down = walked(retired(up.state, table), anyStep(next));
    const [leaves, writerGoes, tableGoes] = [
      when(down.steps, "leave", t),
      when(down.steps, "unload", w),
      when(down.steps, "unload", t),
    ];
    assert.ok(leaves < writerGoes && writerGoes < tableGoes);

    // Once the table has left, it provides nothing, yet stays bound, with the
    // writer's entry in it, until the writer has been unloaded.
    const leaving = down.steps[writerGoes]!.from;
    assert.equal(provider(leaving, "table"), null);
    assert.equal(relied(leaving, t), true);
    assert.deepEqual(bound(leaving, "table"), { a: "one" });
    const left = down.steps[tableGoes]!.from;
    assert.equal(relied(left, t), false);
    assert.deepEqual(bound(left, "table"), {});
  }
});

test("a fiber goes on starting only against what it began with; turned aside, it takes back the stages it ran (Theorem 71)", () => {
  const both: Component = {
    name: "both",
    needs: ["table", "count"],
    provides: [],
    effect: seq(update("table", put("a", "one")), update("count", add(5))),
  };
  let s = inserted(settle(inserted(empty, table, counter)), both);
  const [b, c] = [nameOf(s, both), nameOf(s, counter)];

  // The first stage runs. Then the counter leaves, before the second.
  s = reduce(reduce(s, { type: "begin", name: b }), { type: "iter", name: b });
  assert.deepEqual(bound(s, "table"), { a: "one" });
  s = reduce(reduce(s, { type: "retire", name: c }), { type: "leave", name: c });

  // The second stage is not run, and the counter stays bound while `both` is on its way out.
  assert.deepEqual(enabled(s), [{ type: "divert", name: b }]);
  assert.throws(() => reduce(s, { type: "iter", name: b }), /cannot iterate/);
  assert.throws(() => reduce(s, { type: "unload", name: c }), /cannot unload/);

  s = reduce(reduce(s, { type: "divert", name: b }), { type: "unload", name: b });
  assert.deepEqual(bound(s, "table"), {});
  assert.equal(bound(s, "count"), 0);
  assert.equal(at(settle(s), both), "Inactive");
});

test("unloading takes back a fiber's stages newest first (Theorem 16)", () => {
  /** Set the counter to zero. The undo puts back the count it replaced: a way back made from where the operation began. */
  const reset: Op = (count: number) => ({ value: 0, undo: () => count });
  const twice: Component = {
    name: "twice",
    needs: ["count"],
    provides: ["own"],
    effect: seq(update("count", add(2)), update("count", reset), provide("own", 1), update("own", add(1))),
  };
  let s = settle(inserted(empty, counter, user("three", "count", add(3)), twice));
  assert.equal(bound(s, "count"), 0);
  assert.equal(bound(s, "own"), 2);

  // Newest first is the only order that works here: `reset` puts back the 5
  // it replaced, and only then does `add` take its 2 off. And `own` is
  // unbound only after the operation on it is taken back.
  s = settle(retired(s, twice));
  assert.equal(bound(s, "count"), 3);
  assert.deepEqual(Object.keys(seen(s)).sort(), ["counter", "three"]);
});

test("settling ends, with every fiber Active against its target or Inactive without one (Theorem 73)", () => {
  const next = numbers(73);
  for (let run = 0; run < 50; run++) {
    const components = family(next, 6);
    const kept = components.filter(() => next() < 0.8);
    const up = settle(inserted(empty, ...shuffled(next, kept)), anyStep(next));
    assert.deepEqual(enabled(up), []);
    assert.ok(quiet(up));

    const down = settle(retired(up, oneOf(next, kept)), anyStep(next));
    assert.deepEqual(enabled(down), []);
    assert.ok(quiet(down));
  }
});

test("components that need one another never start, and settling still ends (Section 6.5)", () => {
  const one: Component = { name: "one", needs: ["b"], provides: ["a"], effect: seq(provide("a", 1)) };
  const other: Component = { name: "other", needs: ["a"], provides: ["b"], effect: seq(provide("b", 2)) };
  const s = settle(inserted(empty, one, other, table));
  assert.deepEqual([at(s, one), at(s, other), at(s, table)], ["Inactive", "Inactive", "Active"]);
});

test("a child is loaded by its parent, and is retired and gone when the parent unloads (Definition 52)", () => {
  const child = user("child", "table", put("child", "here"));
  const parent: Component = { name: "parent", needs: ["count"], provides: [], effect: seq(use(child)) };
  let s = settle(inserted(empty, table, counter, parent));
  assert.equal(s.fibers.get(nameOf(s, child))!.parent, nameOf(s, parent));
  assert.deepEqual(bound(s, "table"), { child: "here" });

  // The child needs the table, not the counter. It goes because its parent does.
  s = settle(retired(s, counter));
  assert.deepEqual(Object.keys(seen(s)).sort(), ["parent", "table"]);
  assert.deepEqual(bound(s, "table"), {});
});

test("a retired fiber leaves nothing of what it did, and all of what the others did (Corollary 69)", () => {
  const next = numbers(69);
  const users = [
    user("a", "table", put("a", "one")),
    user("b", "table", put("b", "two")),
    user("c", "count", add(3)),
    user("d", "count", add(4)),
  ];
  for (let run = 0; run < 50; run++) {
    const all = settle(inserted(empty, ...shuffled(next, [table, counter, ...users])), anyStep(next));
    const gone = oneOf(next, users);
    const rest = users.filter((u) => u !== gone);
    assert.deepEqual(
      seen(settle(retired(all, gone), anyStep(next))),
      seen(settle(inserted(empty, table, counter, ...rest))),
    );
  }
});

test("where it settles does not depend on which step is taken next (Theorem 80)", () => {
  const next = numbers(80);
  for (let run = 0; run < 100; run++) {
    const start = inserted(empty, ...shuffled(next, family(next, 6)));
    const first = seen(settle(start));
    for (let again = 0; again < 5; again++) assert.deepEqual(seen(settle(start, anyStep(next))), first);
  }
});

test("any history of inserts and retires settles where what is left would from empty (Theorem 80)", () => {
  const next = numbers(81);
  for (let run = 0; run < 100; run++) {
    const components = family(next, 6);
    let s = empty;
    // Inserts and retires arrive while earlier ones are still being acted on.
    for (let tick = 0; tick < 120; tick++) {
      const roll = next();
      const absent = components.filter((c) => ![...s.fibers.values()].some((f) => f.component === c));
      const roots = [...s.fibers].filter(([, f]) => f.parent === null && !f.retired);
      const choices = enabled(s);
      if (roll < 0.2 && absent.length > 0) s = inserted(s, oneOf(next, absent));
      else if (roll < 0.3 && roots.length > 0) s = reduce(s, { type: "retire", name: oneOf(next, roots)[0] });
      else if (choices.length > 0) s = reduce(s, oneOf(next, choices));
    }
    s = settle(s, anyStep(next));
    const left = components.filter((c) => [...s.fibers.values()].some((f) => f.component === c));
    assert.deepEqual(seen(s), seen(settle(inserted(empty, ...left))));
  }
});

test("operations at one key are taken back exactly where each has an entry of its own", () => {
  // Two names in one table. Either may go while the other stays.
  const [a, b] = [user("a", "table", put("a", "one")), user("b", "table", put("b", "two"))];
  const both = settle(inserted(empty, table, a, b));
  assert.deepEqual(bound(settle(retired(both, a)), "table"), { b: "two" });
  assert.deepEqual(bound(settle(retired(both, b)), "table"), { a: "one" });
});

test("operations at one key are not taken back exactly where they do not commute", () => {
  // Nothing here checks that they commute. These are what happens when they do not.

  // Two items on one list. Retiring the first drops the second, and keeps the first.
  const [x, y] = [user("x", "list", push("x")), user("y", "list", push("y"))];
  const pushed = settle(inserted(empty, list, x, y));
  assert.deepEqual(bound(pushed, "list"), ["x", "y"]);
  assert.deepEqual(bound(settle(retired(pushed, x)), "list"), ["x"]);
  assert.deepEqual(bound(settle(inserted(empty, list, y)), "list"), ["y"]); // what it would have had to leave

  // One name put twice. Retiring the first takes the second's entry with it.
  const [first, second] = [user("first", "table", put("a", "one")), user("second", "table", put("a", "two"))];
  const put2 = settle(inserted(empty, table, first, second));
  assert.deepEqual(bound(settle(retired(put2, first)), "table"), {});
  assert.deepEqual(bound(settle(inserted(empty, table, second)), "table"), { a: "two" });
});

test("a key spelled like something every object has is a key like any other", () => {
  const waits: Component = { name: "waits", needs: ["toString"], provides: [], effect: null };
  const gives: Component = { name: "gives", needs: [], provides: ["constructor"], effect: seq(provide("constructor", 1)) };
  const proto: Component = { name: "proto", needs: [], provides: ["__proto__"], effect: seq(provide("__proto__", 2)) };
  const reads: Component = {
    name: "reads",
    needs: ["__proto__", "table"],
    provides: [],
    effect: andThen(get("__proto__"), (v: number) => seq(update("table", put("seen", v)))),
  };
  const s = settle(inserted(empty, table, waits, gives, proto, reads));
  assert.equal(at(s, waits), "Inactive");
  assert.equal(at(s, gives), "Active");
  assert.equal(provider(s, "constructor"), nameOf(s, gives));
  assert.equal(at(s, reads), "Active");
  assert.deepEqual(bound(s, "table"), { seen: 2 });
});

test("no effect has a `then`: await would take it for a promise", async () => {
  const effects = [seq(provide("table", {})), andThen(get("count"), () => null), ...family(numbers(1), 3).map((c) => c.effect)];
  for (let effect of effects)
    for (; effect !== null; effect = effect.next(0)) assert.equal("then" in effect, false);
  // So an effect comes through a promise as itself.
  const effect = seq(provide("table", {}));
  assert.equal(await Promise.resolve(effect), effect);
});

test("the module exports these values and no others", () => {
  // Its types are not values and so are not listed.
  assert.deepEqual(Object.keys(surface).sort(), [
    "andThen",
    "empty",
    "enabled",
    "get",
    "provide",
    "provider",
    "reduce",
    "relied",
    "seq",
    "settle",
    "target",
    "update",
    "use",
  ]);
  // No export may be named `then`: `await import()` would take the module for a promise.
  assert.equal("then" in surface, false);
});
