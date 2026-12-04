# Staff stability patch: verification and release gate

Scope: dashboard only; no migration, payroll, or shift-state changes. Automatic plans cannot replace a plan with the same store and period key. After each candidate write, display only confirmed rows, including a concurrent manual winner. A failed save or readback does not stop the rest of the dashboard. KPI ratios are unavailable if their required source fields are incomplete, instead of treating gaps as zero.

Before release, run the focused unit tests, typecheck, and build with no production environment. In staging, test a manual plan winning against automatic generation, a readback failure, and both complete and incomplete report data. Verify the plan retained the manual amount and targets; the empty plan must not display a forecast as saved. A readback test doubles as an RLS/permissions check. Do not use the running workplace dashboard for race or failure tests.

Shift closing intentionally unchanged: the database transition, Storage upload, and per-employee payroll are distinct steps. Introduce durable, resumable step state after close with a per-shift idempotency key before adding any automatic retry. Photo recovery must use a stable attachment identity and clean up partial uploads; payroll should reconcile the authoritative entire scoped employee batch, not resume from a client guess. In staging, inject failure after close, after the upload, and midway through payroll; verify a repeat does not change the closed-shift ledger, duplicate photos, double payroll adjustments, or send duplicate close notices.

## Dashboard performance preparation

The dashboard indexes the already fetched rows by store and employee once instead of filtering every network-wide row for each store and employee. Database requests, existing permissions, payroll formulas, active-shift cutoffs, and row order are unchanged.

Synthetic comparison (Node 24.18.0; 25 measured runs after warmup; 3,000 shifts, three participants each, 200 employees): the employee-participation stage took 16.20 ms median before and 0.48 ms after on the same inputs, with deep equality and 600,000 vs. 3,000 outer shift visits. This is not a measurement of deployed page latency. Unit tests cover stable row order, missing matches, and the previous first-participant behavior when duplicate records are present.

Cleanup candidates, not removed: nine original public/page-bgs/*.png files total 16,384,979 bytes (15.63 MiB). Their active application routes already use the WebP counterparts. Four more unreferenced originals (public/app-bg.png, public/marble-statues-bg.png, public/procurement-banner.png, public/icons/do4a-shortcut-source.png) total 8,223,581 bytes (7.84 MiB). A tracked-source reference search found no consumers of these filenames. Check external bookmarks/imports and document an archive location before deleting public URLs. Removal would reduce deployment artifact size, not necessarily make the browser faster.
