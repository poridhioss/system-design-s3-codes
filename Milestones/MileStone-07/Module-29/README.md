# Module-29: Payment System — Financial Correctness & Contention

[← Back to Milestone 7](../README.md)

This directory contains the hands-on codebases, configuration files, and datasets for Payment System — Financial Correctness & Contention.

## Overview
Double-entry bookkeeping, distributed two-phase commit, idempotent settlement webhooks, and ledger reconciliation.

## Usage
Refer to the step-by-step lab guides on the Poridhi platform for execution instructions and walkthroughs.

## Labs

| Lab | Code | Run |
| --- | --- | --- |
| M29-L1 | [Where Does Your Money Go?](L1-Where-Does-Your-Money-Go/) | Use Node.js 20 or newer. Run `npm install`, `npm test` and `npm start` in the lab folder. Open port `3001` for Payment Atlas. |
| M29-L2 | [Payment System Design with RESHADED](L2-Payment-RESHADED-Blueprint/) | Use Node.js 20 or newer. Run `npm install`, `npm test` and `npm start` in the lab folder. Open port `3001` for the payment capacity explorer. |
| M29-L3 | [Double-entry Accounting](L3-Double-Entry-Ledger/) | Use Node.js 20+ and PostgreSQL 14+. Run `npm install`. Replace `PASTE_POSTGRESQL_CONNECTION_STRING_HERE` in your local `db.js` with the connection string. Run `npm run test:connections`, `npm run setup`, `npm test` and `npm start`. Open port `3001` for Khata. Keep credentials out of Git. |
| M29-L4 | [Payment Idempotency: Retries and Receipts](L4-Retries-and-Receipts/) | Use Node.js 20+ and PostgreSQL 14+. Run `npm install`. Set `LAB_DATABASE_URL` or replace `PASTE_POSTGRESQL_CONNECTION_STRING_HERE` in your local `db.js`. Run `npm run test:connections`, `npm run setup`, `npm run fresh`, `npm test` and `npm start`. Open port `3001` to explore retries and receipts. Keep credentials out of Git. |
| M29-L5 | [Concurrency Control in Payment Systems](L5-Concurrent-Spending/) | Use Node.js 20+ and a temporary PostgreSQL 16 or 18 database. Run `npm install`. Set `LAB_DATABASE_URL` or replace `PASTE_POSTGRESQL_CONNECTION_STRING_HERE` in your local `db.js`. Run `npm run test:connections`, `npm run setup`, `npm run fresh`, `npm test` and `npm start`. Open port `3001` to explore concurrent payments. Keep credentials out of Git. |
| M29-L6 | [Database Recovery, WAL and Balance Reconstruction](L6-Recovery-and-Reconstruction/) | Use Node.js 20+ and a fresh PostgreSQL 16 or 18 database. Run `npm ci`. Set `LAB_DATABASE_URL` or replace the connection placeholder in your local `db.js`. Run `npm run test:connections`, `npm run setup`, `npm test` and `npm run benchmark`. Run `npm start` and open port `3001` for the History Reel. Keep credentials out of Git. |
| M29-L7 | [Mobile Money in Bangladesh](L7-Bangladesh-Mobile-Money/) | Use Node.js 20+ and a fresh PostgreSQL 16 or 18 database. Run `npm ci` and set `LAB_DATABASE_URL`. Run `npm run test:connections`, `npm run setup`, `npm test`, `npm run experiment` and `npm run benchmark`. Run `npm start` and open port `3001` for the Kheya agent shop. Keep credentials out of Git. |
| M29-L8 | [Merchant Checkout: Verifying a Payment After a Timeout](L8-Merchant-Checkout/) | Use Node.js 20+ and a fresh PostgreSQL 16 or 18 database. Run `npm ci` and set `LAB_DATABASE_URL`. Run `npm run test:connections`, `npm run setup`, `npm test` and `npm run benchmark`. Run `npm start` and open port `3001` to investigate the missing ticket for seat 7A. Keep credentials out of Git. |
| M29-L9 | [Payment Events and Service Recovery with a Transactional Outbox](L9-Payment-Event-Delivery/) | Use Node.js 20+ and a fresh PostgreSQL 16 or 18 database. Run `npm ci` and set `LAB_DATABASE_URL`. Run `npm run test:connections`, `npm run setup`, `npm test` and `npm run benchmark`. Run `npm start` and open port `3001` to investigate lost replies, duplicate deliveries and recovery in the Dispatch Room. Keep credentials out of Git. |
| M29-L10 | [Interoperability in Bangladesh](L10-Bangladesh-Interoperability/) | Use Node.js 22+ and a fresh PostgreSQL 16 or 18 database. Run `npm ci` and set `LAB_DATABASE_URL`. Run `npm run check`, `npm run setup`, `npm test` and `npm run benchmark`. Run `npm start` and open port `3001` to investigate Bangla QR payments, missing replies, bill allocation and settlement. Keep credentials out of Git. |
| M29-L11 | [India’s UPI](L11-UPI-Payments/) | Use Node.js 22+ and a fresh PostgreSQL 16 or 18 database. Run `npm ci` and set `LAB_DATABASE_URL`. Run `npm run check`, `npm run setup`, `npm test` and `npm run benchmark`. Run `npm start` and open port `3001` to trace UPI routing, recover a missing reply and compare two payments for one booking. Keep credentials out of Git. |
