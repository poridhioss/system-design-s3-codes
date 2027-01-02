CREATE SCHEMA IF NOT EXISTS interop29;
-- next
CREATE SCHEMA IF NOT EXISTS i29_sender;
-- next
CREATE SCHEMA IF NOT EXISTS i29_network;
-- next
CREATE SCHEMA IF NOT EXISTS i29_receiver;
-- next
CREATE SCHEMA IF NOT EXISTS i29_shop;
-- next
CREATE TABLE IF NOT EXISTS runs (
 id uuid PRIMARY KEY, secret uuid NOT NULL, config jsonb NOT NULL,
 active boolean NOT NULL DEFAULT true, decision jsonb, created timestamptz DEFAULT now()
);
-- next
CREATE TABLE IF NOT EXISTS commands (
 run uuid REFERENCES runs, key text, args jsonb NOT NULL, result jsonb, PRIMARY KEY(run,key)
);
-- next
CREATE TABLE IF NOT EXISTS jobs (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 run uuid REFERENCES runs, payment text, step text, data jsonb NOT NULL,
 created timestamptz DEFAULT clock_timestamp(), done timestamptz,
 UNIQUE(run,payment,step)
);
-- next
CREATE TABLE IF NOT EXISTS observations (
 seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, run uuid REFERENCES runs,
 audience text NOT NULL, source text NOT NULL, fact text NOT NULL, details jsonb NOT NULL,
 occurred timestamptz NOT NULL, observed timestamptz DEFAULT clock_timestamp()
);
-- next
CREATE INDEX IF NOT EXISTS participant_history ON observations(run,audience,seq);
-- next
CREATE TABLE IF NOT EXISTS i29_sender.wallet (
 run uuid PRIMARY KEY REFERENCES runs, balance integer NOT NULL DEFAULT 100000 CHECK(balance>=0)
);
-- next
CREATE TABLE IF NOT EXISTS i29_sender.payments (
 run uuid REFERENCES runs, payment text, terms jsonb NOT NULL, outcome text DEFAULT 'pending',
 review boolean DEFAULT false, failed_at timestamptz, PRIMARY KEY(run,payment)
);
-- next
CREATE TABLE IF NOT EXISTS i29_sender.cases (
 run uuid REFERENCES runs, payment text, ticket text, reason text, action text, PRIMARY KEY(run,payment)
);
-- next
CREATE TABLE IF NOT EXISTS i29_network.routes (
 run uuid REFERENCES runs, payment text, rrn text, stan text, destination text,
 PRIMARY KEY(run,payment), UNIQUE(run,rrn)
);
-- next
CREATE TABLE IF NOT EXISTS i29_receiver.results (
 run uuid REFERENCES runs, payment text, terms jsonb NOT NULL, credited boolean NOT NULL, reference text,
 posted timestamptz DEFAULT clock_timestamp(), PRIMARY KEY(run,payment), UNIQUE(run,reference)
);
-- next
CREATE TABLE IF NOT EXISTS i29_shop.bills (
 run uuid REFERENCES runs, bill text, merchant text NOT NULL, amount integer NOT NULL,
 currency text NOT NULL, binding uuid, PRIMARY KEY(run,bill), UNIQUE(run,binding)
);
-- next
CREATE TABLE IF NOT EXISTS i29_shop.credits (
 run uuid REFERENCES runs, reference text, terms jsonb NOT NULL, PRIMARY KEY(run,reference)
);
-- next
CREATE TABLE IF NOT EXISTS i29_shop.allocations (
 run uuid, reference text, bill text, worker text, PRIMARY KEY(run,reference), UNIQUE(run,bill),
 FOREIGN KEY(run,reference) REFERENCES i29_shop.credits,
 FOREIGN KEY(run,bill) REFERENCES i29_shop.bills
);
-- next
CREATE TABLE IF NOT EXISTS i29_sender.journal (
 run uuid REFERENCES runs, payment text, effect text, debit text NOT NULL, credit text NOT NULL,
 amount integer NOT NULL CHECK(amount>0), CHECK(debit<>credit), PRIMARY KEY(run,payment,effect)
);
-- next
CREATE TABLE IF NOT EXISTS i29_receiver.journal (
 LIKE i29_sender.journal INCLUDING ALL, FOREIGN KEY(run) REFERENCES runs
);
-- next
CREATE TABLE IF NOT EXISTS cycles (
 run uuid PRIMARY KEY REFERENCES runs, state text NOT NULL, altered boolean NOT NULL, net integer NOT NULL
);
-- next
CREATE TABLE IF NOT EXISTS i29_shop.refunds (
 run uuid, reference text, refund text, amount integer NOT NULL CHECK(amount>0),
 PRIMARY KEY(run,reference), FOREIGN KEY(run,reference) REFERENCES i29_shop.credits
);
