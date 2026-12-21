# Changes that carry their own undo

Plain functions, with laws, after "A Programming Paradigm for Spatiotemporal Composability" (arXiv:2608.25512). No dependencies.

- `change.ts` (`spatiotemporal-composability/change`): a change to a value, together with the way back. Its laws are in `change.test.mts`.
- `core.ts` (`spatiotemporal-composability/core`): components that say what they need and what they provide, started and stopped in the right order, each taking back exactly what it did. Its laws are in `core.test.mts`.

## The words

- A **key** is a name that a value is bound to, such as `"table"`.
- A **component** says which keys it `needs`, which it `provides`, and its `effect`: the stages it runs when it starts.
- A **stage** is one of four things: `provide` a key, `get` a key, `update` the value at a key, or `use` another component.
- A **fiber** is one running copy of a component. Each has a number for a name.
- The **state** is every fiber there is. It is one value. Nothing is changed in place: each function takes a state and returns the next one.

You do two things to a state. You `reduce` it with a request: insert a component, or retire a fiber. Then you `settle` it, which starts and stops whatever should start and stop.

## An example

Save this beside `core.ts` as `example.mts` and run `node example.mts` (Node 23.6 or later).

```ts
import {
  type Action, type Component, type Op, type State,
  andThen, empty, get, provide, provider, reduce, seq, settle, update, use,
} from "./core.ts";

// An operation on a table: put an entry in. Its undo takes that entry out.
const put = (name: string, value: unknown): Op => (entries) => ({
  value: { ...entries, [name]: value },
  undo: (later) => {
    const { [name]: _, ...others } = later;
    return others;
  },
});

// Two components that each provide one key.
const counter: Component = {
  name: "counter",
  needs: [],
  provides: ["count"],
  effect: seq(provide("count", 7)),
};
const table: Component = {
  name: "table",
  needs: [],
  provides: ["table"],
  effect: seq(provide("table", {})),
};

// One that only uses a key.
const helper: Component = {
  name: "helper",
  needs: ["table"],
  provides: [],
  effect: seq(update("table", put("helper", "here"))),
};

// One that reads the count, writes what it read into the table, then loads
// `helper`.
const writer: Component = {
  name: "writer",
  needs: ["count", "table"],
  provides: [],
  effect: andThen(get("count"), (count) =>
    seq(update("table", put("writer", `count was ${count}`)), use(helper)),
  ),
};

const insert = (s: State, component: Component) =>
  reduce(s, { type: "insert", component });

const show = (label: string, s: State) => {
  console.log(label);
  for (const { component, life, table } of s.fibers.values())
    console.log(`  ${component.name}: ${life.at} ${JSON.stringify(table)}`);
};

// 1. The writer alone has nothing to start against. It waits.
let s = settle(insert(empty, writer));
show("1.", s);

// 2. What it needs arrives. It starts by itself, and loads the helper.
s = settle(insert(insert(s, table), counter));
show("2.", s);

// 3. The counter is retired. The writer and the helper take back what they
//    wrote.
s = settle(reduce(s, { type: "retire", name: provider(s, "count")! }));
show("3.", s);

// 4. A counter arrives again. The writer comes back without being asked.
s = settle(insert(s, counter));
show("4.", s);

// 5. Steps may be taken in any order. Here, always the last one on offer.
const last = (choices: Action[]) => choices[choices.length - 1]!;
const all = insert(insert(insert(empty, writer), table), counter);
show("5.", settle(all, last));
```

It prints:

```
1.
  writer: Inactive {}
2.
  writer: Active {}
  table: Active {"table":{"writer":"count was 7","helper":"here"}}
  counter: Active {"count":7}
  helper: Active {}
3.
  writer: Inactive {}
  table: Active {"table":{}}
4.
  writer: Active {}
  table: Active {"table":{"writer":"count was 7","helper":"here"}}
  counter: Active {"count":7}
  helper: Active {}
5.
  writer: Active {}
  table: Active {"table":{"writer":"count was 7","helper":"here"}}
  counter: Active {"count":7}
  helper: Active {}
```

What to notice:

- Nobody told the writer when to start, stop or start again. You only said what it needs.
- At step 3 the table is left exactly as it was before the writer came. The helper went too, because the writer loaded it.
- Steps 2 and 5 end in the same place, though the steps were taken in a different order.

## What you must do yourself

Some mistakes are refused with an error. Some are not caught at all.

Refused:

- Inserting a second component that provides a key another already does. The insert throws, and nothing is inserted.
- A component touching a key it did not list in `needs` or `provides`.
- A component providing a key it did not list in `provides`, or binding one twice.

The last two are found when the component runs, so it is `settle` that throws. The state you passed in is untouched, and `settle` will throw again until you retire the component at fault.

Not caught. These are yours to keep:

- **Operations that different components perform at one key must commute.** Give each its own entry, as `put` does above with a name of its own. If two components put the same name, or each adds to the end of one list and undoes by dropping the last item, retiring one of them leaves the wrong thing behind. Nothing warns you.
- **An undo must undo.** `update` trusts the `undo` your operation returns.
- **A component must bind every key it lists in `provides`.** Otherwise it counts as started while the components that need the key wait for good.
- **A component must not load itself**, directly or through another. `settle` would never end.
- **Values are yours to keep unchanged.** Return new ones from an operation; do not change the one you were given.

An operation changes a value and nothing else. A timer started or a message sent from inside one is not taken back by anything here.

## Changes (`change.ts`)

`spatiotemporal-composability/change` is the smaller layer from section 3 of the paper: a change takes a value and returns the next value together with its undo.

```ts
import { type Change, at, inOrder } from "spatiotemporal-composability/change";

type Whole = { readonly count: number; readonly table: Readonly<Record<string, string>> };

const add = (n: number): Change<number> => (count) => [count + n, (later) => later - n];
const put = (name: string, value: string): Change<Whole["table"]> => (table) => {
  const replaced = table[name];
  return [
    { ...table, [name]: value },
    (later) => {
      const { [name]: _, ...others } = later;
      return replaced === undefined ? others : { ...others, [name]: replaced };
    },
  ];
};

const step: Change<Whole> = inOrder(at("count", add(2)), at("table", put("a", "one")));
const start: Whole = { count: 3, table: {} };
const [after, undo] = step(start); // { count: 5, table: { a: "one" } }
undo(after); // { count: 3, table: {} }
```

Use `nothing` for a change that does nothing, and `restores(change, value, same)` in tests to check that a change's undo returns what it was given.

## Checks

```sh
npm test
npm run typecheck
npm run build
```
