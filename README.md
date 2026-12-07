# BeamDrop

### Two devices. One room. A direct way to share.

BeamDrop is a browser-based file and text sharing **prototype**. A lightweight signaling service helps devices find each other; a WebRTC data channel carries the transfer between peers.

**[Open the live BeamDrop app ↗](https://jagankumarpatra.github.io/BeamDrop/)** · [Master specification (PDF)](docs/BeamDrop_Project2_Master_Specification_v1.pdf)

> Built to explore peer-to-peer transfer in the browser. This prototype has important network, memory and security limits described below.

## Product preview

![BeamDrop interface walkthrough](docs/demo/beamdrop.gif)

*Public interface overview; no actual file transfer is shown.*

## From room code to received file

```mermaid
sequenceDiagram
    actor Sender
    participant A as Sender browser
    participant S as WebSocket signaling
    participant B as Receiver browser
    actor Receiver
    Sender->>A: Create room
    A->>S: Join / create six-digit room
    Receiver->>B: Enter room code
    B->>S: Join room
    S-->>A: Peer presence
    A->>S: WebRTC offer and ICE
    S->>B: Forward signaling messages
    B->>S: Answer and ICE
    S->>A: Forward signaling messages
    A-->>B: Establish WebRTC data channel
    Sender->>A: Select file
    A-->>B: Offer file
    Receiver->>B: Accept or decline
    A-->>B: Transfer chunks directly
    B->>B: Verify SHA-256 and offer download
```

## Architecture

```mermaid
flowchart LR
    A[Sender browser] <-->|WebSocket: room and signaling| S[Node.js signaling service]
    B[Receiver browser] <-->|WebSocket: room and signaling| S
    A <-->|WebRTC DataChannel: file / text| B
    S --> M[(In-memory peers and rooms)]
    P[GitHub Pages] -. serves .-> A & B
    R[Render] -. hosts .-> S
```

The signaling server coordinates presence and WebRTC offer/answer/ICE messages; file bytes use the peer data channel rather than being uploaded to that server. Actual connectivity depends on browser and network conditions.

| Layer | Built with | Responsibility |
| --- | --- | --- |
| Interface | Next.js, TypeScript, Zustand | Pair devices, request transfer, show progress and save. |
| Discovery & signaling | Node.js, Express, WebSocket, Zod | Ephemeral peers, room codes, presence, validation and basic rate limits. |
| Transfer | WebRTC DataChannel | Peer-to-peer file chunks and text; accept/decline and SHA-256 verification. |
| Delivery | GitHub Pages + Render | Static frontend and separately hosted signaling service. |

## The experience

| 01 · Connect | 02 · Pair | 03 · Send | 04 · Verify |
| --- | --- | --- | --- |
| Open the app on both devices | Share a six-digit room code | Choose a file or send text | Receiver accepts, checks the hash and saves |

The prototype also has best-effort same-public-IP radar and a PWA/Android Share Target scaffold. Radar is not true Wi-Fi subnet discovery; people behind the same public IP may not actually be nearby.

## Prototype boundaries

| Area | Current limitation |
| --- | --- |
| Connectivity | STUN is configured; no TURN by default, so some NAT/firewall combinations cannot connect. |
| Scale | Room and peer state is in process memory; use a single signaling instance. Redis is not wired in. |
| Large files | The receiver accumulates a Blob in memory before saving; multi-gigabyte streaming is not implemented. |
| Transfers | One file at a time; folder ZIP, resume and transfer history are not implemented. |
| Security | This is a prototype and needs further production hardening. Room codes should not be treated as strong identity. |
| Platform | Share Target needs a compatible installed Chromium PWA; browser APIs and free-host cold starts affect the experience. |

## Run locally

Requires Node.js 20+, npm 10+ and a modern browser. From the repository root:

```bash
npm install
npm run dev
```

Open `http://localhost:3000` in two tabs or browser profiles. The signaling health endpoint is `http://localhost:4001/health`. Create a room in one tab, join in the other, establish the connection, select a file and accept it on the receiver.

For phone-to-PC testing, use an HTTPS frontend and WSS signaling; browsers may restrict WebRTC and PWA APIs on plain LAN HTTP. Set `NEXT_PUBLIC_SIGNALING_URL` for the frontend and `PORT`, `IP_HASH_SALT` and `WEB_ORIGIN` for signaling. Never commit secrets.

```bash
npm run typecheck
npm run build
```

## Deployment path

```mermaid
flowchart LR
    G[GitHub repository] --> CI[GitHub Actions: typecheck and build]
    CI --> P[GitHub Pages: static Next.js frontend]
    G --> R[Render: Node WebSocket signaling]
    P -->|NEXT_PUBLIC_SIGNALING_URL| R
```

Set GitHub Pages to deploy from Actions and configure the `NEXT_PUBLIC_SIGNALING_URL` Actions variable as the signaling `wss://.../ws` URL. On Render, configure `WEB_ORIGIN` and a private `IP_HASH_SALT`; Render supplies `PORT`. Build with `npm install && npm run build -w @beamdrop/signaling`, start with `npm run start -w @beamdrop/signaling`. Add TURN and shared state before claiming broad network reliability or multi-instance scaling.
