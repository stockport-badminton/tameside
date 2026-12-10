-- Lewis Shield ties the draw has ruled out (Team.reconcileLewisFlags, Dec 2026).
--
-- The fixture generator flags (fixture.lewis_round) every pairing a round could produce.
-- Each is also one leg of a real league meeting, so when a result rules a pairing out its
-- flag is cleared and it stays on as an ordinary league fixture. This table remembers the
-- round it had: nothing else records which of a pair's two league meetings was the cup
-- tie, and a corrected result has to be able to put the flag back.
--
-- Additive and safe to re-run. Apply before deploying: saving a Lewis result runs the
-- reconcile, which fails soft (the result is still saved) but reports an error without it.

CREATE TABLE IF NOT EXISTS lewis_unflagged (
  fixture      bigint      PRIMARY KEY REFERENCES fixture(id) ON DELETE CASCADE,
  lewis_round  smallint    NOT NULL,
  unflagged_at timestamptz NOT NULL DEFAULT now()
);

-- RLS on and no policy, like the other tables only the app reads.
ALTER TABLE lewis_unflagged ENABLE ROW LEVEL SECURITY;
