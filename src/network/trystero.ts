// CHANGED: 0.21.8 does not export its room codec or SDP helpers as package subpaths.
// Pin that version and keep all private imports here. The stock strategies retain
// reconnecting sockets and offer pools after leave, so only reuse the wire protocol.
// @ts-expect-error Trystero ships no declarations for its internal modules.
import room from '../../node_modules/trystero/src/room.js';
// @ts-expect-error Internal module, see above.
import * as crypto from '../../node_modules/trystero/src/crypto.js';
// @ts-expect-error Internal module, see above.
import * as utils from '../../node_modules/trystero/src/utils.js';
// @ts-expect-error Internal module, see above.
import * as nostr from '../../node_modules/trystero/src/nostr.js';
import type { TrysteroRoomLike } from './p2p';

export const selfId: string = utils.selfId;
export const strToNum: (value: string, limit: number) => number = utils.strToNum;
export const createEvent: (topic: string, data: string) => Promise<string> = nostr.createEvent;
export const sha1: (value: string) => Promise<string> = crypto.sha1;
export const genKey: (password: string, appId: string, room: string) => Promise<CryptoKey> = crypto.genKey;
export const encrypt: (key: Promise<CryptoKey>, value: string) => Promise<string> = crypto.encrypt;
export const decrypt: typeof encrypt = crypto.decrypt;

export interface DataPeer {
  channel: RTCDataChannel;
  connection: RTCPeerConnection;
  sendData: (chunk: Uint8Array<ArrayBuffer>) => void;
  destroy: () => void;
  setHandlers: (handlers: { data: (data: ArrayBuffer) => void; close: () => void }) => void;
  signal: () => void;
}
export type Attach = (peer: DataPeer, id: string) => void;
export const createRoom: (
  register: (attach: Attach) => void, onLeave: (id: string) => void, onExit: () => void
) => TrysteroRoomLike = room;
