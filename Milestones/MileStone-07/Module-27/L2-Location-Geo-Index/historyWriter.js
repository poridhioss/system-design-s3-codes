import { save } from "./dbClient.js";
export class HistoryWriter {
  queue = [];
  written = 0;
  lost = 0;
  constructor(db, run, capacity = 1024) {
    Object.assign(this, { db, run, capacity });
  }
  enqueue(row) {
    if (this.queue.length >= this.capacity) {
      this.lost++;
      return;
    }
    this.queue.push(row);
    if (!this.pending) this.pending = this.drain();
  }
  async drain() {
    while (this.queue.length) {
      const batch = this.queue.splice(0, 5);
      try {
        await save(this.db, this.run, batch, true);
        this.written += batch.length;
      } catch (e) {
        this.lost += batch.length;
        console.error("History batch failed:", e.message);
      }
    }
    this.pending = null;
  }
  stats() {
    return {
      pending: this.queue.length,
      written: this.written,
      lost: this.lost,
      lagMs: this.queue.length
        ? Math.max(0, Date.now() - this.queue[0].timestampMs)
        : 0,
    };
  }
}
