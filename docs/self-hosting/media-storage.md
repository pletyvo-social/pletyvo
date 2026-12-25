# Media storage

Every uploaded picture is turned into WebP in two sizes, with its metadata removed (camera, GPS position), before anyone sees it. Videos in posts become MP4 (H.264) of at most 1080p, without their metadata either. Where the files go is up to you.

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

### Let browsers upload to the bucket

The photos and videos of new posts go from the browser straight to the bucket, through a link that works for one file and 15 minutes. So with S3 two more things are needed:

- `S3_ENDPOINT` must be an address browsers reach, over `https://`. A MinIO reached only inside your network, such as `http://minio:9000`, doesn't do.
- The bucket's CORS rules must let your app's address `PUT` files. For example, on AWS S3 and Cloudflare R2:

```json
[
  {
    "AllowedOrigins": ["https://your.domain"],
    "AllowedMethods": ["PUT"],
    "AllowedHeaders": ["*"],
    "MaxAgeSeconds": 3600
  }
]
```

If either is missing, posting a photo or a video fails with "couldn't be uploaded", while avatars and pictures in comments, which go through the backend, still work.

## How photos and videos of posts are processed

1. The browser uploads each file to `to_process/` in the storage. With local storage the backend itself takes it, at `/api/v1/uploads/file`.
2. The post is sent with the paths of its files, and waits in the database. Its author sees it labelled "Processing"; nobody else sees it.
3. The [background work](./docker.md#a-worker-beside-the-backend) takes it from a queue in Redis, checks and converts its files, stores the results, publishes the post and deletes the originals.
4. If a file can't be used, the post is deleted, and its author gets a notification with the reason and the text of the post.

Videos are converted with `ffmpeg`, which the image includes. One already in H.264 of at most 1080p is only repackaged, which takes seconds; any other is converted, which can keep a processor busy for longer than the video lasts. Each process converts one at a time, at a low priority. If that slows the instance down, run it in a [worker](./docker.md#a-worker-beside-the-backend).

`VIDEO_MAX_MB` (100) and `VIDEO_MAX_DURATION` (30 minutes) limit a video. A file being processed is kept in the `work` volume (`MEDIA_WORK_DIR`): leave room there for several times `VIDEO_MAX_MB`.

::: tip Uploads nobody posted
A file uploaded for a post that was never sent stays in `to_process/`. On S3, a lifecycle rule that deletes objects under `to_process/` after a few days removes them; make it no shorter, as a post still waiting needs its files. With `S3_PREFIX`, that folder is inside it. With local storage, set `LOCAL_UPLOADS_CLEANUP=true`: every hour, the backend then deletes those over a day old. It is off by default.
:::

::: warning Originals carry their metadata
Files in `to_process/` are as they came from the phone, position included. Only their author and the server know their random names, so the rule about listing below protects them too.
:::

## Private or public bucket

- **Private bucket** (leave `MEDIA_PUBLIC_URL` empty): the backend fetches each picture and video from the bucket and serves it itself at `/media/...`. Nothing in the bucket is public.
- **Public bucket or CDN** (set `MEDIA_PUBLIC_URL`): links point straight at the files, for example an R2 custom domain (`https://media.example.org`) or a CDN in front of the bucket. The backend doesn't carry the traffic. `MEDIA_PUBLIC_URL` is the address of the bucket's root (plus `S3_PREFIX`, which is added on its own).

::: warning Let people read files, not list them
A public bucket must allow reading single files only (S3's `s3:GetObject`), never listing them. Files are stored under random names (`avatars/019/39e/…/full/9f2c4e6a8b0d1f3e.webp`), so nobody can find a picture without its link. A bucket that can be listed gives every link away.
:::

## Encrypted files of messages

Files people send in private messages are encrypted on their device before upload, so the server stores bytes it cannot read. They live in the same storage as pictures, under `e2ee/`, each at a random path with no extension (`e2ee/4f1/a09/…/7c/9e2b…`), and are never processed. Files sent before this layout stay directly in `e2ee/` and keep working.

They are served like the rest: by the backend at `/media/e2ee/...` with a private bucket, or straight from `MEDIA_PUBLIC_URL` when it is set. A link gives ciphertext only, and only the two people of a conversation are handed it. The rule above matters here too: a bucket that can be listed gives every link away.

::: warning A public media address must allow cross-origin reads
The app downloads an encrypted file with a script to decrypt it, which pictures never need. So the address behind `MEDIA_PUBLIC_URL` must answer `GET` with an `Access-Control-Allow-Origin` header for your app's address (`https://your.domain`). On S3 and R2 that is the bucket's CORS configuration; on a CDN or web server, a response header. Without it pictures still show, and files in messages fail to open.
:::

A file is at most 25 MiB. Uploads that no message used are deleted after a day, and a message's files go when the message is deleted. What this encryption does and does not protect is in [Encrypted messages](../guide/encrypted-messages.md).

Changing the storage later doesn't move existing files: copy them over with the same names first (for example with `rclone`).
