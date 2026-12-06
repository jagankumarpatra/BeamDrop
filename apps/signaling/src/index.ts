import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import { createServer } from 'node:http';
import { randomInt, randomUUID, createHash } from 'node:crypto';
import { WebSocketServer, WebSocket } from 'ws';
import { z } from 'zod';

const PORT = Number(process.env.PORT ?? 4001);
const allowedOrigins = process.env.WEB_ORIGIN?.split(',').map(origin => origin.trim()).filter(Boolean) ?? [];
const app = express();
app.use(cors({ origin: allowedOrigins.length ? allowedOrigins : true }));
app.get('/health', (_req, res) => res.json({ ok: true, service: 'beamdrop-signaling' }));
const server = createServer(app);
const wss = new WebSocketServer({
  server,
  path: '/ws',
  maxPayload: 256 * 1024,
  verifyClient: ({ origin }, callback) => {
    const allowed = allowedOrigins.length === 0 || allowedOrigins.includes(origin);
    callback(allowed, allowed ? undefined : 403, allowed ? undefined : 'Origin not allowed');
  },
});

type Peer = { id: string; name: string; deviceType: 'mobile' | 'desktop'; os: string; ws: WebSocket; rooms: Set<string>; ipHash: string; joinedAt: number };
const peers = new Map<string, Peer>();
const rooms = new Map<string, Set<string>>();
const roomTimers = new Map<string, NodeJS.Timeout>();
const messageCounts = new Map<string, { start: number; count: number }>();
const roomCodeSchema = z.string().regex(/^\d{6}$/);
const helloSchema = z.object({ type: z.literal('HELLO'), deviceName: z.string().trim().min(1).max(32), deviceType: z.enum(['mobile', 'desktop']), os: z.string().max(40).default('Unknown') });
const joinSchema = z.object({ type: z.literal('JOIN_ROOM'), roomCode: roomCodeSchema });
const signalSchema = z.object({ type: z.literal('SIGNAL'), targetPeerId: z.string().uuid(), signalType: z.enum(['OFFER', 'ANSWER', 'ICE']), payload: z.unknown() });
const leaveSchema = z.object({ type: z.literal('LEAVE_ROOM'), roomCode: roomCodeSchema });

function send(ws: WebSocket, payload: unknown) { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(payload)); }
function snapshot() { return [...peers.values()].map(p => ({ peerId: p.id, deviceName: p.name, deviceType: p.deviceType, os: p.os, joinedAt: p.joinedAt })); }
function roomPeers(code: string) { return [...(rooms.get(code) ?? [])].map(id => peers.get(id)).filter((p): p is Peer => !!p); }
function broadcastRoom(code: string, payload: unknown, except?: string) { for (const p of roomPeers(code)) if (p.id !== except) send(p.ws, payload); }
function cleanup(peer: Peer) {
  if (!peers.has(peer.id)) return;
  peers.delete(peer.id);
  for (const code of peer.rooms) {
    const set = rooms.get(code); set?.delete(peer.id); if (set?.size === 0) { rooms.delete(code); const timer = roomTimers.get(code); if (timer) clearTimeout(timer); roomTimers.delete(code); }
    broadcastRoom(code, { type: 'PEER_LEFT', peerId: peer.id });
  }
}
function ipDigest(ip: string) { return createHash('sha256').update(`${process.env.IP_HASH_SALT ?? 'beamdrop-dev-salt-change-me'}:${ip}`).digest('hex').slice(0, 24); }
function rateLimited(ip: string) {
  const now = Date.now(); const entry = messageCounts.get(ip);
  if (!entry || now - entry.start > 60_000) { messageCounts.set(ip, { start: now, count: 1 }); return false; }
  entry.count++; return entry.count > 150;
}
function makeCode() { let code = ''; for (let i = 0; i < 6; i++) code += randomInt(0, 10); return code; }
function refreshRoomExpiry(code: string) { const old = roomTimers.get(code); if (old) clearTimeout(old); const timer = setTimeout(() => { const members = rooms.get(code); if (members) { for (const id of members) { const p = peers.get(id); p?.rooms.delete(code); if (p) send(p.ws, { type: 'ROOM_EXPIRED', roomCode: code }); } rooms.delete(code); } roomTimers.delete(code); }, 10 * 60_000); timer.unref(); roomTimers.set(code, timer); }

wss.on('connection', (ws, req) => {
  const rawIp = (req.headers['x-forwarded-for']?.toString().split(',')[0] ?? req.socket.remoteAddress ?? 'unknown').trim();
  const ipHash = ipDigest(rawIp);
  let peer: Peer | undefined;
  ws.on('message', (raw) => {
    if (rateLimited(ipHash)) { send(ws, { type: 'ERROR', message: 'Rate limit exceeded. Please wait a minute.' }); ws.close(1008, 'rate limited'); return; }
    let data: unknown;
    try { data = JSON.parse(raw.toString()); } catch { send(ws, { type: 'ERROR', message: 'Invalid JSON message.' }); return; }
    if (!peer) {
      const parsed = helloSchema.safeParse(data);
      if (!parsed.success) { send(ws, { type: 'ERROR', message: 'Send a valid HELLO message first.' }); ws.close(1008); return; }
      peer = { id: randomUUID(), name: parsed.data.deviceName, deviceType: parsed.data.deviceType, os: parsed.data.os, ws, rooms: new Set(), ipHash, joinedAt: Date.now() };
      peers.set(peer.id, peer);
      // Best-effort same-public-IP radar. This is not a true Wi-Fi subnet detector;
      // cross-network pairing through a room code remains the reliable mechanism.
      const radarRoom = `radar:${ipHash}`;
      const radarSet = rooms.get(radarRoom) ?? new Set<string>();
      const existingRadarPeers = [...radarSet].map(id => peers.get(id)).filter((p): p is Peer => !!p);
      radarSet.add(peer.id); rooms.set(radarRoom, radarSet); peer.rooms.add(radarRoom);
      send(ws, { type: 'WELCOME', selfPeerId: peer.id, peers: existingRadarPeers.map(p => ({ peerId: p.id, deviceName: p.name, deviceType: p.deviceType, os: p.os })), iceServers: [{ urls: 'stun:stun.l.google.com:19302' }, { urls: 'stun:stun1.l.google.com:19302' }] });
      broadcastRoom(radarRoom, { type: 'PEER_JOINED', peer: { peerId: peer.id, deviceName: peer.name, deviceType: peer.deviceType, os: peer.os } }, peer.id);
      return;
    }
    const join = joinSchema.safeParse(data);
    if (join.success) {
      const code = join.data.roomCode;
      let set = rooms.get(code); if (!set) { set = new Set(); rooms.set(code, set); }
      if (set.size >= 8 && !set.has(peer.id)) { send(ws, { type: 'ERROR', message: 'This room is full (maximum 8 devices).' }); return; }
      set.add(peer.id); peer.rooms.add(code); refreshRoomExpiry(code);
      send(ws, { type: 'ROOM_JOINED', roomCode: code, peers: roomPeers(code).filter(p => p.id !== peer!.id).map(p => ({ peerId: p.id, deviceName: p.name, deviceType: p.deviceType, os: p.os })) });
      broadcastRoom(code, { type: 'PEER_JOINED', peer: { peerId: peer.id, deviceName: peer.name, deviceType: peer.deviceType, os: peer.os } }, peer.id);
      return;
    }
    const leave = leaveSchema.safeParse(data);
    if (leave.success) {
      const code = leave.data.roomCode; rooms.get(code)?.delete(peer.id); peer.rooms.delete(code);
      if (rooms.get(code)?.size === 0) { rooms.delete(code); const timer = roomTimers.get(code); if (timer) clearTimeout(timer); roomTimers.delete(code); }
      broadcastRoom(code, { type: 'PEER_LEFT', peerId: peer.id }); send(ws, { type: 'ROOM_LEFT', roomCode: code }); return;
    }
    const signal = signalSchema.safeParse(data);
    if (signal.success) {
      const target = peers.get(signal.data.targetPeerId);
      if (!target || !peer.rooms.size || ![...peer.rooms].some(code => target.rooms.has(code))) { send(ws, { type: 'ERROR', message: 'Peer is not in a shared pairing room.' }); return; }
      send(target.ws, { type: 'SIGNAL', fromPeerId: peer.id, signalType: signal.data.signalType, payload: signal.data.payload }); return;
    }
    if ((data as { type?: string })?.type === 'CREATE_ROOM') {
      let code = makeCode(); while (rooms.has(code) && rooms.get(code)!.size > 0) code = makeCode();
      const set = new Set([peer.id]); rooms.set(code, set); peer.rooms.add(code); refreshRoomExpiry(code); send(ws, { type: 'ROOM_CREATED', roomCode: code }); return;
    }
    send(ws, { type: 'ERROR', message: 'Unknown or invalid message.' });
  });
  ws.on('close', () => { if (peer) cleanup(peer); });
  ws.on('error', () => { if (peer) cleanup(peer); });
});

setInterval(() => { for (const [key, value] of messageCounts) if (Date.now() - value.start > 120_000) messageCounts.delete(key); }, 60_000).unref();
server.listen(PORT, () => console.log(`BeamDrop signaling listening on http://localhost:${PORT}`));
