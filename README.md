# backend-core

API for the Hurghada charities platform.

## Stack

- NestJS (TypeScript)
- PostgreSQL with Prisma ORM

The web front end lives in [web-app](https://github.com/Abdelghani-Adel/charities-web-app).

## Local development

Requires Node 22+, pnpm 10 and PostgreSQL 18 installed locally (user `postgres`).

```bash
cp .env.example .env
psql -U postgres -c "create database charities" -c "create database charities_test"
pnpm install
pnpm db:migrate           # apply Prisma migrations
pnpm db:seed              # create the super admin account
pnpm start:dev            # http://localhost:3000
```

`pnpm db:test-people` adds ten made-up indigents to the local database, with names ending in "(تجربة)"; `pnpm db:test-people --remove` deletes them and any aid recorded for them.

Other scripts: `pnpm test` (unit), `pnpm test:e2e` (against `TEST_DATABASE_URL`, migrated automatically, never wiped), `pnpm lint`, `pnpm build`, `pnpm db:studio`.

The seeded super admin signs in with `SEED_SUPER_ADMIN_USERNAME` / `SEED_SUPER_ADMIN_PASSWORD` from `.env` and must change the password at first login.

## Deployment

Pushing to `main` deploys to the Vercel project `charities-backend-core` (`vercel.json`), in Frankfurt next to its Neon database. `api/index.js` serves the output of `nest build` through `src/serverless.ts`, put in one file by `scripts/vercel-bundle.mjs`. The production build applies new migrations first (`scripts/vercel-migrate.mjs`). Set `WEB_APP_ORIGIN` there to the public address of the web app, or every change is refused with `BAD_ORIGIN`. Vercel refuses request bodies over 4.5 MB, so imports stop at 4 MB.

## How access works

- Sign-in uses server-side sessions: an httpOnly `sid` cookie holding a random token whose SHA-256 is stored in `sessions`.
- `AccessGuard` (global) checks the session, then a pending password change, then `@RequirePermission(...)`. Routes need `@Public()`, `@Authenticated()` or `@RequirePermission()`; anything else is denied.
- Who holds which permission lives in one place: `src/auth/permissions.ts`. Who may act on which user lives in `src/auth/policies.ts`, with `charityScope(actor)` for charity-owned queries.
- Every change records an audit entry through `AuditService.record(entry, tx)` inside the same transaction. The `audit_logs` table rejects UPDATE and DELETE.
- Errors always come back as `{ statusCode, code, message, details? }`; codes are listed in `src/common/errors/app-error.ts`.
- Every list is paged: take `pageParam` and `sizeParam` in the query schema, use `paging(page, size)` and answer `{ total, pageSize, items }` (`src/common/paging.ts`). End `orderBy` with `id` so pages never overlap. Whole lists are only for filling dropdowns (`/lists`, `/charities/options`).

## Indigent registry

- A charity's new person is an `indigent_requests` row until a reviewer approves it; only then does it enter `indigents`. Reviewers can also add directly.
- Changes to a registered person work the same way: a charity sends an edit request with a reason (`POST /api/indigent-requests/edit`), stored as `{ before, after }` for the changed fields only, and nothing changes until a reviewer approves it. A charity has one open edit request per person and can't change the National ID. Reviewers (`indigents.review`) edit directly with `PATCH /api/indigents/:id`, National ID included.
- National IDs, names and phones never go in URLs, which are logged. The lists of people (`GET /api/indigents`, `GET /api/distributions/:id/people`) take their filters in the query string and the search text, URI-encoded, in the `X-Search` header (`@SearchText()`); a whole National ID is looked up with `POST /api/indigents/lookup`.
- The super admin imports lists from `.xlsx` or CSV (`src/indigents/import`). Column headings are matched in `import-rows.ts`; the downloadable templates in `src/indigents/import/templates` must keep the same headings. `template.ts` writes the current areas and types into the Excel one when it is downloaded.

## Aid

- `POST /api/aid` records the same aid for one or more people, one record each (`src/aid`). Only charity users hold `aid.record`.
- Any query that returns aid must go through `visibleAid(actor)` in `src/auth/policies.ts`: public aid, plus the actor's own charity's, or everything with `reports.view_all`. The duplicate check uses it too, so another charity's private aid never shows or causes a warning.
- When someone already received the same category within its window, the answer is 409 `DUPLICATE_AID` with the matching aid, and nothing is saved. Sending it again with a reason for each of those people, or without them, saves it.
- Only the charity that recorded aid can correct it (`PUT /api/aid/:id`) or cancel it (`POST /api/aid/:id/cancel`, reason required, no undo); others get 404. That works for 24 hours after recording. Later it takes a request (`POST /api/indigent-requests/aid`) that joins the same review queue, and approving it makes the change. Requests about private aid are shown only to reviewers who also hold `reports.view_all`. Changing the category or date runs the duplicate check again. Cancelled aid stays in the history but counts in no warning and no total, and its reason is shown only to that charity and admins.

## Distribution days

- A distribution has a first day but no last one: nobody knows ahead how many days it takes. It goes on until the owner ends it.
- A charity owner (`distributions.manage`) prepares a distribution and its list of people (`src/distributions`); every user of that charity marks people as received with `aid.record`. Other charities get 404.
- `POST /api/distributions/:id/people/:indigentId/receive` records normal aid through `AidService.save`, dated the day they received (today, or an earlier `day` when a paper list is entered), with its id as `batch_id`. The duplicate check runs again at that moment; a reason written on the list beforehand answers it.
- Someone counts as received while the aid of their row is active. Cancelling that aid puts them back in the queue, so there is no separate undo.
- The row of the distribution is locked shared while someone is marked and exclusively while it is changed, and the person's row is locked too, so nobody is given twice.
- Once someone has received, the first day, category, value and visibility are fixed, and it can be closed but not cancelled. The same goes for each record of aid it gave: only its description and notes can be corrected, and anything else is a cancellation.

## Abuse reports

- A charity reports a person with `POST /api/abuse-reports` (`src/abuse`), one pending report per person and type. Whoever holds `abuse.moderate` confirms or rejects it, once.
- Any query that returns reports must go through `visibleReports(actor)` in `src/auth/policies.ts`: confirmed reports, plus the actor's own charity's, or everything with `abuse.moderate`.
- Confirming sets `isFlagged` on the person, which everyone sees. It is a warning only and blocks nothing.
- A report confirmed by mistake is withdrawn (`POST /api/abuse-reports/:id/withdraw`): it becomes rejected, so other charities no longer see it, and the flag goes unless another confirmed report is left. `POST /api/indigents/:id/clear-flag` takes only the flag off and leaves the reports. Both need `abuse.moderate` and a reason.
- Other charities see which charity reported, but not which employee, nor the reviewer's note.

## Fundraising cases

- An owner opens a case for a person with `POST /api/fundraising` (`src/fundraising`, `fundraising.manage`). Every charity and admin sees every case, and all of them may record a contribution (`fundraising.contribute`). Only amounts are kept; no money passes through the platform.
- A contribution is from the user's own charity or from an outside donor, whose name is optional. One recorded by mistake is cancelled with a reason by the side that recorded it; it stays in the list but counts in no total.
- The status follows the total: `funded` from the target up, `open` below it, also after a cancelled contribution or a changed target. A funded case still takes contributions.
- The owner of the charity that opened the case may change it, and ends it as `closed` or `cancelled` with a note that everyone sees. An ended case cannot be changed.

## Notifications

- `NotificationsService.send` (`src/notifications`) saves one row per person inside the transaction of the change itself. Only the kind of news and the id of what it is about are stored; names are read when shown, under the same rules as the screens, and the web app writes the text.
- A decided request or abuse report goes to whoever sent it and the owners of their charity. A confirmed report also goes to charities that gave the person aid, and is taken back from everyone if the confirmation is undone. A new case goes to every other charity and all admins, and a funded one to its owners and all admins.
- Admins who can decide it hear of each request or abuse report that is sent. Once one of them decides, it counts as read for the others.
- The web app asks `GET /api/notifications/unread-count` every minute. The route is marked `@NotActivity()`, so it does not keep an idle session alive.

## Charity's report and dashboards

`src/reports/reports.service.ts` counts for the reports and `figures.service.ts` for the dashboards; cancelled aid never counts.

- `GET /api/reports/charity`: what the user's own charity gave: the main figures, the same for the period in `compareFrom` and `compareTo`, categories, and at least twelve whole months for the chart. `/people` lists who it helped and `/records` the aid behind the totals.
- `GET /api/reports/platform`: the same for all charities. `/charities` and `/areas` split it (areas with the people on the list, helped or not), and `/duplicates` lists people who received the same kind of aid from several charities within the days its category warns about. All need `reports.view_all`, since they include private aid.
- The paged ones take `sort` (`money`, or `-money` for the highest first), and `whole=true` for up to 2,000 rows at once, to print.
- `GET /api/dashboard/charity`: the charity's figures, its latest aid and how many of its requests are open.
- `GET /api/dashboard/platform`: for admins. Aid is counted through `visibleAid(actor)`, and what waits for a decision is `null` without the permission to decide it.

## Person's report

`GET /api/indigents/:id/report` (`src/reports`) returns the aid the actor may see, the confirmed abuse reports and the fundraising cases that were not cancelled, by period and category, for the page that is printed. It is the one list that is not paged.

## Audit log

- Every action has a name in `src/audit/audit.actions.ts`; `AuditService` takes no other. A new one also needs a label in the web app (`audit.action`).
- `GET /api/audit-log` needs `audit.view` and is paged. Holding it gives no other access: entries about private aid, unconfirmed abuse reports and requests come back with `hidden: true` and no details unless the reader also holds the permission for those.
- Days in filters are days in Egypt: `src/common/period.ts`.

## Managed lists

- Areas (`districts`), indigent types and aid categories are edited in the app by whoever holds `lists.manage`: the super admin, and admins who were given it (`src/lists`).
- Records point at an entry by id, so renaming one shows everywhere. Entries are switched off, never deleted.
- The unit of an aid category is fixed once aid or a distribution uses it: changing it answers 409 with `details.field` = `unitType`.
- The super admin creates admins and sets their permissions through `/admins`.
