import type { IceServerConfig, StreamQuality } from '@partyvibe/shared';

const FALLBACK_ICE: IceServerConfig[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
];

const STREAM_AUDIO_STORAGE_KEY = 'partyvibe:streamAudio:v1';

export interface StreamAudioSettings {
  volume: number;
  muted: boolean;
}

function clampVolume(volume: number): number {
  if (!Number.isFinite(volume)) return 100;
  return Math.max(0, Math.min(100, Math.round(volume)));
}

function loadStreamAudio(): StreamAudioSettings {
  try {
    const raw = localStorage.getItem(STREAM_AUDIO_STORAGE_KEY);
    if (!raw) return { volume: 100, muted: false };
    const parsed = JSON.parse(raw) as Partial<StreamAudioSettings>;
    return {
      volume: clampVolume(typeof parsed.volume === 'number' ? parsed.volume : 100),
      muted: Boolean(parsed.muted),
    };
  } catch {
    return { volume: 100, muted: false };
  }
}

function saveStreamAudio(settings: StreamAudioSettings): void {
  try {
    localStorage.setItem(STREAM_AUDIO_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // ignore storage errors
  }
}

interface Watcher {
  worktreeId: string;
  pc?: RTCPeerConnection;
  pendingIce: RTCIceCandidateInit[];
}

class WindowStreamManager {
  // Broadcaster state
  private broadcastSession = 0;
  private localStream: MediaStream | null = null;
  private broadcastingLocalWtId: string | null = null;
  private watchers = new Map<string, Watcher>();

  // Viewer state
  private watchSession = 0;
  private watchingWorktreeId: string | null = null;
  private viewerPc: RTCPeerConnection | null = null;
  private viewerPendingIce: RTCIceCandidateInit[] = [];
  private viewerTracks: MediaStreamTrack[] = [];
  private onRemoteStreamCb: ((stream: MediaStream | null) => void) | null = null;
  private streamAudio: StreamAudioSettings = loadStreamAudio();

  getAudioSettings(): StreamAudioSettings {
    return { ...this.streamAudio };
  }

  setVolume(volume: number): StreamAudioSettings {
    this.streamAudio = { ...this.streamAudio, volume: clampVolume(volume) };
    saveStreamAudio(this.streamAudio);
    return this.getAudioSettings();
  }

  setMuted(muted: boolean): StreamAudioSettings {
    this.streamAudio = { ...this.streamAudio, muted };
    saveStreamAudio(this.streamAudio);
    return this.getAudioSettings();
  }

  applyAudioSettings(video: HTMLVideoElement | null): void {
    if (!video) return;
    video.volume = clampVolume(this.streamAudio.volume) / 100;
    video.muted = this.streamAudio.muted;
  }

  async startBroadcast(opts: {
    localWorktreeId: string;
    sourceId: string;
    title: string;
    quality: StreamQuality;
    hasAudio: boolean;
  }): Promise<void> {
    this.stopBroadcast();
    const session = this.broadcastSession;

    const maxWidth = opts.quality === '1080p60' ? 1920 : 1280;
    const maxHeight = opts.quality === '1080p60' ? 1080 : 720;
    const maxFrameRate = opts.quality === '1080p60' ? 60 : 30;

    const videoConstraint = {
      mandatory: {
        chromeMediaSource: 'desktop',
        chromeMediaSourceId: opts.sourceId,
        maxWidth,
        maxHeight,
        maxFrameRate,
      },
    } as unknown as MediaTrackConstraints;

    const isMac = /mac/i.test(navigator.userAgent);
    const tryAudio = opts.hasAudio && !isMac;

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: tryAudio
          ? ({
              mandatory: {
                chromeMediaSource: 'desktop',
              },
            } as unknown as MediaTrackConstraints)
          : false,
        video: videoConstraint,
      });
    } catch {
      if (session !== this.broadcastSession) return;
      // Fallback to video-only if system audio capture fails on this OS/window
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: videoConstraint,
        });
      } catch (err) {
        if (session !== this.broadcastSession) return;
        throw err;
      }
    }

    if (session !== this.broadcastSession) {
      for (const track of stream.getTracks()) track.stop();
      return;
    }

    this.localStream = stream;
    this.broadcastingLocalWtId = opts.localWorktreeId;

    const videoTrack = stream.getVideoTracks()[0];
    if (videoTrack) {
      videoTrack.onended = () => {
        if (session === this.broadcastSession) this.stopBroadcast();
      };
    }

    window.partyvibe.partyStreamStatus(opts.localWorktreeId, {
      active: true,
      title: opts.title,
      quality: opts.quality,
      hasAudio: stream.getAudioTracks().length > 0,
    });
  }

  stopBroadcast(): void {
    this.broadcastSession++;
    if (this.broadcastingLocalWtId) {
      window.partyvibe.partyStreamStatus(this.broadcastingLocalWtId, null);
      this.broadcastingLocalWtId = null;
    }
    for (const { pc } of this.watchers.values()) {
      try {
        pc?.close();
      } catch {
        // ignore
      }
    }
    this.watchers.clear();

    if (this.localStream) {
      for (const track of this.localStream.getTracks()) {
        track.stop();
      }
      this.localStream = null;
    }
  }

  async handleWatcherJoined(worktreeId: string, watcherUserId: string): Promise<void> {
    if (!this.localStream) return;
    this.handleWatcherLeft(watcherUserId);

    // Register before awaiting ICE so unwatch, stop, or a replacement watch cancels setup.
    const watcher: Watcher = { worktreeId, pendingIce: [] };
    this.watchers.set(watcherUserId, watcher);
    const iceServers = await window.partyvibe.partyGetIceServers().catch(() => FALLBACK_ICE);
    if (this.watchers.get(watcherUserId) !== watcher) return;
    const pc = new RTCPeerConnection({ iceServers });
    watcher.pc = pc;

    for (const track of this.localStream.getTracks()) {
      pc.addTrack(track, this.localStream);
    }

    pc.onicecandidate = (ev) => {
      if (ev.candidate && this.watchers.get(watcherUserId) === watcher) {
        window.partyvibe.partyStreamSignal({
          targetUserId: watcherUserId,
          worktreeId,
          signalType: 'ice',
          payload: ev.candidate.toJSON(),
        });
      }
    };

    try {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      if (this.watchers.get(watcherUserId) !== watcher) return;
      window.partyvibe.partyStreamSignal({
        targetUserId: watcherUserId,
        worktreeId,
        signalType: 'offer',
        payload: offer,
      });
    } catch {
      // ignore transient error
    }
  }

  handleWatcherLeft(watcherUserId: string): void {
    this.watchers.get(watcherUserId)?.pc?.close();
    this.watchers.delete(watcherUserId);
  }

  startWatching(
    targetWorktreeId: string,
    onRemoteStream: (stream: MediaStream | null) => void,
  ): void {
    this.stopWatching();
    this.watchingWorktreeId = targetWorktreeId;
    this.onRemoteStreamCb = onRemoteStream;
    window.partyvibe.partyStreamWatch(targetWorktreeId);
  }

  stopWatching(): void {
    this.watchSession++;
    if (this.watchingWorktreeId) {
      window.partyvibe.partyStreamUnwatch(this.watchingWorktreeId);
      this.watchingWorktreeId = null;
    }
    this.viewerPendingIce = [];
    this.viewerTracks = [];
    if (this.viewerPc) {
      try {
        this.viewerPc.close();
      } catch {
        // ignore
      }
      this.viewerPc = null;
    }
    this.onRemoteStreamCb?.(null);
    this.onRemoteStreamCb = null;
  }

  private emitViewerStream(): void {
    const liveTracks = this.viewerTracks.filter((t) => t.readyState !== 'ended');
    if (liveTracks.length > 0) {
      // Always emit a fresh MediaStream instance so React re-binds <video>.srcObject
      this.onRemoteStreamCb?.(new MediaStream(liveTracks));
    }
  }

  async handleSignal(
    fromUserId: string,
    worktreeId: string,
    signalType: 'offer' | 'answer' | 'ice',
    payload: unknown,
  ): Promise<void> {
    // Broadcaster receiving answer / ice from a viewer
    const watcher = this.watchers.get(fromUserId);
    if (watcher?.worktreeId === worktreeId && watcher.pc) {
      const pc = watcher.pc;
      try {
        if (signalType === 'answer') {
          await pc.setRemoteDescription(
            new RTCSessionDescription(payload as RTCSessionDescriptionInit),
          );
          for (const cand of watcher.pendingIce) {
            await pc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
          }
          watcher.pendingIce = [];
        } else if (signalType === 'ice') {
          const cand = payload as RTCIceCandidateInit;
          if (!pc.remoteDescription) {
            watcher.pendingIce.push(cand);
          } else {
            await pc.addIceCandidate(new RTCIceCandidate(cand));
          }
        }
      } catch {
        // ignore
      }
      return;
    }

    // Viewer receiving offer / ice from broadcaster
    if (this.watchingWorktreeId !== worktreeId) return;
    if (!this.viewerPc) {
      if (signalType === 'ice') {
        this.viewerPendingIce.push(payload as RTCIceCandidateInit);
        return;
      }
      if (signalType !== 'offer') return;
      const session = this.watchSession;
      const iceServers = await window.partyvibe.partyGetIceServers().catch(() => FALLBACK_ICE);
      if (session !== this.watchSession || this.viewerPc) return;
      const pc = new RTCPeerConnection({ iceServers });
      this.viewerPc = pc;
      this.viewerTracks = [];
      pc.onicecandidate = (ev) => {
        if (ev.candidate && this.viewerPc === pc) {
          window.partyvibe.partyStreamSignal({
            targetUserId: fromUserId,
            worktreeId,
            signalType: 'ice',
            payload: ev.candidate.toJSON(),
          });
        }
      };
      pc.ontrack = (ev) => {
        if (this.viewerPc !== pc) return;
        const track = ev.track;
        if (!this.viewerTracks.some((t) => t.id === track.id)) {
          this.viewerTracks.push(track);
        }
        track.onunmute = () => {
          if (this.viewerPc === pc) this.emitViewerStream();
        };
        this.emitViewerStream();
      };
    }

    const pc = this.viewerPc;
    try {
      if (signalType === 'offer') {
        await pc.setRemoteDescription(
          new RTCSessionDescription(payload as RTCSessionDescriptionInit),
        );
        if (this.viewerPc !== pc) return;
        const queued = this.viewerPendingIce;
        this.viewerPendingIce = [];
        for (const cand of queued) {
          await pc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
        }
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        if (this.viewerPc !== pc) return;
        window.partyvibe.partyStreamSignal({
          targetUserId: fromUserId,
          worktreeId,
          signalType: 'answer',
          payload: answer,
        });
      } else if (signalType === 'ice') {
        const cand = payload as RTCIceCandidateInit;
        if (!pc.remoteDescription) {
          this.viewerPendingIce.push(cand);
        } else {
          await pc.addIceCandidate(new RTCIceCandidate(cand));
        }
      }
    } catch {
      // ignore
    }
  }
}

export const streamManager = new WindowStreamManager();
