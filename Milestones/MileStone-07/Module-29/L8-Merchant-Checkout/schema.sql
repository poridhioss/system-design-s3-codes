CREATE SCHEMA IF NOT EXISTS checkout29_bmt;
-- next
CREATE SCHEMA IF NOT EXISTS gateway29_bmt;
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
CREATE TABLE IF NOT EXISTS gateway29_bmt.wallets (
  run uuid PRIMARY KEY, payer integer NOT NULL CHECK(payer>=0),
  payee integer NOT NULL CHECK(payee>=0), CHECK(payer+payee=150000)
);
-- next
CREATE TABLE IF NOT EXISTS gateway29_bmt.sessions (
  run uuid REFERENCES gateway29_bmt.wallets, attempt text, ref text NOT NULL,
  state text NOT NULL DEFAULT 'created'
    CHECK(state IN ('created','processing','authorized','failed','captured')),
  PRIMARY KEY(run,attempt), UNIQUE(run,ref)
);
-- next
-- A full two-leg journal is one indivisible row in this fixed provider.
CREATE TABLE IF NOT EXISTS gateway29_bmt.journals (
  run uuid, attempt text, capture text NOT NULL, amount integer NOT NULL CHECK(amount=50000),
  debit text NOT NULL CHECK(debit='MINA'), credit text NOT NULL CHECK(credit='BMT'),
  currency text NOT NULL CHECK(currency='BDT'), receipt uuid UNIQUE NOT NULL,
  PRIMARY KEY(run,attempt), UNIQUE(run,capture),
  FOREIGN KEY(run,attempt) REFERENCES gateway29_bmt.sessions
);
-- next
CREATE TABLE IF NOT EXISTS gateway29_bmt.replies (
  run uuid, attempt text, body jsonb NOT NULL, PRIMARY KEY(run,attempt),
  FOREIGN KEY(run,attempt) REFERENCES gateway29_bmt.journals
);
-- next
CREATE OR REPLACE VIEW gateway29_bmt.entries AS
 SELECT run,capture,debit AS account,'D' AS side,amount,currency FROM gateway29_bmt.journals
 UNION ALL
 SELECT run,capture,credit,'C',amount,currency FROM gateway29_bmt.journals;
-- next
CREATE OR REPLACE FUNCTION immutable_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 RAISE EXCEPTION 'Immutable checkout record';
END $$;
-- next
CREATE OR REPLACE TRIGGER keep_journal BEFORE UPDATE OR DELETE ON gateway29_bmt.journals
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
-- Training metadata stays outside the merchant view.
CREATE TABLE IF NOT EXISTS scenarios (
  run uuid, attempt text, history text NOT NULL, cutoff bigint NOT NULL,
  PRIMARY KEY(run,attempt), FOREIGN KEY(run,attempt) REFERENCES attempts
);
