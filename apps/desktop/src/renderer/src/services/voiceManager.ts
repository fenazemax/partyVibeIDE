import type { VoiceParticipant } from '@partyvibe/shared';

const ICE_CONFIG: RTCConfiguration = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
  ],
};

class VoiceMeshManager {
  private spaceId: string | null = null;
  private myUserId: string | null = null;
  private localStream: MediaStream | null = null;
  private peers = new Map<string, RTCPeerConnection>();
  private audioEls = new Map<string, HTMLAudioElement>();
  private muted = false;
  private deafened = false;

  async join(spaceId: string, myUserId: string): Promise<void> {
    if (this.spaceId === spaceId && this.localStream) return;
    this.leave();

    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
      video: false,
    });

    this.spaceId = spaceId;
    this.myUserId = myUserId;
    this.localStream = stream;
    this.muted = false;
    this.deafened = false;

    window.partyvibe.partyVoiceJoin(spaceId, false);
  }

  leave(): void {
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

    this.spaceId = null;
    this.myUserId = null;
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

  setDeafened(deafened: boolean): void {
    this.deafened = deafened;
    for (const el of this.audioEls.values()) {
      el.muted = deafened;
    }
  }

  private ensurePeer(peerUserId: string): RTCPeerConnection {
    const existing = this.peers.get(peerUserId);
    if (existing) return existing;

    const pc = new RTCPeerConnection(ICE_CONFIG);
    this.peers.set(peerUserId, pc);

    if (this.localStream) {
      for (const track of this.localStream.getTracks()) {
        pc.addTrack(track, this.localStream);
      }
    }

    pc.onicecandidate = (ev) => {
      if (ev.candidate && this.spaceId) {
        window.partyvibe.partyVoiceSignal({
          spaceId: this.spaceId,
          targetUserId: peerUserId,
          signalType: 'ice',
          payload: ev.candidate.toJSON(),
        });
      }
    };

    pc.ontrack = (ev) => {
      const stream = ev.streams[0];
      if (!stream) return;
      let audio = this.audioEls.get(peerUserId);
      if (!audio) {
        audio = document.createElement('audio');
        audio.autoplay = true;
        audio.muted = this.deafened;
        audio.style.display = 'none';
        document.body.appendChild(audio);
        this.audioEls.set(peerUserId, audio);
      }
      audio.srcObject = stream;
      void audio.play().catch(() => {});
    };

    return pc;
  }

  async syncPeers(spaceId: string, participants: VoiceParticipant[]): Promise<void> {
    if (this.spaceId !== spaceId || !this.myUserId || !this.localStream) return;

    const activeIds = new Set(participants.map((p) => p.userId));

    // Close connections for peers who left
    for (const [uid, pc] of this.peers.entries()) {
      if (!activeIds.has(uid)) {
        pc.close();
        this.peers.delete(uid);
        const el = this.audioEls.get(uid);
        if (el) {
          el.srcObject = null;
          el.remove();
          this.audioEls.delete(uid);
        }
      }
    }

    // Create connections for new peers; lower userId initiates offer to avoid glare
    for (const p of participants) {
      if (p.userId === this.myUserId) continue;
      if (this.peers.has(p.userId)) continue;

      const pc = this.ensurePeer(p.userId);
      if (this.myUserId < p.userId) {
        try {
          const offer = await pc.createOffer();
          await pc.setLocalDescription(offer);
          window.partyvibe.partyVoiceSignal({
            spaceId,
            targetUserId: p.userId,
            signalType: 'offer',
            payload: offer,
          });
        } catch {
          // ignore transient WebRTC setup error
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
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        window.partyvibe.partyVoiceSignal({
          spaceId,
          targetUserId: fromUserId,
          signalType: 'answer',
          payload: answer,
        });
      } else if (signalType === 'answer') {
        await pc.setRemoteDescription(new RTCSessionDescription(payload as RTCSessionDescriptionInit));
      } else if (signalType === 'ice') {
        await pc.addIceCandidate(new RTCIceCandidate(payload as RTCIceCandidateInit));
      }
    } catch {
      // ignore out-of-order ICE / renegotiation error
    }
  }
}

export const voiceManager = new VoiceMeshManager();
