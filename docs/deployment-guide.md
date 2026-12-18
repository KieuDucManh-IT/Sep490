# Vestora deployment guide

## Operational contract

Production runs on the existing AWS VPS. A push to `main` in the new
production Git repository triggers
[`.github/workflows/deploy-production.yml`](../.github/workflows/deploy-production.yml).
The workflow runs the repository's lockfile-based installs and frontend build,
then connects to the VPS over SSH. The VPS checkout pulls its `origin` remote
from that new production repository. The old repository is only a developer
source that your local machine may pull; the VPS and deployment workflow do not
need access to it.

Nginx is the public entry point: it serves `frontend/build`, proxies `/api/`,
`/socket.io/`, and `/uploads/` to the Node backend on localhost, and provides the
SPA fallback. The example is
[`deploy/vps/nginx.conf.example`](../deploy/vps/nginx.conf.example). The Node
process example is [`deploy/vps/ecosystem.config.cjs.example`](../deploy/vps/ecosystem.config.cjs.example).

This guide is an operational route, not a record of the current server's
account, host, revision, or secret values. Those belong in the VPS/GitHub secret
stores and deployment logs.

## One-time setup on the VPS

Use a non-root deploy user with a locked-down SSH key. The user needs access to
`/var/www/vestora`, permission to read the production checkout, and only the
specific `sudo` actions required to restart `vestora-backend` and reload Nginx.
Do not use a password or paste a private key into this repository.

1. Install Node.js 24 LTS, Nginx, Git, and `curl` on the VPS.
2. Create the application directory and clone the new production repository
   into `/var/www/vestora`.
3. Ensure the checkout's `origin` remote points to the new production Git
   repository and uses the selected branch (default: `main`). Configure the
   checkout to fetch non-interactively using a read-only deploy key or another
   approved Git credential route. The old repository is not configured on the
   VPS.
4. Create `/var/www/vestora/backend/.env` on the VPS from the secret manager or
   an administrator-controlled terminal. Set `NODE_ENV=production`, the real
   `PORT`, production frontend origin, MongoDB URI, JWT and provider settings.
   Never commit or print this file.
5. Build the frontend and install backend production dependencies with the same
   commands in the workflow.
6. Install the process manager using the VPS's approved package policy, create
   the `vestora-backend` service, and make it start on boot. The example
   [`vestora-backend.service.example`](../deploy/vps/vestora-backend.service.example)
   is a systemd service definition; the optional
   [`ecosystem.config.cjs.example`](../deploy/vps/ecosystem.config.cjs.example)
   shows the equivalent runtime boundary. Choose one process manager; the `.env`
   remains outside Git.
7. Install the Nginx example as the active site, run `nginx -t`, enable it, and
   reload Nginx. `server_name _` is suitable for IP-only smoke testing; replace
   it with the chosen hostname before enabling HTTPS.
8. Add the SSH host fingerprint to the GitHub secret
   `VPS_SSH_FINGERPRINT`; do not disable host-key verification.

## GitHub configuration

In the production repository, configure these Actions secrets:

- `VPS_HOST`: public IPv4 or hostname of the VPS.
- `VPS_USER`: the dedicated deploy user.
- `VPS_SSH_PRIVATE_KEY`: the deploy key, stored only in GitHub Actions secrets.
- `VPS_SSH_PORT`: optional non-default SSH port.
- `VPS_SSH_FINGERPRINT`: the verified SSH host fingerprint.

Configure these non-secret Actions variables:

- `REACT_APP_API_URL`: `/` when Nginx serves frontend and API on one origin.
- `REACT_APP_GOOGLE_CLIENT_ID`: the browser-safe OAuth client ID, if used.

The workflow passes these non-secret repository variables to the SSH session:
`VESTORA_DEPLOY_DIR`, `VESTORA_PRODUCTION_BRANCH`, and `VESTORA_BACKEND_PORT`.
Set them in the repository variables (recommended values are
`/var/www/vestora`, `main`, and `5001`). The checkout's `origin` must point to the new production repository, and the
SSH user must be able to fetch it non-interactively using a read-only deploy key
or another approved Git credential route. The old repository is not needed by
Actions or the VPS.

## First deployment and rollback

Run the workflow manually once with `workflow_dispatch`, then verify its
reported job result and the public IP. A successful SSH command is not by
itself a healthy deployment: check the `/api/health` response, the frontend,
login, an API request, and Socket.IO connection.

For rollback, identify the last known-good commit in the production repository,
check it out on the VPS, rebuild the frontend, restart `vestora-backend`, reload
Nginx, and repeat the health checks. Do not use `git clean` in a way that removes
VPS-managed `.env` files.

## Domain and HTTPS

A domain is not required for the first IP-based smoke test. When ready, create
an `A` record for the domain pointing to the VPS public IP, set the matching
`server_name`, update the production frontend origin and Google OAuth redirect
allowlist, then obtain a certificate with the organization's approved ACME
route. Re-run the health checks over HTTPS before treating the deployment as
production-ready.

## Security prerequisite

The local workspace contains an ignored backend environment file. Its values
must not be copied to GitHub, the VPS guide, workflow logs, or chat. Rotate any
credential that may have been exposed during setup, including database,
mail, JWT, and third-party provider credentials, before opening the VPS to the
public network. Confirm that the new values are stored only in the VPS secret
route and that the Git history does not contain environment files.
