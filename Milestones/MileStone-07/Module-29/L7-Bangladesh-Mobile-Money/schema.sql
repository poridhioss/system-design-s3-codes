CREATE SCHEMA IF NOT EXISTS shop29;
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
 PRIMARY KEY(run,payment), UNIQUE(run,order_id), CHECK(payer<>recipient), CHECK((payment='OPEN')=(recipient IS NULL)),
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
 run uuid PRIMARY KEY, fixture text NOT NULL, tick integer NOT NULL DEFAULT 0
);
-- next
CREATE TABLE IF NOT EXISTS drawers (
 run uuid REFERENCES runs, id text, cash bigint NOT NULL, held bigint NOT NULL DEFAULT 0,
 pending bigint NOT NULL DEFAULT 0 CHECK(pending>=0),
 actual bigint NOT NULL CHECK(actual>=0), frozen boolean NOT NULL DEFAULT false,
 PRIMARY KEY(run,id), CHECK(held BETWEEN 0 AND cash)
);
-- next
CREATE TABLE IF NOT EXISTS statements (
 run uuid REFERENCES runs, source text, amount bigint NOT NULL CHECK(amount>=0),
 cutoff integer NOT NULL, PRIMARY KEY(run,source)
);
-- next
CREATE TABLE IF NOT EXISTS exchanges (
 run uuid REFERENCES runs, id uuid, kind text NOT NULL, customer text NOT NULL,
 drawer text NOT NULL, amount bigint CHECK(amount>0) NOT NULL,
 state text NOT NULL, deadline integer, PRIMARY KEY(run,id),
 FOREIGN KEY(run,drawer) REFERENCES drawers, FOREIGN KEY(run,customer) REFERENCES accounts
);
-- next
CREATE TABLE IF NOT EXISTS attempts (
 run uuid, exchange uuid, id uuid, actor text, operation text, key text,
 PRIMARY KEY(run,id), FOREIGN KEY(run,exchange) REFERENCES exchanges
);
-- next
CREATE TABLE IF NOT EXISTS claims (
 run uuid, actor text, operation text, key text, exchange uuid NOT NULL,
 PRIMARY KEY(run,actor,operation,key), FOREIGN KEY(run,exchange) REFERENCES exchanges
);
-- next
CREATE TABLE IF NOT EXISTS receipts (
 run uuid, exchange uuid, id uuid, payment text NOT NULL, issued integer NOT NULL,
 PRIMARY KEY(run,exchange), UNIQUE(run,id), UNIQUE(run,payment),
 FOREIGN KEY(run,exchange) REFERENCES exchanges, FOREIGN KEY(run,payment) REFERENCES instructions
);
-- next
CREATE TABLE IF NOT EXISTS bodies (
 run uuid, exchange uuid, body jsonb NOT NULL, PRIMARY KEY(run,exchange),
 FOREIGN KEY(run,exchange) REFERENCES receipts
);
-- next
CREATE TABLE IF NOT EXISTS events (
 run uuid, seq bigint GENERATED ALWAYS AS IDENTITY, exchange uuid,
 actor text NOT NULL, action text NOT NULL, state text NOT NULL,
 observed_at timestamptz DEFAULT clock_timestamp(), PRIMARY KEY(run,seq),
 FOREIGN KEY(run,exchange) REFERENCES exchanges
);
-- next
CREATE TABLE IF NOT EXISTS hidden (
 run uuid, exchange uuid, paid boolean NOT NULL, PRIMARY KEY(run,exchange),
 FOREIGN KEY(run,exchange) REFERENCES exchanges
);
-- next
CREATE OR REPLACE TRIGGER fixed_receipt BEFORE UPDATE OR DELETE ON receipts
 FOR EACH ROW EXECUTE FUNCTION reject_change();
-- next
CREATE OR REPLACE TRIGGER fixed_event BEFORE UPDATE OR DELETE ON events
 FOR EACH ROW EXECUTE FUNCTION reject_change();
-- next
CREATE OR REPLACE FUNCTION retain_request() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF (to_jsonb(OLD)-'state'-'deadline')<>(to_jsonb(NEW)-'state'-'deadline') THEN
   RAISE EXCEPTION 'immutable terms';
 END IF;
 RETURN NEW;
END $$;
-- next
CREATE OR REPLACE TRIGGER retain_terms BEFORE UPDATE ON exchanges
 FOR EACH ROW EXECUTE FUNCTION retain_request();
