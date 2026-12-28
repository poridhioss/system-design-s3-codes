CREATE SCHEMA IF NOT EXISTS spend29;
-- next
CREATE TABLE IF NOT EXISTS accounts (
 run uuid, id text, name text NOT NULL,
 kind text NOT NULL CHECK(kind IN ('asset','liability','revenue','expense','equity')),
 currency text NOT NULL CHECK(currency='BDT'),
 balance bigint NOT NULL DEFAULT 0 CHECK(balance BETWEEN 0 AND 9007199254740991),
 PRIMARY KEY(run,id), UNIQUE(run,id,currency)
);
-- next
CREATE TABLE IF NOT EXISTS instructions (
 run uuid, payment text, caller_id text NOT NULL, order_id text NOT NULL,
 payer text NOT NULL, recipient text, currency text NOT NULL,
 amount bigint NOT NULL CHECK(amount BETWEEN 1 AND 9007199254740991),
 fee bigint NOT NULL CHECK(fee>=0 AND fee<amount),
 PRIMARY KEY(run,payment), CHECK(payer<>recipient), CHECK((payment='OPEN')=(recipient IS NULL)),
 FOREIGN KEY(run,payer,currency) REFERENCES accounts(run,id,currency),
 FOREIGN KEY(run,recipient,currency) REFERENCES accounts(run,id,currency)
);
-- next
CREATE TABLE IF NOT EXISTS journals (
 run uuid, id uuid, payment text NOT NULL, currency text NOT NULL CHECK(currency='BDT'),
 sealed boolean NOT NULL DEFAULT false, posted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 correction_of uuid,
 PRIMARY KEY(run,id), UNIQUE(run,payment), UNIQUE(run,id,currency),
 FOREIGN KEY(run,correction_of) REFERENCES journals(run,id),
 FOREIGN KEY(run,payment) REFERENCES instructions(run,payment)
);
-- next
CREATE TABLE IF NOT EXISTS entries (
 run uuid, entry_id bigint GENERATED ALWAYS AS IDENTITY, journal uuid NOT NULL,
 account_id text NOT NULL, currency text NOT NULL, side text NOT NULL CHECK(side IN ('D','C')),
 amount bigint NOT NULL CHECK(amount BETWEEN 1 AND 9007199254740991),
 posted_at timestamptz NOT NULL, PRIMARY KEY(run,entry_id),
 FOREIGN KEY(run,journal,currency) REFERENCES journals(run,id,currency),
 FOREIGN KEY(run,account_id,currency) REFERENCES accounts(run,id,currency)
);
-- next
CREATE INDEX IF NOT EXISTS account_history ON entries(run,account_id,posted_at DESC,entry_id DESC);
-- next
CREATE OR REPLACE FUNCTION reject_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 RAISE EXCEPTION 'immutable record';
END $$;
-- next
CREATE OR REPLACE TRIGGER fixed_terms BEFORE UPDATE OR DELETE ON instructions
 FOR EACH ROW EXECUTE FUNCTION reject_change();
-- next
CREATE OR REPLACE TRIGGER fixed_rows BEFORE UPDATE OR DELETE ON entries
 FOR EACH ROW EXECUTE FUNCTION reject_change();
-- next
CREATE OR REPLACE FUNCTION seal_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='UPDATE' AND NOT OLD.sealed AND NEW.sealed
    AND (to_jsonb(OLD)-'sealed')=(to_jsonb(NEW)-'sealed') THEN RETURN NEW; END IF;
 RAISE EXCEPTION 'immutable journal';
END $$;
-- next
CREATE OR REPLACE TRIGGER fixed_header BEFORE UPDATE OR DELETE ON journals
 FOR EACH ROW EXECUTE FUNCTION seal_only();
-- next
CREATE OR REPLACE FUNCTION open_header() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 SELECT posted_at INTO NEW.posted_at FROM journals
 WHERE run=NEW.run AND id=NEW.journal AND NOT sealed FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'missing or sealed journal'; END IF;
 RETURN NEW;
END $$;
-- next
CREATE OR REPLACE TRIGGER open_only BEFORE INSERT ON entries
 FOR EACH ROW EXECUTE FUNCTION open_header();
-- next
CREATE OR REPLACE FUNCTION apply_entry() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 UPDATE accounts SET balance=balance+
   CASE WHEN (kind IN ('asset','expense'))=(NEW.side='D') THEN NEW.amount ELSE -NEW.amount END
 WHERE run=NEW.run AND id=NEW.account_id AND currency=NEW.currency;
 IF NOT FOUND THEN RAISE EXCEPTION 'account mismatch'; END IF;
 RETURN NULL;
END $$;
-- next
CREATE OR REPLACE TRIGGER project_entry AFTER INSERT ON entries
 FOR EACH ROW EXECUTE FUNCTION apply_entry();
-- next
CREATE OR REPLACE FUNCTION check_book() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NOT EXISTS (
   SELECT 1 FROM journals j JOIN entries e ON (j.run,j.id)=(e.run,e.journal)
   WHERE j.run=NEW.run AND j.id=NEW.id AND j.sealed
   GROUP BY e.currency
   HAVING count(*)>=2 AND sum(CASE e.side WHEN 'D' THEN e.amount ELSE -e.amount END)=0
 ) THEN RAISE EXCEPTION 'incomplete journal' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;
-- next
DROP TRIGGER IF EXISTS balanced ON journals;
-- next
CREATE CONSTRAINT TRIGGER balanced AFTER INSERT OR UPDATE ON journals
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_book();
-- next
CREATE TABLE IF NOT EXISTS runs (
 run uuid PRIMARY KEY, hours integer NOT NULL DEFAULT 0, fixture text NOT NULL, next_id integer NOT NULL DEFAULT 30000
);
-- next
CREATE TABLE IF NOT EXISTS purchases (
 run uuid REFERENCES runs, order_id text, payer text NOT NULL, recipient text NOT NULL,
 amount bigint NOT NULL, fee bigint NOT NULL, PRIMARY KEY(run,order_id),
 FOREIGN KEY(run,recipient) REFERENCES accounts
);
-- next
CREATE OR REPLACE TRIGGER fixed_purchase BEFORE UPDATE OR DELETE ON purchases
 FOR EACH ROW EXECUTE FUNCTION reject_change();
-- next
CREATE TABLE IF NOT EXISTS receipts (
 run uuid REFERENCES runs, id uuid, payment text NOT NULL, issued integer NOT NULL,
 PRIMARY KEY(run,id), UNIQUE(run,payment),
 FOREIGN KEY(run,payment) REFERENCES journals(run,payment)
);
-- next
CREATE TABLE IF NOT EXISTS claims (
 run uuid, caller text, operation text, request_key text, id uuid NOT NULL,
 PRIMARY KEY(run,caller,operation,request_key), UNIQUE(run,id),
 FOREIGN KEY(run,id) REFERENCES receipts DEFERRABLE INITIALLY DEFERRED
);
-- next
CREATE OR REPLACE TRIGGER fixed_claim BEFORE UPDATE OR DELETE ON claims
 FOR EACH ROW EXECUTE FUNCTION reject_change();
-- next
CREATE OR REPLACE TRIGGER fixed_receipt BEFORE UPDATE OR DELETE ON receipts
 FOR EACH ROW EXECUTE FUNCTION reject_change();
-- next
CREATE TABLE IF NOT EXISTS bodies (
 run uuid, id uuid, body jsonb NOT NULL, PRIMARY KEY(run,id),
 FOREIGN KEY(run,id) REFERENCES receipts
);
-- next
CREATE OR REPLACE TRIGGER fixed_body BEFORE UPDATE ON bodies
 FOR EACH ROW EXECUTE FUNCTION reject_change();
-- next
CREATE TABLE IF NOT EXISTS attempts (
 run uuid REFERENCES runs, id uuid, request_key text NOT NULL, PRIMARY KEY(run,id)
);
-- next
CREATE TABLE IF NOT EXISTS practice (
 run uuid PRIMARY KEY, balance bigint NOT NULL CHECK(balance>=0),
 version integer NOT NULL DEFAULT 0
);
