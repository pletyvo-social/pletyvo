# Media storage

Every uploaded picture is turned into WebP in two sizes, with its metadata removed (camera, GPS position), before anything is stored. Where the files go is up to you.

## On the server (the default)

`MEDIA_STORAGE=local` writes the files to `MEDIA_DIR`. In the Compose setup that is the `media` volume. Back it up with the database ([Operations](./operations.md)). The backend serves the files at `https://your.domain/media/...`.

The backend logs a warning at startup that local files don't suit several containers. With one backend container and a volume, that's fine.

## In an S3-compatible bucket

`MEDIA_STORAGE=s3` stores the files in a bucket on AWS S3, Cloudflare R2, MinIO, Backblaze B2 or another S3-compatible store. Create an access key that can read, write and delete in that bucket only, then set:

```ini
MEDIA_STORAGE=s3
S3_BUCKET=pletyvo-media
S3_ACCESS_KEY_ID=...
S3_SECRET_ACCESS_KEY=...
# Cloudflare R2:
S3_ENDPOINT=https://<account id>.r2.cloudflarestorage.com
S3_REGION=auto
# MinIO and most self-hosted stores also need:
# S3_FORCE_PATH_STYLE=true
```

On AWS, leave `S3_ENDPOINT` empty and set `S3_REGION` to the bucket's region. `S3_PREFIX` puts every file under a folder, for a bucket shared with other things.

## Private or public bucket

- **Private bucket** (leave `MEDIA_PUBLIC_URL` empty): the backend fetches each picture from the bucket and serves it itself at `/media/...`. Nothing in the bucket is public.
- **Public bucket or CDN** (set `MEDIA_PUBLIC_URL`): links point straight at the files, for example an R2 custom domain (`https://media.example.org`) or a CDN in front of the bucket. The backend doesn't carry the traffic. `MEDIA_PUBLIC_URL` is the address of the bucket's root (plus `S3_PREFIX`, which is added on its own).

::: warning Let people read files, not list them
A public bucket must allow reading single files only (S3's `s3:GetObject`), never listing them. Files are stored under random names (`avatars/019/39e/…/full/9f2c4e6a8b0d1f3e.webp`), so nobody can find a picture without its link. A bucket that can be listed gives every link away.
:::

Changing the storage later doesn't move existing files: copy them over with the same names first (for example with `rclone`).
