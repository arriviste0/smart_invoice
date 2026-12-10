# Private device activation service

This Cloudflare Worker is intentionally small. It stores only:

- a one-way anonymous device code (the app hashes Android's device identifier before sending it);
- activation state: `pending`, `active`, or `revoked`;
- app platform/version and first/last activation-check timestamps.

It never receives invoices, customer names, GSTINs, inventory, payments, backups, or any browser storage. The app keeps all business data on the user's device. Cloudflare, as the infrastructure provider, will still handle the HTTPS connection in the ordinary course of serving the request.

## Deploy on Cloudflare's free plan

Cloudflare Workers and D1 have a free tier suitable for this low-traffic activation use. Create a free Cloudflare account, install a current Node.js LTS release, then run the following from this directory in PowerShell:

```powershell
npm install
npx wrangler login
npx wrangler d1 create vyapar-sathi-activation
```

Copy the database ID shown by the last command into a new `wrangler.toml` file made from `wrangler.toml.example`. Then create the table and protect the administrator routes:

```powershell
npx wrangler d1 execute vyapar-sathi-activation --remote --file=schema.sql
# Create a long random value, keep it private, then paste it when prompted.
npx wrangler secret put ADMIN_TOKEN
# Optional: store your Groq API key on the Worker so approved devices can scan invoices without embedding the key in the APK/EXE.
npx wrangler secret put GROQ_API_KEY
npx wrangler deploy
```

The last command prints a URL similar to `https://vyapar-sathi-activation.<account>.workers.dev`.

## Finish the app setup

1. Run `..\..\scripts\Enable-Device-Activation.ps1 -WorkerUrl https://your-worker.workers.dev`.
2. Build a new Android APK from `android\`.
4. Open `../access-manager/portable/VyaparAccessManager.exe`, paste the Worker URL and your `ADMIN_TOKEN`, then approve pending devices.

The manager remembers only the URL. It never saves the administrator token. An approved device continues working offline for 30 days by default; if it later connects, a revocation takes effect on that check. Change `OFFLINE_GRACE_DAYS` in `wrangler.toml` to any value from 1 to 90 before deployment if you want a different offline window.
