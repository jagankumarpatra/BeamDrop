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
3. For a phone-to-PC test, use an HTTPS frontend and WSS signaling URL. WebRTC/PWA APIs can be restricted on a phone when served from a plain `http://192.168.x.x` LAN address. Deploy the frontend to GitHub Pages and signaling to Render, then open the HTTPS URL on both devices.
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

- Frontend: GitHub Actions builds a static Next.js export and publishes it to GitHub Pages at `https://jagankumarpatra.github.io/BeamDrop/`. In repository settings, set Pages' build and deployment source to **GitHub Actions**.
- Signaling: deploy `apps/signaling` as a Node web service to Render. Build command: `npm install && npm run build -w @beamdrop/signaling`; start command: `npm run start -w @beamdrop/signaling`. Set `PORT` (Render supplies it), `IP_HASH_SALT`, and `WEB_ORIGIN` to `https://jagankumarpatra.github.io` so the Pages frontend can connect.
- Set the repository Actions variable `NEXT_PUBLIC_SIGNALING_URL` to the signaling WebSocket URL (`wss://.../ws`) so the static frontend connects to the deployed service.
- Use HTTPS/WSS in deployment. Add TURN before claiming broad cross-network reliability.
- Current in-memory room state means use a single signaling instance; multiple instances require Redis-backed shared state and pub/sub.

## CI

GitHub Actions typechecks the project and builds the static site on pushes and pull requests. Successful pushes to `main` publish the Pages artifact; the production Pages URL remains stable across later pushes. GitHub Pages hosts the frontend only—the WebSocket signaling service must be deployed separately.
