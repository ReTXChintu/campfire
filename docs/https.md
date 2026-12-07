# Putting Campfire behind HTTPS

Campfire's apps all speak plain HTTP to `http://<server>:50000` (web) and `:50001` (backend). That
means sign-in passwords and tokens cross the network unencrypted, and browsers won't offer to
install the web app. Nothing in the apps needs to change to fix it: a reverse proxy takes HTTPS
and passes requests on to the same two ports, and each client is pointed at the new address.

Nothing here has been applied. It needs a hostname, and it changes a proxy other projects share.

## What's on the server already

Ports 80 and 443 belong to a **Traefik v3 container** (`traefik`) that serves the server's other
projects. Campfire should be added to it, not given a proxy of its own.

## 1. A hostname (free)

HTTPS certificates are issued to names, not IP addresses.

- A subdomain of a domain you already own: add an `A` record pointing at the server's IP.
- Or a free one from [DuckDNS](https://www.duckdns.org): sign in, pick a name
  (`yourname.duckdns.org`), set its IP to the server's.

One name is enough: the web app answers at `/`, and the backend's routes all start with `/api`
or `/auth`, which no page of the web app uses.

## 2. Add Campfire to Traefik

In Traefik's dynamic configuration (its file provider; where that lives depends on how the
container was set up), with the hostname and the certificate resolver's name filled in:

```yaml
http:
  routers:
    campfire-api:
      rule: "Host(`CAMPFIRE_HOST`) && (PathPrefix(`/api`) || PathPrefix(`/auth`))"
      entryPoints: [websecure]
      service: campfire-api
      tls: { certResolver: RESOLVER_NAME }
    campfire-web:
      rule: "Host(`CAMPFIRE_HOST`)"
      entryPoints: [websecure]
      service: campfire-web
      tls: { certResolver: RESOLVER_NAME }
  services:
    campfire-api:
      loadBalancer: { servers: [{ url: "http://host.docker.internal:50001" }] }
    campfire-web:
      loadBalancer: { servers: [{ url: "http://host.docker.internal:50000" }] }
```

- `websecure` and `RESOLVER_NAME` are whatever the other projects' routers already use.
- `host.docker.internal` reaches the host from the container only if the container has
  `extra_hosts: ["host.docker.internal:host-gateway"]`; otherwise use the Docker bridge's
  address (usually `172.17.0.1`).
- Traefik picks the longer rule first, so the API router wins for `/api` and `/auth`.
- Videos are long responses and seeks are Range requests; Traefik passes both through as they
  are. Don't add a buffering or compression middleware to the API router.

Check it: `https://CAMPFIRE_HOST/api/health/db` answers `{"ok":true}` and
`https://CAMPFIRE_HOST/` shows the sign-in page.

## 3. Point everything at the new address

| Where | Setting | New value |
| --- | --- | --- |
| `apps/backend/.env` on the server | `FRONTEND_URL` | `https://CAMPFIRE_HOST` |
| `apps/frontend/.env` on the server | `VITE_API_URL` | `https://CAMPFIRE_HOST` |
| GitHub → Settings → Secrets and variables → Actions → Variables | `API_URL`, `WEB_URL` | `https://CAMPFIRE_HOST` |

Then rebuild and restart on the server (`npm run build`, `npm run deploy:restart`) and cut a
release, so the Android and Windows apps are built with the new address.

## 4. The old address

Apps already installed keep calling `http://<server>:50001`. Leave ports 50000 and 50001 open
until everyone has updated; the proxy doesn't need them closed. Once they have, close both ports
in the firewall so the only way in is HTTPS.
