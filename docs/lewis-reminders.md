# Lewis Shield reminder emails

The captains of a Lewis Shield tie get two emails: one in the week before (on the first
daily run inside seven days, or the day the tie is decided if that is later) and one on the
morning of the match. Both explain the cup (points plus handicap, setting as normal, the
draw, don't rearrange), link the handicap page, and say where the winner goes next.

Code: `controllers/lewisReminderController.js`, `models/lewisReminder.js`,
`emails/lewis-reminder.mjml`. Images: `static/images/emails/lewis-*.png` (the handicap one
shows a made-up figure and says so).

| Who | How |
|---|---|
| To | both teams' captains (`team.captain`); a club's secretaries when its captain has no address |
| Bcc | the results mailbox, and the Lewis secretary (`lewis_secretary` site setting) by their **contact address** on the player row |

Only a tie the draw has **decided** is mailed. A tie that is skipped for that reason, or
because neither side has an address, is listed in the run's response.

## Setup

1. Apply the migration: `node tools/run-migration.js migrations/lewis-reminder.sql --commit`.
2. Deploy.
3. Set the token:

```bash
gcloud run services update tameside-site --region=europe-west2 \
  --update-env-vars=LEWIS_REMINDER_TOKEN=<random>
```

4. Create the job. 08:00 so the morning email arrives before the working day:

```bash
gcloud scheduler jobs create http lewis-reminders \
  --location=europe-west2 \
  --schedule="0 8 * * *" \
  --time-zone="Europe/London" \
  --uri="https://tameside-badminton.co.uk/tasks/lewis-reminders?t=<the same token>" \
  --http-method=GET
```

5. Check with `gcloud scheduler jobs run lewis-reminders --location=europe-west2`. The
   response lists each tie in the window and what happened to it (`sent`, `skipped`,
   `failed`), and `secretaryCopied`. A rerun sends nothing twice. A failed send answers
   502 and is retried by the next run.
