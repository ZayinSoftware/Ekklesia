import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createKeyCache } from "../src/encryption/key-cache.js";

/** How long, and how many, unwrapped keys stay in memory (ADR 0081 §4). */
describe("the key cache", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const cacheOf = (capacity = 3) => {
    const left: string[] = [];
    const cache = createKeyCache<string>({
      capacity,
      lifetimeMs: 1_000,
      now: () => Date.now(),
      onLeave: (entry) => left.push(entry),
    });
    return { cache, left };
  };

  it("drops each key when its own time is up, though nobody asks for any", () => {
    const { cache, left } = cacheOf();
    cache.set("a", "key a");
    vi.advanceTimersByTime(400);
    cache.set("b", "key b");
    vi.advanceTimersByTime(599);
    expect(cache.size).toBe(2);
    vi.advanceTimersByTime(1);
    expect(left).toEqual(["key a"]);
    vi.advanceTimersByTime(399);
    expect(cache.size).toBe(1);
    vi.advanceTimersByTime(1);
    expect(left).toEqual(["key a", "key b"]);
    expect(cache.size).toBe(0);
    // Nothing is left to wait for.
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not keep a key longer because it is used", () => {
    const { cache } = cacheOf();
    cache.set("a", "key a");
    for (let elapsed = 0; elapsed < 900; elapsed += 100) {
      vi.advanceTimersByTime(100);
      expect(cache.get("a")).toBe("key a");
    }
    vi.advanceTimersByTime(100);
    expect(cache.get("a")).toBeUndefined();
  });

  it("never gives a key whose time is up, even before the timer ran", () => {
    let clock = 0;
    const cache = createKeyCache<string>({ capacity: 3, lifetimeMs: 1_000, now: () => clock });
    cache.set("a", "key a");
    clock = 1_000;
    expect(cache.get("a")).toBeUndefined();
    expect(cache.size).toBe(0);
  });

  it("holds no more than its capacity, the least recently used leaving first", () => {
    const { cache, left } = cacheOf(2);
    cache.set("a", "key a");
    cache.set("b", "key b");
    expect(cache.get("a")).toBe("key a");
    cache.set("c", "key c");
    expect(left).toEqual(["key b"]);
    expect([cache.get("a"), cache.get("b"), cache.get("c")]).toEqual(["key a", undefined, "key c"]);
    for (let index = 0; index < 1_000; index += 1) cache.set(`${index}`, `key ${index}`);
    expect(cache.size).toBe(2);
    expect(left).toHaveLength(1_001);
  });

  it("tells of a key that is deleted or replaced, once", () => {
    const { cache, left } = cacheOf();
    cache.set("a", "old");
    cache.set("a", "new");
    cache.set("b", "kept");
    cache.deleteWhere((entry) => entry === "new");
    cache.deleteWhere((entry) => entry === "new");
    expect(cache.get("b")).toBe("kept");
    expect(left).toEqual(["old", "new"]);
  });
});
