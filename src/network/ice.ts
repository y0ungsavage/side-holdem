// CHANGED: Observe pending connections too. Trystero's getPeers only includes open data channels.
export type IceStatus = RTCIceConnectionState | 'gathering';
export interface Diagnostics {
  nostr: number;
  mqtt: number;
  discovered: boolean;
  ice: IceStatus;
  candidate?: RTCIceCandidateType;
  stalled: boolean;
}

export function iceStatus(pc: RTCPeerConnection): IceStatus {
  if (pc.connectionState === 'failed' || pc.connectionState === 'disconnected') return pc.connectionState;
  if (pc.iceConnectionState === 'new' && pc.iceGatheringState === 'gathering') return 'gathering';
  return pc.iceConnectionState;
}

export function watchIce(pc: RTCPeerConnection, renegotiate: () => void, expire: () => void) {
  let attempts = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const update = () => {
    const state = iceStatus(pc);
    if (state === 'connected' || state === 'completed' || state === 'closed') {
      clearTimeout(timer);
      timer = undefined;
      attempts = 0;
    } else if ((state === 'failed' || state === 'disconnected') && !timer) {
      timer = setTimeout(retry, 1500);
    }
  };
  function retry() {
    if (attempts === 2 || !pc.restartIce) return expire();
    attempts++;
    timer = setTimeout(retry, attempts * 4000);
    if (pc.signalingState !== 'stable') return;
    try {
      pc.restartIce();
      renegotiate();
    } catch { /* The next bounded attempt or rediscovery can still succeed. */ }
  }
  pc.addEventListener('iceconnectionstatechange', update);
  pc.addEventListener('connectionstatechange', update);
  update();
  return () => {
    clearTimeout(timer);
    pc.removeEventListener('iceconnectionstatechange', update);
    pc.removeEventListener('connectionstatechange', update);
  };
}
