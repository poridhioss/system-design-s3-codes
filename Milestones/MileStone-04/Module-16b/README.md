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

## Usage
Refer to the step-by-step lab guides on the Poridhi platform for execution instructions and walkthroughs.
