// CHANGED: Race discovery, not game actions. Each peer owns one ordered data channel.
import { iceStatus, watchIce, type Diagnostics } from './ice';
import type { TrysteroRoomFactory } from './p2p';
import { startSignaling } from './signaling';
import { createRoom, decrypt, encrypt, genKey, selfId, sha1, type Attach, type DataPeer } from './trystero';

type Publish = (topic: string, data: string) => void;
type Signal = {
  peerId: string;
  dual?: boolean;
  offer?: RTCSessionDescriptionInit;
  answer?: RTCSessionDescriptionInit;
  restart?: string;
};
type Context = {
  key: Promise<CryptoKey>;
  root: string;
  attach: Attach;
  publish: Publish;
  rtc?: RTCConfiguration;
};

const announcement = JSON.stringify({ peerId: selfId, dual: true });

class Peer {
  readonly started = Date.now();
  readonly pc: RTCPeerConnection;
  candidate?: RTCIceCandidateType;
  private channel?: RTCDataChannel;
  private handlers?: Parameters<DataPeer['setHandlers']>[0];
  private destroyed = false;
  private restart?: string;
  private lastOffer?: string;
  private queue = Promise.resolve();
  private finishGathering?: () => void;
  private pending: ReturnType<typeof setTimeout>;
  private stop: () => void;

  constructor(private id: string, private ctx: Context, private remove: () => void) {
    this.pc = new RTCPeerConnection(ctx.rtc);
    this.pending = setTimeout(() => this.close(), 14000);
    this.pc.onicecandidate = e => { if (e.candidate?.type) this.candidate = e.candidate.type; };
    this.pc.ondatachannel = e => this.bind(e.channel);
    this.stop = watchIce(this.pc, () => {
      this.restart = crypto.randomUUID();
      this.queue = this.queue.then(() => this.describe(ctx.publish, this.restart)).catch(() => this.close());
    }, () => this.close());
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.stop();
    clearTimeout(this.pending);
    this.finishGathering?.();
    this.pc.onicecandidate = this.pc.ondatachannel = null;
    if (this.channel) {
      this.channel.onopen = this.channel.onclose = this.channel.onmessage = this.channel.onerror = null;
      this.channel.close();
      this.channel.dispatchEvent(new Event('bufferedamountlow'));
    }
    this.pc.close();
    this.remove();
  }

  private close() {
    if (this.handlers) this.handlers.close();
    else this.destroy();
  }

  private bind(data: RTCDataChannel) {
    if (this.channel || this.pc.signalingState === 'closed') return data.close();
    this.channel = data;
    data.binaryType = 'arraybuffer';
    data.bufferedAmountLowThreshold = 0xffff;
    data.onclose = data.onerror = () => this.close();
    data.onmessage = e => this.handlers?.data(e.data);
    data.onopen = () => {
      clearTimeout(this.pending);
      this.ctx.attach({
        connection: this.pc, channel: data, destroy: () => this.destroy(),
        sendData: chunk => data.send(chunk),
        setHandlers: next => { this.handlers = next; },
        signal: () => {}, // Restart offers travel over signaling while SCTP is unavailable.
      }, this.id);
    };
  }

  private async describe(send: Publish, token?: string) {
    const pc = this.pc;
    await pc.setLocalDescription();
    if (this.destroyed) return;
    if (pc.iceGatheringState !== 'complete') await new Promise<void>(resolve => {
      const timer = setTimeout(() => this.finishGathering?.(), 3500);
      this.finishGathering = () => {
        clearTimeout(timer);
        pc.onicegatheringstatechange = null;
        this.finishGathering = undefined;
        resolve();
      };
      pc.onicegatheringstatechange = () => {
        if (pc.iceGatheringState === 'complete') this.finishGathering?.();
      };
    });
    if (!pc.localDescription || pc.signalingState === 'closed') return;
    const { type, sdp } = pc.localDescription;
    const signal = { peerId: selfId, dual: true, restart: token, [type]: {
      type, sdp: await encrypt(this.ctx.key, sdp.replace(/a=ice-options:trickle\s\n/g, '')),
    } };
    const target = await sha1(this.ctx.root + '@' + this.id);
    if (pc.connectionState !== 'closed') send(target, JSON.stringify(signal));
  }

  private async accept(msg: Signal, reply: Publish) {
    const pc = this.pc;
    const remote = msg.offer ?? msg.answer;
    if (!remote?.sdp || Boolean(this.handlers) !== Boolean(msg.restart)) return;
    if (msg.answer && (msg.restart !== this.restart || pc.signalingState !== 'have-local-offer')) return;
    if (msg.offer) {
      if (this.lastOffer === remote.sdp || (!msg.restart && pc.remoteDescription)) return;
      if (pc.signalingState !== 'stable' && selfId > this.id) return;
    }
    const sdp = await decrypt(this.ctx.key, remote.sdp);
    if (pc.signalingState === 'closed') return;
    await pc.setRemoteDescription({ type: msg.offer ? 'offer' : 'answer', sdp });
    if (msg.offer) {
      this.lastOffer = remote.sdp;
      await this.describe(msg.dual ? this.ctx.publish : reply, msg.restart);
    }
  }

  handle(msg: Signal, reply: Publish, first: boolean) {
    this.queue = this.queue.then(async () => {
      if (this.pc.signalingState === 'closed') return;
      if (msg.offer || msg.answer) return this.accept(msg, reply);
      if (!first) return;
      // Let legacy Trystero send its offer on the same relay that will carry the answer.
      // Between upgraded peers only the higher ID initiates, avoiding simultaneous offers.
      if (!msg.dual || selfId < this.id) {
        this.ctx.publish(await sha1(this.ctx.root), announcement);
      } else {
        this.bind(this.pc.createDataChannel('data'));
        await this.describe(this.ctx.publish);
      }
    }).catch(() => { if (!this.handlers) this.destroy(); });
  }
}

export function dualRoom(config: Parameters<TrysteroRoomFactory>[0], namespace: string, onError: (err: string) => void) {
  if (typeof RTCPeerConnection === 'undefined') throw new Error('WebRTC unavailable');
  const root = 'Trystero@' + config.appId + '@' + namespace;
  const peers = new Map<string, Peer>();
  let links: ReturnType<typeof startSignaling> | undefined;
  let stopped = false;
  const ctx: Context = {
    root, key: genKey(config.password ?? '', config.appId, namespace), rtc: config.rtcConfig,
    attach: () => {}, publish: (topic, data) => links?.publish(topic, data),
  };
  const room = createRoom(fn => { ctx.attach = fn; }, () => {}, () => {});
  function receive(data: string, reply: Publish) {
    if (stopped) return;
    let msg: Signal;
    try { msg = JSON.parse(data); } catch { return; }
    const id = msg?.peerId;
    if (typeof id !== 'string' || id.length !== 20 || /[^a-zA-Z0-9]/.test(id) || id === selfId) return;
    let peer = peers.get(id);
    const first = !peer;
    if (!peer) {
      if (msg.answer || msg.restart || peers.size >= 32) return;
      peer = new Peer(id, ctx, () => peers.delete(id));
      peers.set(id, peer);
    }
    peer.handle(msg, reply, first);
  }
  void Promise.all([sha1(root), sha1(root + '@' + selfId), ctx.key]).then(([topic, direct]) => {
    if (!stopped) links = startSignaling(config.relayUrls ?? [], [topic, direct], announcement, receive);
  }).catch(err => {
    if (stopped) return;
    void leave();
    onError(String(err));
  });
  async function leave() {
    if (stopped) return;
    stopped = true;
    globalThis.removeEventListener?.('beforeunload', room.leave);
    links?.close();
    try {
      const leaving = room.leave();
      for (const peer of peers.values()) peer.destroy();
      await leaving;
    } catch {
      // A closed data channel cannot deliver Trystero's final leave action.
      for (const peer of peers.values()) peer.destroy();
    }
  }
  return {
    ...room, leave,
    diagnostics: () => snapshot(peers, room.getPeers?.() ?? {}, links),
  };
}

function snapshot(peers: Map<string, Peer>, connected: Record<string, unknown>,
  links?: ReturnType<typeof startSignaling>): Diagnostics {
  const id = Object.keys(connected)[0] ?? peers.keys().next().value;
  const peer = id ? peers.get(id) : undefined;
  const pc = (connected[id] as RTCPeerConnection | undefined) ?? peer?.pc;
  const ice = pc ? iceStatus(pc) : 'new';
  return {
    ...(links?.counts() ?? { nostr: 0, mqtt: 0 }),
    discovered: Boolean(peer), ice, candidate: peer?.candidate,
    stalled: ice === 'failed' || ice === 'disconnected' ||
      Boolean(peer && !connected[id] && Date.now() - peer.started >= 8000),
  };
}
