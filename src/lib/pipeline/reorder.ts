// Releases values strictly in index order (0, 1, 2, ...) as soon as they are
// contiguous. Releases never overlap: each `release` call finishes before the
// next starts, which lets the consumer apply backpressure by being slow.

export class ReorderBuffer<T> {
  // boxed so a stored `undefined` is distinguishable from a missing entry
  private readonly items = new Map<number, { value: T }>();
  private readonly release: (index: number, value: T) => Promise<void>;
  private chain: Promise<void> = Promise.resolve();
  private nextToTake = 0;
  private releasedCount = 0;

  constructor(release: (index: number, value: T) => Promise<void>) {
    this.release = release;
  }

  /** Index the buffer is waiting for next. */
  get nextIndex(): number {
    return this.nextToTake;
  }

  /** Number of values whose release has completed. */
  get released(): number {
    return this.releasedCount;
  }

  /** Values held back because an earlier index is missing. */
  get buffered(): number {
    return this.items.size;
  }

  /**
   * Adds a value. Resolves once every value that became releasable because of
   * it has been released; rejects if a release fails, or on a duplicate or
   * already released index.
   */
  put(index: number, value: T): Promise<void> {
    if (
      !Number.isInteger(index) ||
      index < this.nextToTake ||
      this.items.has(index)
    ) {
      return Promise.reject(
        new Error(`index ${String(index)} was already added`),
      );
    }
    this.items.set(index, { value });
    this.chain = this.chain.then(() => this.drain());
    return this.chain;
  }

  private async drain(): Promise<void> {
    for (;;) {
      const index = this.nextToTake;
      const entry = this.items.get(index);
      if (entry === undefined) {
        return;
      }
      this.items.delete(index);
      this.nextToTake++;
      await this.release(index, entry.value);
      this.releasedCount++;
    }
  }
}
