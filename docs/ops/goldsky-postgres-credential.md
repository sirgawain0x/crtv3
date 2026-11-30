# Goldsky Postgres pipelines and the database credential

Three checked-in pipeline configs sink Goldsky data into this database. All of them reference the same secret:

| config | pipeline | sink tables |
| --- | --- | --- |
| `pipeline-metokens-balances.yaml` | `pipeline-metokens-balances` | `metoken_subgraph_balances` |
| `pipeline-metokens-all.yaml` | `pipeline-metokens-all` | `metoken_subscribes`, `metoken_mints`, and further metoken tables |
| `pipeline-metokens-subscribes-turbo.yaml` | `pipeline-metokens-subscribes-turbo` | `metoken_subscribes` |

Secret name: **`POSTGRES_SECRET_CMJIQCIFZ0`**. It holds the database host, user, password and name, and
`update-goldsky-secret-from-vercel.sh` refreshes it from the `POSTGRES_*` environment variables.

## Status as of 2026-11-29

- the secret exists in the active Goldsky project (`Creative Organization DAO-alchemy`)
- `goldsky turbo list` reports **no pipelines**, and the MeToken pipeline names return `404`
- `goldsky mirror list` reports only `creative-finance-lending`, which has no Postgres sink

So **no deployed pipeline currently writes to these tables through this secret.** The credential rotation therefore
has no live Goldsky impact — but the risk is latent rather than gone: applying any of these configs while the secret
is stale would fail to authenticate, and the failure would show up as tables receiving no new rows rather than as a
loud error.

## Before applying any of these pipelines

1. confirm the secret matches the **current** database password:
   ```bash
   goldsky secret list
   ```
2. if it was last updated before a password rotation, refresh it first:
   ```bash
   POSTGRES_PASSWORD='***' POSTGRES_HOST='aws-1-us-east-2.pooler.supabase.com' \
   POSTGRES_USER='postgres.zdeiezfoemibjgrkyzvs' POSTGRES_DATABASE='postgres' \
     bash update-goldsky-secret-from-vercel.sh
   ```
3. apply, then confirm rows actually arrive — not just that the pipeline is "running":
   ```bash
   goldsky turbo apply pipeline-metokens-subscribes-turbo.yaml
   goldsky turbo logs pipeline-metokens-subscribes-turbo
   ```
4. check the tables directly. A pipeline in a healthy state with a stale credential looks identical to one with no
   activity, so the table is the only honest signal:
   ```sql
   select max(created_at) from public.metoken_subscribes;
   select max(created_at) from public.metoken_mints;
   ```

## Why this is documented

The database password was rotated on 2026-11-28 after appearing in a session transcript. The application runtime does
**not** use it — the web app reads Postgres through the Supabase REST API with a service-role key — so nothing in
production exercised the new password. These pipelines are the one place a stale copy could still be lying around,
and their failure mode is silent.
