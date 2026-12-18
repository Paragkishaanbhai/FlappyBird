// Same-Wi-Fi races. One phone hosts: it announces the game on the Wi-Fi, keeps the list of players,
// starts the countdown and decides when the race is over. Every phone flies its own bird through the
// same course (built from a shared seed) and sends its height, score and whether it's still alive;
// the host passes everyone's state on to everyone, many times a second, over UDP. Messages are
// resent constantly, so a lost packet never matters.
import type { EventSubscription } from 'expo';

import LanPlay from './modules/lan-play';

export const lanAvailable = LanPlay !== null;

export type RaceCharacter = 'eagle' | 'face'; // a photo stays on its own phone; others see the face
export type Me = { id: string; name: string; character: RaceCharacter };
export type RacePlayer = Me & {
  y: number; // height as a share of the play area: 0 top, 1 ground
  score: number;
  alive: boolean;
  survived: number; // seconds flown this race
};
export type MyStatus = Pick<RacePlayer, 'y' | 'score' | 'alive' | 'survived'>;
export type RoomPhase = 'lobby' | 'countdown' | 'race' | 'results';
export type RoomState = {
  role: 'host' | 'guest';
  connected: boolean; // a guest has heard from the host
  hostName: string;
  phase: RoomPhase;
  players: RacePlayer[];
  seed: number; // the course; a new one each race
  startAt: number; // Date.now() at which the race starts on this phone
};
export type FoundGame = { name: string; host: string; port: number };

export const MAX_PLAYERS = 6;
const APP = 'fireflap1'; // marks our messages, and their version
const COUNTDOWN_MS = 3000;
const TIMEOUT_MS = 5000; // no word for this long: the phone left
const CONNECT_MS = 6000;
const TICK_MS = 66; // ~15 updates a second during a race
const SLOW_MS = 400; // in the lobby and results, a heartbeat is enough

type Msg =
  | { a: typeof APP; t: 'join'; me: Me }
  | { a: typeof APP; t: 'me'; id: string; seed: number; s: MyStatus }
  | { a: typeof APP; t: 'leave'; id: string }
  | { a: typeof APP; t: 'room'; hostName: string; phase: RoomPhase; players: RacePlayer[]; seed: number; startIn: number }
  | { a: typeof APP; t: 'full'; reason: string }
  | { a: typeof APP; t: 'bye' };
type Addr = { host: string; port: number };

// Called when the room changes in a way the screens show (players, phase). `ended` says why it closed.
type Listener = (state: RoomState | null, ended?: string) => void;

const lan = () => {
  if (!LanPlay) throw new Error('This build of the game has no Wi-Fi play');
  return LanPlay;
};

export class LanSession {
  state: RoomState;
  private status: MyStatus = { y: 0.45, score: 0, alive: true, survived: 0 };
  private peers = new Map<string, Addr & { seen: number }>(); // host: guests by player id
  private hostAddr: Addr | null = null; // guest: where the host is
  private hostSeen = 0;
  private openedAt = 0;
  private lastSend = 0;
  private subs: EventSubscription[] = [];
  private timer: ReturnType<typeof setInterval> | null = null;
  private closed = false;
  private shown = ''; // what the screens last showed, to skip updates that change nothing

  private constructor(
    readonly me: Me,
    role: 'host' | 'guest',
    private onChange: Listener,
  ) {
    this.state = { role, connected: role === 'host', hostName: me.name, phase: 'lobby', players: [], seed: 0, startAt: 0 };
  }

  static async host(me: Me, onChange: Listener): Promise<LanSession> {
    const s = new LanSession(me, 'host', onChange);
    s.state.players = [{ ...me, ...s.status }];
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

  static async join(game: FoundGame, me: Me, onChange: Listener): Promise<LanSession> {
    const s = new LanSession(me, 'guest', onChange);
    s.state.hostName = game.name;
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

  /** The game calls this every frame with this phone's bird. */
  report(status: MyStatus) {
    this.status = status;
  }

  /** Host: start a race (or the next one) with everyone in the room. */
  startRace() {
    if (this.state.role !== 'host' || this.state.players.length < 2) return;
    if (this.state.phase !== 'lobby' && this.state.phase !== 'results') return;
    this.state.seed = 1 + Math.floor(Math.random() * 0x7ffffffe);
    this.state.startAt = Date.now() + COUNTDOWN_MS;
    this.state.phase = 'countdown';
    this.status = { y: 0.45, score: 0, alive: true, survived: 0 };
    this.state.players = this.state.players.map((p) => ({ ...p, y: 0.45, score: 0, alive: true, survived: 0 }));
    this.broadcast();
    this.emit();
  }

  /** Leave quietly (the screens already know). */
  leave() {
    if (this.closed) return;
    this.closed = true;
    if (this.timer) clearInterval(this.timer);
    const goodbye: Msg = this.state.role === 'host' ? { a: APP, t: 'bye' } : { a: APP, t: 'leave', id: this.me.id };
    // twice, in case one is lost
    this.broadcast(goodbye);
    this.broadcast(goodbye);
    this.subs.forEach((sub) => sub.remove());
    this.subs = [];
    if (this.state.role === 'host') LanPlay?.stopAdvertising().catch(() => {});
    try {
      LanPlay?.close();
    } catch {
      // already closed
    }
  }

  private end(reason: string) {
    if (this.closed) return;
    this.leave();
    this.onChange(null, reason);
  }

  private start() {
    this.openedAt = Date.now();
    this.timer = setInterval(() => this.tick(), TICK_MS);
    this.emit();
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
        if (this.state.role === 'host') this.end(message);
      }),
    );
  }

  private handle(msg: Msg, from: Addr) {
    if (this.closed) return;
    const now = Date.now();
    const st = this.state;
    if (st.role === 'host') {
      if (msg.t === 'join') {
        const known = this.peers.has(msg.me.id);
        if (!known) {
          if (st.phase === 'countdown' || st.phase === 'race') {
            this.sendTo(from, { a: APP, t: 'full', reason: 'That race has already started. Try again when it ends.' });
            return;
          }
          if (st.players.length >= MAX_PLAYERS) {
            this.sendTo(from, { a: APP, t: 'full', reason: `That game is full (${MAX_PLAYERS} players).` });
            return;
          }
          st.players.push({ ...msg.me, y: 0.45, score: 0, alive: st.phase !== 'results', survived: 0 });
        }
        this.peers.set(msg.me.id, { ...from, seen: now });
        this.sendTo(from, this.roomMsg());
        this.emit();
      } else if (msg.t === 'me') {
        const peer = this.peers.get(msg.id);
        if (!peer) return;
        this.peers.set(msg.id, { ...from, seen: now });
        // Only this race's state counts: a late message from the last race mustn't undo the reset.
        if (st.phase !== 'race' || msg.seed !== st.seed) return;
        const p = st.players.find((pl) => pl.id === msg.id);
        if (p) Object.assign(p, clean(msg.s));
      } else if (msg.t === 'leave') {
        this.dropPlayer(msg.id);
      }
    } else {
      if (msg.t === 'room') {
        this.hostSeen = now;
        st.connected = true;
        const startAt = now + msg.startIn;
        // The earliest guess is the one least delayed by the network.
        st.startAt = msg.seed !== st.seed ? startAt : Math.min(st.startAt, startAt);
        st.seed = msg.seed;
        st.hostName = msg.hostName;
        st.phase = msg.phase;
        st.players = msg.players;
        this.emit();
      } else if (msg.t === 'full') {
        this.end(msg.reason);
      } else if (msg.t === 'bye') {
        this.end(`${st.hostName} closed the game.`);
      }
    }
  }

  private dropPlayer(id: string) {
    this.peers.delete(id);
    const st = this.state;
    if (st.phase === 'race' || st.phase === 'countdown') {
      // Mid-race, a phone that leaves counts as crashed, so the race can still end.
      const p = st.players.find((pl) => pl.id === id);
      if (p) p.alive = false;
    } else {
      st.players = st.players.filter((p) => p.id !== id);
    }
    this.emit();
  }

  private tick() {
    if (this.closed) return;
    const now = Date.now();
    const st = this.state;
    const fast = st.phase === 'countdown' || st.phase === 'race';
    if (st.role === 'host') {
      for (const [id, peer] of this.peers) if (now - peer.seen > TIMEOUT_MS) this.dropPlayer(id);
      const mine = st.players.find((p) => p.id === this.me.id);
      if (mine && st.phase === 'race') Object.assign(mine, clean(this.status));
      if (st.phase === 'countdown' && now >= st.startAt) {
        st.phase = 'race';
        this.emit();
      } else if (st.phase === 'race' && st.players.every((p) => !p.alive)) {
        st.phase = 'results';
        this.broadcast();
        this.emit();
      }
      if (fast || now - this.lastSend >= SLOW_MS) this.broadcast();
    } else if (!st.connected) {
      if (now - this.openedAt > CONNECT_MS) this.end(`Couldn't reach ${st.hostName}'s game. Are you on the same Wi-Fi?`);
      else if (now - this.lastSend >= 500) this.broadcast({ a: APP, t: 'join', me: this.me });
    } else if (now - this.hostSeen > TIMEOUT_MS) {
      this.end(`Lost the connection to ${st.hostName}.`);
    } else if (fast || now - this.lastSend >= SLOW_MS) {
      // In the lobby this also says "still here"; joining again is harmless if the host forgot us.
      this.broadcast(
        st.phase === 'lobby' || st.phase === 'results'
          ? { a: APP, t: 'join', me: this.me }
          : { a: APP, t: 'me', id: this.me.id, seed: st.seed, s: clean(this.status) },
      );
    }
  }

  private roomMsg(): Msg {
    const st = this.state;
    return {
      a: APP,
      t: 'room',
      hostName: st.hostName,
      phase: st.phase,
      players: st.players,
      seed: st.seed,
      startIn: st.startAt - Date.now(),
    };
  }

  // Host: the room to every guest. Guest: `msg` to the host.
  private broadcast(msg?: Msg) {
    this.lastSend = Date.now();
    if (this.state.role === 'host') {
      const data = msg ?? this.roomMsg();
      for (const peer of this.peers.values()) this.sendTo(peer, data);
    } else if (this.hostAddr && msg) {
      this.sendTo(this.hostAddr, msg);
    }
  }

  private sendTo(to: Addr, msg: Msg) {
    try {
      LanPlay?.send(to.host, to.port, JSON.stringify(msg));
    } catch {
      // dropped; it's sent again shortly
    }
  }

  private emit() {
    const st = this.state;
    const key = [st.connected, st.phase, st.seed, ...st.players.map((p) => `${p.id}:${p.name}:${p.alive}`)].join('|');
    if (key === this.shown) return;
    this.shown = key;
    this.onChange({ ...st, players: st.players.map((p) => ({ ...p })) });
  }
}

// Smaller messages: heights to 3 decimals, times to 2.
const clean = (s: MyStatus): MyStatus => ({
  y: Math.round(s.y * 1000) / 1000,
  score: s.score,
  alive: s.alive,
  survived: Math.round(s.survived * 100) / 100,
});

/** Looks for games on the Wi-Fi while the "Play with friends" screen is open. Returns a stop function. */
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

/** Winner first: whoever flew longest, then the higher score. */
export const rankPlayers = (players: RacePlayer[]) =>
  [...players].sort((a, b) => b.survived - a.survived || b.score - a.score);

/** The same random numbers on every phone for a given seed and pillar number, so everyone gets the same course. */
export function seededRandom(seed: number, index: number): () => number {
  let a = (seed ^ Math.imul(index + 1, 0x9e3779b1)) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
