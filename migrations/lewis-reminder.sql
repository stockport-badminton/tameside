-- Lewis Shield reminder emails (controllers/lewisReminderController.js, Dec 2026).
--
-- One row per tie and kind ('week': sent in the seven days before; 'day': the morning of),
-- claimed BEFORE the send, so a repeated scheduler run or two instances answering at once
-- send nothing twice. A failed send deletes its row so the next run tries again.
--
-- Additive and safe to re-run. Apply before deploying: without it the task 500s and sends
-- nothing.

CREATE TABLE IF NOT EXISTS lewis_reminder_send (
  fixture     bigint      NOT NULL REFERENCES fixture(id) ON DELETE CASCADE,
  kind        text        NOT NULL CHECK (kind IN ('week', 'day')),
  sent_at     timestamptz NOT NULL DEFAULT now(),
  recipients  smallint,
  PRIMARY KEY (fixture, kind)
);

-- RLS on and no policy, like the other tables only the app reads.
ALTER TABLE lewis_reminder_send ENABLE ROW LEVEL SECURITY;
