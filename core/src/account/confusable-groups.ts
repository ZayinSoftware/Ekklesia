/**
 * Confusable Account identifiers, counted for Doctor (ADR 0100 design §7, step 273d).
 *
 * **What makes two identifiers confusable.** Two distinct identifiers are *linked* when one of three
 * operations, applied to each, makes them equal:
 * - JavaScript's `trim()` (whitespace at either end);
 * - `normalize("NFC")` (canonical composition: `café` composed and decomposed);
 * - `toLowerCase()` (case, locale-independent).
 *
 * Each operation compares only with itself: `[U+0020]A` and `a` are not linked, because no single
 * operation makes them equal (trimming leaves `A`, and lowercasing leaves the space). These are the
 * exact operations the design approved: never compatibility normalization (NFKC), a locale-sensitive
 * comparison, or a broader confusable-character table.
 *
 * **A group** is a set of identifiers connected by links, directly or through other Accounts: a
 * connected component with at least two members. Each Account belongs to at most one group, so a
 * group whose members are linked by several operations at once (`[U+2000]a` and `[U+2002]a` are equal
 * after trimming and after NFC) is counted **once**, and the counts never add up the same Accounts
 * twice.
 *
 * **They are distinct Accounts.** Nothing here treats them as equivalent for authentication,
 * authorization, or storage; Doctor only counts them, so an operator can review their access.
 *
 * **Cost.** Linear in the number of Accounts: three map lookups per identifier, and a union-find with
 * path halving and union by size. Memory holds, per Account, two small numbers and three map
 * entries keyed by the derived values (never output, and dropped when the count is done). Past a
 * bound the grouping stops and answers that it wasn't counted, so a partial count is never presented
 * as complete.
 */

/** The three operations, each in its own key space. The tag can't collide: it is the key's prefix. */
const OPERATIONS: readonly (readonly [string, (value: string) => string])[] = Object.freeze([
  ["t", (value: string) => value.trim()],
  ["n", (value: string) => value.normalize("NFC")],
  ["l", (value: string) => value.toLowerCase()],
]);

/** The most Accounts Doctor groups by default: tens of megabytes of keys at most, even at the
 * contract's longest identifiers. */
export const CONFUSABLE_GROUPING_DEFAULT_LIMIT = 100_000;

export type ConfusableGroupCount =
  /** Every identifier added was grouped: `groups` connected components of two or more, holding
   * `accounts` Accounts in all. */
  | { readonly counted: true; readonly groups: number; readonly accounts: number }
  /** More identifiers than the bound: nothing is claimed about groups. */
  | { readonly counted: false; readonly limit: number };

export class ConfusableGroups {
  readonly #limit: number;
  #parent: number[] = [];
  #size: number[] = [];
  #keys: Map<string, number> | undefined = new Map();
  #exceeded = false;

  constructor(limit = CONFUSABLE_GROUPING_DEFAULT_LIMIT) {
    this.#limit = limit;
  }

  /** Adds one Account's identifier. Each identifier is added once, as read. */
  add(identifier: string): void {
    if (this.#exceeded) return;
    const keys = this.#keys as Map<string, number>;
    if (this.#parent.length >= this.#limit) {
      // Past the bound: release what is held, and claim nothing.
      this.#exceeded = true;
      this.#keys = undefined;
      this.#parent = [];
      this.#size = [];
      return;
    }
    const index = this.#parent.length;
    this.#parent.push(index);
    this.#size.push(1);
    for (const [tag, operation] of OPERATIONS) {
      const key = `${tag}:${operation(identifier)}`;
      const existing = keys.get(key);
      if (existing === undefined) {
        keys.set(key, index);
      } else {
        this.#union(existing, index);
      }
    }
  }

  /** The count, once every identifier has been added. */
  result(): ConfusableGroupCount {
    if (this.#exceeded) {
      return Object.freeze({ counted: false, limit: this.#limit });
    }
    let groups = 0;
    let accounts = 0;
    for (let index = 0; index < this.#parent.length; index += 1) {
      if (this.#find(index) === index && (this.#size[index] ?? 1) >= 2) {
        groups += 1;
        accounts += this.#size[index] ?? 0;
      }
    }
    return Object.freeze({ accounts, counted: true, groups });
  }

  #find(index: number): number {
    let current = index;
    for (;;) {
      const parent = this.#parent[current] ?? current;
      if (parent === current) return current;
      const grandparent = this.#parent[parent] ?? parent;
      this.#parent[current] = grandparent;
      current = grandparent;
    }
  }

  #union(left: number, right: number): void {
    let a = this.#find(left);
    let b = this.#find(right);
    if (a === b) return;
    if ((this.#size[a] ?? 1) < (this.#size[b] ?? 1)) [a, b] = [b, a];
    this.#parent[b] = a;
    this.#size[a] = (this.#size[a] ?? 1) + (this.#size[b] ?? 1);
  }
}
