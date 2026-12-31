# Host the phone recorder yourself

The recorder is published as a Docker image, `ghcr.io/astrobison/obra-memoir`, for ordinary (amd64) and ARM servers. The container only hands out the app. **Recordings stay on each phone and never reach the server**, so there is nothing to back up there and no volume or password to set.

The live interview is not in the image. [See why](#why-the-live-interview-is-not-in-the-image).

## Before you start

- **Choose the web address and keep it.** Recordings belong to the address they were made on. A phone that moves to another address no longer sees its old recordings.
- **It must be `https`.** Phones refuse the microphone otherwise, so the plain `http://server:8480` address is only good for checking that the page opens.

## Any server with Docker

```sh
docker run -d --name obra-memoir --restart unless-stopped -p 8480:8080 ghcr.io/astrobison/obra-memoir:latest
```

Then point your `https` reverse proxy at port 8480.

## Unraid

1. On the **Docker** tab, choose **Add Container** and fill in:
   - Name: `obra-memoir`
   - Repository: `ghcr.io/astrobison/obra-memoir:latest`
   - Network type: Bridge
   - **Add another Path, Port, Variable...**: a Port, container port `8080`, host port `8480` (or any free one)
2. Apply, then open `http://<server>:8480`. The recorder's start page should appear.
3. In your reverse proxy (Nginx Proxy Manager, SWAG, Traefik, or a Cloudflare Tunnel), send your chosen address to `http://<server>:8480` with a certificate and `https` forced. No websockets or special settings are needed.
4. Open the `https` address on a phone, record a few words and play them back.

A login page in front of the recorder is not needed, because the site holds no stories. It can also get in the way of opening the app offline.

### Update by itself

The server asks for new versions, so GitHub needs no access to it and no port or password is shared.

1. Install **User Scripts** from the **Apps** tab.
2. In **Settings > User Scripts**, add a script and paste in [docker/unraid-update.sh](../docker/unraid-update.sh).
3. Set its schedule to **Custom**, `*/5 * * * *`, and apply.

It checks every five minutes and restarts the container only for a new version. A recording in progress is not interrupted, because it runs on the phone. The phone shows the new version the next time the app is opened with internet.

If once a day is enough, an auto-update plugin from the Apps tab does the same without a script.

## From a change to the server

1. A pull request builds the image and runs every test against it. Nothing is published.
2. Merging to `main` does the same and then publishes the image as `latest` and as `sha-<commit>`. If a test fails, nothing is published and the server keeps what it has.
3. The server picks it up at its next check.

The image is also rebuilt every week, for security fixes in the web server it is based on.

**To go back to an earlier version**, change the container's Repository from `:latest` to an earlier `:sha-<commit>` from the package page on GitHub. The update script leaves it there until you change it back.

## In your own fork

The same workflow publishes to `ghcr.io/<your name>/<repository>`. Turn on Actions in the fork first. GitHub makes a new package private, so after the first publish open the package, then **Package settings > Change visibility > Public**. The server can then download it without signing in.

## Why the live interview is not in the image

It runs inside Claude Code, signed in as the helper, and its page answers only to the computer it runs on. That page has no login of its own, and it handles the stories themselves. Putting it on a server needs a login, `https`, its own access to an AI service and a processor fast enough for the speech model. Run it on [a computer next to the storyteller](../README.md#live-interviews-with-an-ai) for now.
