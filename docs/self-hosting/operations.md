# Upgrades, backups and logs

All commands run in `apps/backend/deploy`.

## Upgrading

```bash
git pull
docker compose up -d --build
```

`migrate` applies the new version's migrations before the new backend starts. They run in a single transaction: if one fails, nothing changes, the new backend doesn't start, and the old one keeps running. Its log says why:

```bash
docker compose logs migrate
```

## Backups

Back up three things:

- **The database** holds everything people wrote, their accounts, and each actor's private signing keys.
- **The `media` volume** holds the uploaded pictures (with S3 storage, the bucket holds them instead).
- **`.env`** holds the secrets.

Redis only holds a cache and the queue of activities waiting to be delivered, so it doesn't need a backup.

```bash
# Database
docker compose exec -T postgres pg_dump -U pletyvo -Fc pletyvo > pletyvo.dump

# Pictures
docker run --rm -v pletyvo_media:/media:ro -v "$PWD":/backup alpine \
  tar czf /backup/media.tar.gz -C /media .
```

::: warning Keep backups private
A database dump contains password hashes and every actor's private key. Anyone holding it can sign activities as your users. Encrypt backups that leave the server.
:::

To restore the database into a fresh instance, start only Postgres, restore the dump, then start everything:

```bash
docker compose up -d postgres
docker compose exec -T postgres pg_restore -U pletyvo -d pletyvo --clean --if-exists < pletyvo.dump
docker compose up -d
```

## Logs

```bash
docker compose logs -f backend
```

The backend logs one JSON object per line. Activity records (`"context":"Activity"`) carry ids only, never emails, names, addresses or post text.

## Health

`GET /api/v1/health` answers `200` while the backend can reach its database, and `503` when it can't or while it shuts down. The image's own health check uses it, so `docker compose ps` shows `healthy`.

## Stopping and restarting

`docker compose stop` sends the backend `SIGTERM`. It stops accepting requests, finishes what is in progress (deliveries included), closes its connections and exits. It has 30 seconds to do so before Docker kills it.
