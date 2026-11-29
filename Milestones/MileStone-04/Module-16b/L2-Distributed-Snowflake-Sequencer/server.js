import express from 'express';
import { fileURLToPath } from 'node:url';
import { WorkerCluster } from './WorkerCluster.js';
import { LayoutRegistry } from './LayoutRegistry.js';

export const app = express();
export const cluster = new WorkerCluster({
  workerCount: 10,
  layout: LayoutRegistry.TWITTER
});

app.use(express.json());

// Fast-path single ID generation endpoint
app.get('/id', (req, res) => {
  const startNs = process.hrtime.bigint();
  const id = cluster.nextId();
  const elapsedUs = Number(process.hrtime.bigint() - startNs) / 1000;

  const worker = cluster.getWorker(0);
  const decoded = worker.decode(id);

  res.setHeader('X-Generation-Time-Us', elapsedUs.toFixed(2));
  res.json({
    id: decoded.id,
    workerId: decoded.workerId,
    timestamp: decoded.timestamp,
    date: decoded.date,
    sequence: decoded.sequence
  });
});

// High-speed batch ID pre-allocation endpoint
app.get('/id/batch', (req, res) => {
  const count = parseInt(req.query.count, 10) || 100;

  if (count <= 0 || count > 5000) {
    return res.status(400).json({
      error: 'Batch count must be between 1 and 5000',
      requested: count
    });
  }

  const startNs = process.hrtime.bigint();
  const batch = cluster.nextBatch(count);
  const elapsedUs = Number(process.hrtime.bigint() - startNs) / 1000;

  res.setHeader('X-Generation-Time-Us', elapsedUs.toFixed(2));
  res.json({
    count: batch.length,
    tookUs: Number(elapsedUs.toFixed(2)),
    ids: batch.map(id => id.toString())
  });
});

// Identifier introspection and decoding endpoint
app.get('/id/decode/:id', (req, res) => {
  try {
    const rawId = req.params.id;
    const worker = cluster.getWorker(0);
    const decoded = worker.decode(rawId);
    res.json(decoded);
  } catch (err) {
    res.status(400).json({
      error: 'Invalid 64-bit identifier',
      message: err.message
    });
  }
});

// Cluster telemetry and worker health endpoint
app.get('/cluster/stats', (req, res) => {
  res.json(cluster.getClusterStats());
});

// Liveness probe endpoint
app.get('/health', (req, res) => {
  res.json({ status: 'UP', service: 'snowflake-cluster' });
});

// Start listener only when run directly from CLI
const currentFile = fileURLToPath(import.meta.url);
if (process.argv[1] && process.argv[1] === currentFile) {
  const PORT = process.env.PORT || 3001;
  app.listen(PORT, () => {
    console.log(`[INFO] Distributed Snowflake Microservice listening on port ${PORT}`);
    console.log(`[INFO] Cluster initialized with ${cluster.workerCount} independent worker nodes`);
  });
}
