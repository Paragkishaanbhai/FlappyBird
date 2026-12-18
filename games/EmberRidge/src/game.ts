// Ember Ridge game logic: pure TypeScript, no React. The screen reads a Game's fields every frame;
// the app drains `events` after each step to play sounds and haptics.
// World units: the screen is H=270 tall and `vw` wide (480 or more, so wide phones see further ahead).

export const H = 270;
export const GY = 220; // ground surface
export const BX = 5440; // left edge of the boss's hull
export const LEVEL_END = 5600; // right edge of the boss arena

export const GROUND: readonly (readonly [number, number])[] = [
  [-200, 880], [940, 1600], [1680, 2300], [2380, 2440], [2500, 3300], [3380, 4200], [4280, 5700],
];
// One-way ledges: x, y, width.
export const PLATS: readonly (readonly [number, number, number])[] = [
  [300, 170, 90], [520, 150, 70], [860, 165, 110], [1200, 160, 100], [1350, 120, 80], [1620, 170, 80],
  [1900, 160, 120], [2280, 170, 120], [2440, 160, 60], [2700, 150, 140], [2900, 120, 90], [3280, 165, 120],
  [3600, 155, 120], [3900, 150, 100], [4150, 165, 150], [4500, 160, 100],
];

export type EnemyType = 'run' | 'gun' | 'tur' | 'dro' | 'cap';
type Spawn = { x: number; t: EnemyType; y?: number };
const SPAWNS: Spawn[] = [
  { x: 560, t: 'cap' }, { x: 700, t: 'tur' }, { x: 1100, t: 'dro' }, { x: 1390, t: 'gun', y: 120 }, { x: 1450, t: 'tur' },
  { x: 1700, t: 'cap' }, { x: 1950, t: 'gun', y: 160 }, { x: 2000, t: 'dro' }, { x: 2100, t: 'tur' }, { x: 2600, t: 'dro' },
  { x: 2650, t: 'dro' }, { x: 2800, t: 'cap' }, { x: 2940, t: 'gun', y: 120 }, { x: 3050, t: 'tur' }, { x: 3500, t: 'dro' },
  { x: 3650, t: 'gun', y: 155 }, { x: 3700, t: 'cap' }, { x: 3800, t: 'tur' }, { x: 3940, t: 'gun', y: 150 },
  { x: 4100, t: 'dro' }, { x: 4400, t: 'tur' }, { x: 4550, t: 'gun', y: 160 }, { x: 4600, t: 'cap' }, { x: 4700, t: 'dro' },
  { x: 4750, t: 'dro' }, { x: 4900, t: 'tur' },
];

export type Weapon = 'N' | 'R' | 'S' | 'L';
export const WEAPONS: Record<Weapon, { cd: number; max: number; sp: number; name: string }> = {
  N: { cd: 9, max: 4, sp: 5, name: 'Blaster' },
  R: { cd: 5, max: 8, sp: 6, name: 'Rapid' },
  S: { cd: 13, max: 20, sp: 4.5, name: 'Spread' },
  L: { cd: 15, max: 3, sp: 8, name: 'Laser' },
};

export const C = {
  teal: '#3ee6c8', coral: '#ff5a4e', sand: '#e8dcc4', gold: '#ffd23f', orange: '#ff8a3d',
  ink: '#f6e7d8', muted: '#c9a9c4', night: '#1b0f26',
};

export type Sfx = 'shot' | 'laser' | 'jump' | 'hit' | 'boom' | 'die' | 'pow' | 'life';
export type GameEvent = Sfx | 'over' | 'win';
export type Mode = 'title' | 'play' | 'over' | 'win';
export type Input = { l: boolean; r: boolean; u: boolean; d: boolean; f: boolean };


export type Player = {
  x: number; y: number; vx: number; vy: number; face: number; onG: boolean; plat: boolean; drop: number;
  cd: number; inv: number; w: Weapon; dead: boolean; deadT: number; ax: number; ay: number; prone: boolean; roll: boolean;
  out: boolean; // co-op: no lives were left when this scout died, so they watch until the team earns one
  left: boolean; // co-op: this player's phone left the game
  inp: Input; // this scout's controls
  jp: boolean; // jump pressed since the last step
};
export type Enemy = {
  t: EnemyType; x: number; y: number; w: number; h: number; hp: number; fl: number; sc: number; cd: number;
  vx: number; vy: number; ang: number; ax: number; ay: number; by: number; ph: number; sh: boolean; drop: Weapon; gone: boolean;
};
export type Bullet = { x: number; y: number; vx: number; vy: number; w: Weapon; o: number; hit: Set<Enemy>; gone: boolean };
export type EBullet = { x: number; y: number; vx: number; vy: number; g: number; gone: boolean };
export type Item = { x: number; y: number; vx: number; vy: number; k: Weapon; l: number; gone: boolean };
export type Particle = { x: number; y: number; vx: number; vy: number; l: number; c: string; s: number };
export type Cannon = { y: number; hp: number; cd: number; lob: boolean; fl: number };
export type Boss = { hp: number; max: number; t: number; open: number; fl: number; dying: number; cn: Cannon[] };

// Co-op: up to 4 scouts, told apart by helmet colour.
export const MAX_SCOUTS = 4;
export const SCOUT_COLORS = [C.teal, C.gold, '#ff7ad9', '#7ab8ff'];

const R = Math.random;
const MAX_FX = 90;
const noInput = (): Input => ({ l: false, r: false, u: false, d: false, f: false });

const newPlayer = (w: Weapon, i = 0): Player => ({
  x: 60 + i * 16, y: GY, vx: 0, vy: 0, face: 1, onG: true, plat: false, drop: 0, cd: 0, inv: 90, w,
  dead: false, deadT: 0, ax: 1, ay: 0, prone: false, roll: false, out: false, left: false, inp: noInput(), jp: false,
});
const active = (p: Player) => !p.dead && !p.out && !p.left;

export const groundAt = (x: number) => GROUND.some(([a, b]) => x >= a && x <= b);

function surf(x: number, y0: number, y1: number, skipPlats: boolean) {
  for (const [a, b] of GROUND) if (x >= a && x <= b && y0 <= GY + 0.01 && y1 >= GY) return { y: GY, plat: false };
  if (!skipPlats)
    for (const [px, py, pw] of PLATS)
      if (x >= px - 3 && x <= px + pw + 3 && y0 <= py + 0.01 && y1 >= py) return { y: py, plat: true };
  return null;
}

const overlap = (a: number[], x: number, y: number, w: number, h: number) =>
  a[0] < x + w && a[0] + a[2] > x && a[1] < y + h && a[1] + a[3] > y;

// Smaller co-op messages: positions to a tenth of a unit.
const r1 = (n: number) => Math.round(n * 10) / 10;
const r2 = (n: number) => Math.round(n * 100) / 100;
const FLAG = { onG: 1, dead: 2, prone: 4, roll: 8, out: 16, left: 32 };

/** What a co-op guest's screen needs, sent by the host every frame. */
export type Snapshot = {
  m: Mode; mt: number; fr: number; cx: number; vw: number; sx: number; sy: number; bn: number;
  sc: number; lv: number; lp: number;
  P: [number, number, number, number, number, number, Weapon, number, number][]; // x y vx face flags inv w ax ay
  E: [EnemyType, number, number, number, number, number, number, number][]; // t x y fl vx ax ay ang
  B: [number, number, number, number, Weapon][]; // x y vx vy w
  X: [number, number, number][]; // x y g
  I: [number, number, Weapon, number][]; // x y k l
  F: [number, number, number, number, number, string, number][]; // new particles: x y vx vy l c s
  bo: [number, number, number, number, number, number, [number, number, number][]] | null; // hp max open fl dying t cannons(y hp fl)
  ev: [GameEvent, number][]; // events and whose they are (-1: everyone's)
};

export class Game {
  vw = 480;
  arena = LEVEL_END - 480; // camera x where the boss fight locks the screen
  mode: Mode = 'title';
  modeT = 0;
  paused = false;
  muted = false;
  hi = 0;
  camX = 0;
  PS: Player[] = [newPlayer('N')]; // the scouts; one unless it's co-op
  me = 0; // the scout this phone controls
  names: string[] = []; // co-op: players' names, by scout
  pb: Bullet[] = [];
  eb: EBullet[] = [];
  en: Enemy[] = [];
  items: Item[] = [];
  fx: Particle[] = [];
  spI = 0;
  runT = 150;
  score = 0;
  lives = 3; // shared by the whole team in co-op
  loop = 0; // how many times the ridge has been cleared; each loop is faster
  boss: Boss | null = null;
  shake = 0;
  shakeX = 0; // this frame's screen-shake offset
  shakeY = 0;
  fr = 0;
  banner = 0;
  inp: Input = noInput(); // this phone's controls
  jPress = false; // jump pressed since the last step
  startPress = false; // start/continue pressed since the last step (by anyone, in co-op)
  events: GameEvent[] = [];
  // Co-op host: what happened since the last snapshot, for the guests.
  net = false;
  private netEv: [GameEvent, number][] = [];
  private fxNew: Particle[] = [];

  get P(): Player {
    return this.PS[this.me] ?? this.PS[0];
  }

  setView(vw: number) {
    this.vw = vw;
    this.arena = LEVEL_END - vw;
  }

  /** Solo is 1; co-op is one scout per phone. */
  setPlayers(n: number) {
    this.PS = Array.from({ length: n }, (_, i) => newPlayer('N', i));
  }

  /** Co-op host: a guest's phone left; their scout is gone for good. */
  dropPlayer(i: number) {
    const p = this.PS[i];
    if (!p || p.left) return;
    p.left = true;
    p.dead = true;
    if (this.mode === 'play' && this.PS.every((q) => q.out || q.left)) this.gameOver();
  }

  private get diff() {
    return 1 + this.loop * 0.25;
  }

  // owner: the scout it belongs to; another phone's shots and jumps aren't played here. -1: everyone's.
  private emit(e: GameEvent, owner = -1) {
    if (owner < 0 || owner === this.me) this.events.push(e);
    if (this.net) this.netEv.push([e, owner]);
  }

  private addFx(f: Particle) {
    this.fx.push(f);
    if (this.net) this.fxNew.push(f);
  }

  reset(full: boolean) {
    if (full) {
      this.score = 0;
      this.lives = 3 + this.PS.length - 1; // one more per extra scout
      this.loop = 0;
    }
    this.camX = 0;
    this.pb = [];
    this.eb = [];
    this.en = [];
    this.items = [];
    this.fx = [];
    this.spI = 0;
    this.runT = 150;
    this.boss = null;
    this.banner = 160;
    this.paused = false;
    this.PS = this.PS.map((old, i) => {
      const p = newPlayer(full ? 'N' : old.w, i);
      if (old.left) Object.assign(p, { left: true, dead: true });
      return p;
    });
    this.mode = 'play';
    this.modeT = 0;
  }

  // One fixed 1/60 s step.
  step() {
    this.fr++;
    this.modeT++;
    const mine = this.PS[this.me];
    if (mine) {
      mine.inp = this.inp;
      if (this.jPress) mine.jp = true;
    }
    if (this.mode === 'play') {
      if (!this.paused) this.update();
    } else if (this.startPress && this.modeT > 40) {
      if (this.mode === 'win') {
        this.loop++;
        this.reset(false);
      } else this.reset(true);
    }
    this.jPress = false;
    this.startPress = false;
    for (const p of this.PS) p.jp = false;
  }

  hurtbox(p: Player): number[] {
    if (p.prone) return [p.x - 10, p.y - 8, 20, 8];
    if (p.roll) return [p.x - 6, p.y - 18, 12, 14];
    return [p.x - 4, p.y - 23, 8, 23];
  }

  private boom(x: number, y: number, n: number, cols: string[]) {
    for (let i = 0; i < n; i++) {
      const a = R() * 6.28;
      const s = 0.5 + R() * 2.6;
      this.addFx({ x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s - 0.6, l: 18 + R() * 24, c: cols[i % cols.length], s: 1 + ((R() * 3) | 0) });
    }
    if (this.fx.length > MAX_FX) this.fx.splice(0, this.fx.length - MAX_FX);
  }

  private addScore(n: number) {
    const before = Math.floor(this.score / 20000);
    this.score += n;
    if (Math.floor(this.score / 20000) > before) {
      this.lives++;
      this.emit('life');
    }
  }

  private gameOver() {
    this.mode = 'over';
    this.modeT = 0;
    this.hi = Math.max(this.hi, this.score);
    this.emit('over');
  }

  private kill(p: Player, force = false) {
    if (p.dead || (p.inv > 0 && !force)) return;
    p.dead = true;
    p.deadT = 90;
    this.lives--;
    this.boom(p.x, p.y - 12, 28, [C.teal, '#fff', C.coral]);
    this.emit('die');
    this.shake = 10;
  }

  private respawn(p: Player, i: number) {
    let x = this.camX + 50 + i * 16;
    while (x < this.camX + 400 && !groundAt(x)) x += 10;
    Object.assign(p, { x, y: 20, vx: 0, vy: 0, dead: false, out: false, inv: 150, w: 'N', onG: false, roll: false, prone: false, drop: 0 });
  }

  private spawn(s: Spawn) {
    const base: Enemy = {
      t: s.t, x: s.x, y: GY, w: 10, h: 22, hp: 1, fl: 0, sc: 100, cd: 0, vx: 0, vy: 0, ang: Math.PI,
      ax: -1, ay: 0, by: 0, ph: 0, sh: false, drop: 'S', gone: false,
    };
    switch (s.t) {
      case 'tur':
        this.en.push({ ...base, w: 20, h: 14, hp: 8, cd: 60, sc: 500 });
        break;
      case 'gun':
        this.en.push({ ...base, y: s.y ?? GY, w: 12, h: 22, hp: 2, cd: 50, sc: 200 });
        break;
      case 'dro': {
        const by = 55 + R() * 30;
        this.en.push({ ...base, y: by, by, w: 16, h: 10, hp: 2, ph: R() * 6, sc: 300 });
        break;
      }
      case 'cap': {
        const by = 60 + R() * 30;
        this.en.push({ ...base, x: this.camX - 12, y: by, by, w: 14, h: 10, sc: 500, drop: (['S', 'R', 'L'] as const)[(R() * 3) | 0] });
        break;
      }
      case 'run':
        this.en.push({ ...base, y: s.y ?? GY, vx: -1.3 - R() * 0.4, cd: 40 + R() * 80, sh: R() < 0.35 + this.loop * 0.15 });
        break;
    }
  }

  // The scout an enemy at x goes after: the nearest one still in the fight.
  private target(x: number): Player | null {
    let best: Player | null = null;
    for (const p of this.PS) if (active(p) && (!best || Math.abs(p.x - x) < Math.abs(best.x - x))) best = p;
    return best;
  }

  private aimAt(p: Player, x: number, y: number) {
    return Math.atan2(p.y - (p.prone ? 5 : 13) - y, p.x - x);
  }

  private shoot(x: number, y: number, vx: number, vy: number, g = 0) {
    this.eb.push({ x, y, vx, vy, g, gone: false });
  }

  private fire(p: Player, i: number) {
    const w = WEAPONS[p.w];
    let mine = 0;
    for (const b of this.pb) if (b.o === i) mine++;
    if (mine >= w.max) return;
    const a = Math.atan2(p.ay, p.ax);
    const mx = p.x + Math.cos(a) * 11;
    const my = p.prone ? p.y - 5 : p.roll ? p.y - 11 : p.y - 15 + Math.sin(a) * 10;
    for (const d of p.w === 'S' ? [-0.26, -0.13, 0, 0.13, 0.26] : [0])
      this.pb.push({ x: mx, y: my, vx: Math.cos(a + d) * w.sp, vy: Math.sin(a + d) * w.sp, w: p.w, o: i, hit: new Set(), gone: false });
    p.cd = w.cd;
    this.emit(p.w === 'L' ? 'laser' : 'shot', i);
  }

  private updPlayer(p: Player, i: number) {
    if (p.left) return;
    if (p.out) {
      // The team earned a life: back in.
      if (this.lives >= 0) {
        this.lives--;
        this.respawn(p, i);
      }
      return;
    }
    const inp = p.inp;
    if (p.inv > 0) p.inv--;
    if (p.dead) {
      if (--p.deadT <= 0) {
        if (this.lives < 0) {
          p.out = true;
          if (this.PS.every((q) => q.out || q.left)) this.gameOver();
        } else this.respawn(p, i);
      }
      return;
    }
    const still = p.onG && !inp.l && !inp.r;
    const prone = still && inp.d;
    const look = still && inp.u;
    let mx = 0;
    if (!prone && !look) {
      if (inp.l) mx = -1;
      if (inp.r) mx = 1;
    }
    if (inp.l && !inp.r) p.face = -1;
    if (inp.r && !inp.l) p.face = 1;
    if (p.jp && p.onG) {
      if (inp.d && p.plat) {
        p.drop = 10;
        p.onG = false;
      } else {
        p.vy = -6.8;
        p.onG = false;
        p.roll = true;
        this.emit('jump', i);
      }
    }
    p.vx = mx * 1.8;
    p.vy = Math.min(p.vy + 0.3, 7);
    const lim = this.boss ? BX - 16 : this.camX + this.vw - 8;
    p.x = Math.max(this.camX + 6, Math.min(p.x + p.vx, lim));
    let ny = p.y + p.vy;
    p.onG = false;
    p.plat = false;
    if (p.vy >= 0) {
      const s = surf(p.x, p.y, ny, p.drop > 0);
      if (s) {
        ny = s.y;
        p.vy = 0;
        p.onG = true;
        p.plat = s.plat;
        p.roll = false;
      }
    }
    p.y = ny;
    if (p.drop > 0) p.drop--;
    p.prone = p.onG && inp.d && !inp.l && !inp.r;
    let ax = p.face;
    let ay = 0;
    if (inp.u) {
      ay = -1;
      ax = inp.l || inp.r ? p.face : 0;
    } else if (inp.d && (inp.l || inp.r)) {
      ay = 1;
    } else if (inp.d && !p.onG) {
      ay = 1;
      ax = 0;
    }
    p.ax = ax;
    p.ay = ay;
    if (p.cd > 0) p.cd--;
    if (inp.f && p.cd <= 0) this.fire(p, i);
    if (p.y > H + 30) this.kill(p, true);
  }

  private updEnemies() {
    const d = this.diff;
    const right = this.camX + this.vw;
    for (const e of this.en) {
      if (e.fl) e.fl--;
      const T = this.target(e.x);
      switch (e.t) {
        case 'run': {
          e.vy = Math.min(e.vy + 0.3, 7);
          e.x += e.vx;
          let ny = e.y + e.vy;
          if (e.vy >= 0 && groundAt(e.x) && e.y <= GY + 0.01 && ny >= GY) {
            ny = GY;
            e.vy = 0;
          }
          e.y = ny;
          if (e.sh && --e.cd <= 0 && T && Math.abs(e.x - T.x) < 260 && e.x < right) {
            const s = Math.sign(T.x - e.x) || -1;
            this.shoot(e.x + s * 8, e.y - 13, s * 2.2 * d, 0);
            e.cd = 130 / d;
          }
          if (e.y > H + 20 || e.x < this.camX - 30) e.gone = true;
          break;
        }
        case 'gun': {
          if (T) {
            const q = Math.round(this.aimAt(T, e.x, e.y - 15) / (Math.PI / 4)) * (Math.PI / 4);
            e.ax = Math.cos(q);
            e.ay = Math.sin(q);
          }
          if (--e.cd <= 0 && T && e.x < right - 4) {
            this.shoot(e.x + e.ax * 9, e.y - 15 + e.ay * 9, e.ax * 2.1 * d, e.ay * 2.1 * d);
            e.cd = (90 + R() * 40) / d;
          }
          if (e.x < this.camX - 30) e.gone = true;
          break;
        }
        case 'tur': {
          if (T) e.ang = Math.round(this.aimAt(T, e.x, e.y - 9) / (Math.PI / 6)) * (Math.PI / 6);
          const q = e.ang;
          if (--e.cd <= 0 && T && e.x < right - 10) {
            this.shoot(e.x + Math.cos(q) * 12, e.y - 9 + Math.sin(q) * 12, Math.cos(q) * 1.9 * d, Math.sin(q) * 1.9 * d);
            e.cd = (110 + R() * 30) / d;
          }
          if (e.x < this.camX - 30) e.gone = true;
          break;
        }
        case 'dro':
          e.ph += 0.06;
          e.x -= 0.9;
          e.y = e.by + Math.sin(e.ph) * 12;
          if (--e.cd <= 0 && this.PS.some((p) => active(p) && Math.abs(e.x - p.x) < 14) && e.x < right) {
            this.shoot(e.x, e.y, 0, 0.5, 0.15);
            e.cd = 70 / d;
          }
          if (e.x < this.camX - 30) e.gone = true;
          break;
        case 'cap':
          e.ph += 0.05;
          e.x += 1.6;
          e.y = e.by + Math.sin(e.ph) * 20;
          if (e.x > right + 30) e.gone = true;
          break;
      }
      if (e.t !== 'cap' && !e.gone)
        for (const p of this.PS) if (active(p) && overlap(this.hurtbox(p), e.x - e.w / 2, e.y - e.h, e.w, e.h)) this.kill(p);
    }
  }

  private updBoss(b: Boss) {
    const d = this.diff;
    b.t++;
    if (b.fl) b.fl--;
    if (b.dying) {
      b.dying--;
      this.shake = 6;
      if (b.dying % 6 === 0) {
        this.boom(BX + R() * 150, 70 + R() * 140, 14, [C.gold, C.coral, '#fff']);
        this.emit('boom');
      }
      if (b.dying <= 0) {
        this.mode = 'win';
        this.modeT = 0;
        this.hi = Math.max(this.hi, this.score);
        this.emit('win');
      }
      return;
    }
    const cyc = b.t % 280;
    b.open += ((cyc > 150 && cyc < 270 ? 1 : 0) - b.open) * 0.12;
    const T = this.target(BX);
    for (const cn of b.cn) {
      if (cn.fl) cn.fl--;
      if (cn.hp <= 0) {
        if (this.fr % 4 === 0) this.addFx({ x: BX - 6 + R() * 8, y: cn.y, vx: 0, vy: -0.6, l: 20, c: '#5e5a66', s: 2 });
        continue;
      }
      if (--cn.cd <= 0 && T) {
        if (cn.lob) this.shoot(BX - 26, cn.y, (T.x - (BX - 26)) / 75, -3.6, 0.1);
        else {
          const a = this.aimAt(T, BX - 26, cn.y);
          this.shoot(BX - 26, cn.y, Math.cos(a) * 2.2 * d, Math.sin(a) * 2.2 * d);
        }
        cn.cd = (85 + R() * 30) / d;
      }
    }
    if (b.open > 0.8 && b.t % 28 === 0 && T) {
      const a = this.aimAt(T, BX + 14, 148);
      for (const s of [-0.25, 0, 0.25]) this.shoot(BX + 14, 148, Math.cos(a + s) * 2 * d, Math.sin(a + s) * 2 * d);
    }
    if (b.t % 240 === 120 && this.en.filter((e) => e.t === 'run').length < 3) this.spawn({ t: 'run', x: BX - 30, y: GY });
  }

  private update() {
    this.PS.forEach((p, i) => this.updPlayer(p, i));
    if (this.mode !== 'play') return; // the last scout just went down
    // The camera follows the scout in front, but never leaves one behind: the one at the back holds it.
    const live = this.PS.filter(active);
    if (live.length) {
      let t = Math.max(...live.map((p) => p.x)) - 170;
      if (live.length > 1) t = Math.min(t, Math.min(...live.map((p) => p.x)) - 6);
      if (t > this.camX) this.camX = Math.min(t, this.arena);
    }
    if (this.camX >= this.arena && !this.boss) {
      const hp = 50 + this.loop * 20 + (this.PS.length - 1) * 15; // tougher with more scouts
      this.boss = {
        hp, max: hp, t: 0, open: 0, fl: 0, dying: 0,
        cn: [{ y: 112, hp: 16, cd: 90, lob: true, fl: 0 }, { y: 184, hp: 16, cd: 50, lob: false, fl: 0 }],
      };
    }
    while (this.spI < SPAWNS.length && SPAWNS[this.spI].x < this.camX + this.vw + 16) this.spawn(SPAWNS[this.spI++]);
    if (this.camX < this.arena - 240 && --this.runT <= 0) {
      const x = this.camX + this.vw + 10;
      if (groundAt(x)) this.spawn({ t: 'run', x });
      this.runT = Math.max(50, (90 + R() * 90) / this.diff);
    }
    this.updEnemies();
    const boss = this.boss;
    if (boss) this.updBoss(boss);

    for (const b of this.pb) {
      b.x += b.vx;
      b.y += b.vy;
      if (b.x < this.camX - 20 || b.x > this.camX + this.vw + 20 || b.y < -20 || b.y > H + 20) {
        b.gone = true;
        continue;
      }
      const dmg = b.w === 'L' ? 2 : 1;
      for (const e of this.en) {
        if (e.gone || b.hit.has(e)) continue;
        if (b.x > e.x - e.w / 2 - 2 && b.x < e.x + e.w / 2 + 2 && b.y > e.y - e.h - 2 && b.y < e.y + 2) {
          e.hp -= dmg;
          e.fl = 4;
          b.hit.add(e);
          if (b.w !== 'L') b.gone = true;
          this.emit('hit');
          if (e.hp <= 0) {
            e.gone = true;
            this.addScore(e.sc);
            this.boom(e.x, e.y - e.h / 2, e.t === 'tur' ? 22 : 12, e.t === 'cap' ? [C.gold, '#fff'] : [C.coral, C.gold, '#fff']);
            this.emit('boom');
            if (e.t === 'cap') this.items.push({ x: e.x, y: e.y, vx: 0.6, vy: -3, k: e.drop, l: 0, gone: false });
          }
          if (b.gone) break;
        }
      }
      if (boss && !boss.dying && !b.gone) {
        for (const cn of boss.cn)
          if (cn.hp > 0 && b.x > BX - 28 && b.x < BX + 2 && Math.abs(b.y - cn.y) < 8) {
            cn.hp -= dmg;
            cn.fl = 4;
            b.gone = true;
            this.emit('hit');
            if (cn.hp <= 0) {
              this.boom(BX - 14, cn.y, 24, [C.coral, C.gold, '#fff']);
              this.emit('boom');
              this.addScore(2000);
            }
            break;
          }
        if (!b.gone && boss.open > 0.8 && Math.hypot(b.x - (BX + 28), b.y - 148) < 14) {
          boss.hp -= dmg;
          boss.fl = 4;
          b.gone = true;
          this.emit('hit');
          if (boss.hp <= 0) {
            boss.dying = 130;
            this.eb = [];
            this.addScore(10000);
          }
        }
        if (!b.gone && b.x > BX && b.y > 66 && b.y < 206) {
          b.gone = true;
          this.addFx({ x: b.x, y: b.y, vx: -1, vy: -0.5, l: 6, c: '#fff', s: 2 });
        }
      }
    }

    const boxes = this.PS.map((p) => (active(p) ? this.hurtbox(p) : null));
    for (const b of this.eb) {
      b.vy += b.g;
      b.x += b.vx;
      b.y += b.vy;
      if (b.x < this.camX - 20 || b.x > this.camX + this.vw + 20 || b.y < -60 || b.y > H + 10) {
        b.gone = true;
        continue;
      }
      if (b.g && b.y >= GY && groundAt(b.x)) {
        b.gone = true;
        this.boom(b.x, GY, 8, [C.coral, C.gold]);
        continue;
      }
      for (let i = 0; i < this.PS.length; i++) {
        const box = boxes[i];
        if (box && !this.PS[i].dead && overlap(box, b.x - 1.5, b.y - 1.5, 3, 3)) {
          b.gone = true;
          this.kill(this.PS[i]);
          break;
        }
      }
    }

    for (const it of this.items) {
      it.l++;
      it.vy = Math.min(it.vy + 0.2, 5);
      it.x += it.vx;
      const ny = it.y + it.vy;
      const s = it.vy >= 0 ? surf(it.x, it.y, ny, false) : null;
      if (s) {
        it.y = s.y;
        it.vy = it.vy > 1.5 ? -it.vy * 0.4 : 0;
        it.vx = 0;
      } else it.y = ny;
      const taker = this.PS.find((p) => active(p) && Math.hypot(it.x - p.x, it.y - 6 - (p.y - 12)) < 15);
      if (taker) {
        it.gone = true;
        taker.w = it.k;
        this.addScore(1000);
        this.emit('pow');
      }
      if (it.l > 900 || it.y > H + 20 || it.x < this.camX - 20) it.gone = true;
    }

    this.stepFx();
    this.pb = this.pb.filter((b) => !b.gone);
    this.eb = this.eb.filter((b) => !b.gone);
    this.en = this.en.filter((e) => !e.gone);
    this.items = this.items.filter((i) => !i.gone);
    if (this.shake > 0) this.shake *= 0.85;
    if (this.shake < 0.3) this.shake = 0;
    this.shakeX = this.shake ? (R() - 0.5) * this.shake : 0;
    this.shakeY = this.shake ? (R() - 0.5) * this.shake : 0;
    if (this.banner > 0) this.banner--;
  }

  /** Moves and fades the particles one step. A co-op guest runs only this, between snapshots. */
  stepFx() {
    for (const f of this.fx) {
      f.x += f.vx;
      f.y += f.vy;
      f.vy += 0.05;
      f.l--;
    }
    this.fx = this.fx.filter((f) => f.l > 0);
  }

  // ---------- co-op ----------

  /** Host: everything a guest's screen needs, and what happened since the last one. */
  snapshot(): Snapshot {
    const b = this.boss;
    const s: Snapshot = {
      m: this.mode, mt: this.modeT, fr: this.fr, cx: r1(this.camX), vw: this.vw,
      sx: r1(this.shakeX), sy: r1(this.shakeY), bn: this.banner, sc: this.score, lv: this.lives, lp: this.loop,
      P: this.PS.map((p) => [
        r1(p.x), r1(p.y), r1(p.vx), p.face,
        (p.onG ? FLAG.onG : 0) | (p.dead ? FLAG.dead : 0) | (p.prone ? FLAG.prone : 0) |
          (p.roll ? FLAG.roll : 0) | (p.out ? FLAG.out : 0) | (p.left ? FLAG.left : 0),
        p.inv, p.w, p.ax, p.ay,
      ]),
      E: this.en.map((e) => [e.t, r1(e.x), r1(e.y), e.fl, r1(e.vx), r2(e.ax), r2(e.ay), r2(e.ang)]),
      B: this.pb.map((x) => [r1(x.x), r1(x.y), r2(x.vx), r2(x.vy), x.w]),
      X: this.eb.map((x) => [r1(x.x), r1(x.y), x.g ? 1 : 0]),
      I: this.items.map((i) => [r1(i.x), r1(i.y), i.k, i.l]),
      F: this.fxNew.map((f) => [r1(f.x), r1(f.y), r2(f.vx), r2(f.vy), Math.round(f.l), f.c, f.s]),
      bo: b ? [b.hp, b.max, r2(b.open), b.fl, b.dying, b.t, b.cn.map((c) => [c.y, c.hp, c.fl])] : null,
      ev: this.netEv,
    };
    this.fxNew = [];
    this.netEv = [];
    return s;
  }

  /** Guest: show the host's world. Particles carry on moving here between snapshots. */
  applySnapshot(s: Snapshot) {
    this.mode = s.m;
    this.modeT = s.mt;
    this.fr = s.fr;
    if (s.vw !== this.vw) this.setView(s.vw);
    this.camX = s.cx;
    this.shakeX = s.sx;
    this.shakeY = s.sy;
    this.banner = s.bn;
    this.score = s.sc;
    this.lives = s.lv;
    this.loop = s.lp;
    this.paused = false;
    this.PS = s.P.map(([x, y, vx, face, fl, inv, w, ax, ay], i) => ({
      ...newPlayer(w, i), x, y, vx, face, inv, ax, ay,
      onG: !!(fl & FLAG.onG), dead: !!(fl & FLAG.dead), prone: !!(fl & FLAG.prone),
      roll: !!(fl & FLAG.roll), out: !!(fl & FLAG.out), left: !!(fl & FLAG.left),
    }));
    this.en = s.E.map(([t, x, y, fl, vx, ax, ay, ang]) => ({
      t, x, y, fl, vx, ax, ay, ang, w: 0, h: 0, hp: 1, sc: 0, cd: 0, vy: 0, by: 0, ph: 0, sh: false, drop: 'N', gone: false,
    }));
    this.pb = s.B.map(([x, y, vx, vy, w]) => ({ x, y, vx, vy, w, o: 0, hit: new Set(), gone: false }));
    this.eb = s.X.map(([x, y, g]) => ({ x, y, vx: 0, vy: 0, g, gone: false }));
    this.items = s.I.map(([x, y, k, l]) => ({ x, y, k, l, vx: 0, vy: 0, gone: false }));
    for (const [x, y, vx, vy, l, c, sz] of s.F) this.fx.push({ x, y, vx, vy, l, c, s: sz });
    if (this.fx.length > MAX_FX) this.fx.splice(0, this.fx.length - MAX_FX);
    const bo = s.bo;
    this.boss = bo
      ? { hp: bo[0], max: bo[1], open: bo[2], fl: bo[3], dying: bo[4], t: bo[5], cn: bo[6].map(([y, hp, fl]) => ({ y, hp, fl, cd: 0, lob: false })) }
      : null;
    for (const [e, owner] of s.ev) {
      if (owner >= 0 && owner !== this.me) continue;
      if (e === 'over' || e === 'win') this.hi = Math.max(this.hi, this.score);
      this.events.push(e);
    }
  }
}
