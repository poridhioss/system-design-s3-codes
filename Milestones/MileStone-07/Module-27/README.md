# Module-27: Uber — Real-Time Location & Matching

[← Back to Milestone 7](../README.md)

This directory contains the hands-on codebases, configuration files, and datasets for Uber — Real-Time Location & Matching.

## Overview
Geospatial indexing with H3/S2, real-time driver location updates, and low-latency ride dispatch matching.

## Usage
Refer to the step-by-step lab guides on the Poridhi platform for execution instructions and walkthroughs.

## Labs

| Lab | Code | Run |
| --- | --- | --- |
| M27-L1 | [Uber RESHADED Blueprint](L1-Uber-RESHADED-Blueprint/) | Run `npm install`, `npm test` and `npm start` in the lab folder. Open port `3001` for the explorer. |
| M27-L2 | [Real-Time Location Ingestion and Sharded Spatial Index](L2-Location-Geo-Index/) | Set `REDIS_URL` and `DATABASE_URL`. Run `npm install`, `npm run test:connections`, `npm test` and `npm start`. Open port `3001` for the explorer. |
| M27-L3 | [Road-Network ETA and Live Traffic Caching Service](L3-Road-Graph-ETA/) | Set `REDIS_URL`. Run `npm install`, `npm test` and `npm start`. Open port `3001` for the explorer. |
| M27-L4 | [Dynamic Surge Pricing & Marketplace Equilibrium](L4-Dynamic-Surge-Pricing/) | Set `REDIS_URL`. Run `npm install`, `npm test` and `npm start`. Open port `3001` for the explorer. |
| M27-L5 | [Contention-Safe Matching & Dispatch Engine](L5-Contention-Safe-Matching/) | Set `REDIS_URL`. Run `npm install`, `npm test` and `npm start`. Open port `3001` for the explorer. Run `npm run loadtest` to compare reservation methods. |
| M27-L6 | [Capstone POC: End-to-End Uber Vertical Slice](L6-Uber-Vertical-Slice/) | Set `REDIS_URL` and `DATABASE_URL`. Run `npm install`, `npm test` and `npm start`. Open port `3001` for the explorer. Run `npm run benchmark` to compare fixed and scheduled arrivals. |
