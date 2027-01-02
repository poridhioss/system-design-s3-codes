CREATE SCHEMA IF NOT EXISTS upi29;
-- next
CREATE TABLE IF NOT EXISTS runs (
 run uuid PRIMARY KEY, options jsonb NOT NULL, seq integer NOT NULL DEFAULT 0,
 app text NOT NULL DEFAULT 'PhonePe', account text NOT NULL DEFAULT 'A',
 decision text, booking text NOT NULL DEFAULT 'O17', due int NOT NULL DEFAULT 50000
);
-- next
CREATE TABLE IF NOT EXISTS access_keys (
 token uuid PRIMARY KEY, run uuid REFERENCES runs, audience text NOT NULL
);
-- next
CREATE TABLE IF NOT EXISTS accounts (
 run uuid REFERENCES runs, account text, balance int NOT NULL CHECK(balance>=0),
 PRIMARY KEY(run,account)
);
-- next
CREATE TABLE IF NOT EXISTS payments (
 run uuid REFERENCES runs, payment text, attempt text NOT NULL,
 network text NOT NULL, app text NOT NULL, account text NOT NULL, address text NOT NULL,
 amount int NOT NULL CHECK(amount>0), phase text NOT NULL,
 result text NOT NULL DEFAULT 'pending', binding text,
 PRIMARY KEY(run,payment), UNIQUE(run,attempt), UNIQUE(run,network),
 FOREIGN KEY(run,account) REFERENCES accounts
);
-- next
CREATE TABLE IF NOT EXISTS journal (
 run uuid, payment text, owner text, effect text,
 debit text NOT NULL, credit text NOT NULL, paise int NOT NULL CHECK(paise>0),
 CHECK(debit<>credit), PRIMARY KEY(run,payment,owner,effect),
 FOREIGN KEY(run,payment) REFERENCES payments
);
-- next
CREATE TABLE IF NOT EXISTS receipts (
 run uuid, receipt text, payment text NOT NULL, merchant text NOT NULL,
 currency text NOT NULL, paise int NOT NULL CHECK(paise>0), binding text,
 PRIMARY KEY(run,receipt), UNIQUE(run,payment),
 FOREIGN KEY(run,payment) REFERENCES payments
);
-- next
CREATE TABLE IF NOT EXISTS allocations (
 run uuid, booking text, receipt text NOT NULL, desk text NOT NULL,
 PRIMARY KEY(run,booking), UNIQUE(run,receipt),
 FOREIGN KEY(run,receipt) REFERENCES receipts
);
-- next
CREATE TABLE IF NOT EXISTS notices (
 run uuid, source text, event text, receipt text NOT NULL, conflict boolean DEFAULT false,
 PRIMARY KEY(run,source,event), FOREIGN KEY(run,receipt) REFERENCES receipts
);
-- next
CREATE TABLE IF NOT EXISTS refunds (
 run uuid, receipt text, state text NOT NULL, PRIMARY KEY(run,receipt),
 FOREIGN KEY(run,receipt) REFERENCES receipts
);
-- next
CREATE TABLE IF NOT EXISTS observations (
 run uuid, seq int, source text NOT NULL, audience text[] NOT NULL,
 action text NOT NULL, details jsonb NOT NULL, occurred timestamptz NOT NULL,
 observed timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(run,seq), FOREIGN KEY(run) REFERENCES runs
);
-- next
CREATE TABLE IF NOT EXISTS frames (
 run uuid, seq int, relation text, data jsonb NOT NULL,
 PRIMARY KEY(run,seq,relation), FOREIGN KEY(run,seq) REFERENCES observations
);
-- next
CREATE TABLE IF NOT EXISTS inquiries (
 run uuid, payment text, reference text NOT NULL, PRIMARY KEY(run,payment),
 FOREIGN KEY(run,payment) REFERENCES payments
);
-- next
CREATE TABLE IF NOT EXISTS provider_orders (
 run uuid REFERENCES runs, booking text, state text NOT NULL,
 PRIMARY KEY(run,booking)
);
