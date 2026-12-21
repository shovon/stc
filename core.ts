// No dependencies. The calculus of section 4 of "A Programming Paradigm for
// Spatiotemporal Composability" (arXiv:2608.25512) as plain data and pure
// functions.
//
// All runtime state is one `State` value. Every function takes a State and
// returns the next one. Nothing here is a class, a singleton, or mutated.
//
// The laws are kept by the tests, each named for the result it comes from.
// They are the paper's, and so are what they rest on, which nothing here
// checks: a component binds every key it says it provides, no component
// loads itself without end, and the operations that different components
// perform at one key commute.

export type Key = string;
export type Name = number;
export type Table = Readonly<Record<Key, unknown>>;
/** For each key a fiber needs: which fiber it resolved that key to. */
export type View = Readonly<Record<Key, Name>>;

// ───────────────────────── What a component may do ─────────────────────────
// A component's effect is a description, not a function over State. The
// reducer interprets it, so a component cannot touch anything it did not
// declare (the paper's "context-mediated" discipline, Definitions 30 and 56).

/** An operation on the value bound at one key (Definition 29). */
export type Op = (value: any) => {
  value: unknown;
  undo: (current: any) => unknown;
  outcome?: unknown;
};

export type Stage =
  | { do: "provide"; key: Key; value: unknown } // bind a key this component provides
  | { do: "get"; key: Key } //                     read a declared key
  | { do: "update"; key: Key; op: Op } //          change the value at a declared key
  | { do: "use"; component: Component }; //        instantiate a child component

/**
 * A sequence of stages where each next stage may depend on the last outcome.
 *
 * The rest is held under `next`, never `then`: `await` would take an effect
 * with a `then` for a promise.
 */
export type Effect = null | { stage: Stage; next: (outcome: any) => Effect };

export type Component = {
  name: string;
  needs: readonly Key[];
  provides: readonly Key[];
  effect: Effect;
};

// Small constructors so components read as a list of steps.
export const provide = (key: Key, value: unknown): Stage => ({ do: "provide", key, value });
export const get = (key: Key): Stage => ({ do: "get", key });
export const update = (key: Key, op: Op): Stage => ({ do: "update", key, op });
export const use = (component: Component): Stage => ({ do: "use", component });
export const andThen = (stage: Stage, next: (outcome: any) => Effect): Effect => ({ stage, next });
export const seq = (...stages: Stage[]): Effect =>
  stages.reduceRight<Effect>((rest, stage) => ({ stage, next: () => rest }), null);

// ───────────────────────────────── State ───────────────────────────────────

/** How to take back one stage. Newest first on the stack, so undo is LIFO. */
export type Undo =
  | { undo: "unprovide"; key: Key }
  | { undo: "restore"; owner: Name; key: Key; with: (current: any) => unknown }
  | { undo: "retire"; child: Name };

export type Life =
  | { at: "Inactive" }
  | { at: "Reloading"; rest: Effect; undos: readonly Undo[]; view: View }
  | { at: "Active"; undos: readonly Undo[]; view: View }
  | { at: "Unloading"; undos: readonly Undo[]; view: View };

export type Fiber = {
  component: Component;
  parent: Name | null;
  table: Table; //     the bindings this fiber has written
  retired: boolean; // someone asked for it to stop existing
  life: Life;
};

export type State = {
  fibers: ReadonlyMap<Name, Fiber>;
  nextName: Name;
};

export const empty: State = { fibers: new Map(), nextName: 1 };

// ─────────────────────── Selectors (derived, never stored) ─────────────────

const fiber = (s: State, n: Name): Fiber => {
  const f = s.fibers.get(n);
  if (!f) throw new Error(`no fiber ${n}`);
  return f;
};

/** The Active fiber currently providing `key`, if any. */
export const provider = (s: State, key: Key): Name | null => {
  for (const [n, f] of s.fibers) if (f.life.at === "Active" && Object.hasOwn(f.table, key)) return n;
  return null;
};

/** What `n` should be running against right now; null means "should not run". */
export const target = (s: State, n: Name): View | null => {
  const f = fiber(s, n);
  if (f.retired) return null;
  const entries: [Key, Name][] = [];
  for (const key of f.component.needs) {
    const p = provider(s, key);
    if (p === null) return null;
    entries.push([key, p]);
  }
  return Object.fromEntries(entries);
};

/** Some other fiber still holds a view that points at `n`. */
export const relied = (s: State, n: Name): boolean =>
  [...s.fibers].some(
    ([m, f]) => m !== n && f.life.at !== "Inactive" && Object.values(f.life.view).includes(n),
  );

const onTarget = (s: State, n: Name, view: View): boolean => {
  const t = target(s, n);
  return t !== null && fiber(s, n).component.needs.every((k) => t[k] === view[k]);
};

const removable = (s: State, n: Name): boolean => {
  const f = fiber(s, n);
  return (
    f.retired &&
    f.life.at === "Inactive" &&
    Object.keys(f.table).length === 0 &&
    ![...s.fibers.values()].some((c) => c.parent === n)
  );
};

// ──────────────────────────────── Actions ──────────────────────────────────

export type Action =
  // Requests from outside (the paper's O- rules).
  | { type: "insert"; component: Component; parent?: Name | null }
  | { type: "retire"; name: Name }
  | { type: "remove"; name: Name }
  // Steps the system takes by itself when their premises hold (the L- rules).
  | { type: "begin" | "iter" | "finish" | "divert" | "leave" | "unload"; name: Name };

/** Every step that may fire in this state. Empty means the system is settled. */
export const enabled = (s: State): Action[] => {
  const out: Action[] = [];
  for (const [name, f] of s.fibers) {
    const life = f.life;
    if (life.at === "Inactive") {
      if (target(s, name) !== null) out.push({ type: "begin", name });
      else if (removable(s, name)) out.push({ type: "remove", name });
    } else if (life.at === "Reloading") {
      if (!onTarget(s, name, life.view)) out.push({ type: "divert", name });
      else out.push({ type: life.rest ? "iter" : "finish", name });
    } else if (life.at === "Active") {
      if (!onTarget(s, name, life.view)) out.push({ type: "leave", name });
    } else if (!relied(s, name)) {
      out.push({ type: "unload", name });
    }
  }
  return out;
};

// ──────────────────────────────── Reducer ──────────────────────────────────

const must = (ok: boolean, why: string): void => {
  if (!ok) throw new Error(why);
};

const put = (s: State, n: Name, patch: Partial<Fiber>): State => {
  const fibers = new Map(s.fibers);
  fibers.set(n, { ...fiber(s, n), ...patch });
  return { ...s, fibers };
};

const insert = (s: State, component: Component, parent: Name | null): State => {
  must(parent === null || s.fibers.has(parent), `no parent ${parent}`);
  for (const f of s.fibers.values())
    for (const key of component.provides)
      must(!f.component.provides.includes(key), `"${key}" already has a provider`);
  const fibers = new Map(s.fibers);
  fibers.set(s.nextName, { component, parent, table: {}, retired: false, life: { at: "Inactive" } });
  return { fibers, nextName: s.nextName + 1 };
};

/** Which fiber's table holds `key`, from the point of view of fiber `n`. */
const ownerOf = (s: State, n: Name, view: View, key: Key): Name => {
  const { needs, provides, name } = fiber(s, n).component;
  if (provides.includes(key)) return n;
  must(needs.includes(key), `${name} touched "${key}" without declaring it`);
  return view[key];
};

/** Run one stage for fiber `n`: the next state, how to undo it, and its outcome. */
const perform = (
  s: State,
  n: Name,
  view: View,
  stage: Stage,
): { state: State; undo: Undo | null; outcome: unknown } => {
  const f = fiber(s, n);
  switch (stage.do) {
    case "provide": {
      const { key, value } = stage;
      must(f.component.provides.includes(key), `${f.component.name} does not provide "${key}"`);
      must(!Object.hasOwn(f.table, key), `"${key}" is already bound`);
      return {
        state: put(s, n, { table: { ...f.table, [key]: value } }),
        undo: { undo: "unprovide", key },
        outcome: undefined,
      };
    }
    case "get": {
      const owner = ownerOf(s, n, view, stage.key);
      const table = fiber(s, owner).table;
      must(Object.hasOwn(table, stage.key), `"${stage.key}" is not bound`);
      return { state: s, undo: null, outcome: table[stage.key] };
    }
    case "update": {
      const { key, op } = stage;
      const owner = ownerOf(s, n, view, key);
      const table = fiber(s, owner).table;
      must(Object.hasOwn(table, key), `"${key}" is not bound`);
      const result = op(table[key]);
      return {
        state: put(s, owner, { table: { ...table, [key]: result.value } }),
        undo: { undo: "restore", owner, key, with: result.undo },
        outcome: result.outcome,
      };
    }
    case "use": {
      const child = s.nextName;
      return {
        state: insert(s, stage.component, n),
        undo: { undo: "retire", child },
        outcome: child,
      };
    }
  }
};

const revert = (s: State, n: Name, u: Undo): State => {
  switch (u.undo) {
    case "unprovide": {
      const { [u.key]: _, ...table } = fiber(s, n).table;
      return put(s, n, { table });
    }
    case "restore": {
      const table = fiber(s, u.owner).table;
      return put(s, u.owner, { table: { ...table, [u.key]: u.with(table[u.key]) } });
    }
    case "retire":
      return s.fibers.has(u.child) ? put(s, u.child, { retired: true }) : s;
  }
};

/**
 * The state after one action.
 *
 * - It is pure. It returns a new state and leaves the one it was given as it
 *   was.
 * - An action whose premises do not hold is refused with an error: a step
 *   that `enabled` does not list, a second provider of a key, a component
 *   touching a key it did not declare, a key bound twice.
 * - Every action keeps the registry well formed: a parent is in it, no key
 *   has two providers, and a fiber that is not Inactive has, for each key it
 *   needs, a fiber that is not Inactive either.
 * - A fiber is unloaded only once no other fiber holds a view of it, so what
 *   a fiber needs stays bound for as long as that fiber is not Inactive.
 * - Unloading takes back the stages the fiber ran, newest first.
 */
export const reduce = (s: State, a: Action): State => {
  if (a.type === "insert") return insert(s, a.component, a.parent ?? null);

  const n = a.name;
  const f = fiber(s, n);
  const life = f.life;

  switch (a.type) {
    case "retire":
      return put(s, n, { retired: true });

    case "remove": {
      must(removable(s, n), `fiber ${n} is not removable`);
      const fibers = new Map(s.fibers);
      fibers.delete(n);
      return { ...s, fibers };
    }

    case "begin": {
      const view = target(s, n);
      must(life.at === "Inactive" && view !== null, `fiber ${n} cannot begin`);
      return put(s, n, { life: { at: "Reloading", rest: f.component.effect, undos: [], view: view! } });
    }

    case "iter": {
      if (life.at !== "Reloading" || !life.rest || !onTarget(s, n, life.view))
        throw new Error(`fiber ${n} cannot iterate`);
      const { state, undo, outcome } = perform(s, n, life.view, life.rest.stage);
      return put(state, n, {
        life: {
          at: "Reloading",
          rest: life.rest.next(outcome),
          undos: undo ? [undo, ...life.undos] : life.undos,
          view: life.view,
        },
      });
    }

    case "finish": {
      if (life.at !== "Reloading" || life.rest || !onTarget(s, n, life.view))
        throw new Error(`fiber ${n} cannot finish`);
      return put(s, n, { life: { at: "Active", undos: life.undos, view: life.view } });
    }

    case "divert": {
      if (life.at !== "Reloading" || onTarget(s, n, life.view))
        throw new Error(`fiber ${n} cannot divert`);
      return put(s, n, { life: { at: "Unloading", undos: life.undos, view: life.view } });
    }

    case "leave": {
      if (life.at !== "Active" || onTarget(s, n, life.view))
        throw new Error(`fiber ${n} cannot leave`);
      return put(s, n, { life: { at: "Unloading", undos: life.undos, view: life.view } });
    }

    case "unload": {
      if (life.at !== "Unloading" || relied(s, n)) throw new Error(`fiber ${n} cannot unload`);
      const reverted = life.undos.reduce((acc, u) => revert(acc, n, u), s);
      return put(reverted, n, { life: { at: "Inactive" } });
    }
  }
};

// ───────────────────────────────── Driver ──────────────────────────────────

/**
 * Fire enabled steps until none are left. `pick` chooses which one goes next.
 * Removing retired, emptied fibers is this driver's policy; the paper leaves
 * that call to whoever requests the retirement.
 *
 * - It ends, with every fiber left either Active against its target or
 *   Inactive without one.
 * - Where it ends does not depend on `pick`, nor on the inserts and retires
 *   that came before: it is where the components still inserted would settle
 *   from `empty`. Fibers are told apart by their components there, not by
 *   their names.
 * - So what a fiber did is gone once it is retired, and what the others did
 *   is kept.
 */
export const settle = (
  s: State,
  pick: (choices: Action[]) => Action = (choices) => choices[0],
): State => {
  for (let choices = enabled(s); choices.length > 0; choices = enabled(s)) s = reduce(s, pick(choices));
  return s;
};
