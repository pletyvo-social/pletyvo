# Media storage

Every uploaded picture is turned into WebP in two sizes, with its metadata removed (camera, GPS position), before anything is stored. Where the files go is up to you.

## On the server (the default)

`MEDIA_STORAGE=local` writes the files to `MEDIA_DIR`. In the Compose setup that is the `media` volume. Back it up with the database ([Operations](./operations.md)). The backend serves the files at `https://your.domain/media/...`.

The backend logs a warning at startup that local files don't suit several containers. With the containers of one machine sharing the volume (one backend, or a backend and its [workers](./docker.md#a-worker-beside-the-backend)), that's fine.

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

## Encrypted files of messages

Files people send in private messages are encrypted on their device before upload, so the server stores bytes it cannot read. They live in the same storage as pictures, under `e2ee/`, each at a random 64-character name with no extension, and are never processed.

They are served like the rest: by the backend at `/media/e2ee/...` with a private bucket, or straight from `MEDIA_PUBLIC_URL` when it is set. A link gives ciphertext only, and only the two people of a conversation are handed it. The rule above matters here too: a bucket that can be listed gives every link away.

::: warning A public media address must allow cross-origin reads
The app downloads an encrypted file with a script to decrypt it, which pictures never need. So the address behind `MEDIA_PUBLIC_URL` must answer `GET` with an `Access-Control-Allow-Origin` header for your app's address (`https://your.domain`). On S3 and R2 that is the bucket's CORS configuration; on a CDN or web server, a response header. Without it pictures still show, and files in messages fail to open.
:::

A file is at most 25 MiB. Uploads that no message used are deleted after a day, and a message's files go when the message is deleted. What this encryption does and does not protect is in [Encrypted messages](../guide/encrypted-messages.md).

Changing the storage later doesn't move existing files: copy them over with the same names first (for example with `rclone`).
