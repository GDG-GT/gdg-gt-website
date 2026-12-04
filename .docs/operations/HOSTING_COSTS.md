# Hosting cost controls

The owner bought Vercel Pro on December 3, 2026 after the Hobby team reached its
four-hour Active CPU allowance. Pro's current subscription is December 3–January
3, with a $20 monthly platform fee and $20 infrastructure usage credit. This is
recurring; cost optimization does not cancel the subscription.

The owner explicitly chose automatic production pausing at **$1 metered overage
beyond the included credit**, with Vercel notifications at 50%, 75%, and 100%.
This replaces the default $200 team budget. Vercel checks periodically, so this
is not a guaranteed $21 invoice ceiling: taxes, fixed add-ons/seats, CDN capacity
changes, retained resources and enforcement delay have separate effects. Keep
AI auto-reload/agent usage billing off and do not add paid seats/add-ons.
The pause deliberately prioritizes cost over availability if overage occurs.
Do not raise the budget or downgrade without the owner's authorization.

Use Basic build machines and queue builds rather than enabling Elastic or
parallel on-demand builds. Keep the daily scanner-definition refresh: removing
it would break the existing 72-hour security freshness requirement. Xcode Cloud
and the TestFlight keepalive policy are unchanged by website runtime work.

## Background work

Canonical migrations 166/167 and `infra/production/scheduled-dispatch.sql` move
form schedules (including the 11pm digest), announcements, task deadlines and
operational checks into the database under their existing occurrence locks and
leases. Delivery/newsletter/event-push only call the authenticated Node worker
when a queue or scheduled campaign/reminder needs work. Idle checks still record
a successful numeric heartbeat, so missed-job monitoring remains meaningful.
Mail, APNs, Web Push and private scanning remain in their existing transports.
The eleven Cron identities, cadences and active flags are preserved, as are the
separate private-worker and scanner-definition jobs. Retention keeps its bounded
HTTP worker. This removes about 2,976 *idle* HTTP wakeups/day at the previous
schedule; real delivery/cleanup/traffic still consumes resources.

Installation saves the original eleven commands in the owner-only table
`gdg_security.scheduled_dispatch_rollback`, without resolving Vault values.
To roll back only routing, a supervised database owner can iterate that table
and call `cron.alter_job(jobid,command:=command)`; verify the saved commands before
execution. Never print cron command bodies/credentials. Installing again retains
the first rollback snapshot and never creates another scheduler.

The monitor uses narrow running/completed-history indexes. Create the two new
completed indexes CONCURRENTLY in production, verify valid/ready and exact
columns/predicate, then apply migration166. Its missed-run query separates live
leases from recent completions; duplicate detection reads only the recent window.
No historical records, bookings, members, permissions or retention cutoffs change.

## Request overhead

The Vercel adapter uses a lightweight runtime dispatcher for status/health/jobs
and SEO, keeping the private application lazy until needed. Sitemap/robots also
package `shared/**` explicitly. Existing same-origin, bearer and no-store private
boundaries remain. Public HTML still checks current maintenance/publication data;
private Forms/auth responses are never put in shared CDN caches.

Browser availability checks stop in hidden/offline tabs, reuse another tab's
recent public snapshot and refresh on visible/online or administrative changes.
Successful request logs remain in sanitized stdout; the production database
metrics sink writes alert signals rather than a second request-counter RPC for
every successful API request. Do not use the retained `requests` buckets as a
complete traffic denominator; Vercel invocation metrics/logs provide that count.

## Verification and return to free hosting

Run `node scripts/test-scheduled-dispatch.mjs`, canonical and legacy-grant SQL
suites, runtime/telemetry/polling regressions and deployed sitemap/status checks.
The hosted scheduler test uses fake net/Vault tables only in a disposable database;
it cannot send production messages. Verify live job outcomes and due queues after
activation. Do not create participant bookings/emails as a load test.

Compare Vercel Active CPU over a full 24 hours and seven days after rollout.
Target at most four CPU minutes/day (roughly two hours/month) before proposing
Hobby again; the four-hour allowance needs headroom for actual club traffic.
Verify plan eligibility, current limits and downgrade timing at that point.
Neither this change nor Pro guarantees unlimited usage or prevents outages.

Official references: [Fluid compute](https://vercel.com/docs/functions/usage-and-pricing),
[spend controls](https://vercel.com/docs/spend-management),
[Pro plan](https://vercel.com/docs/plans/pro-plan).
