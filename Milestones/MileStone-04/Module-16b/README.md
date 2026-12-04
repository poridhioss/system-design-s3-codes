# Module-16b: Sequencers, Sharded Counters & Approximate Structures

[← Back to Milestone 4](../README.md)

This directory contains the hands-on codebases, configuration files, and datasets for Sequencers, Sharded Counters & Approximate Structures.

## Overview
Distributed 64-bit ID generation (Snowflake), striped and sharded counters, Count-Min Sketch, and HyperLogLog.

## Codebases

| Lab ID | Lab Title | Directory | Primary Stack / Entrypoint |
| :--- | :--- | :--- | :--- |
| **L1** | Bit Manipulation & BigInt Limbs | [`L1-Bit-Manipulation-BigInt`](./L1-Bit-Manipulation-BigInt/) | Pure Node.js 20+ ES Modules (`npm test`) |
| **L2** | Distributed Snowflake Sequencer | [`L2-Distributed-Snowflake-Sequencer`](./L2-Distributed-Snowflake-Sequencer/) | Express API, Cluster Worker (`npm test`, `npm start`) |
| **L3** | In-Memory Striped Counters | [`L3-In-Memory-Striped-Counters`](./L3-In-Memory-Striped-Counters/) | `SharedArrayBuffer`, Worker Threads, Benchmark (`npm test`, `npm run benchmark`) |
| **L4** | Distributed Sharded Counter in Redis | [`L4-Distributed-Sharded-Counter`](./L4-Distributed-Sharded-Counter/) | Redis, Express API, Async Rollup Worker (`npm test`, `npm run benchmark`, `npm start`) |
| **L5** | Tracking Frequent Items with Count-Min Sketch | [`L5-Count-Min-Sketch`](./L5-Count-Min-Sketch/) | Flat Typed Arrays, Conservative Update, Min-Heap (`npm test`, `npm run benchmark`) |
| **L6** | Estimating Unique Visitors with HyperLogLog | [`L6-HyperLogLog-Cardinality`](./L6-HyperLogLog-Cardinality/) | 16 KB `Uint8Array`, Dual-Seed MurmurHash3, `Math.clz32`, Harmonic Mean (`npm test`, `npm run benchmark`) |
| **L7** | Benchmarking Exact vs Approximate Analytics | [`L7-Benchmark-Exact-Approx`](./L7-Benchmark-Exact-Approx/) | Chunked NDJSON Streamer, Dual CMS + HLL, Cloud Redis `PFADD` Pipeline, 3-Way Benchmark, Express API (`npm test`, `npm run benchmark`, `npm start`) |
| **L8** | Buffering High-Speed Web Events with an In-Memory Ring Buffer | [`L8-Ring-Buffer-Batching`](./L8-Ring-Buffer-Batching/) | Fixed Circular Ring Buffer, V8 Slot Nulling, Dual-Trigger `EventBatcher`, Backpressure & Isolated Benchmarks (`npm test`, `npm run benchmark`) |
| **L9** | Building a High-Throughput URL Redirect Service with Real-Time Analytics | [`L9-URL-Shortener-Analytics-Engine`](./L9-URL-Shortener-Analytics-Engine/) | Express Gateway, PostgreSQL `short_links`, L1/L2 Cache-Aside, Ring Buffer Batching, 16-Shard Counters, CMS + HLL (`npm test`, `npm run benchmark`, `npm start`) |

## Usage
Refer to the step-by-step lab guides on the Poridhi platform for execution instructions and walkthroughs.
