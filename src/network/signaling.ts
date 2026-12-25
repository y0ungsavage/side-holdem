// CHANGED: Both discovery paths feed one negotiation per peer. No game data goes to brokers.
import mqtt from 'mqtt';
import { createEvent, strToNum } from './trystero';

export const MQTT_BROKERS = ['wss://broker.emqx.io:8084/mqtt', 'wss://broker.hivemq.com:8884/mqtt'];
type Publish = (topic: string, data: string) => void;
type Receive = (data: string, reply: Publish) => void;
type Link = { open: () => boolean; close: () => void; publish: Publish };

function nostr(url: string, topics: string[], announce: string, receive: Receive): Link {
  let socket: WebSocket;
  let retry: ReturnType<typeof setTimeout>;
  let stopped = false;
  const open = () => socket.readyState === 1;
  const publish = async (topic: string, data: string) => {
    const event = await createEvent(topic, data);
    if (!stopped && open()) socket.send(event);
  };
  function connect() {
    socket = new WebSocket(url);
    socket.onopen = () => {
      topics.forEach((topic, i) => socket.send(JSON.stringify(['REQ', String(i), {
        kinds: [20000 + strToNum(topic, 10000)], since: Math.floor(Date.now() / 1000), '#x': [topic],
      }])));
      void publish(topics[0], announce);
    };
    socket.onmessage = ({ data }) => {
      try {
        const [type, sub, event] = JSON.parse(data);
        if (type === 'EVENT' && (sub === '0' || sub === '1') && typeof event?.content === 'string') {
          receive(event.content, publish);
        }
      } catch { /* Ignore malformed public relay traffic. */ }
    };
    socket.onclose = () => { if (!stopped) retry = setTimeout(connect, 5000); };
  }
  connect();
  return { open, publish, close() {
    stopped = true;
    clearTimeout(retry);
    socket.onclose = socket.onopen = socket.onmessage = null;
    socket.close();
  } };
}

function broker(url: string, topics: string[], announce: string, receive: Receive): Link {
  const client = mqtt.connect(url, {
    reconnectPeriod: 5000, connectTimeout: 8000, timerVariant: 'native',
    queueQoSZero: false, resubscribe: false,
  });
  const publish = (topic: string, data: string) => {
    if (client.connected) client.publish(topic, data);
  };
  client.on('error', () => { /* Other brokers remain usable. */ });
  client.on('connect', () => {
    client.subscribe(topics, err => { if (!err) publish(topics[0], announce); });
  });
  client.on('message', (_, data) => receive(data.toString(), publish));
  return {
    open: () => client.connected, publish,
    close() {
      client.removeAllListeners('message');
      client.removeAllListeners('connect');
      client.end(true);
    },
  };
}

export function startSignaling(urls: string[], topics: string[], announce: string, receive: Receive) {
  const links = { nostr: [] as Link[], mqtt: [] as Link[] };
  for (const url of urls) {
    try { links.nostr.push(nostr(url, topics, announce, receive)); } catch { /* Try remaining relays. */ }
  }
  for (const url of MQTT_BROKERS) {
    try { links.mqtt.push(broker(url, topics, announce, receive)); } catch { /* Try remaining brokers. */ }
  }
  const all = [...links.nostr, ...links.mqtt];
  if (!all.length) throw new Error('No signaling channel available');
  const publish = (topic: string, data: string) => {
    for (const link of all) if (link.open()) link.publish(topic, data);
  };
  const timer = setInterval(() => publish(topics[0], announce), 5333);
  return {
    publish,
    counts: () => ({
      nostr: links.nostr.filter(link => link.open()).length,
      mqtt: links.mqtt.filter(link => link.open()).length,
    }),
    close() {
      clearInterval(timer);
      for (const link of all) link.close();
    },
  };
}
