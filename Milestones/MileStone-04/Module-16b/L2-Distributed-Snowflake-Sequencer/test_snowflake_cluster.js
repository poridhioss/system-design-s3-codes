import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { SnowflakeGenerator } from './SnowflakeGenerator.js';
import { WorkerCluster } from './WorkerCluster.js';
import { LayoutRegistry } from './LayoutRegistry.js';
import { ClockBackwardSkewError } from './ClockDriftDetector.js';

describe('SnowflakeGenerator: Single Worker Mechanics', () => {
  test('generates valid positive 64-bit BigInt IDs', () => {
    const generator = new SnowflakeGenerator({ workerId: 1 });
    const id = generator.nextId();

    assert.equal(typeof id, 'bigint');
    assert.ok(id > 0n, 'ID must be strictly positive');
    // Bit 63 must be 0
    assert.equal(id >> 63n, 0n, 'Sign bit must be 0');
  });

  test('generates strictly monotonic sequence within the same worker', () => {
    const generator = new SnowflakeGenerator({ workerId: 2 });
    const id1 = generator.nextId();
    const id2 = generator.nextId();
    const id3 = generator.nextId();

    assert.ok(id2 > id1, 'id2 must be greater than id1');
    assert.ok(id3 > id2, 'id3 must be greater than id2');
  });

  test('rejects worker ID exceeding layout boundary', () => {
    assert.throws(() => {
      new SnowflakeGenerator({ workerId: 1024 }); // Twitter allows 0..1023
    }, RangeError);

    assert.throws(() => {
      new SnowflakeGenerator({ workerId: -1 });
    }, RangeError);
  });

  test('handles sequence rollover past 4,096 IDs without collisions', () => {
    const generator = new SnowflakeGenerator({ workerId: 3 });
    const count = 4100;
    const generated = new Set();

    for (let i = 0; i < count; i++) {
      const id = generator.nextId();
      assert.ok(!generated.has(id), `Duplicate ID detected at index ${i}: ${id}`);
      generated.add(id);
    }

    assert.equal(generated.size, count);
  });

  test('nextBatch pre-allocates requested count of unique IDs', () => {
    const generator = new SnowflakeGenerator({ workerId: 4 });
    const batch = generator.nextBatch(500);

    assert.equal(batch.length, 500);
    const unique = new Set(batch);
    assert.equal(unique.size, 500);
  });

  test('nextBatch validates batch count boundaries', () => {
    const generator = new SnowflakeGenerator({ workerId: 5 });

    assert.throws(() => generator.nextBatch(0), RangeError);
    assert.throws(() => generator.nextBatch(-10), RangeError);
    assert.throws(() => generator.nextBatch(5001), RangeError);
  });

  test('decode accurately unpacks all constituent components', () => {
    const generator = new SnowflakeGenerator({ workerId: 7 });
    const id = generator.nextId();
    const decoded = generator.decode(id);

    assert.equal(decoded.workerId, 7);
    assert.equal(typeof decoded.sequence, 'number');
    assert.ok(decoded.sequence >= 0 && decoded.sequence < 4096);
    assert.ok(Number(decoded.timestamp) > 1700000000000);
    assert.ok(!isNaN(Date.parse(decoded.date)));
  });
});

describe('WorkerCluster: Multi-Worker Coordination', () => {
  test('initializes cluster with requested worker count', () => {
    const cluster = new WorkerCluster({ workerCount: 10 });
    assert.equal(cluster.workerCount, 10);
    assert.equal(cluster.workers.length, 10);

    for (let i = 0; i < 10; i++) {
      assert.equal(Number(cluster.getWorker(i).workerId), i);
    }
  });

  test('round-robin routing cycles across all workers', () => {
    const cluster = new WorkerCluster({ workerCount: 4 });
    const id0 = cluster.nextId();
    const id1 = cluster.nextId();
    const id2 = cluster.nextId();
    const id3 = cluster.nextId();
    const id4 = cluster.nextId();

    assert.equal(cluster.getWorker(0).decode(id0).workerId, 0);
    assert.equal(cluster.getWorker(1).decode(id1).workerId, 1);
    assert.equal(cluster.getWorker(2).decode(id2).workerId, 2);
    assert.equal(cluster.getWorker(3).decode(id3).workerId, 3);
    assert.equal(cluster.getWorker(0).decode(id4).workerId, 0); // Wraps around to 0
  });

  test('multi-worker generation produces 100% unique IDs across 10,000 requests', () => {
    const cluster = new WorkerCluster({ workerCount: 10 });
    const total = 10000;
    const ids = new Set();

    for (let i = 0; i < total; i++) {
      const id = cluster.nextIdFromRandomWorker();
      assert.ok(!ids.has(id), `Collision detected on multi-worker generation: ${id}`);
      ids.add(id);
    }

    assert.equal(ids.size, total);
  });

  test('getClusterStats reports operational cluster metrics', () => {
    const cluster = new WorkerCluster({ workerCount: 5 });
    cluster.nextId();
    cluster.nextId();
    cluster.nextBatch(10);

    const stats = cluster.getClusterStats();
    assert.equal(stats.workerCount, 5);
    assert.equal(stats.layout, 'Twitter Snowflake');
    assert.equal(stats.totalGenerated, 12);
    assert.equal(stats.workers.length, 5);
  });
});

describe('Clock Drift Safety Guarantees', () => {
  test('pauses and recovers on backward skew within tolerance', () => {
    let mockTime = 1732700000000n;
    const fakeClock = {
      nowMs: () => mockTime,
      waitUntilNextMs: (lastMs) => {
        mockTime = lastMs + 1n;
        return mockTime;
      }
    };

    const generator = new SnowflakeGenerator({
      workerId: 1,
      clock: fakeClock
    });

    const id1 = generator.nextId(); // records lastTimestamp = 1732700000000n

    // Simulate 3ms backward drift (within 5ms tolerance)
    mockTime = 1732699999997n;
    const id2 = generator.nextId(); // should pause and catch up

    assert.ok(id2 > id1, 'id2 must be greater than id1 even after small backward clock skew');
  });

  test('throws ClockBackwardSkewError on backward drift exceeding tolerance', () => {
    let mockTime = 1732700000000n;
    const fakeClock = {
      nowMs: () => mockTime,
      waitUntilNextMs: (lastMs) => lastMs + 1n
    };

    const generator = new SnowflakeGenerator({
      workerId: 1,
      clock: fakeClock
    });

    generator.nextId(); // lastTimestamp = 1732700000000n

    // Simulate 20ms backward jump (exceeds 5ms tolerance)
    mockTime = 1732699999980n;

    assert.throws(() => {
      generator.nextId();
    }, ClockBackwardSkewError);
  });
});

describe('Alternative Industry Schema Compatibility', () => {
  test('generates and decodes Discord Snowflake layout', () => {
    const generator = new SnowflakeGenerator({
      workerId: 42,
      layout: LayoutRegistry.DISCORD
    });

    const id = generator.nextId();
    const decoded = generator.decode(id);

    assert.equal(decoded.workerId, 42);
    assert.ok(!isNaN(Date.parse(decoded.date)));
  });

  test('generates and decodes Instagram Sharded layout', () => {
    const generator = new SnowflakeGenerator({
      workerId: 512, // shard 512
      layout: LayoutRegistry.INSTAGRAM
    });

    const id = generator.nextId();
    const decoded = generator.decode(id);

    assert.equal(decoded.workerId, 512);
    assert.ok(!isNaN(Date.parse(decoded.date)));
  });
});
