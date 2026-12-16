-- R17 LEDGER lane (ADR-2 as amended A1 to A15): the movement register, the house books' progress, the cut-over and
-- reconciliation against outside statements. Applied by openDb right after schema.sql, in the same transaction; kept in
-- its own file so that lanes adding tables do not edit one file. Amounts are canonical integer text in minor units
-- (shared/amount-text.ts), as the ledger's are. Every table here but house_cursor is append-only; triggers enforce it.

-- The register (decision 1, A1): one row per movement that reaches outside the household or passes between two
-- households. The row is the movement's identity; its life (opened, filled, in doubt, booked, compensated) is the
-- append-only list of its events below, and the newest event is its state: for a movement's state the register wins.
CREATE TABLE IF NOT EXISTS movements (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,                -- the household (users.id); the reserved owner only for a house-only row
  source TEXT NOT NULL,                 -- decision 7: the source of movement (server/movements.ts SOURCES)
  source_key TEXT NOT NULL,             -- the source's own idempotency key for this movement
  kind TEXT NOT NULL,                   -- the movement type (server/movements.ts KINDS)
  flow TEXT NOT NULL,                   -- the flow that owns it: its compensations are that flow's (decision 6)
  counterparty TEXT NOT NULL,           -- the outside party (decision 4: its holding model is in server/movements.ts)
  rail TEXT NOT NULL,                   -- the rail, desk or chain it travels on
  asset_id TEXT NOT NULL,               -- the principal asset
  amount_text TEXT NOT NULL,           -- canonical non-negative integer text (shared/amount-text.ts); verifyRegister re-reads it
  direction TEXT NOT NULL CHECK (direction IN ('out', 'in', 'both')),
  parts_json TEXT NOT NULL DEFAULT '[]', -- A8: the fee and each tax as separate parts, where the flow computes them
  approval_id TEXT,                     -- the owner's request, when one approved it (decision 1: recorded beside the key)
  economic_id TEXT,                     -- the economic id it carries outside (ADR-0011)
  compensates TEXT REFERENCES movements(id), -- decision 6: a compensation is a row linked to its original
  comp_type TEXT,                       -- the typed compensation (server/compensations.ts), NULL for an original
  before_cutover INTEGER NOT NULL DEFAULT 0 CHECK (before_cutover IN (0, 1)), -- decision 15: compensates a movement older than the cut-over
  written_mode TEXT NOT NULL CHECK (written_mode IN ('paper', 'sandbox', 'live')), -- decision 8: the store's mode
  opened_ord INTEGER NOT NULL UNIQUE,   -- the ordering number of its first event (A3)
  opened_at INTEGER NOT NULL,
  UNIQUE (user_id, source, source_key),
  CHECK ((compensates IS NULL AND before_cutover = 0) OR NOT (comp_type IS NULL))
);
CREATE INDEX IF NOT EXISTS movements_compensates ON movements(compensates);
CREATE TRIGGER IF NOT EXISTS movements_no_update BEFORE UPDATE ON movements BEGIN SELECT RAISE(ABORT, 'the movement register: append-only'); END;
CREATE TRIGGER IF NOT EXISTS movements_no_delete BEFORE DELETE ON movements BEGIN SELECT RAISE(ABORT, 'the movement register: append-only'); END;

-- Each step of a movement's life, with its ordering number under the installation's single writer (A3): unique, gap-free
-- and in commit order. legs_json is what the step changed at each holder (holder, asset, signed amount text).
CREATE TABLE IF NOT EXISTS movement_events (
  ord INT NOT NULL PRIMARY KEY,         -- assigned by the writer (MAX + 1 under the write lock), never by the store
  movement_id TEXT NOT NULL REFERENCES movements(id),
  state TEXT NOT NULL CHECK (state IN ('opened', 'filled', 'in-doubt', 'booked', 'compensated')),
  at INTEGER NOT NULL,
  effective_at INTEGER NOT NULL,
  entry_id TEXT,                        -- the household entry this step posted, when it posted one
  outside_ref TEXT,                     -- the rail's, venue's or chain's reference, once known
  attempt INTEGER,                      -- A11: the attempt the reference belongs to
  legs_json TEXT NOT NULL DEFAULT '[]',
  detail_json TEXT NOT NULL DEFAULT '{}',
  written_mode TEXT NOT NULL CHECK (written_mode IN ('paper', 'sandbox', 'live'))
);
CREATE INDEX IF NOT EXISTS movement_events_movement ON movement_events(movement_id, ord);
-- R17 (14 Dec): the steps that put a movement in doubt, which a household's daily statement reads beside its own movements (server/statement-recon.ts expected)
CREATE INDEX IF NOT EXISTS movement_events_in_doubt ON movement_events(movement_id) WHERE state = 'in-doubt';
CREATE TRIGGER IF NOT EXISTS movement_events_no_update BEFORE UPDATE ON movement_events BEGIN SELECT RAISE(ABORT, 'the movement register: append-only'); END;
CREATE TRIGGER IF NOT EXISTS movement_events_no_delete BEFORE DELETE ON movement_events BEGIN SELECT RAISE(ABORT, 'the movement register: append-only'); END;

-- Decision 5 and A2: the rows of one transfer between households share a group. A membership is added when the second
-- side is known (a chain transfer between two workspaces) and is never removed.
CREATE TABLE IF NOT EXISTS movement_groups (
  group_id TEXT NOT NULL,
  movement_id TEXT NOT NULL REFERENCES movements(id),
  joined_at INTEGER NOT NULL,
  PRIMARY KEY (group_id, movement_id)
);
CREATE TRIGGER IF NOT EXISTS movement_groups_no_update BEFORE UPDATE ON movement_groups BEGIN SELECT RAISE(ABORT, 'register groups: append-only'); END;
CREATE TRIGGER IF NOT EXISTS movement_groups_no_delete BEFORE DELETE ON movement_groups BEGIN SELECT RAISE(ABORT, 'register groups: append-only'); END;

-- Decision 15 and A10: the recorded cut-over. One row, written once, with the opening baseline rows in the same transaction.
CREATE TABLE IF NOT EXISTS register_cutover (
  id INT NOT NULL PRIMARY KEY CHECK (id = 1),
  at INTEGER NOT NULL,
  last_ord INTEGER NOT NULL,            -- the newest ordering number before the baseline rows
  households INTEGER NOT NULL,
  baseline_rows INTEGER NOT NULL,
  written_mode TEXT NOT NULL CHECK (written_mode IN ('paper', 'sandbox', 'live')),
  unmapped_json TEXT NOT NULL           -- household accounts the baseline could not place at a counterparty, named
);
CREATE TRIGGER IF NOT EXISTS register_cutover_no_update BEFORE UPDATE ON register_cutover BEGIN SELECT RAISE(ABORT, 'the cut-over: recorded once'); END;
CREATE TRIGGER IF NOT EXISTS register_cutover_no_delete BEFORE DELETE ON register_cutover BEGIN SELECT RAISE(ABORT, 'the cut-over: recorded once'); END;

-- The house books' progress (decision 2, A4, A5): every event up to `ord` is projected. Part of the projection, not of the
-- record: it moves forward only, and a rebuild makes its own.
CREATE TABLE IF NOT EXISTS house_cursor (
  id INT NOT NULL PRIMARY KEY CHECK (id = 1),
  ord INTEGER NOT NULL,
  at INTEGER NOT NULL,                  -- when the projector last advanced it
  stalled_at INTEGER,                   -- set when an event could not be projected; the supervisor's lag check reports it
  stalled_json TEXT
);

-- Reconciliation against outside statements (decision 9, A6, A12). Statements and their lines are stored as received.
CREATE TABLE IF NOT EXISTS outside_statements (
  id TEXT PRIMARY KEY,
  counterparty TEXT NOT NULL,           -- the party whose account it is (server/movements.ts PARTIES)
  provider_statement_id TEXT NOT NULL,  -- the Statement port's providerStatementId
  account TEXT NOT NULL,                -- the outside account the statement is of
  period_from TEXT NOT NULL,            -- the port's dates, as given (YYYY-MM-DD)
  period_to TEXT NOT NULL,
  instrument TEXT NOT NULL,             -- the canonical instrument of its amounts (shared/instrument.ts)
  exponent INTEGER NOT NULL,
  opening_text TEXT NOT NULL,
  closing_text TEXT NOT NULL,
  received_at INTEGER NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('paper-desk', 'simulator', 'provider')),
  digest TEXT NOT NULL UNIQUE,          -- the same statement received twice is stored once
  received_mode TEXT NOT NULL CHECK (received_mode IN ('paper', 'sandbox', 'live'))
);
CREATE TRIGGER IF NOT EXISTS outside_statements_no_update BEFORE UPDATE ON outside_statements BEGIN SELECT RAISE(ABORT, 'outside statements: kept as received'); END;
CREATE TRIGGER IF NOT EXISTS outside_statements_no_delete BEFORE DELETE ON outside_statements BEGIN SELECT RAISE(ABORT, 'outside statements: kept as received'); END;
CREATE TABLE IF NOT EXISTS outside_statement_lines (
  statement_id TEXT NOT NULL REFERENCES outside_statements(id),
  line_no INTEGER NOT NULL,
  reference TEXT NOT NULL,              -- the provider's own reference for the line
  qed_reference TEXT,                   -- QED's own reference carried through the provider, when it returns it
  batch_id TEXT,                        -- one provider batch settling many movements
  posted_on TEXT NOT NULL,
  value_date TEXT NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('in', 'out')),
  instrument TEXT NOT NULL,
  exponent INTEGER NOT NULL,
  amount_text TEXT NOT NULL,           -- canonical non-negative integer text, as received
  fee_text TEXT,                       -- a fee the partner netted from the line, when it says so
  description TEXT NOT NULL,
  line_kind TEXT NOT NULL DEFAULT 'payment' CHECK (line_kind IN ('payment', 'return')), -- the port's kind: 'return' is money sent back under the original's reference
  PRIMARY KEY (statement_id, line_no)
);
CREATE TRIGGER IF NOT EXISTS outside_statement_lines_no_update BEFORE UPDATE ON outside_statement_lines BEGIN SELECT RAISE(ABORT, 'outside statements: kept as received'); END;
CREATE TRIGGER IF NOT EXISTS outside_statement_lines_no_delete BEFORE DELETE ON outside_statement_lines BEGIN SELECT RAISE(ABORT, 'outside statements: kept as received'); END;
-- What matched what, and every break with its kind; a break's later states are rows of their own.
CREATE TABLE IF NOT EXISTS recon_matches (
  statement_id TEXT NOT NULL,
  line_no INTEGER NOT NULL,
  movement_id TEXT NOT NULL REFERENCES movements(id),
  how TEXT NOT NULL,                    -- 'reference' | 'batch' | 'note' | 'netted-fee' | 'settled-in-doubt' | 'returned'
  matched_at INTEGER NOT NULL,
  PRIMARY KEY (statement_id, line_no, movement_id)
);
CREATE TRIGGER IF NOT EXISTS recon_matches_no_update BEFORE UPDATE ON recon_matches BEGIN SELECT RAISE(ABORT, 'reconciliation: append-only'); END;
CREATE TRIGGER IF NOT EXISTS recon_matches_no_delete BEFORE DELETE ON recon_matches BEGIN SELECT RAISE(ABORT, 'reconciliation: append-only'); END;
CREATE TABLE IF NOT EXISTS recon_breaks (
  id TEXT PRIMARY KEY,
  fingerprint TEXT NOT NULL UNIQUE,     -- the same break found again is the same break
  counterparty TEXT NOT NULL,
  kind TEXT NOT NULL,                   -- server/statement-recon.ts BREAK_KINDS
  found_at INTEGER NOT NULL,
  statement_id TEXT,
  line_no INTEGER,
  movement_id TEXT,
  asset_id TEXT,
  amount_text TEXT,
  detail TEXT NOT NULL,
  rule TEXT NOT NULL                    -- the named rule that settles it, or the operator case it needs (A6)
);
CREATE TRIGGER IF NOT EXISTS recon_breaks_no_update BEFORE UPDATE ON recon_breaks BEGIN SELECT RAISE(ABORT, 'reconciliation: append-only'); END;
CREATE TRIGGER IF NOT EXISTS recon_breaks_no_delete BEFORE DELETE ON recon_breaks BEGIN SELECT RAISE(ABORT, 'reconciliation: append-only'); END;
CREATE TABLE IF NOT EXISTS recon_break_events (
  id TEXT PRIMARY KEY,
  break_id TEXT NOT NULL REFERENCES recon_breaks(id),
  at INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('open', 'settled', 'resolved', 'operator-case')),
  by TEXT NOT NULL,
  why TEXT NOT NULL
);
CREATE TRIGGER IF NOT EXISTS recon_break_events_no_update BEFORE UPDATE ON recon_break_events BEGIN SELECT RAISE(ABORT, 'reconciliation: append-only'); END;
CREATE TRIGGER IF NOT EXISTS recon_break_events_no_delete BEFORE DELETE ON recon_break_events BEGIN SELECT RAISE(ABORT, 'reconciliation: append-only'); END;
