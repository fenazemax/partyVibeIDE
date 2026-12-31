import type { IceServerConfig, VoiceParticipant } from '@partyvibe/shared';

const FALLBACK_ICE: IceServerConfig[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
];

const VOICE_PEER_AUDIO_STORAGE_KEY = 'partyvibe:voicePeerAudio:v1';

export interface PeerAudioSettings {
  volume: number;
  muted: boolean;
}

const DEFAULT_PEER_AUDIO: PeerAudioSettings = { volume: 100, muted: false };

function clampVolume(volume: number): number {
  if (!Number.isFinite(volume)) return 100;
  return Math.max(0, Math.min(100, Math.round(volume)));
}

function loadPeerAudio(): Map<string, PeerAudioSettings> {
  const map = new Map<string, PeerAudioSettings>();
  try {
    const raw = localStorage.getItem(VOICE_PEER_AUDIO_STORAGE_KEY);
    if (!raw) return map;
    const parsed = JSON.parse(raw) as Record<string, Partial<PeerAudioSettings>>;
    if (!parsed || typeof parsed !== 'object') return map;
    for (const [uid, entry] of Object.entries(parsed)) {
      if (!entry || typeof entry !== 'object') continue;
      const volume = clampVolume(typeof entry.volume === 'number' ? entry.volume : 100);
      const muted = Boolean(entry.muted);
      if (volume !== 100 || muted) {
        map.set(uid, { volume, muted });
      }
    }
  } catch {
    // ignore storage errors
  }
  return map;
}

function savePeerAudio(map: Map<string, PeerAudioSettings>): void {
  try {
    const obj: Record<string, PeerAudioSettings> = {};
    for (const [uid, entry] of map.entries()) {
      if (entry.volume !== 100 || entry.muted) {
        obj[uid] = entry;
      }
    }
    localStorage.setItem(VOICE_PEER_AUDIO_STORAGE_KEY, JSON.stringify(obj));
  } catch {
    // ignore storage errors
  }
}

class VoiceMeshManager {
  private session = 0;
  private inputRequest = 0;
  private spaceId: string | null = null;
  private myUserId: string | null = null;
  private localStream: MediaStream | null = null;
  private iceServers: IceServerConfig[] = FALLBACK_ICE;
  private peers = new Map<string, RTCPeerConnection>();
  private pendingIce = new Map<string, RTCIceCandidateInit[]>();
  private audioEls = new Map<string, HTMLAudioElement>();
  private peerAudio = loadPeerAudio();
  private muted = false;
  private deafened = false;
  private inputDeviceId: string | null = null;
  private outputDeviceId: string | null = null;

  // Speaking detection (Discord-style avatar glow)
  private audioCtx: AudioContext | null = null;
  private analysers = new Map<string, { analyser: AnalyserNode; data: Uint8Array<ArrayBuffer> }>();
  private speakingTimer: number | null = null;
  private speakingListeners = new Set<(speakingIds: string[]) => void>();
  private lastSpeakingKey = '';

  onSpeakingChange(cb: (speakingIds: string[]) => void): () => void {
    this.speakingListeners.add(cb);
    return () => this.speakingListeners.delete(cb);
  }

  private ensureAudioContext(): AudioContext {
    if (!this.audioCtx || this.audioCtx.state === 'closed') {
      this.audioCtx = new AudioContext();
    }
    if (this.audioCtx.state === 'suspended') {
      void this.audioCtx.resume().catch(() => {});
    }
    return this.audioCtx;
  }

  private attachAnalyser(userId: string, stream: MediaStream): void {
    try {
      const ctx = this.ensureAudioContext();
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      source.connect(analyser);
      const data = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));
      this.analysers.set(userId, { analyser, data });
      this.startSpeakingLoop();
    } catch {
      // ignore if audio context unavailable
    }
  }

  private startSpeakingLoop(): void {
    if (this.speakingTimer !== null) return;
    this.speakingTimer = window.setInterval(() => {
      const speaking: string[] = [];
      for (const [uid, { analyser, data }] of this.analysers.entries()) {
        if (uid === this.myUserId && this.muted) continue;
        if (uid !== this.myUserId && (this.deafened || this.getPeerAudio(uid).muted)) continue;
        analyser.getByteTimeDomainData(data);
        let sum = 0;
        for (let i = 0; i < data.length; i++) {
          const v = (data[i]! - 128) / 128;
          sum += v * v;
        }
        const rms = Math.sqrt(sum / data.length);
        if (rms > 0.025) {
          speaking.push(uid);
        }
      }
      const key = speaking.sort().join(',');
      if (key !== this.lastSpeakingKey) {
        this.lastSpeakingKey = key;
        for (const cb of this.speakingListeners) {
          cb(speaking);
        }
      }
    }, 120);
  }

  private stopSpeakingLoop(): void {
    if (this.speakingTimer !== null) {
      clearInterval(this.speakingTimer);
      this.speakingTimer = null;
    }
    this.analysers.clear();
    if (this.audioCtx && this.audioCtx.state !== 'closed') {
      void this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
    }
    if (this.lastSpeakingKey !== '') {
      this.lastSpeakingKey = '';
      for (const cb of this.speakingListeners) cb([]);
    }
  }

  async join(
    spaceId: string,
    myUserId: string,
    inputDeviceId?: string,
    initialMuted = false,
  ): Promise<void> {
    if (this.spaceId === spaceId && this.myUserId === myUserId && this.localStream) return;
    this.leave();
    const session = this.session;

    const iceServers = await window.partyvibe.partyGetIceServers().catch(() => FALLBACK_ICE);
    if (session !== this.session) return;
    if (inputDeviceId) this.inputDeviceId = inputDeviceId;

    const stream = await this.requestMicrophone();
    if (!stream) return;
    if (session !== this.session) {
      for (const track of stream.getTracks()) track.stop();
      return;
    }

    this.iceServers = iceServers;
    this.spaceId = spaceId;
    this.myUserId = myUserId;
    this.localStream = stream;
    this.muted = initialMuted;
    this.deafened = false;
    if (initialMuted) {
      for (const track of stream.getAudioTracks()) {
        track.enabled = false;
      }
    }

    this.attachAnalyser(myUserId, stream);
    window.partyvibe.partyVoiceJoin(spaceId, initialMuted);
  }

  private requestMicrophone(): Promise<MediaStream | null> {
    const request = this.inputRequest;
    return navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        ...(this.inputDeviceId ? { deviceId: { exact: this.inputDeviceId } } : {}),
      },
      video: false,
    }).catch((err) => {
      if (request !== this.inputRequest) return null;
      throw err;
    });
  }

  async switchInputDevice(deviceId: string): Promise<void> {
    this.inputDeviceId = deviceId || null;
    if (!this.localStream || !this.myUserId) return;

    const request = ++this.inputRequest;
    const newStream = await this.requestMicrophone();
    if (!newStream) return;
    const newTrack = newStream.getAudioTracks()[0];
    if (request !== this.inputRequest || !newTrack) {
      for (const track of newStream.getTracks()) track.stop();
      return;
    }
    newTrack.enabled = !this.muted;

    // Transfer ownership before awaiting senders so leave() can always stop the live mic.
    const previous = this.localStream;
    this.localStream = newStream;
    const replacements: Promise<void>[] = [];
    for (const pc of this.peers.values()) {
      const sender = pc.getSenders().find((s) => s.track?.kind === 'audio');
      if (sender) {
        replacements.push(sender.replaceTrack(newTrack).catch(() => {}));
      }
    }

    for (const t of previous.getTracks()) t.stop();
    this.attachAnalyser(this.myUserId, newStream);
    await Promise.all(replacements);
  }

  async switchOutputDevice(deviceId: string): Promise<void> {
    this.outputDeviceId = deviceId || null;
    for (const el of this.audioEls.values()) {
      const sinkEl = el as HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> };
      if (sinkEl.setSinkId && this.outputDeviceId) {
        await sinkEl.setSinkId(this.outputDeviceId).catch(() => {});
      }
    }
  }

  leave(): void {
    // Also invalidate requests that have not acquired any tracks yet.
    this.session++;
    this.inputRequest++;
    if (this.spaceId) {
      window.partyvibe.partyVoiceLeave(this.spaceId);
    }
    for (const pc of this.peers.values()) {
      try {
        pc.close();
      } catch {
        // ignore
      }
    }
    this.peers.clear();
    this.pendingIce.clear();

    for (const el of this.audioEls.values()) {
      el.srcObject = null;
      el.remove();
    }
    this.audioEls.clear();

    if (this.localStream) {
      for (const track of this.localStream.getTracks()) {
        track.stop();
      }
      this.localStream = null;
    }

    this.stopSpeakingLoop();
    this.spaceId = null;
    this.myUserId = null;
  }

  forceLocalMute(muted: boolean): void {
    this.muted = muted;
    if (this.localStream) {
      for (const track of this.localStream.getAudioTracks()) {
        track.enabled = !muted;
      }
    }
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.localStream) {
      for (const track of this.localStream.getAudioTracks()) {
        track.enabled = !muted;
      }
    }
    if (this.spaceId) {
      window.partyvibe.partyVoiceMute(this.spaceId, muted);
    }
  }

  getInputDeviceId(): string | null {
    return this.inputDeviceId;
  }

  getOutputDeviceId(): string | null {
    return this.outputDeviceId;
  }

  isInVoiceChannel(): boolean {
    return Boolean(this.spaceId && this.localStream);
  }

  isMuted(): boolean {
    return this.muted;
  }

  /**
   * Temporarily mutes the active Party Voice call while local dictation / voice-note
   * recording is active, returning an idempotent restore callback.
   */
  acquireRecordingPause(): () => void {
    const activeSpace = this.spaceId;
    if (!activeSpace || !this.localStream || this.muted) {
      return () => {};
    }
    this.setMuted(true);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      if (this.spaceId === activeSpace && this.localStream && this.muted) {
        this.setMuted(false);
      }
    };
  }

  getPeerAudio(peerUserId: string): PeerAudioSettings {
    const existing = this.peerAudio.get(peerUserId);
    return existing ? { ...existing } : { ...DEFAULT_PEER_AUDIO };
  }

  getAllPeerAudio(): Record<string, PeerAudioSettings> {
    const out: Record<string, PeerAudioSettings> = {};
    for (const [uid, entry] of this.peerAudio.entries()) {
      out[uid] = { ...entry };
    }
    return out;
  }

  setPeerVolume(peerUserId: string, volume: number): PeerAudioSettings {
    const prev = this.getPeerAudio(peerUserId);
    const next: PeerAudioSettings = { ...prev, volume: clampVolume(volume) };
    if (next.volume === 100 && !next.muted) {
      this.peerAudio.delete(peerUserId);
    } else {
      this.peerAudio.set(peerUserId, next);
    }
    savePeerAudio(this.peerAudio);
    this.applyPeerAudio(peerUserId);
    return next;
  }

  setPeerLocalMuted(peerUserId: string, muted: boolean): PeerAudioSettings {
    const prev = this.getPeerAudio(peerUserId);
    const next: PeerAudioSettings = { ...prev, muted };
    if (next.volume === 100 && !next.muted) {
      this.peerAudio.delete(peerUserId);
    } else {
      this.peerAudio.set(peerUserId, next);
    }
    savePeerAudio(this.peerAudio);
    this.applyPeerAudio(peerUserId);
    return next;
  }

  private applyPeerAudio(peerUserId: string, el?: HTMLAudioElement): void {
    const audio = el ?? this.audioEls.get(peerUserId);
    if (!audio) return;
    const settings = this.getPeerAudio(peerUserId);
    audio.volume = clampVolume(settings.volume) / 100;
    audio.muted = this.deafened || settings.muted;
  }

  setDeafened(deafened: boolean): void {
    this.deafened = deafened;
    for (const [peerUserId, el] of this.audioEls.entries()) {
      this.applyPeerAudio(peerUserId, el);
    }
  }

  private ensurePeer(peerUserId: string): RTCPeerConnection {
    const existing = this.peers.get(peerUserId);
    if (existing) return existing;

    const pc = new RTCPeerConnection({ iceServers: this.iceServers });
    this.peers.set(peerUserId, pc);

    if (this.localStream) {
      for (const track of this.localStream.getTracks()) {
        pc.addTrack(track, this.localStream);
      }
    }

    pc.onicecandidate = (ev) => {
      if (ev.candidate && this.spaceId && this.peers.get(peerUserId) === pc) {
        window.partyvibe.partyVoiceSignal({
          spaceId: this.spaceId,
          targetUserId: peerUserId,
          signalType: 'ice',
          payload: ev.candidate.toJSON(),
        });
      }
    };

    pc.ontrack = (ev) => {
      if (this.peers.get(peerUserId) !== pc) return;
      const stream = ev.streams[0] ?? new MediaStream([ev.track]);
      let audio = this.audioEls.get(peerUserId);
      if (!audio) {
        audio = document.createElement('audio');
        audio.autoplay = true;
        audio.style.display = 'none';
        document.body.appendChild(audio);
        this.audioEls.set(peerUserId, audio);
      }
      this.applyPeerAudio(peerUserId, audio);
      audio.srcObject = stream;
      const sinkEl = audio as HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> };
      if (sinkEl.setSinkId && this.outputDeviceId) {
        void sinkEl.setSinkId(this.outputDeviceId).catch(() => {});
      }
      void audio.play().catch(() => {});
      this.attachAnalyser(peerUserId, stream);
    };

    return pc;
  }

  private async flushPendingIce(peerUserId: string, pc: RTCPeerConnection): Promise<void> {
    if (this.peers.get(peerUserId) !== pc) return;
    const queued = this.pendingIce.get(peerUserId);
    if (!queued || queued.length === 0) return;
    this.pendingIce.delete(peerUserId);
    for (const cand of queued) {
      try {
        await pc.addIceCandidate(new RTCIceCandidate(cand));
      } catch {
        // ignore stale candidate
      }
    }
  }

  async syncPeers(spaceId: string, participants: VoiceParticipant[]): Promise<void> {
    if (this.spaceId !== spaceId || !this.myUserId || !this.localStream) return;
    const session = this.session;

    const activeIds = new Set(participants.map((p) => p.userId));

    for (const [uid, pc] of this.peers.entries()) {
      if (!activeIds.has(uid)) {
        pc.close();
        this.peers.delete(uid);
        this.pendingIce.delete(uid);
        this.analysers.delete(uid);
        const el = this.audioEls.get(uid);
        if (el) {
          el.srcObject = null;
          el.remove();
          this.audioEls.delete(uid);
        }
      }
    }

    for (const p of participants) {
      if (session !== this.session) return;
      if (p.userId === this.myUserId) continue;
      if (this.peers.has(p.userId)) continue;

      const pc = this.ensurePeer(p.userId);
      if (this.myUserId < p.userId) {
        try {
          const offer = await pc.createOffer();
          await pc.setLocalDescription(offer);
          if (this.peers.get(p.userId) !== pc) continue;
          window.partyvibe.partyVoiceSignal({
            spaceId,
            targetUserId: p.userId,
            signalType: 'offer',
            payload: offer,
          });
        } catch {
          // ignore
        }
      }
    }
  }

  async handleSignal(
    spaceId: string,
    fromUserId: string,
    signalType: 'offer' | 'answer' | 'ice',
    payload: unknown,
  ): Promise<void> {
    if (this.spaceId !== spaceId || !this.localStream) return;
    const pc = this.ensurePeer(fromUserId);

    try {
      if (signalType === 'offer') {
        await pc.setRemoteDescription(new RTCSessionDescription(payload as RTCSessionDescriptionInit));
        await this.flushPendingIce(fromUserId, pc);
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        if (this.peers.get(fromUserId) !== pc) return;
        window.partyvibe.partyVoiceSignal({
          spaceId,
          targetUserId: fromUserId,
          signalType: 'answer',
          payload: answer,
        });
      } else if (signalType === 'answer') {
        await pc.setRemoteDescription(new RTCSessionDescription(payload as RTCSessionDescriptionInit));
        await this.flushPendingIce(fromUserId, pc);
      } else if (signalType === 'ice') {
        const cand = payload as RTCIceCandidateInit;
        if (!pc.remoteDescription) {
          const q = this.pendingIce.get(fromUserId) ?? [];
          q.push(cand);
          this.pendingIce.set(fromUserId, q);
        } else {
          await pc.addIceCandidate(new RTCIceCandidate(cand));
        }
      }
    } catch {
      // ignore transient WebRTC error
    }
  }
}

export const voiceManager = new VoiceMeshManager();
