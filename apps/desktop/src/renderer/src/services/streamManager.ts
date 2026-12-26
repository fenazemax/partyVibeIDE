import type { IceServerConfig, StreamQuality } from '@partyvibe/shared';

const FALLBACK_ICE: IceServerConfig[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
];

class WindowStreamManager {
  // Broadcaster state
  private localStream: MediaStream | null = null;
  private broadcastingLocalWtId: string | null = null;
  private viewerPeers = new Map<string, RTCPeerConnection>();
  private broadcasterPendingIce = new Map<string, RTCIceCandidateInit[]>();
  private iceServers: IceServerConfig[] = FALLBACK_ICE;

  // Viewer state
  private watchingWorktreeId: string | null = null;
  private viewerPc: RTCPeerConnection | null = null;
  private viewerPendingIce: RTCIceCandidateInit[] = [];
  private viewerTracks: MediaStreamTrack[] = [];
  private onRemoteStreamCb: ((stream: MediaStream | null) => void) | null = null;

  async startBroadcast(opts: {
    localWorktreeId: string;
    sourceId: string;
    title: string;
    quality: StreamQuality;
    hasAudio: boolean;
  }): Promise<void> {
    this.stopBroadcast();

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
      // Fallback to video-only if system audio capture fails on this OS/window
      stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: videoConstraint,
      });
    }

    this.localStream = stream;
    this.broadcastingLocalWtId = opts.localWorktreeId;

    const videoTrack = stream.getVideoTracks()[0];
    if (videoTrack) {
      videoTrack.onended = () => {
        this.stopBroadcast();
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
    if (this.broadcastingLocalWtId) {
      window.partyvibe.partyStreamStatus(this.broadcastingLocalWtId, null);
      this.broadcastingLocalWtId = null;
    }
    for (const pc of this.viewerPeers.values()) {
      try {
        pc.close();
      } catch {
        // ignore
      }
    }
    this.viewerPeers.clear();
    this.broadcasterPendingIce.clear();

    if (this.localStream) {
      for (const track of this.localStream.getTracks()) {
        track.stop();
      }
      this.localStream = null;
    }
  }

  async handleWatcherJoined(worktreeId: string, watcherUserId: string): Promise<void> {
    if (!this.localStream) return;
    const old = this.viewerPeers.get(watcherUserId);
    if (old) {
      old.close();
      this.viewerPeers.delete(watcherUserId);
    }

    this.iceServers = await window.partyvibe.partyGetIceServers().catch(() => FALLBACK_ICE);
    const pc = new RTCPeerConnection({ iceServers: this.iceServers });
    this.viewerPeers.set(watcherUserId, pc);
    this.broadcasterPendingIce.set(watcherUserId, []);

    for (const track of this.localStream.getTracks()) {
      pc.addTrack(track, this.localStream);
    }

    pc.onicecandidate = (ev) => {
      if (ev.candidate) {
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
    const pc = this.viewerPeers.get(watcherUserId);
    if (pc) {
      pc.close();
      this.viewerPeers.delete(watcherUserId);
    }
    this.broadcasterPendingIce.delete(watcherUserId);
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
    if (this.viewerPeers.has(fromUserId)) {
      const pc = this.viewerPeers.get(fromUserId)!;
      try {
        if (signalType === 'answer') {
          await pc.setRemoteDescription(
            new RTCSessionDescription(payload as RTCSessionDescriptionInit),
          );
          const queued = this.broadcasterPendingIce.get(fromUserId) ?? [];
          for (const cand of queued) {
            await pc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
          }
          this.broadcasterPendingIce.set(fromUserId, []);
        } else if (signalType === 'ice') {
          const cand = payload as RTCIceCandidateInit;
          if (!pc.remoteDescription) {
            const q = this.broadcasterPendingIce.get(fromUserId) ?? [];
            q.push(cand);
            this.broadcasterPendingIce.set(fromUserId, q);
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
      this.iceServers = await window.partyvibe.partyGetIceServers().catch(() => FALLBACK_ICE);
      const pc = new RTCPeerConnection({ iceServers: this.iceServers });
      this.viewerPc = pc;
      this.viewerTracks = [];
      pc.onicecandidate = (ev) => {
        if (ev.candidate) {
          window.partyvibe.partyStreamSignal({
            targetUserId: fromUserId,
            worktreeId,
            signalType: 'ice',
            payload: ev.candidate.toJSON(),
          });
        }
      };
      pc.ontrack = (ev) => {
        const track = ev.track;
        if (!this.viewerTracks.some((t) => t.id === track.id)) {
          this.viewerTracks.push(track);
        }
        track.onunmute = () => {
          this.emitViewerStream();
        };
        this.emitViewerStream();
      };
    }

    try {
      if (signalType === 'offer') {
        await this.viewerPc.setRemoteDescription(
          new RTCSessionDescription(payload as RTCSessionDescriptionInit),
        );
        for (const cand of this.viewerPendingIce) {
          await this.viewerPc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
        }
        this.viewerPendingIce = [];
        const answer = await this.viewerPc.createAnswer();
        await this.viewerPc.setLocalDescription(answer);
        window.partyvibe.partyStreamSignal({
          targetUserId: fromUserId,
          worktreeId,
          signalType: 'answer',
          payload: answer,
        });
      } else if (signalType === 'ice') {
        const cand = payload as RTCIceCandidateInit;
        if (!this.viewerPc.remoteDescription) {
          this.viewerPendingIce.push(cand);
        } else {
          await this.viewerPc.addIceCandidate(new RTCIceCandidate(cand));
        }
      }
    } catch {
      // ignore
    }
  }
}

export const streamManager = new WindowStreamManager();
