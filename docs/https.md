# Campfire behind HTTPS

Campfire's own processes speak plain HTTP: the web app on `:50000`, the backend on `:50001`. On
the server a reverse proxy takes HTTPS for a hostname and passes requests on to those two ports,
so passwords and tokens cross the network encrypted and browsers offer to install the web app.
The plain addresses keep working beside it, which is what installed apps still use.

## How the server is set up

Ports 80 and 443 belong to a **Traefik v3 container** (`traefik`, in
`/var/www/infrastructure/traefik`) shared with the server's other projects. It watches
`/var/www/infrastructure/traefik/dynamic/` for route files, so Campfire is one file there,
`campfire.yml`, and nothing else of the proxy's is touched. A copy is in
[`docs/traefik-campfire.yml`](traefik-campfire.yml).

- One hostname is enough: the backend's routes all start with `/api` or `/auth`, which no page
  of the web app uses, so those two prefixes go to the backend and everything else to the web app.
- The certificate comes from the proxy's own Let's Encrypt resolver (`letsencrypt`), asked for
  the first time the name is opened and renewed by the proxy.
- The proxy reaches the host's ports at `172.19.0.1`, the gateway of its Docker network
  (`traefik-public`), as the other projects' route files do.
- Videos are long responses and seeks are Range requests; Traefik passes both through as they
  are. Don't add a buffering or compression middleware to the API router.

Adding or changing the file needs no restart: the proxy reloads it. A file that doesn't parse is
ignored and the proxy says so in its log (`docker logs traefik --since 2m`), so check that after
any edit.

## The settings that go with it

| Where | Setting | Value |
| --- | --- | --- |
| `apps/backend/.env` | `FRONTEND_URL` | `http://<IP>:50000,https://CAMPFIRE_HOST` |
| `apps/frontend/.env` | `VITE_API_URL` | `http://<IP>:50001` (unchanged) |
| `apps/frontend/.env` | `VITE_API_URL_HTTPS` | `https://CAMPFIRE_HOST` |

- `FRONTEND_URL` lists every address the web app is opened at; each may call the API. The first
  is the one the backend makes links with (the app downloads, a hosted source's referrer), so
  leave the plain address first until the apps have moved, then swap them.
- A page opened over HTTPS can only call an HTTPS API, so the web app uses `VITE_API_URL_HTTPS`
  there and `VITE_API_URL` on the plain address (`lib/api.ts`). Both are baked in at build time:
  rebuild after changing them (`npm run build`, `npm run deploy:restart`).

## Moving the apps over

The Android and Windows apps are built with the backend's address (GitHub → Settings → Secrets
and variables → Actions → Variables: `API_URL`, `WEB_URL`). Set both to
`https://CAMPFIRE_HOST` and cut a release, and new installs speak HTTPS. Apps already installed
keep calling the plain address, so leave ports 50000 and 50001 open until everyone has updated;
then close both in the firewall so the only way in is HTTPS.

Think before doing this with a free dynamic-DNS name: an installed app only knows the address
it was built with, so the name has to stay registered for as long as any build that uses it is
in use.

## Changing the hostname

Point the new name at the server, replace the name in `campfire.yml` (or list both:
`Host(`a`) || Host(`b`)`) and in the two settings above, rebuild and restart.
