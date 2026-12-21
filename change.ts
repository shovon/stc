// No dependencies. Everything here is plain values and functions.
//
// A change takes a context and gives back the context after it, together with
// the way back: a function that undoes this change. Nothing is changed in
// place and nothing is kept here. The caller holds the context and the undo,
// and decides when either is used.
//
// A context is any value. Where it is a plain object, `at` turns a change to
// one of its properties into a change to the whole of it.
//
// The laws are kept by the tests, each named for the result it comes from in
// "A Programming Paradigm for Spatiotemporal Composability" (arXiv:2608.25512),
// section 3. In the paper's words a change is an effect function, an undo is
// its inverse, `inOrder` is effect composition and `nothing` is its unit.

/** The way back from one change: given a context, the context without that change. */
export type Undo<C> = (context: C) => C;

/**
 * A change to a context: the context after it, and its undo.
 *
 * - A change is pure. It returns a new context and leaves the one it was
 *   given as it was.
 * - The undo is made for one context: the one this call returned. Given that
 *   context, it returns the one the change was applied to. `restores` checks
 *   that it does.
 * - What an undo does to any other context is the change's own to say. It may
 *   be made from the context the change was applied to, so two calls of one
 *   change may return two different undos.
 */
export type Change<C> = (context: C) => readonly [C, Undo<C>];

const unchanged = <C>(context: C): C => context;

/** The change that changes nothing. Its undo undoes nothing. */
export const nothing = <C>(context: C): readonly [C, Undo<C>] => [context, unchanged];

/**
 * The changes one after another, as one change. Its undo undoes them last
 * first, so each undo is given the context its own change returned.
 *
 * - With no changes it is `nothing`, and with one it is that change.
 * - Grouping makes no difference: `inOrder(a, inOrder(b, c))` and
 *   `inOrder(inOrder(a, b), c)` are both `inOrder(a, b, c)`.
 * - If the undo of every change restores, so does the undo of them in order.
 */
export const inOrder =
  <C>(...changes: readonly Change<C>[]): Change<C> =>
  (context) => {
    const undos: Undo<C>[] = [];
    let now = context;
    for (const change of changes) {
      const [next, undo] = change(now);
      undos.push(undo);
      now = next;
    }
    return [now, (later) => undos.reduceRight((reached, undo) => undo(reached), later)];
  };

/**
 * A change to one property, as a change to the whole context.
 *
 * - Every other property is left as it was, by the change and by its undo.
 * - So changes at different keys never disturb one another, and their undos
 *   may be used in any order.
 * - `at(key, nothing)` changes nothing, and `at(key, inOrder(a, b))` is
 *   `inOrder(at(key, a), at(key, b))`.
 * - The context is a plain object: the new one is a copy of its own
 *   properties, with the one at `key` replaced.
 */
export const at =
  <C, K extends keyof C>(key: K, change: Change<C[K]>): Change<C> =>
  (context) => {
    const [value, undo] = change(context[key]);
    return [{ ...context, [key]: value }, (later) => ({ ...later, [key]: undo(later[key]) })];
  };

/**
 * Whether the undo of a change does what it is made for, at one context:
 * given the context the change returned, it gives back the one the change was
 * applied to. `same` says when two contexts count as the same.
 *
 * The type of a change cannot say this, so it is checked: in a test, over the
 * contexts that matter.
 */
export const restores = <C>(change: Change<C>, context: C, same: (a: C, b: C) => boolean): boolean => {
  const [after, undo] = change(context);
  return same(undo(after), context);
};
