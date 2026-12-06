'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { sha256 } from '@noble/hashes/sha256';

type Device = { peerId: string; deviceName: string; deviceType: 'mobile' | 'desktop'; os: string };
type Progress = { name: string; percent: number; speed: string; status: string; detail?: string };
type Wire = { type: string; [key: string]: any };
type SaveFileHandle = { createWritable: () => Promise<{ write: (data: Blob) => Promise<void>; close: () => Promise<void> }> };
type SavePickerWindow = Window & { showSaveFilePicker?: (options: { suggestedName: string }) => Promise<SaveFileHandle> };
const SIGNAL_URL = process.env.NEXT_PUBLIC_SIGNALING_URL || 'ws://localhost:4001/ws';
const BASE_PATH = process.env.NEXT_PUBLIC_BASE_PATH || '';
const CHUNK = 65_516; // 16-byte file UUID + 4-byte chunk index + payload = 64 KiB maximum frame
const HIGH_WATER = 4 * 1024 * 1024;

function guessDevice() {
  if (typeof navigator === 'undefined') return { type: 'desktop' as const, os: 'Web browser' };
  const ua = navigator.userAgent;
  const mobile = /Android|iPhone|iPad|Mobile/i.test(ua);
  const os = /Windows/i.test(ua) ? 'Windows' : /Mac/i.test(ua) ? 'macOS' : /Android/i.test(ua) ? 'Android' : /iPhone|iPad/i.test(ua) ? 'iOS' : 'Browser';
  return { type: mobile ? 'mobile' as const : 'desktop' as const, os };
}
function prettyBytes(bytes: number) { if (!bytes) return '0 B'; const units = ['B', 'KB', 'MB', 'GB', 'TB']; const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1); return `${(bytes / Math.pow(1024, i)).toFixed(i ? 1 : 0)} ${units[i]}`; }

export default function Home() {
  const [deviceName, setDeviceName] = useState('');
  const [connection, setConnection] = useState('Disconnected');
  const [selfId, setSelfId] = useState('');
  const [devices, setDevices] = useState<Device[]>([]);
  const [roomCode, setRoomCode] = useState('');
  const [activeRoom, setActiveRoom] = useState('');
  const [selectedPeer, setSelectedPeer] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [isDragging, setIsDragging] = useState(false);
  const [clipboardText, setClipboardText] = useState('');
  const [progress, setProgress] = useState<Progress | null>(null);
  const [incoming, setIncoming] = useState<{ peerId: string; name: string; size: number; mime: string } | null>(null);
  const [error, setError] = useState('');
  const [isAccepting, setIsAccepting] = useState(false);
  const wsRef = useRef<WebSocket | null>(null);
  const peersRef = useRef(new Map<string, RTCPeerConnection>());
  const pendingIceRef = useRef(new Map<string, RTCIceCandidateInit[]>());
  const channelsRef = useRef(new Map<string, RTCDataChannel>());
  const incomingRef = useRef<{ fileName: string; fileSize: number; mime: string; chunks: BlobPart[]; received: number; hash: ReturnType<typeof sha256.create>; started: number; lastProgressUpdate: number; fileId: string; peerId: string } | null>(null);
  const saveHandleRef = useRef<SaveFileHandle | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const roomRef = useRef('');

  useEffect(() => { const guessed = guessDevice(); setDeviceName(`${guessed.os} ${guessed.type === 'mobile' ? 'Phone' : 'Device'}`); const params = new URLSearchParams(window.location.search); const shared = [params.get('sharedTitle'), params.get('sharedText'), params.get('sharedUrl')].filter(Boolean).join('\n'); if (shared) setClipboardText(shared); if ('serviceWorker' in navigator) navigator.serviceWorker.register(`${BASE_PATH}/sw.js`).catch(() => undefined); try { const request = indexedDB.open('beamdrop-share', 1); request.onupgradeneeded = () => request.result.createObjectStore('shared', { keyPath: 'id', autoIncrement: true }); request.onsuccess = () => { const db = request.result; const tx = db.transaction('shared', 'readonly'); const get = tx.objectStore('shared').getAll(); get.onsuccess = () => { const records = get.result as Array<{ file: File }>; if (records?.length) { setFiles(records.map(r => r.file)); const clear = db.transaction('shared', 'readwrite'); clear.objectStore('shared').clear(); } }; }; } catch { /* share target unavailable in this browser */ } }, []);
  const sendWs = useCallback((data: Wire) => { const ws = wsRef.current; if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(data)); }, []);

  const connect = useCallback(() => {
    if (wsRef.current && (wsRef.current.readyState === WebSocket.OPEN || wsRef.current.readyState === WebSocket.CONNECTING)) return;
    setError(''); setConnection('Connecting…');
    const ws = new WebSocket(SIGNAL_URL); wsRef.current = ws;
    ws.onopen = () => { const d = guessDevice(); ws.send(JSON.stringify({ type: 'HELLO', deviceName: deviceName.trim() || 'BeamDrop Device', deviceType: d.type, os: d.os })); };
    ws.onmessage = async (event) => {
      let msg: Wire; try { msg = JSON.parse(event.data); } catch { return; }
      if (msg.type === 'WELCOME') { setSelfId(msg.selfPeerId); setDevices(msg.peers.filter((p: Device) => p.peerId !== msg.selfPeerId)); setConnection('Connected to signaling'); }
      if (msg.type === 'ROOM_CREATED') { setActiveRoom(msg.roomCode); roomRef.current = msg.roomCode; setRoomCode(msg.roomCode); }
      if (msg.type === 'ROOM_JOINED') { setActiveRoom(msg.roomCode); roomRef.current = msg.roomCode; setDevices(prev => mergeDevices(prev, msg.peers)); setConnection(`Connected • room ${msg.roomCode}`); }
      if (msg.type === 'ROOM_EXPIRED') { setActiveRoom(''); roomRef.current = ''; setConnection('Room expired • create or join a new room'); }
      if (msg.type === 'PEER_JOINED') setDevices(prev => mergeDevices(prev, [msg.peer]));
      if (msg.type === 'PEER_LEFT') { setDevices(prev => prev.filter(p => p.peerId !== msg.peerId)); closePeer(msg.peerId); }
      if (msg.type === 'ERROR') setError(msg.message || 'Signaling error');
      if (msg.type === 'SIGNAL') await handleSignal(msg);
    };
    ws.onclose = () => setConnection('Disconnected'); ws.onerror = () => setError('Could not connect to signaling server. Is it running?');
  }, [deviceName]);

  const closePeer = useCallback((peerId: string) => { peersRef.current.get(peerId)?.close(); peersRef.current.delete(peerId); channelsRef.current.delete(peerId); }, []);
  const getPeer = useCallback((peerId: string) => {
    let pc = peersRef.current.get(peerId);
    if (!pc) {
      pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }, { urls: 'stun:stun1.l.google.com:19302' }] });
      peersRef.current.set(peerId, pc);
      pc.onicecandidate = e => { if (e.candidate) sendWs({ type: 'SIGNAL', targetPeerId: peerId, signalType: 'ICE', payload: e.candidate }); };
      pc.onconnectionstatechange = () => { if (pc?.connectionState === 'failed') setError('Peer connection failed. This network may require TURN relay.'); };
      pc.ondatachannel = e => setupChannel(peerId, e.channel);
    }
    return pc;
  }, [sendWs]);

  const setupChannel = useCallback((peerId: string, channel: RTCDataChannel) => {
    channelsRef.current.set(peerId, channel); channel.binaryType = 'arraybuffer';
    channel.onopen = () => setConnection('Peer connected • ready to transfer');
    channel.onmessage = async event => {
      if (typeof event.data === 'string') {
        let msg: Wire; try { msg = JSON.parse(event.data); } catch { return; }
        if (msg.type === 'TRANSFER_OFFER') setIncoming({ peerId, name: msg.name, size: msg.size, mime: msg.mime || 'application/octet-stream' });
        if (msg.type === 'TRANSFER_ACCEPT') { setProgress({ name: msg.name, percent: 0, speed: 'Preparing…', status: 'Sending' }); }
        if (msg.type === 'TRANSFER_DECLINE') setProgress({ name: msg.name || 'File', percent: 0, speed: '', status: 'Declined' });
        if (msg.type === 'TRANSFER_ERROR') {
          const status = msg.reason === 'checksum' ? 'Receiver verification failed' : 'Receiver could not save file';
          setProgress({ name: msg.name || 'File', percent: 100, speed: '', status });
          setError(status);
        }
        if (msg.type === 'FILE_START') incomingRef.current = { fileName: msg.name, fileSize: msg.size, mime: msg.mime, chunks: [], received: 0, hash: sha256.create(), started: Date.now(), lastProgressUpdate: 0, fileId: msg.fileId, peerId };
        if (msg.type === 'FILE_END') await finishReceive(msg.sha256);
        if (msg.type === 'TRANSFER_DONE') setProgress({ name: msg.name, percent: 100, speed: '', status: 'Sent successfully', detail: 'Receiver verified the file' });
        if (msg.type === 'CLIPBOARD_BEAM') { setClipboardText(msg.text); }
        if (msg.type === 'CANCEL') { incomingRef.current = null; saveHandleRef.current = null; setIncoming(null); setProgress({ name: msg.name || 'Transfer', percent: 0, speed: '', status: 'Cancelled' }); channel.close(); }
      } else if (event.data instanceof ArrayBuffer) {
        const state = incomingRef.current; if (!state) return;
        const frame = new DataView(event.data); const frameFileId = uuidFromFrame(new Uint8Array(event.data, 0, 16)); if (frameFileId !== state.fileId) { setError('Received a chunk for an unexpected file.'); return; } const chunkIndex = frame.getUint32(16); const bytes = new Uint8Array(event.data, 20);
        state.chunks[chunkIndex] = new Blob([bytes]); state.received += bytes.byteLength; state.hash.update(bytes);
        const now = Date.now();
        if (now - state.lastProgressUpdate >= 100 || state.received >= state.fileSize) {
          state.lastProgressUpdate = now;
          const elapsed = Math.max((now - state.started) / 1000, 0.1); const percent = Math.min(99, state.received / state.fileSize * 100);
          setProgress({ name: state.fileName, percent, speed: `${prettyBytes(state.received / elapsed)}/s`, status: 'Receiving', detail: `${prettyBytes(state.received)} / ${prettyBytes(state.fileSize)}` });
        }
      }
    };
    channel.onclose = () => {
      channelsRef.current.delete(peerId);
      if (incomingRef.current?.peerId === peerId) { incomingRef.current = null; saveHandleRef.current = null; }
      setProgress(previous => previous && getTransferState(previous.status) === 'active'
        ? { ...previous, speed: '', status: 'Transfer interrupted' }
        : previous);
    };
  }, []);

  const handleSignal = useCallback(async (msg: Wire) => {
    const pc = getPeer(msg.fromPeerId);
    try {
      if (msg.signalType === 'OFFER') { await pc.setRemoteDescription(msg.payload); const queued = pendingIceRef.current.get(msg.fromPeerId) ?? []; for (const candidate of queued) await pc.addIceCandidate(candidate); pendingIceRef.current.delete(msg.fromPeerId); const answer = await pc.createAnswer(); await pc.setLocalDescription(answer); sendWs({ type: 'SIGNAL', targetPeerId: msg.fromPeerId, signalType: 'ANSWER', payload: pc.localDescription }); }
      if (msg.signalType === 'ANSWER') { await pc.setRemoteDescription(msg.payload); const queued = pendingIceRef.current.get(msg.fromPeerId) ?? []; for (const candidate of queued) await pc.addIceCandidate(candidate); pendingIceRef.current.delete(msg.fromPeerId); }
      if (msg.signalType === 'ICE') { if (pc.remoteDescription) await pc.addIceCandidate(msg.payload); else { const queue = pendingIceRef.current.get(msg.fromPeerId) ?? []; queue.push(msg.payload); pendingIceRef.current.set(msg.fromPeerId, queue); } }
    } catch (e) { setError(`WebRTC negotiation failed: ${e instanceof Error ? e.message : 'unknown error'}`); }
  }, [getPeer, sendWs]);

  const connectPeer = useCallback(async (peerId: string) => {
    const pc = getPeer(peerId); const channel = pc.createDataChannel('beamdrop', { ordered: true }); setupChannel(peerId, channel);
    const offer = await pc.createOffer(); await pc.setLocalDescription(offer); sendWs({ type: 'SIGNAL', targetPeerId: peerId, signalType: 'OFFER', payload: pc.localDescription });
    setSelectedPeer(peerId); setConnection('Connecting peer…');
  }, [getPeer, sendWs, setupChannel]);

  const createRoom = () => { connect(); const wait = () => { if (wsRef.current?.readyState === WebSocket.OPEN) sendWs({ type: 'CREATE_ROOM' }); else window.setTimeout(wait, 200); }; wait(); };
  const joinRoom = () => { if (!/^\d{6}$/.test(roomCode)) { setError('Enter a six-digit room code.'); return; } connect(); const wait = () => { if (wsRef.current?.readyState === WebSocket.OPEN) sendWs({ type: 'JOIN_ROOM', roomCode }); else window.setTimeout(wait, 200); }; wait(); };

  const acceptTransfer = async () => {
    if (!incoming || isAccepting) return;
    setIsAccepting(true);
    const channel = channelsRef.current.get(incoming.peerId);
    try {
      if (!channel || channel.readyState !== 'open') throw new Error('The sender disconnected before the transfer could start.');
      const picker = (window as SavePickerWindow).showSaveFilePicker;
      if (picker) {
        saveHandleRef.current = await picker({ suggestedName: incoming.name });
      }
      channel.send(JSON.stringify({ type: 'TRANSFER_ACCEPT', name: incoming.name }));
      setProgress({ name: incoming.name, percent: 0, speed: '', status: 'Receiving', detail: prettyBytes(incoming.size) });
      setIncoming(null);
    } catch (e) {
      saveHandleRef.current = null;
      if (!(e instanceof Error && e.name === 'AbortError')) {
        setError(`Could not accept the transfer: ${e instanceof Error ? e.message : 'unknown error'}`);
      }
    } finally {
      setIsAccepting(false);
    }
  };
  const declineTransfer = () => { if (incoming) channelsRef.current.get(incoming.peerId)?.send(JSON.stringify({ type: 'TRANSFER_DECLINE', name: incoming.name })); saveHandleRef.current = null; setIncoming(null); };

  const sendFiles = async () => {
    if (!selectedPeer || !files.length) { setError('Connect to a device and choose a file first.'); return; }
    const file = files[0]; const channel = channelsRef.current.get(selectedPeer);
    if (!channel || channel.readyState !== 'open') { setError('Peer data channel is not open yet.'); return; }
    channel.send(JSON.stringify({ type: 'TRANSFER_OFFER', name: file.name, size: file.size, mime: file.type }));
    setProgress({ name: file.name, percent: 0, speed: '', status: 'Waiting for receiver approval' });
    const acceptHandler = async (event: MessageEvent) => {
      if (typeof event.data !== 'string') return; let msg: Wire; try { msg = JSON.parse(event.data); } catch { return; }
      if (msg.type === 'TRANSFER_ACCEPT') { channel.removeEventListener('message', acceptHandler); try { await streamFile(file, channel); } catch (e) { setProgress({ name: file.name, percent: 0, speed: '', status: 'Transfer interrupted' }); setError(e instanceof Error ? e.message : 'Transfer failed'); } }
      if (msg.type === 'TRANSFER_DECLINE') channel.removeEventListener('message', acceptHandler);
    };
    channel.addEventListener('message', acceptHandler);
  };

  const streamFile = async (file: File, channel: RTCDataChannel) => {
    const fileId = crypto.randomUUID(); channel.send(JSON.stringify({ type: 'FILE_START', fileId, name: file.name, size: file.size, mime: file.type || 'application/octet-stream' }));
    let offset = 0; let index = 0; let sent = 0; let lastProgressUpdate = 0; const hash = sha256.create(); const start = Date.now();
    channel.bufferedAmountLowThreshold = 1024 * 1024;
    while (offset < file.size) {
      if (channel.readyState !== 'open') throw new Error('Connection closed during transfer.');
      if (channel.bufferedAmount > HIGH_WATER) await new Promise<void>(resolve => { const wake = () => { channel.removeEventListener('bufferedamountlow', wake); channel.removeEventListener('close', wake); resolve(); }; channel.addEventListener('bufferedamountlow', wake, { once: true }); channel.addEventListener('close', wake, { once: true }); });
      const bytes = new Uint8Array(await file.slice(offset, offset + CHUNK).arrayBuffer()); hash.update(bytes);
      const frame = new ArrayBuffer(bytes.byteLength + 20); const frameBytes = new Uint8Array(frame); frameBytes.set(uuidToBytes(fileId), 0); new DataView(frame).setUint32(16, index++); frameBytes.set(bytes, 20); channel.send(frame);
      offset += bytes.byteLength; sent += bytes.byteLength;
      const now = Date.now();
      if (now - lastProgressUpdate >= 100 || sent === file.size) {
        lastProgressUpdate = now;
        const elapsed = Math.max((now - start) / 1000, 0.1);
        setProgress({ name: file.name, percent: sent / file.size * 100, speed: `${prettyBytes(sent / elapsed)}/s`, status: 'Sending', detail: `${prettyBytes(sent)} / ${prettyBytes(file.size)}` });
      }
    }
    channel.send(JSON.stringify({ type: 'FILE_END', sha256: BufferHex(hash.digest()), name: file.name }));
    setProgress({ name: file.name, percent: 99, speed: '', status: 'Waiting for receiver verification' });
  };

  const finishReceive = async (expectedHash: string) => {
    const state = incomingRef.current; if (!state) return;
    const actual = BufferHex(state.hash.digest());
    if (actual !== expectedHash) {
      setProgress({ name: state.fileName, percent: 100, speed: '', status: 'Checksum failed', detail: 'Received bytes did not match sender checksum.' });
      saveHandleRef.current = null;
      incomingRef.current = null;
      const channel = channelsRef.current.get(state.peerId);
      if (channel?.readyState === 'open') {
        try {
          channel.send(JSON.stringify({ type: 'TRANSFER_ERROR', name: state.fileName, reason: 'checksum' }));
        } catch {
          setError('File verification failed and the sender could not be notified.');
        }
      }
      return;
    }
    const blob = new Blob(state.chunks, { type: state.mime });
    try {
      const saveHandle = saveHandleRef.current;
      if (saveHandle) {
        const writable = await saveHandle.createWritable();
        await writable.write(blob);
        await writable.close();
        saveHandleRef.current = null;
      } else {
        downloadBlob(blob, state.fileName);
      }
      setProgress({ name: state.fileName, percent: 100, speed: '', status: 'Saved • SHA-256 verified', detail: prettyBytes(state.fileSize) });
      const doneChannel = channelsRef.current.get(state.peerId);
      if (doneChannel?.readyState === 'open') {
        try {
          doneChannel.send(JSON.stringify({ type: 'TRANSFER_DONE', name: state.fileName }));
        } catch {
          setError('Download started, but the sender could not be notified.');
        }
      }
    } catch (e) {
      setProgress({ name: state.fileName, percent: 100, speed: '', status: 'Save failed', detail: 'The browser could not start the download.' });
      setError(`Save failed: ${e instanceof Error ? e.message : 'unknown error'}`);
      saveHandleRef.current = null;
      const channel = channelsRef.current.get(state.peerId);
      if (channel?.readyState === 'open') {
        try {
          channel.send(JSON.stringify({ type: 'TRANSFER_ERROR', name: state.fileName, reason: 'save' }));
        } catch {
          setError('The browser could not start the download or notify the sender.');
        }
      }
    } finally {
      incomingRef.current = null;
    }
  };

  const sendClipboard = () => { if (!selectedPeer || !clipboardText.trim()) return setError('Connect a device and enter text first.'); const channel = channelsRef.current.get(selectedPeer); if (channel?.readyState === 'open') channel.send(JSON.stringify({ type: 'CLIPBOARD_BEAM', text: clipboardText, timestamp: Date.now() })); else setError('Peer data channel is not open.'); };
  const cancel = () => { const target = incomingRef.current?.peerId || selectedPeer; const channel = channelsRef.current.get(target); if (channel?.readyState === 'open') { channel.send(JSON.stringify({ type: 'CANCEL', name: progress?.name })); channel.close(); } const pc = peersRef.current.get(target); pc?.close(); peersRef.current.delete(target); channelsRef.current.delete(target); incomingRef.current = null; saveHandleRef.current = null; setIncoming(null); setProgress({ name: progress?.name || 'Transfer', percent: 0, speed: '', status: 'Cancelled' }); };

  useEffect(() => () => { wsRef.current?.close(); peersRef.current.forEach(pc => pc.close()); }, []);
  const selectedDevice = devices.find(d => d.peerId === selectedPeer);
  const transferState = progress ? getTransferState(progress.status) : 'idle';
  const transferActive = transferState === 'active';

  return <main className="shell">
    <header className="topbar">
      <a className="brand" href={`${BASE_PATH}/`} aria-label="BeamDrop home"><span className="brand-mark">B</span><span className="brand-copy"><strong>beamdrop</strong><small>PRIVATE FILE TRANSFER</small></span></a>
      <div className={`status-dot ${connection.includes('Connected') ? 'on' : ''}`} aria-live="polite"><span className="status-indicator"/>{connection}</div>
    </header>
    <section className="hero">
      <div className="hero-copy"><div className="eyebrow"><span className="eyebrow-line"/> YOUR FILES, YOUR DEVICES</div><h1>Move at the<br/><span>speed of direct.</span></h1><p>Send files and snippets straight between devices. No cloud storage, no detours — just a private connection that gets out of your way.</p>
        <div className="hero-points"><span><i/> Peer-to-peer</span><span><i/> SHA-256 verified</span><span><i/> No account needed</span></div>
      </div>
      <div className="hero-art" aria-hidden="true"><div className="orbit orbit-one"/><div className="orbit orbit-two"/><div className="orbit orbit-three"/><div className="beam-line"/><div className="orbit-node node-left">⌘</div><div className="orbit-node node-right">↗</div><div className="orbit-core"><span className="core-mark">B</span><span>DIRECT LINK</span></div><div className="art-caption">YOUR DEVICES<br/><strong>CONNECTED, NOT UPLOADED</strong></div></div>
    </section>
    <div className="workspace-grid">
      <div className="workspace-column">
        <section className="panel connect-panel">
          <div className="section-head"><div><div className="section-kicker">01 / PAIR</div><h2>Make a connection</h2><p>Use a room code to find your other device.</p></div><span className="step">01</span></div>
          <label className="field-label" htmlFor="device-name">THIS DEVICE</label><div className="input-row"><input id="device-name" value={deviceName} onChange={e => setDeviceName(e.target.value)} maxLength={32} placeholder="e.g. Jagan's Laptop"/><button className="button primary" onClick={connect}>Connect <span aria-hidden="true">↗</span></button></div>
          <div className="room-grid"><div className="room-box"><label className="field-label">START A ROOM</label><button className="button secondary full" onClick={createRoom}>Create room <span aria-hidden="true">＋</span></button>{activeRoom && <div className="room-code">{activeRoom}</div>}</div><div className="room-box"><label className="field-label" htmlFor="room-code">HAVE A CODE?</label><div className="input-row"><input id="room-code" value={roomCode} onChange={e => setRoomCode(e.target.value.replace(/\D/g, '').slice(0, 6))} placeholder="000 000" inputMode="numeric" maxLength={6}/><button className="button secondary" onClick={joinRoom}>Join</button></div></div></div>
          <div className="hint"><span className="hint-icon">i</span> Keep BeamDrop open on both devices while pairing.</div>
        </section>
        <section className="panel device-panel">
          <div className="section-head"><div><div className="section-kicker">02 / DEVICES</div><h2>On your network</h2><p>Choose a device to create a direct link.</p></div><span className="device-count">{devices.filter(d => d.peerId !== selfId).length.toString().padStart(2, '0')} <span>FOUND</span></span></div>
          {devices.length === 0 ? <div className="empty"><div className="radar"><i/><i/><i/><b>⌁</b></div><strong>Waiting for another device</strong><span>Create a room here, then join it from your other device.</span></div> : <div className="device-list">{devices.filter(d => d.peerId !== selfId).map(d => <button key={d.peerId} className={`device ${selectedPeer === d.peerId ? 'selected' : ''}`} onClick={() => connectPeer(d.peerId)}><span className="device-icon">{d.deviceType === 'mobile' ? '▯' : '▣'}</span><span className="device-info"><strong>{d.deviceName}</strong><small>{d.os} <span>·</span> {d.deviceType}</small></span><span className="device-action">{selectedPeer === d.peerId ? 'LINKED' : 'CONNECT ↗'}</span></button>)}</div>}
          {selectedDevice && <div className="selected-note"><span className="selected-dot"/> {selectedDevice.deviceName} selected. Wait for the secure data channel to connect.</div>}
        </section>
      </div>
      <div className="workspace-column">
        <section className="panel transfer-panel">
          <div className="section-head"><div><div className="section-kicker">03 / SEND A FILE</div><h2>Drop it. Send it.</h2><p>One file, directly to your connected device.</p></div><span className="step">03</span></div>
          <input ref={fileInputRef} className="hidden" type="file" onChange={e => { setFiles(e.target.files ? Array.from(e.target.files) : []); setProgress(null); }}/>
          <button
            className={`dropzone ${isDragging ? 'dragging' : ''}`}
            onClick={() => fileInputRef.current?.click()}
            onDragOver={e => { e.preventDefault(); setIsDragging(true); }}
            onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setIsDragging(false); }}
            onDrop={e => { e.preventDefault(); setIsDragging(false); if (e.dataTransfer.files.length) { setFiles(Array.from(e.dataTransfer.files)); setProgress(null); } }}
            aria-label="Choose a file or drop it here"
          >
            <span className="upload-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 16V4m0 0L7 9m5-5 5 5M4 15v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4"/></svg></span>
            <strong>{isDragging ? 'Drop to add your file' : files[0]?.name || 'Choose a file or drop it here'}</strong>
            <span>{files[0] ? prettyBytes(files[0].size) : 'Photos, videos, documents and more'}</span>
            <span className="dropzone-browse">BROWSE FILES <span aria-hidden="true">↗</span></span>
          </button>
          {files[0] && files[0].size > 512 * 1024 * 1024 && <div className="hint warning">Large file selected. This prototype buffers the received file in memory; use smaller files, especially on mobile.</div>}
          <div className="input-row action-row"><button className="button primary send-button" disabled={!files.length || !selectedPeer || transferActive} onClick={sendFiles}>Send file <span aria-hidden="true">→</span></button><button className="button danger-ghost" disabled={!transferActive} onClick={cancel}>Cancel</button></div>
          {progress && <div className="progress-card" data-state={transferState}>
            <div className="progress-top">
              <div className="progress-file"><span className="progress-mark" aria-hidden="true">{transferState === 'success' ? '✓' : transferState === 'error' ? '!' : transferState === 'active' ? '↗' : '·'}</span><strong>{progress.name}</strong></div>
              <span>{Math.round(progress.percent)}%</span>
            </div>
            <div className="progress-track" role="progressbar" aria-label={`Transfer progress for ${progress.name}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress.percent)}><span style={{ width: `${progress.percent}%` }}/></div>
            <div className="progress-bottom"><span><span aria-live="polite">{progress.status}</span>{progress.detail ? ` • ${progress.detail}` : ''}</span><span>{progress.speed}</span></div>
          </div>}
          <div className="transfer-footnote"><span className="lock-icon">⌑</span> Your file travels directly between devices.</div>
        </section>
        <section className="panel clipboard-panel">
          <div className="section-head"><div><div className="section-kicker">04 / QUICK SHARE</div><h2>Send a little something</h2><p>A link, a note, or a few lines of text.</p></div><span className="step">04</span></div>
          <textarea aria-label="Text to share" value={clipboardText} onChange={e => setClipboardText(e.target.value)} placeholder="Paste a link or type a message…" rows={3}/><button className="button secondary full" onClick={sendClipboard}>Beam text <span aria-hidden="true">↗</span></button>{clipboardText && <button className="copy-link" onClick={() => navigator.clipboard?.writeText(clipboardText)}>Copy to this device</button>}
        </section>
      </div>
    </div>
    {incoming && <div className="modal-backdrop"><div className="modal" role="dialog" aria-modal="true" aria-labelledby="incoming-title"><div className="eyebrow"><span className="eyebrow-line"/> INCOMING TRANSFER</div><h2 id="incoming-title">Ready to receive?</h2><p><strong>{incoming.name}</strong><br/>{prettyBytes(incoming.size)} <span>·</span> {incoming.mime}</p><div className="modal-actions"><button className="button secondary" disabled={isAccepting} onClick={declineTransfer}>Decline</button><button className="button primary" disabled={isAccepting} onClick={acceptTransfer}>{isAccepting ? 'Choose save location…' : 'Accept file'} <span aria-hidden="true">↗</span></button></div></div></div>}
    {error && <div className="toast error" role="alert"><span>{error}</span><button aria-label="Dismiss error" onClick={() => setError('')}>×</button></div>}
    {clipboardText && <div className="toast clipboard"><span>Clipboard text received or entered. Use “Copy to this device” to copy it.</span><button aria-label="Dismiss clipboard notice" onClick={() => setClipboardText('')}>×</button></div>}
    <footer><span>BEAMDROP <i/> PRIVATE BY DESIGN</span><span>Files are sent peer-to-peer when WebRTC connects.</span></footer>
  </main>;
}
function mergeDevices(existing: Device[], additions: Device[]) { const map = new Map(existing.map(p => [p.peerId, p])); additions.forEach(p => map.set(p.peerId, p)); return [...map.values()]; }
function BufferHex(bytes: Uint8Array) { return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join(''); }
function getTransferState(status: string): 'active' | 'success' | 'error' | 'idle' {
  if (status === 'Waiting for receiver approval' || status === 'Sending' || status === 'Receiving' || status === 'Waiting for receiver verification') return 'active';
  if (status === 'Sent successfully' || status.startsWith('Saved •') || status.startsWith('Download started')) return 'success';
  if (status.toLowerCase().includes('failed') || status.toLowerCase().includes('could not') || status === 'Transfer interrupted') return 'error';
  return 'idle';
}
function downloadBlob(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

function uuidToBytes(uuid: string) { const hex = uuid.replace(/-/g, ''); const bytes = new Uint8Array(16); for (let i = 0; i < 16; i++) bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16); return bytes; }
function uuidFromFrame(bytes: Uint8Array) { const hex = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join(''); return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`; }
