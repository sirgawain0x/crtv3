# Livepeer Studio → FrameWorks release runbook

TL;DR: #451 is fixed and merged; staging has a successful deployment. G2 added the five required FrameWorks variables scoped to Preview/staging. The approved staging Preview redeploy is READY, with HTTP 200 from both its deployment URL and staging alias. Next comes webhook setup and verification, followed by #407. Production, database, and account changes retain their separate approval gates.

Prepared November 18, 2026 from the supplied spec and GitHub/Vercel reads. The latest checkpoint below supersedes the initial assessment. This document does not certify data migration, FrameWorks E2E, or production cutover.

## Latest checkpoint

- #451: fixed with commit `98f4bdeca5f995e2da1fa675e791c6b55c7a378e`; route type generation, TypeScript, 915 tests across 185 files, and full local production build passed. G2 approved the push and Preview build; Vercel Preview `dpl_FrFHtgsKxJMW9jcUPuhgnML3EPm1` reached READY and its authenticated homepage returned HTTP 200. G2 subsequently merged #451.
- Staging head: `05c320e00bb99ebccfd479e3d501212d8e56b98e`; 0 behind main at the last comparison. Staging deployment `dpl_9r275PiRGd8GShdhFL6tC11X7ZN3` reached READY and its authenticated homepage returned HTTP 200. This deployment predates the new FrameWorks variables.
- Metadata-only verification confirmed `VIDEO_PROVIDER`, `FRAMEWORKS_API_TOKEN`, `FRAMEWORKS_WEBHOOK_SECRET`, `FRAMEWORKS_SIGNING_KID`, and `FRAMEWORKS_SIGNING_PRIVATE_KEY` each target Preview with `gitBranch=staging`. Values were not read. Runtime provider selection, API scope, and key validity remain untested.
- G2's first redeploy targeted main/Production (`dpl_79wbzphGbcCTdixjZSvryeTXzVtb`), rather than staging. G2 then explicitly approved a staging Preview redeploy.
- Approved Preview redeploy: `dpl_8SEhhqWy3dSreV68abZj9NvX4WPH`, staging commit `05c320e0`, URL `https://crtv4-qdji0adep-creative-projects.vercel.app`; READY. Vercel build completed in 16m; compilation, TypeScript, and generation of all 118 static pages passed. Both this URL and `https://crtv4-git-staging-creative-projects.vercel.app/` returned HTTP 200 with application HTML through authenticated access. No duplicate build was requested.
- Next gate: register the FrameWorks webhook at `https://crtv4-git-staging-creative-projects.vercel.app/api/livepeer/webhook` using an approved delivery-access method; the Preview is protected, so authenticated homepage access does not prove external webhook delivery works. Signed tests and test-row writes require the specified backup/approval gates. No webhook registration, database writes, migration apply, production promote, or provider cutover has been performed by this agent.

Steps 0 and the build repair in step 1 are complete. The older step 1 diagnosis below is retained as initial context; do not repeat its failed heap-only fix.

## Initial assessment (superseded where noted above)

| Item | Fresh evidence | Consequence |
| --- | --- | --- |
| Production/main | `465d186c3c788dc8ba30863628fa19e1b99a07d1`; READY deployment `dpl_7HRMJ4Eft73mS5SKCFuPL5ED3CqH` in the returned recent history | Preserve as rollback target; recheck current production alias before release |
| Staging | `ca121bca203183cba2689c18e81cf3473d8774a9`; 13 commits ahead of main, 0 behind | Do not repeat the sync |
| [#448](https://github.com/sirgawain0x/crtv3/pull/448) | Merged as `d0d75ce3ce01dc6698f53f21047e8f2162b1a6d1` | B's filename is `20261118030259_creator_profiles_column_lock.sql`; fetched header says applied live |
| [#450](https://github.com/sirgawain0x/crtv3/pull/450) | Merged main into staging as `ca121bca...` | History sync complete |
| Staging deployment | `dpl_8uuRCzjun5yZcqZa9Y2xPhpkPpbV`, ERROR, `out_of_memory`; READY-only staging query returned no deployments | Builds now execute; do not claim staging has been successfully deployed |
| [#451](https://github.com/sirgawain0x/crtv3/pull/451) | Draft, `14fca6a1e66da64cb9cdc459539c5c8edd2486a8`; typecheck/Bugbot pass, Vercel fails | Build script and vercel.json lower heap from 6144 to 4096 MB. Deployment `dpl_9AnRdnJxDeeMaK9W8q1c2cTBoPDn` aborts with V8 heap exhaustion during optimized compilation. Do not merge as a proven fix |
| [#426](https://github.com/sirgawain0x/crtv3/pull/426) | Open, ready for review; `cc8e61cf7c9acd28244d752508415b271bda0b18`; 10 ahead / 0 behind staging; CI and Bugbot pass; READY preview `dpl_GdjKrNQrFYKBtsdy2Uf8fuhEYQsN` | Recommend keeping tooling. All returned Bugbot threads resolved, but approval-router review says Not approved and needs reconciliation; no current explicit QA/CTO gate established |
| [#407](https://github.com/sirgawain0x/crtv3/issues/407), [#409](https://github.com/sirgawain0x/crtv3/issues/409), [#410](https://github.com/sirgawain0x/crtv3/issues/410), [#435](https://github.com/sirgawain0x/crtv3/issues/435) | Open | Schema/import/remap, E2E, release, and stored subtitles remain tracked work |
| Vercel env inventory | `decrypt=false`; response explicitly truncated; no FrameWorks names among visible entries | Absence is not fully verified. Do not treat the truncated response as a complete inventory |
| Project | `crtv4`, `prj_WAe0gLGzEnfAUyPfyFyqUjS7Lipf`, team `team_9uA5FPSc9BJkiYc1itzFW5f7` | Previews have SSO protection; webhook delivery needs an approved supported access path |

The exact ignored-build command remains unverified: get_project does not expose it. Successful feature previews and attempted staging builds supersede the claim that every non-main build is cancelled. Do not change this setting merely because the older spec says to.

Live database counts, migration ledger, Mega checksums, Studio inventory, the failed November 16 archive, DNS needs, and shutdown notice were NOT independently rechecked. Counts below are planning baselines from the supplied report, not current measurements. Working shutdown date is November 30; confirm from the actual notice. Target QA Monday November 23; cutover Tuesday November 24, fallback Wednesday November 25. Issue bodies contain inconsistent weekday labels; use these calendar dates.

## Controls for every step

- Pixel prepares code; QA gates behavior; CTO reviews/merges/applies; G2 approves protected actions. A successful bot check is not itself QA, CTO, or G2 approval.
- Feature PRs squash into staging. main/staging sync and production promotion use merge commits. No force pushes.
- Every merge requires tsc and full Vitest green for the exact head, Bugbot High/Medium triage, QA gate, and CTO review. Read check descriptions: cancelled Vercel builds are not deployment evidence.
- Use `Related to #...` on staging PRs. Never use a closing keyword for #401 or #405. Repeat intended closing lines in the final promote body.
- Previews share production Supabase. Backup before migration/remap or approved test writes; label and isolate test rows. Cleanup/deletion requires approval too.
- Never print or commit env values, keys, stream keys, signed URLs, JWTs, or raw provider errors that contain them. Use metadata-only env inspection; never env pull or decrypted reads for this audit. Keep private inventory/ID maps/backups outside Git with restrictive permissions.
- Preserve upload authentication in both providers. JWTs remain ES256 + kid, aud=playbackId, expiry 300s, no unsigned fallback.
- No secret/key rotation, creator contact, Studio/FrameWorks account change, DNS, new spend, DB apply, auth change, production merge, or provider flip without its explicit G2 gate. Approval for Preview does not cover Production.
- Existing checkout has unrelated uncommitted work on `codex/fix-earn-server-rpc`. Do not checkout another branch, stash, reset, or run migration release checks against that tree. Use an isolated clean checkout/worktree for implementation and validation.

## Read-only refresh commands

These use explicit repo scope and do not deploy. Fetch only in the isolated release checkout when needed.

```bash
gh api 'repos/sirgawain0x/crtv3/compare/main...staging' --jq '{ahead_by,behind_by,status,main:.base_commit.sha}'
gh pr list --repo sirgawain0x/crtv3 --state open --json number,title,headRefOid,baseRefName,isDraft,url
gh pr checks 426 --repo sirgawain0x/crtv3
gh pr checks 451 --repo sirgawain0x/crtv3
gh pr diff 451 --repo sirgawain0x/crtv3
```

In the clean checkout, validate the reviewed revision using the repository's workflow:

```bash
yarn install --production=false --network-timeout 600000
npx next typegen
npx tsc --noEmit
npx vitest run
yarn build
```

Run builds locally without production credentials where possible. Live test writes and billable cloud builds still need the specified approval. Record SHA, command exit codes, review links, and deployment ID, never secrets. CI's `typecheck` job currently includes Next typegen, tsc, AND Vitest; inspect its steps, not only the job name.

## Ordered execution and stop points

### 0. Completed housekeeping

Check: main→staging comparison reports behind_by=0. #448's corrected filename/header is present. Do not reapply A or B merely because their SQL is now committed.

Rollback if needed: CTO prepares a revert PR for #450's merge using first parent (`git revert -m 1 ca121bca203183cba2689c18e81cf3473d8774a9`), then the normal gates. Reverting the migration record does not undo live SQL. Rollback B explicitly before deploying app code older than `465d186c`.

### 1. Restore a successful staging build — #451

Pixel/CTO first compare failed staging and #451 with successful #426: commit diff, build settings, machine resources, cache status, and the exact failure phase. The 4 GB change exhausts the compilation heap; lowering heap alone is not demonstrated to solve this. Keep Next type checking enabled. Prepare a corrected #451 with a successful full build and all merge gates; do not buy a larger builder or change project settings without approval.

G2 stop: before a billable retry, builder/project setting change, ignored-build change, or manual preview deployment. Record current settings first. If the ignored-build rule actually needs changing, proposed shell expression is:

```sh
[ "$VERCEL_GIT_COMMIT_REF" != "main" ] && [ "$VERCEL_GIT_COMMIT_REF" != "staging" ] && exit 0 || exit 1
```

This is a candidate for review, not a setting applied by this runbook; it also ignores feature previews. Preserve currently approved preview behavior unless G2 chooses otherwise.

CTO merge command, only after all gates and a newly reviewed head SHA are recorded:

```bash
gh pr merge 451 --repo sirgawain0x/crtv3 --squash --match-head-commit "$REVIEWED_BUILD_SHA"
```

Check: a READY deployment built from the resulting staging SHA, authenticated `/` returns 200, and basic page smoke passes. A successful feature preview is useful evidence but does not satisfy the staging gate. Rollback: reviewed revert PR for the build change; restore exact prior project setting if changed. Do not roll production back as part of fixing Preview.

### 2. Keep archive tooling — #426 / #442

Recommendation: retain #426 for repeatable inventory/checksum/resume verification and as the basis for #407. Its branch is synced today and the READY preview demonstrates a real build. Reconcile the stale negative approval-router review against the later clean Bugbot run; obtain explicit current-head QA and CTO approval. Recheck after #451 changes staging; sync and rerun gates if necessary.

After the gates, CTO may squash merge using the reviewed head (current value below; replace if changed):

```bash
gh pr merge 426 --repo sirgawain0x/crtv3 --squash --match-head-commit cc8e61cf7c9acd28244d752508415b271bda0b18
```

Check: CLI remains read-only by default; complete inventory; nonzero failures; checksum/quarantine/resume tests green. Do not close #442 via a staging keyword. Rollback: revert the resulting squash commit through review. Do not delete existing archive files.

### 3. Preview credentials, endpoint, and safe webhook path

G2 creates/enters these privately: FRAMEWORKS_API_TOKEN (streams:write), FRAMEWORKS_WEBHOOK_SECRET, FRAMEWORKS_SIGNING_KID, FRAMEWORKS_SIGNING_PRIVATE_KEY. Optional FRAMEWORKS_GRAPHQL_URL. Set VIDEO_PROVIDER=frameworks only on the staging branch's Preview scope, not every Preview. First obtain a complete names/targets/branch inventory through the dashboard or another metadata-only route; the MCP response was truncated.

G2 stop: explicit Preview secret/env authorization, FrameWorks account/webhook authorization, and shared-DB test-write authorization after backup. Production remains separate.

Register `<approved-staging-preview>/api/livepeer/webhook` before test traffic or imports that produce events. Verify deployment protection will let FrameWorks deliver events; browser SSO success alone is insufficient. Do not disable protection globally or put bypass credentials in logs/committed URLs. Fix access only through an approved supported method.

Check: synthetic signed event 2xx, tampered event 401, stale event rejected; stream.live/idle and recording/upload/clip.ready update only designated test records. Record event IDs/statuses, no signatures or raw payload secrets. Ensure imported assets cannot accidentally update live rows through webhooks. Rollback: disable/remove only the new webhook and restore prior Preview env after approval; retain Livepeer webhook. Restoring env requires a new deployment to take effect.

### 4. #407 additive schema PR — not yet implemented

Pixel prepares a separate PR with Related to #407: up SQL, rollback under supabase/rollbacks, generated types, catalog verification, backward compatibility tests. Cover video_assets, streams, shoppable_videos, hack_beta_submissions, metoken_transactions, and public_video_assets view. Preserve old Livepeer IDs and integer foreign keys. Store FrameWorks artifactHash, never storage node.id.

Before apply: G2 explicit DB approval + verified private backup and restore instructions; CTO checks live migration ledger and uses exactly the same version in Git. Do not run broad `supabase db push` against unreviewed pending migrations.

Read-only catalog check (via the approved database connection; no credentials in command text):

```sql
SELECT table_name, column_name, data_type
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name IN ('video_assets','streams','shoppable_videos',
                    'hack_beta_submissions','metoken_transactions','public_video_assets')
ORDER BY table_name, ordinal_position;
```

Check: expected new columns/view grants, old app still works, types regenerated, CI and production smoke pass. Rollback: reviewed down SQL drops only added objects after dependent code is removed/rolled back; preserve original ID data and grants. Do not treat a schema provider column as implemented per-row routing.

No schema filename or apply command is provided yet: the SQL does not exist, live ledger has not been rechecked, and applying a guessed command would bypass the requested review gate. The schema PR must supply the exact reviewed artifact and application command before approval.

### 5. #407 import/ID map PR — not yet implemented

Build resumable importVodAsset tooling with bounded concurrency, 429 backoff, durable atomic checkpoints, duplicate prevention across process restarts, polling to ready, and a private ID map. Persist Studio asset/playback IDs → FrameWorks artifactHash/playback IDs. Reconcile ambiguous timeout outcomes before retrying; do not blindly create duplicates.

G2 stop: approve import source and associated spend/account writes. Studio downloadUrl is the proposed source before shutdown; Mega export links require separate external-sharing approval. Register webhook first.

Check: trial 3–5 assets, then all currently ready assets. Baseline is 44, not a permanent constant. Verify durations, byte sizes/checksums against Mega originals, and coverage for every published DB row. Fail on missing/duplicate mappings. Import script plus actual CLI and rollback manifest must be reviewed before running; they do not exist on staging today.

Rollback: DB stays untouched by the import tool; explicitly ensure webhook side effects are isolated too. Deleting imported FrameWorks assets is a separate G2-approved action. Keep the import manifest even on failure.

### 6. #407 remap/streams PR — not yet implemented

Dry-run must enumerate exact rows/embeds, original and new IDs/provider, source snapshot, and private rollback file. Cover parent_playback_id, all playback references, and public view behavior. Use transaction boundaries, expected-old-value checks, and abort on data drift. Repeat dry-run immediately before apply; backup and G2 approval must match that final plan.

Baselines: 27 published + 24 draft video_assets; 16 drafts have no Studio source. There are 57 metoken_transactions, 26 populated playback references, 12 distinct IDs, 7 distinct unmatched IDs; 7 hack submissions match videos; 5 streams; shoppable_videos empty. These need fresh counts. Do not mark unmapped drafts migrated or silently lose historical references.

G2 decisions: handling 16 DB-only drafts; whether 7 unmatched historical metoken playback IDs remain legacy or are mapped; acceptance of 6 stuck Studio uploads as unrecoverable. Stream creation/account changes need explicit approval; do not expose new keys. Recreate the 5 streams; IDs/keys are not portable. Creator notifications and any key rotation require separate go.

Check: final counts equal approved dry-run, every published video plays, historical exceptions are explicit, new stream settings/recordings verified. Rollback: approved generated conditional rollback restores original references/provider without overwriting newer edits; switch back to valid Livepeer streams. No DB apply command exists yet; remap PR must provide it along with tested rollback.

Global routing means updating additive columns alone will not make the app use them. The PR must prove which existing fields are read and how retained Livepeer IDs support rollback. There is no assumed dual run.

### 7. #435 subtitles + #409 staging QA

Prepare/review the stored-subtitles fix before cutover. QA evidence must identify SHA, deployment, test wallet/rows, device, expected/actual outcome, and timestamp. Get approval for test writes; even test-only cleanup is a data action.

Required: OBS RTMP and browser WHIP → live playback; wallet-authenticated VOD upload → playback; anonymous/foreign-wallet upload denial in both modes; ES256 scoped 300s JWT with kid, wrong-audience/expired rejection; clips, recordings, all webhook types, repeat deliveries, views, casting, embeds, TV/creator pages, meToken dialogs, stored subtitles, and all migrated published assets. Desktop, iOS Safari, Android. Reconcile the known broken metoken write routes separately; do not weaken DB hardening or add auth changes without G2's approval.

Stop before release for P0/P1, missing published media, failed signatures, missing rollback data, or unapproved dedupe risk. Current dedupe is per-instance; require explicit release risk acceptance or reviewed durable idempotency before prod. QA gate and CTO sign-off belong on #409 when posting evidence is authorized. Rollback: restore prior Preview deployment/env and use approved test cleanup/DB rollback for any test side effects.

### 8. Final archive delta — target November 23, plus release reconciliation

Inspect the November 16 failed job manually on the archive host. Last reported successful archive: 44 originals / 5,660,021,068 bytes under `/crtv3-vod-archive/2026-11-10`. November 17 size/ID check did not rehash SHA-256. No archive-host access was established in this assessment.

Once #426 is available in a clean checkout, the actual read-only inventory CLI is:

```bash
npx tsx scripts/livepeer-studio-vod-inventory.ts --json /private/tmp/livepeer-studio-inventory.json --csv /private/tmp/livepeer-studio-inventory.csv
```

Run in a private directory with `umask 077` and approved privately injected credentials. Do not paste its outputs into chat. Archive mode exists as `npx tsx scripts/livepeer-studio-vod-inventory.ts --archive "$APPROVED_ARCHIVE_DIRECTORY"`; this downloads to local disk, not Mega. Do not invent a Mega command: validate the actual box scripts and their destination before running. Existing archive approval covers the established routine; new storage spend needs G2 approval.

Check fresh Studio ready IDs exactly equal archived ready IDs with size + SHA-256, not only count. Preserve prior manifests and update import/remap for the delta. Because there is no approved upload freeze, repeat reconciliation close to cutover to cover November 23→cutover changes. Rollback: preserve additive copies; do not delete archive data.

### 9. Promote staging → main, while Livepeer remains active

Require #409 sign-off, archive/data gates, #435 resolution, all current-head checks, reviewed promote diff, rollback artifacts, and G2 explicit production merge approval. Recheck staging behind_by=0; if main moved, sync through a reviewed merge commit first.

Prepare a private local PR body file with the final reviewed summary, checks, rollback target, Related to #401/#405, and intended closing lines `Fixes #403` and `Closes #408`. Include additional closing lines only for accepted completed issues. Never close #401/#405 via keywords.

After preparation, create/review the promote PR:

```bash
gh pr create --repo sirgawain0x/crtv3 --base main --head staging --title 'Promote reviewed FrameWorks migration to production' --body-file "$REVIEWED_PROMOTE_BODY_FILE"
```

Only after G2 approval and QA/CTO gates:

```bash
gh pr merge "$PROMOTE_PR_NUMBER" --repo sirgawain0x/crtv3 --merge --match-head-commit "$REVIEWED_STAGING_SHA"
```

Check READY production deployment and upload smoke immediately: #440's wallet check affects Livepeer uploads at this promote, before provider flip. Verify creator pages/meToken dialogs. Rollback: use recorded compatible production deployment, preserving B's explicit-column requirement. Never roll earlier than 465d186c before approved rollback of B at supabase/rollbacks/20261118030259_creator_profiles_column_lock_rollback.sql.

### 10. Production credentials, provider flip, and observation — #410

Separate G2 approvals: Production env/secrets, stream recreation/remap apply, creator announcement/ingest delivery, provider flip, and DNS if actually needed. Record exact approvals and rollback deployment ID before touching production. Enter secrets privately; never reuse Preview authorization as Production authorization.

Prepare the production webhook/access path before traffic and approve a test plan that does not drop events: one route accepts only the active provider. Verify the production FRAMEWORKS_WEBHOOK_SECRET matches the registered endpoint; provider/env deployment activation must be coordinated. Preserve the Livepeer webhook and credentials. Drain in-flight uploads/streams in an approved quiet window; upload tickets depend on the active provider webhook secret. No implied permission to rotate keys.

Set Production VIDEO_PROVIDER=frameworks and deploy the reviewed revision after approval. Captions/translation off at cutover; text-to-image off by November 30 (unless G2 explicitly approves earlier). Do not accidentally move that separate date through a blanket flag change. Deliver creator instructions only with separate authorization, without exposing keys in chat. Global provider flip is a hard switch affecting webhook verification and upload tickets.

Check production live/VOD/upload/gated playback/recordings/webhooks, migrated assets, embeds, creator pages, meToken dialogs; verify zero error spike, then monitor for 48 hours in the current release task. No automation is created here. Check Studio usage trends to zero. Establish approved telemetry access; do not assume Sentry is configured.

Rollback trigger: signature/auth failures, missing media, failed uploads/live, broken creator pages, or P0/P1. Execute the preapproved rollback: restore VIDEO_PROVIDER=livepeer and compatible deployment, restore ID references using the approved remap rollback, restore Livepeer ingest instructions through approved communication. Env edit alone does not update an existing deployment. Studio must still be operational for this rollback. Restore old webhook routing consistently. Rollback DB locks only where required and explicitly approved.

### 11. Decommission

Before working November 30 deadline: verified final archive, zero Studio use/API calls, AI flags off on their approved schedule, release observation complete; manually close #405 only after playback verification and #401 only after decommission, with authorized issue updates. Confirm shutdown timing from the actual Studio notice.

After November 30: separate approved PR to remove Livepeer code/env. Deleting old columns, assets, or backups requires separate approval. There is no Livepeer rollback after service shutdown.

## Next decisions, without granting blanket release permission

1. Keep #426 as recommended, then obtain current-head QA + CTO review and reconcile the router rejection. This does not authorize archive deletion or account changes.
2. Fix #451 in an isolated checkout; approve any needed Preview build spend/settings change only after the proposed change and previous settings are recorded. Do not merge the currently failing fix.
3. G2 privately provisions Preview credentials and approves staging-scoped configuration/webhook/test writes after backup. Confirm exact shutdown notice and the draft/orphan/unrecoverable asset decisions before data apply.

Future schema/import/remap PRs must turn their specifications into reviewed SQL/scripts and exact commands. Those commands cannot truthfully be presented as executable today. Production merge/cutover remain later independent approval gates.
