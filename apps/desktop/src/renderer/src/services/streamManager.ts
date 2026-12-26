import type { StreamQuality } from '@partyvibe/shared';

const ICE_CONFIG: RTCConfiguration = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
  ],
};

class WindowStreamManager {
  // Broadcaster state
  private localStream: MediaStream | null = null;
  private broadcastingLocalWtId: string | null = null;
  private viewerPeers = new Map<string, RTCPeerConnection>();

  // Viewer state
  private watchingWorktreeId: string | null = null;
  private viewerPc: RTCPeerConnection | null = null;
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

    const constraints: MediaStreamConstraints = {
      audio: opts.hasAudio
        ? ({
            mandatory: {
              chromeMediaSource: 'desktop',
            },
          } as unknown as MediaTrackConstraints)
        : false,
      video: {
        mandatory: {
          chromeMediaSource: 'desktop',
          chromeMediaSourceId: opts.sourceId,
          maxWidth,
          maxHeight,
          maxFrameRate,
        },
      } as unknown as MediaTrackConstraints,
    };

    const stream = await navigator.mediaDevices.getUserMedia(constraints);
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
      hasAudio: opts.hasAudio && stream.getAudioTracks().length > 0,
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

    const pc = new RTCPeerConnection(ICE_CONFIG);
    this.viewerPeers.set(watcherUserId, pc);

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
          await pc.setRemoteDescription(new RTCSessionDescription(payload as RTCSessionDescriptionInit));
        } else if (signalType === 'ice') {
          await pc.addIceCandidate(new RTCIceCandidate(payload as RTCIceCandidateInit));
        }
      } catch {
        // ignore
      }
      return;
    }

    // Viewer receiving offer / ice from broadcaster
    if (this.watchingWorktreeId !== worktreeId) return;
    if (!this.viewerPc) {
      const pc = new RTCPeerConnection(ICE_CONFIG);
      this.viewerPc = pc;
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
        const stream = ev.streams[0];
        if (stream) this.onRemoteStreamCb?.(stream);
      };
    }

    try {
      if (signalType === 'offer') {
        await this.viewerPc.setRemoteDescription(
          new RTCSessionDescription(payload as RTCSessionDescriptionInit),
        );
        const answer = await this.viewerPc.createAnswer();
        await this.viewerPc.setLocalDescription(answer);
        window.partyvibe.partyStreamSignal({
          targetUserId: fromUserId,
          worktreeId,
          signalType: 'answer',
          payload: answer,
        });
      } else if (signalType === 'ice') {
        await this.viewerPc.addIceCandidate(new RTCIceCandidate(payload as RTCIceCandidateInit));
      }
    } catch {
      // ignore
    }
  }
}

export const streamManager = new WindowStreamManager();
