-- The login cull's warning can bounce. Mailjet accepting a message is not the same as it
-- arriving: on 1 Dec 2026 Virgin Media refused one of the first 25 warnings
-- ("550 5.7.1 Policy-DT510: Rejected content policy violation"), and the account would have
-- been listed a month later as "no answer to the warning" when nobody had been told.
--
--   bounced_at     a bounce or block event for the CURRENT warning (POST /webhooks/mailjet).
--                  A newer warning clears it.
--   bounce_reason  the receiving server's own words, shown on the cull list.
--
-- Additive; safe to re-run. No BEGIN/COMMIT: the runner wraps the file.

ALTER TABLE auth_account_notice ADD COLUMN IF NOT EXISTS bounced_at timestamptz;
ALTER TABLE auth_account_notice ADD COLUMN IF NOT EXISTS bounce_reason text;
