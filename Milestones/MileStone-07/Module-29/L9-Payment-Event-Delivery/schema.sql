CREATE SCHEMA IF NOT EXISTS dispatch29_bmt;
-- next
CREATE SCHEMA IF NOT EXISTS issuer29_bmt;
-- next
CREATE TABLE IF NOT EXISTS orders (
  run uuid PRIMARY KEY, merchant text NOT NULL, id text NOT NULL,
  amount integer NOT NULL CHECK(amount > 0), currency text NOT NULL CHECK(currency='BDT'),
  merchant_lookup boolean NOT NULL, seat text NOT NULL, eligible boolean NOT NULL DEFAULT true,
  state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','released')),
  review boolean NOT NULL DEFAULT false,
  UNIQUE(run,merchant,id)
);
-- next
CREATE TABLE IF NOT EXISTS attempts (
  run uuid REFERENCES orders, id text, request_key text NOT NULL,
  opening boolean NOT NULL DEFAULT false, provider_id text, submitted boolean NOT NULL DEFAULT false,
  state text NOT NULL DEFAULT 'unknown'
    CHECK(state IN ('unknown','created','processing','authorized','failed','captured')),
  PRIMARY KEY(run,id), UNIQUE(run,request_key), UNIQUE(run,provider_id)
);
-- next
CREATE TABLE IF NOT EXISTS observations (
  seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  run uuid NOT NULL, attempt text NOT NULL, verdict text NOT NULL, evidence jsonb NOT NULL,
  FOREIGN KEY(run,attempt) REFERENCES attempts
);
CREATE INDEX IF NOT EXISTS observation_history ON observations(run,seq);
-- next
CREATE TABLE IF NOT EXISTS captures (
  run uuid, account text, id text, attempt text NOT NULL, amount integer NOT NULL,
  PRIMARY KEY(run,account,id), FOREIGN KEY(run,attempt) REFERENCES attempts
);
-- next
CREATE TABLE IF NOT EXISTS releases (
  run uuid PRIMARY KEY REFERENCES orders, decision uuid UNIQUE NOT NULL,
  account text NOT NULL, capture text NOT NULL, worker text NOT NULL,
  FOREIGN KEY(run,account,capture) REFERENCES captures
);
-- next
CREATE TABLE IF NOT EXISTS issuer29_bmt.wallets (
  run uuid PRIMARY KEY, payer integer NOT NULL CHECK(payer>=0),
  payee integer NOT NULL CHECK(payee>=0), CHECK(payer+payee=150000)
);
-- next
CREATE TABLE IF NOT EXISTS issuer29_bmt.sessions (
  run uuid REFERENCES issuer29_bmt.wallets, attempt text, ref text NOT NULL,
  state text NOT NULL DEFAULT 'created'
    CHECK(state IN ('created','processing','authorized','failed','captured')),
  PRIMARY KEY(run,attempt), UNIQUE(run,ref)
);
-- next
-- A full two-leg journal is one indivisible row in this fixed provider.
CREATE TABLE IF NOT EXISTS issuer29_bmt.journals (
  run uuid, attempt text, capture text NOT NULL, amount integer NOT NULL CHECK(amount=50000),
  debit text NOT NULL CHECK(debit='MINA'), credit text NOT NULL CHECK(credit='BMT'),
  currency text NOT NULL CHECK(currency='BDT'), receipt uuid UNIQUE NOT NULL,
  PRIMARY KEY(run,attempt), UNIQUE(run,capture),
  FOREIGN KEY(run,attempt) REFERENCES issuer29_bmt.sessions
);
-- next
CREATE TABLE IF NOT EXISTS issuer29_bmt.replies (
  run uuid, attempt text, body jsonb NOT NULL, PRIMARY KEY(run,attempt),
  FOREIGN KEY(run,attempt) REFERENCES issuer29_bmt.journals
);
-- next
CREATE OR REPLACE VIEW issuer29_bmt.entries AS
 SELECT run,capture,debit AS account,'D' AS side,amount,currency FROM issuer29_bmt.journals
 UNION ALL
 SELECT run,capture,credit,'C',amount,currency FROM issuer29_bmt.journals;
-- next
CREATE OR REPLACE FUNCTION immutable_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 RAISE EXCEPTION 'Immutable checkout record';
END $$;
-- next
CREATE OR REPLACE TRIGGER keep_journal BEFORE UPDATE OR DELETE ON issuer29_bmt.journals
 FOR EACH ROW EXECUTE FUNCTION immutable_history();
CREATE OR REPLACE TRIGGER keep_decision BEFORE UPDATE OR DELETE ON releases
 FOR EACH ROW EXECUTE FUNCTION immutable_history();
CREATE OR REPLACE TRIGGER keep_terms BEFORE UPDATE OF run,merchant,id,amount,currency,seat,merchant_lookup ON orders
 FOR EACH ROW EXECUTE FUNCTION immutable_history();
-- next
CREATE OR REPLACE TRIGGER keep_request BEFORE UPDATE OF run,id,request_key ON attempts
 FOR EACH ROW EXECUTE FUNCTION immutable_history();
CREATE OR REPLACE TRIGGER keep_capture BEFORE UPDATE OR DELETE ON captures
 FOR EACH ROW EXECUTE FUNCTION immutable_history();
CREATE OR REPLACE TRIGGER keep_observation BEFORE UPDATE OR DELETE ON observations
 FOR EACH ROW EXECUTE FUNCTION immutable_history();
-- next
CREATE TABLE IF NOT EXISTS issuer29_bmt.outbox (
 run uuid REFERENCES issuer29_bmt.wallets, event_id text, body jsonb NOT NULL,
 created timestamptz DEFAULT now(), due timestamptz DEFAULT now(),
 token uuid, tries int DEFAULT 0, error text, parked boolean DEFAULT false,
 delivered_at timestamptz, PRIMARY KEY(run,event_id)
);
-- next
CREATE TABLE IF NOT EXISTS inbox (
 run uuid REFERENCES orders, event_id text, body jsonb NOT NULL,
 account text NOT NULL, consumer text NOT NULL DEFAULT 'BMT' CHECK(consumer='BMT'),
 created timestamptz DEFAULT now(), due timestamptz DEFAULT now(),
 token uuid, tries int DEFAULT 0, error text, parked boolean DEFAULT false,
 processed_at timestamptz, outcome text,
 PRIMARY KEY(run,account,consumer,event_id),
 CHECK(account='gateway/BMT'), CHECK((processed_at IS NULL)=(outcome IS NULL))
);
-- next
CREATE INDEX IF NOT EXISTS unsent ON issuer29_bmt.outbox(run,due,event_id)
 WHERE delivered_at IS NULL AND NOT parked;
CREATE INDEX IF NOT EXISTS unfinished ON inbox(run,due,event_id)
 WHERE processed_at IS NULL AND NOT parked;
-- next
CREATE TABLE IF NOT EXISTS arrivals (
 seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, run uuid REFERENCES orders,
 event_id text NOT NULL, result text NOT NULL, body jsonb NOT NULL, received timestamptz DEFAULT now()
);
CREATE INDEX IF NOT EXISTS received_events ON arrivals(run,seq);
-- next
CREATE TABLE IF NOT EXISTS issuer29_bmt.trace (
 seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, run uuid REFERENCES issuer29_bmt.wallets,
 event_id text NOT NULL, step text NOT NULL, recorded timestamptz DEFAULT now()
);
-- next
CREATE OR REPLACE TRIGGER keep_inbox BEFORE UPDATE OF run,event_id,account,consumer,body ON inbox
 FOR EACH ROW EXECUTE FUNCTION immutable_history();
CREATE OR REPLACE TRIGGER keep_outbox BEFORE UPDATE OF run,event_id,body ON issuer29_bmt.outbox
 FOR EACH ROW EXECUTE FUNCTION immutable_history();
