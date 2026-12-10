# Configuration

The backend is configured with environment variables. With the Compose setup, they live in `apps/backend/deploy/.env`. The database host, user and name, `REDIS_URL` and `DB_RUN_MIGRATIONS=false` are already set in `compose.yaml`, and the image itself sets `NODE_ENV=production`.

Every value is checked when the backend starts. If one is missing or malformed, the backend exits, and its log (`docker compose logs backend`) names each problem. Leaving a value empty (`KEY=`) is the same as leaving it out.

In production, `INSTANCE_URL` and `MEDIA_PUBLIC_URL` must use `https://`.

## All settings

<!--@include: ../../apps/backend/README.md#config-->

This table is the one in [apps/backend/README.md](https://github.com/pletyvo-social/pletyvo/blob/main/apps/backend/README.md#configuration), which developers keep up to date.
