# BeamDrop — end-to-end prototype

A browser-based peer-to-peer file and text sharing prototype based on the BeamDrop Project 2 specification. The frontend is Next.js + TypeScript; signaling is a Node.js + WebSocket service. Files are transferred through a WebRTC DataChannel and are not uploaded to the signaling server.

## Current prototype scope

- WebSocket signaling server with ephemeral peer IDs, six-digit rooms, peer presence, message validation and basic per-IP rate limiting.
- Best-effort same-public-IP radar. This is **not** true Wi-Fi subnet discovery; public IP grouping can produce false positives. Pairing by room code is the reliable workflow.
- WebRTC offer/answer/ICE exchange with trickle ICE buffering.
- Single-file transfer with receiver accept/decline, 64 KiB maximum binary frames, sender backpressure, progress and SHA-256 verification.
- Direct-to-disk save prompt where `showSaveFilePicker` is supported; Blob-download fallback elsewhere.
- Clipboard text beam.
- PWA manifest and Android Share Target service worker scaffold.

## Known prototype limitations

- TURN is not configured by default. STUN-only WebRTC cannot connect through every NAT/firewall. For production reliability, add a TURN provider and pass its credentials through environment variables.
- The signaling service currently keeps peer/room state in process memory. Upstash Redis is listed in the architecture but is not wired into this first runnable prototype. Use one signaling instance until Redis-backed shared state is implemented.
- The receiving side accumulates the file in memory as a Blob before saving. This is **not yet** the multi-gigabyte streaming-to-disk implementation from the master specification. Avoid very large files, especially on mobile.
- This prototype sends one file at a time. Folder ZIP, transfer history, reconnect/resume, and production-grade security hardening are not included yet.
- Android Share Target requires an installed Chromium-based PWA and a supported browser. iOS uses normal file selection instead.
- Free hosting may sleep or cold-start. Transfer speed depends on devices and network conditions.

## Requirements

- Node.js 20 or newer
- npm 10 or newer (npm workspaces)
- Chrome or Edge recommended for initial testing

## Run locally on Windows

1. Extract this ZIP into your project folder, for example:
   `C:\Users\Jagan\OneDrive\Desktop\New folder (2)\projects\Project-2`
2. Open PowerShell in that folder.
3. Install dependencies:

   ```powershell
   npm install
   ```

4. Start both services:

   ```powershell
   npm run dev
   ```

5. Open `http://localhost:3000`.

The signaling health endpoint is `http://localhost:4001/health`.

## Test with two devices

1. Run signaling + frontend on your PC.
2. First validate locally using two browser profiles/tabs on the same PC at `http://localhost:3000`. Create a room in one and join from the other.
3. For a phone-to-PC test, use an HTTPS frontend and WSS signaling URL. WebRTC/PWA APIs can be restricted on a phone when served from a plain `http://192.168.x.x` LAN address. Deploy the frontend to Vercel and signaling to Render, then open the HTTPS URL on both devices.
4. If you are experimenting with LAN access, set `NEXT_PUBLIC_SIGNALING_URL=ws://192.168.x.x:4001/ws` before starting/building and use the PC's LAN IP; this alone does not guarantee WebRTC will be available on a non-secure HTTP origin.
5. On one device, connect and create a room. On the other, connect and join the displayed six-digit code. Select the other device, wait for the data channel to connect, choose a file and send. Accept on the receiver.

Windows Firewall may ask to allow Node.js on private networks. Allow it for your trusted Wi-Fi only. Do not expose the development server to public networks.

## Environment variables

Signaling (`apps/signaling/.env`): `PORT`, `IP_HASH_SALT`, `WEB_ORIGIN`.

Frontend (`apps/web/.env.local`): `NEXT_PUBLIC_SIGNALING_URL`.

Copy `.env.example` files and set deployment-specific values. Never commit secrets.

## Checks

```powershell
npm run typecheck
npm run build
```

## Deployment outline

- Frontend: deploy `apps/web` as a Next.js app to Vercel. Set `NEXT_PUBLIC_SIGNALING_URL` to the deployed signaling WebSocket URL (`wss://.../ws`).
- Signaling: deploy `apps/signaling` as a Node web service to Render. Build command: `npm install && npm run build -w @beamdrop/signaling`; start command: `npm run start -w @beamdrop/signaling`. Set `PORT` (Render supplies it), `IP_HASH_SALT`, and `WEB_ORIGIN`.
- Use HTTPS/WSS in deployment. Add TURN before claiming broad cross-network reliability.
- Current in-memory room state means use a single signaling instance; multiple instances require Redis-backed shared state and pub/sub.

## CI

GitHub Actions typechecks and builds on pushes and pull requests. After verification, pushes to `main` or `master` trigger production deployments: Render's deploy hook redeploys the signaling service, and the Vercel CLI builds and deploys `apps/web`.

Add these repository **Actions secrets** before merging to the deployment branch:

- `VERCEL_TOKEN`: a Vercel access token.
- `VERCEL_ORG_ID`: the Vercel team or account ID.
- `VERCEL_PROJECT_ID`: the Vercel project ID for the `apps/web` app.
- `RENDER_DEPLOY_HOOK_URL`: a deploy hook URL for the `beamdrop-signaling` Render service.

Configure the Vercel project root as `apps/web`, set its production `NEXT_PUBLIC_SIGNALING_URL` to the Render WebSocket endpoint (`wss://.../ws`), and set the Render `WEB_ORIGIN` to the production frontend origin. The deployment job fails instead of reporting success if any required secret is missing. On successful deployment, the Vercel production URL is added to the Actions run summary; subsequent pushes update that same production URL.

The same deployment steps are available locally with `bash deploy.sh` from the repository root after exporting the four secrets above. The script links the Vercel project, triggers the Render deploy hook, and builds and deploys the frontend.
