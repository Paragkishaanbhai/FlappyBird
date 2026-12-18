// Same-Wi-Fi co-op. One phone hosts: it runs the whole game, with a scout for every phone. Guests send
// their stick and buttons every frame; the host sends the world back every frame, over UDP. Both are
// sent again constantly, so a lost packet only costs a frame. Presses (jump, start) are counters, so a
// lost packet can't eat a press either.
import type { EventSubscription } from 'expo';

import LanPlay from '../modules/lan-play';
import { MAX_SCOUTS, type Input, type Snapshot } from './game';

export const lanAvailable = LanPlay !== null;

export type Member = { id: string; name: string; vw: number; gone?: boolean }; // vw: how wide their screen sees
export type CoopRoom = {
  role: 'host' | 'guest';
  connected: boolean; // a guest has heard from the host
  hostName: string;
  phase: 'lobby' | 'play';
  members: Member[]; // scout i is members[i]; the host is scout 0
};
export type FoundGame = { name: string; host: string; port: number };
/** A guest's controls. j and s count jump and start presses. */
export type RemoteInput = { inp: Input; j: number; s: number };

const APP = 'emberridge1'; // marks our messages, and their version
const TIMEOUT_MS = 5000; // no word for this long: the phone left
const CONNECT_MS = 6000;
const TICK_MS = 100;
const ROOM_MS = 400; // lobby heartbeat
const ROOM_PLAY_MS = 1000; // during play the snapshots carry the game; the room list is just a reminder

type Msg =
  | { a: typeof APP; t: 'join'; me: Member }
  | { a: typeof APP; t: 'in'; id: string; k: number; j: number; s: number }
  | { a: typeof APP; t: 'leave'; id: string }
  | { a: typeof APP; t: 'room'; hostName: string; phase: CoopRoom['phase']; members: Member[] }
  | { a: typeof APP; t: 'snap'; d: Snapshot }
  | { a: typeof APP; t: 'full'; reason: string }
  | { a: typeof APP; t: 'bye' };
type Addr = { host: string; port: number };

export type CoopHandlers = {
  /** The room changed (players, phase), or closed: `ended` says why. */
  onRoom: (room: CoopRoom | null, ended?: string) => void;
  /** Host: a guest's controls. */
  onInput?: (scout: number, input: RemoteInput) => void;
  /** Host: a guest's phone left mid-game. */
  onDrop?: (scout: number) => void;
  /** Guest: the host's world. */
  onSnapshot?: (snap: Snapshot) => void;
};

const lan = () => {
  if (!LanPlay) throw new Error('This build of the game has no Wi-Fi play');
  return LanPlay;
};

const KEYS = ['l', 'r', 'u', 'd', 'f'] as const;
const packInput = (inp: Input) => KEYS.reduce((k, key, i) => (inp[key] ? k | (1 << i) : k), 0);
const unpackInput = (k: number): Input => ({ l: !!(k & 1), r: !!(k & 2), u: !!(k & 4), d: !!(k & 8), f: !!(k & 16) });

export class CoopSession {
  room: CoopRoom;
  private peers = new Map<string, Addr & { seen: number }>(); // host: guests by id
  private hostAddr: Addr | null = null; // guest: where the host is
  private hostSeen = 0;
  private openedAt = 0;
  private lastRoom = 0;
  private subs: EventSubscription[] = [];
  private timer: ReturnType<typeof setInterval> | null = null;
  private closed = false;

  private constructor(
    readonly me: Member,
    role: 'host' | 'guest',
    private h: CoopHandlers,
  ) {
    this.room = { role, connected: role === 'host', hostName: me.name, phase: 'lobby', members: role === 'host' ? [me] : [] };
  }

  static async host(me: Member, h: CoopHandlers): Promise<CoopSession> {
    const s = new CoopSession(me, 'host', h);
    s.listen();
    try {
      const port = await lan().open();
      await lan().advertise(me.name, port);
    } catch (e) {
      s.leave();
      throw e;
    }
    s.start();
    return s;
  }

  static async join(game: FoundGame, me: Member, h: CoopHandlers): Promise<CoopSession> {
    const s = new CoopSession(me, 'guest', h);
    s.room.hostName = game.name;
    s.hostAddr = { host: game.host, port: game.port };
    s.listen();
    try {
      await lan().open();
    } catch (e) {
      s.leave();
      throw e;
    }
    s.start();
    return s;
  }

  /** This phone's scout. */
  get scout() {
    return Math.max(0, this.room.members.findIndex((m) => m.id === this.me.id));
  }

  /** Host: lock the team and start. */
  startGame() {
    if (this.room.role !== 'host' || this.room.phase !== 'lobby' || this.room.members.length < 2) return;
    this.room.phase = 'play';
    this.sendRoom();
    this.changed();
  }

  /** Host: the world, every frame. */
  sendSnapshot(snap: Snapshot) {
    if (this.room.role !== 'host' || this.closed) return;
    const data = JSON.stringify({ a: APP, t: 'snap', d: snap } satisfies Msg);
    for (const peer of this.peers.values()) this.sendRaw(peer, data);
  }

  /** Guest: this phone's controls, every frame. */
  sendInput(input: RemoteInput) {
    if (this.room.role !== 'guest' || !this.room.connected || this.room.phase !== 'play') return;
    this.sendToHost({ a: APP, t: 'in', id: this.me.id, k: packInput(input.inp), j: input.j, s: input.s });
  }

  /** Leave quietly (the screens already know). */
  leave() {
    if (this.closed) return;
    this.closed = true;
    if (this.timer) clearInterval(this.timer);
    if (this.room.role === 'host') {
      const bye = JSON.stringify({ a: APP, t: 'bye' } satisfies Msg);
      for (let n = 0; n < 2; n++) for (const peer of this.peers.values()) this.sendRaw(peer, bye); // twice, in case one is lost
      LanPlay?.stopAdvertising().catch(() => {});
    } else {
      for (let n = 0; n < 2; n++) this.sendToHost({ a: APP, t: 'leave', id: this.me.id });
    }
    this.subs.forEach((sub) => sub.remove());
    this.subs = [];
    try {
      LanPlay?.close();
    } catch {
      // already closed
    }
  }

  private end(reason: string) {
    if (this.closed) return;
    this.leave();
    this.h.onRoom(null, reason);
  }

  private start() {
    this.openedAt = Date.now();
    this.timer = setInterval(() => this.tick(), TICK_MS);
    this.changed();
  }

  private listen() {
    const native = lan();
    this.subs.push(
      native.addListener('onMessage', ({ host, port, data }) => {
        let msg: Msg;
        try {
          msg = JSON.parse(data);
        } catch {
          return;
        }
        if (msg && msg.a === APP) this.handle(msg, { host, port });
      }),
      native.addListener('onError', ({ message }) => {
        if (this.room.role === 'host') this.end(message);
      }),
    );
  }

  private handle(msg: Msg, from: Addr) {
    if (this.closed) return;
    const now = Date.now();
    const room = this.room;
    if (room.role === 'host') {
      if (msg.t === 'join') {
        const known = room.members.find((m) => m.id === msg.me.id && !m.gone);
        if (!known) {
          if (room.phase === 'play') {
            this.sendRaw(from, JSON.stringify({ a: APP, t: 'full', reason: 'That game has already started.' } satisfies Msg));
            return;
          }
          if (room.members.length >= MAX_SCOUTS) {
            this.sendRaw(from, JSON.stringify({ a: APP, t: 'full', reason: `That game is full (${MAX_SCOUTS} players).` } satisfies Msg));
            return;
          }
          room.members.push({ id: msg.me.id, name: msg.me.name, vw: msg.me.vw });
          this.changed();
        }
        this.peers.set(msg.me.id, { ...from, seen: now });
        this.sendRaw(from, JSON.stringify(this.roomMsg()));
      } else if (msg.t === 'in') {
        const peer = this.peers.get(msg.id);
        if (!peer) return;
        this.peers.set(msg.id, { ...from, seen: now });
        const scout = room.members.findIndex((m) => m.id === msg.id);
        if (scout > 0 && room.phase === 'play') this.h.onInput?.(scout, { inp: unpackInput(msg.k), j: msg.j, s: msg.s });
      } else if (msg.t === 'leave') {
        this.drop(msg.id);
      }
    } else {
      if (msg.t === 'room') {
        this.hostSeen = now;
        const was = JSON.stringify([room.connected, room.phase, room.members]);
        room.connected = true;
        room.hostName = msg.hostName;
        room.phase = msg.phase;
        room.members = msg.members;
        if (JSON.stringify([room.connected, room.phase, room.members]) !== was) this.changed();
      } else if (msg.t === 'snap') {
        this.hostSeen = now;
        if (room.connected) this.h.onSnapshot?.(msg.d);
      } else if (msg.t === 'full') {
        this.end(msg.reason);
      } else if (msg.t === 'bye') {
        this.end(`${room.hostName} closed the game.`);
      }
    }
  }

  // Host: a guest left. In the lobby they just go; mid-game their scout stays, gone, so everyone keeps their colour.
  private drop(id: string) {
    this.peers.delete(id);
    const room = this.room;
    const scout = room.members.findIndex((m) => m.id === id);
    if (scout <= 0) return;
    if (room.phase === 'play') {
      if (room.members[scout].gone) return;
      room.members[scout] = { ...room.members[scout], gone: true };
      this.h.onDrop?.(scout);
    } else {
      room.members = room.members.filter((m) => m.id !== id);
    }
    this.sendRoom();
    this.changed();
  }

  private tick() {
    if (this.closed) return;
    const now = Date.now();
    const room = this.room;
    if (room.role === 'host') {
      for (const [id, peer] of this.peers) if (now - peer.seen > TIMEOUT_MS) this.drop(id);
      if (now - this.lastRoom >= (room.phase === 'play' ? ROOM_PLAY_MS : ROOM_MS)) this.sendRoom();
    } else if (!room.connected) {
      if (now - this.openedAt > CONNECT_MS) this.end(`Couldn't reach ${room.hostName}'s game. Are you on the same Wi-Fi?`);
      else this.sendToHost({ a: APP, t: 'join', me: this.me });
    } else if (now - this.hostSeen > TIMEOUT_MS) {
      this.end(`Lost the connection to ${room.hostName}.`);
    } else if (room.phase === 'lobby' && now - this.lastRoom >= ROOM_MS) {
      this.lastRoom = now;
      this.sendToHost({ a: APP, t: 'join', me: this.me }); // "still here"
    }
  }

  private roomMsg(): Msg {
    const room = this.room;
    return { a: APP, t: 'room', hostName: room.hostName, phase: room.phase, members: room.members };
  }

  private sendRoom() {
    this.lastRoom = Date.now();
    const data = JSON.stringify(this.roomMsg());
    for (const peer of this.peers.values()) this.sendRaw(peer, data);
  }

  private sendToHost(msg: Msg) {
    if (this.hostAddr) this.sendRaw(this.hostAddr, JSON.stringify(msg));
  }

  private sendRaw(to: Addr, data: string) {
    try {
      LanPlay?.send(to.host, to.port, data);
    } catch {
      // dropped; it's sent again shortly
    }
  }

  private changed() {
    const room = this.room;
    this.h.onRoom({ ...room, members: room.members.map((m) => ({ ...m })) });
  }
}

/** Looks for games on the Wi-Fi while the co-op screen is open. Returns a stop function. */
export function browseGames(onList: (games: FoundGame[]) => void, onError: (message: string) => void): () => void {
  if (!LanPlay) return () => {};
  const native = LanPlay;
  const games = new Map<string, FoundGame>();
  const push = () => onList([...games.values()].sort((a, b) => a.name.localeCompare(b.name)));
  const subs = [
    native.addListener('onFound', (g) => {
      games.set(g.name, g);
      push();
    }),
    native.addListener('onLost', ({ name }) => {
      games.delete(name);
      push();
    }),
    native.addListener('onError', ({ message }) => onError(message)),
  ];
  native.browse().catch((e) => onError(String(e?.message ?? e)));
  return () => {
    subs.forEach((s) => s.remove());
    native.stopBrowsing().catch(() => {});
  };
}
