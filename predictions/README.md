# Prediction snapshots — why some files appear late

Each `YYYY-MM-DD.json` file is the forecast snapshot produced after market close on
the date in its filename (the pipeline normally runs around 17:30 Europe/Stockholm)
for the next trading day.

Normally the snapshot is mirrored to this repository the same evening. Occasionally
the public commit timestamp for a file is later than its filename date, or several
dates arrive in the same commit. That means the run itself happened on the stated
date, but the push/mirror to GitHub was postponed.

Known causes of postponed pushes:

- **GitHub / network problems** — failed `git pull`/`git push`, GitHub outages, or
  the sync workflow failing or racing another push. Locally committed files are then
  rebased and pushed when connectivity returns (e.g. 19–21 Aug and 12–16 Nov 2026).
- **Full disk on the server** — the pipeline or git cannot write; publication resumes
  after disk space is freed.
- **Locked encrypted vault after a reboot** — the server's `/root/trading` vault
  (gocryptfs) must be unlocked before the scheduled job can start. If it is not
  unlocked in time, that day's run is missed (e.g. 2026-10-12 is missing) until the
  next successful run.
- **GitHub Actions minutes exhausted** — mirroring has to be done manually from the
  server until Actions minutes are available again (used in Oct–Nov 2026).
- **Upstream market data not available** — Yahoo Finance sometimes has not published
  the day's bar when the job runs, so the run retries later or the next run catches up.
- **Other transient server/network failures** — timeouts, out-of-memory kills, or
  interrupted jobs are retried on the next scheduled run.

So: the filename date is the prediction date. A GitHub commit timestamp later than
that date reflects when the push/mirror succeeded, not when the forecast was made.
