import { SnowflakeGenerator } from './SnowflakeGenerator.js';
import { LayoutRegistry } from './LayoutRegistry.js';

/**
 * WorkerCluster simulates a distributed cluster of independent generator nodes.
 * Coordinates worker pools, request dispatching, and cluster telemetry.
 */
export class WorkerCluster {
  constructor({
    workerCount = 10,
    layout = LayoutRegistry.TWITTER
  } = {}) {
    this.workerCount = workerCount;
    this.layout = layout;
    this.workers = [];
    this.roundRobinIndex = 0;
    this.totalGenerated = 0;

    for (let i = 0; i < workerCount; i++) {
      this.workers.push(new SnowflakeGenerator({
        workerId: i,
        layout: this.layout
      }));
    }
  }

  /**
   * Returns a specific worker instance by ID.
   */
  getWorker(workerId) {
    const id = Number(workerId);
    if (id < 0 || id >= this.workerCount) {
      throw new RangeError(`Worker ID ${workerId} is out of cluster bounds (0 to ${this.workerCount - 1})`);
    }
    return this.workers[id];
  }

  /**
   * Generates an ID using round-robin distribution across workers.
   */
  nextId() {
    const worker = this.workers[this.roundRobinIndex];
    this.roundRobinIndex = (this.roundRobinIndex + 1) % this.workerCount;
    this.totalGenerated++;
    return worker.nextId();
  }

  /**
   * Generates an ID from a randomly selected worker node.
   */
  nextIdFromRandomWorker() {
    const randomIndex = Math.floor(Math.random() * this.workerCount);
    this.totalGenerated++;
    return this.workers[randomIndex].nextId();
  }

  /**
   * Pre-allocates a batch of IDs from the active round-robin worker.
   */
  nextBatch(count) {
    const worker = this.workers[this.roundRobinIndex];
    this.roundRobinIndex = (this.roundRobinIndex + 1) % this.workerCount;
    this.totalGenerated += Number(count);
    return worker.nextBatch(count);
  }

  /**
   * Returns operational cluster telemetry and status.
   */
  getClusterStats() {
    return {
      workerCount: this.workerCount,
      layout: this.layout.name,
      totalGenerated: this.totalGenerated,
      workers: this.workers.map(w => ({
        workerId: Number(w.workerId),
        lastTimestamp: w.lastTimestamp.toString(),
        sequence: Number(w.sequence)
      }))
    };
  }
}
