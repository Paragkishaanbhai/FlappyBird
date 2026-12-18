// Draws a Game with plain Views, in world units (the parent scales the stage to the screen).
// Scenery that never changes (sky, mesas, ground, ledges) is built once and only slid sideways;
// only sprites are rebuilt each frame.
import { memo, type ReactNode } from 'react';
import { Platform, StyleSheet, Text, View } from 'react-native';
import { BX, C, GROUND, GY, H, PLATS, SCOUT_COLORS, WEAPONS, type Enemy, type Game, type Player } from './game';

const MONO = Platform.select({ ios: 'Menlo', android: 'monospace', default: 'monospace' });

type RectProps = { x: number; y: number; w: number; h: number; c: string };
function B({ x, y, w, h, c }: RectProps) {
  return <View style={{ position: 'absolute', left: x, top: y, width: w, height: h, backgroundColor: c }} />;
}
// A 0x0 anchor at (x, y); children are drawn around it, and flips and turns pivot on it.
function Anchor({ x, y, sx = 1, rot = 0, children }: { x: number; y: number; sx?: number; rot?: number; children: ReactNode }) {
  return (
    <View style={{ position: 'absolute', left: Math.round(x), top: Math.round(y), width: 0, height: 0, transform: [{ scaleX: sx }, { rotate: `${rot}rad` }] }}>
      {children}
    </View>
  );
}
// A barrel pointing along `ang`, pivoting on its left end at (x, y).
function Barrel({ x, y, ang, len, th, c, tip }: { x: number; y: number; ang: number; len: number; th: number; c: string; tip?: string }) {
  return (
    <View style={{ position: 'absolute', left: x, top: y - th / 2, width: len, height: th, backgroundColor: c, transformOrigin: '0% 50%', transform: [{ rotate: `${ang}rad` }] }}>
      {tip ? <View style={{ position: 'absolute', right: 0, top: 0, width: 2, height: th, backgroundColor: tip }} /> : null}
    </View>
  );
}

// ---------- scenery ----------
type Layer = { segs: [number, number, number][]; len: number };
let seed = 7;
const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
function layer(s: number, amp: number, a: number, b: number): Layer {
  seed = s;
  const segs: [number, number, number][] = [];
  let x = 0;
  while (x < 1400) {
    const w = a + rnd() * (b - a);
    segs.push([x, w, amp * (0.35 + rnd() * 0.65)]);
    x += w;
  }
  return { segs, len: x };
}
const LAYERS = [
  { L: layer(3, 80, 70, 170), par: 0.15, base: 200, col: '#7a2f5e' },
  { L: layer(11, 52, 40, 110), par: 0.35, base: 214, col: '#521d48' },
  { L: layer(29, 24, 18, 50), par: 0.6, base: 232, col: '#331237' },
];

const mix = (a: string, b: string, k: number) => {
  const p = (h: string, i: number) => parseInt(h.slice(i, i + 2), 16);
  const ch = (i: number) => Math.round(p(a, i) + (p(b, i) - p(a, i)) * k).toString(16).padStart(2, '0');
  return `#${ch(1)}${ch(3)}${ch(5)}`;
};
const SKY = Array.from({ length: 14 }, (_, i) => {
  const k = i / 13;
  return k < 0.55 ? mix('#2a1145', '#9c3a6a', k / 0.55) : mix('#9c3a6a', '#ff9a4a', (k - 0.55) / 0.4);
});

const Sky = memo(function Sky({ vw }: { vw: number }) {
  const band = H / SKY.length;
  return (
    <>
      {SKY.map((c, i) => <B key={i} x={0} y={Math.floor(i * band)} w={vw} h={Math.ceil(band) + 1} c={c} />)}
      <View style={[styles.circle, { left: vw * 0.75 - 70, top: 80, width: 140, height: 140, backgroundColor: '#ffd08a', opacity: 0.18 }]} />
      <View style={[styles.circle, { left: vw * 0.75 - 38, top: 112, width: 76, height: 76, backgroundColor: '#ffc070' }]} />
    </>
  );
});

// Mesas as stepped blocks: a narrow top over two wider steps.
const Mesas = memo(function Mesas({ L, base, col }: { L: Layer; base: number; col: string }) {
  const out: ReactNode[] = [];
  for (let k = 0; k < 2; k++)
    for (const [x0, w, h] of L.segs) {
      const x = x0 + k * L.len;
      out.push(
        <B key={`${k}a${x0}`} x={x + w * 0.14} y={base - h} w={w * 0.72} h={h} c={col} />,
        <B key={`${k}b${x0}`} x={x + w * 0.07} y={base - h * 0.6} w={w * 0.86} h={h * 0.6} c={col} />,
        <B key={`${k}c${x0}`} x={x} y={base - h * 0.25} w={w} h={h * 0.25} c={col} />,
      );
    }
  out.push(<B key="fill" x={0} y={base - 1} w={L.len * 2} h={H - base + 1} c={col} />);
  return <View style={{ position: 'absolute', left: 0, top: 0, width: L.len * 2, height: H }}>{out}</View>;
});

const Terrain = memo(function Terrain() {
  const out: ReactNode[] = [];
  for (const [a, b] of GROUND) {
    out.push(
      <B key={`g${a}`} x={a} y={GY} w={b - a} h={H - GY} c="#4a2230" />,
      <B key={`t${a}`} x={a} y={GY} w={b - a} h={3} c="#e07a45" />,
      <B key={`u${a}`} x={a} y={GY + 3} w={b - a} h={2} c="#9a3f3a" />,
      <B key={`l${a}`} x={a} y={GY} w={2} h={H - GY} c="#2a1220" />,
      <B key={`r${a}`} x={b - 2} y={GY} w={2} h={H - GY} c="#2a1220" />,
    );
    for (let x = Math.ceil(a / 16) * 16; x < b - 4; x += 16) {
      const h = (x * 7919) % 23;
      out.push(<B key={`p${x}`} x={x + (h % 7)} y={GY + 9 + h} w={2} h={1} c="#6e3340" />);
      if (h % 5 === 0) out.push(<B key={`s${x}`} x={x + 3} y={GY - 3} w={1} h={3} c="#7a4a3a" />);
    }
  }
  for (const [px, py, pw] of PLATS) {
    out.push(<B key={`a${px}`} x={px} y={py} w={pw} h={3} c="#d9a0c8" />, <B key={`b${px}`} x={px} y={py + 3} w={pw} h={4} c="#5e3a66" />);
    for (let i = 4; i < pw - 2; i += 10) out.push(<B key={`c${px}_${i}`} x={px + i + 2} y={py + 7} w={1} h={4} c="#3b2244" />);
  }
  return <>{out}</>;
});

// ---------- sprites ----------
// `col`: the helmet colour that tells co-op scouts apart.
function PlayerSprite({ p, fr, col }: { p: Player; fr: number; col: string }) {
  if (p.dead || p.out || p.left || (p.inv > 0 && (fr >> 2) % 2)) return null;
  const flap = (fr >> 3) % 2;
  if (p.roll)
    return (
      <Anchor x={p.x} y={p.y - 11} sx={p.face} rot={fr * 0.4}>
        <B x={-6} y={-6} w={12} h={12} c={C.sand} />
        <B x={-6} y={-6} w={6} h={6} c={col} />
        <B x={0} y={0} w={6} h={6} c={C.coral} />
        <B x={-2} y={-2} w={4} h={4} c="#2a2433" />
      </Anchor>
    );
  if (p.prone)
    return (
      <Anchor x={p.x} y={p.y} sx={p.face}>
        <B x={-12} y={-4} w={8} h={3} c="#3a2a4a" />
        <B x={-5} y={-6} w={10} h={5} c={C.sand} />
        <B x={-8} y={-8 + flap} w={4} h={2} c={C.coral} />
        <B x={5} y={-8} w={6} h={6} c={col} />
        <B x={9} y={-7} w={2} h={2} c="#0f2a2a" />
        <B x={8} y={-4} w={11} h={2} c="#2a2433" />
      </Anchor>
    );
  const run = p.onG && p.vx !== 0;
  const o = run ? (flap ? 2 : -2) : 0;
  return (
    <Anchor x={p.x} y={p.y} sx={p.face}>
      {p.onG ? (
        <>
          <B x={-4 + o} y={-8} w={3} h={8} c="#3a2a4a" />
          <B x={1 - o} y={-8} w={3} h={8} c="#3a2a4a" />
          <B x={-5 + o} y={-2} w={4} h={2} c="#1d1424" />
          <B x={1 - o} y={-2} w={4} h={2} c="#1d1424" />
        </>
      ) : (
        <>
          <B x={-4} y={-8} w={3} h={5} c="#3a2a4a" />
          <B x={1} y={-7} w={3} h={5} c="#3a2a4a" />
        </>
      )}
      <B x={-4} y={-17} w={8} h={9} c={C.sand} />
      <B x={-4} y={-10} w={8} h={2} c="#7a4a3a" />
      <B x={-8 + flap} y={-17} w={4} h={2} c={C.coral} />
      <B x={-3} y={-24} w={7} h={7} c={col} />
      <B x={1} y={-22} w={3} h={2} c="#0f2a2a" />
      <Barrel x={0} y={-14.5} ang={Math.atan2(p.ay, Math.abs(p.ax))} len={12} th={3} c="#2a2433" tip="#8a8a99" />
      <B x={-1} y={-16} w={4} h={3} c={C.sand} />
    </Anchor>
  );
}

function EnemySprite({ e, fr }: { e: Enemy; fr: number }) {
  const fl = e.fl ? '#fff' : null;
  switch (e.t) {
    case 'run': {
      const o = (fr >> 3) % 2 ? 2 : -2;
      return (
        <Anchor x={e.x} y={e.y} sx={e.vx > 0 ? -1 : 1}>
          <B x={-4 + o} y={-7} w={3} h={7} c="#2b1d2e" />
          <B x={1 - o} y={-7} w={3} h={7} c="#2b1d2e" />
          <B x={-5} y={-17} w={10} h={10} c={fl || '#c2452d'} />
          <B x={-5} y={-17} w={10} h={2} c="#e0704f" />
          <B x={-4} y={-22} w={7} h={5} c={fl || '#8c2f22'} />
          <B x={-4} y={-21} w={3} h={2} c={C.gold} />
          <B x={1} y={-25} w={1} h={3} c="#2b1d2e" />
          <B x={-10} y={-13} w={7} h={2} c="#2b1d2e" />
        </Anchor>
      );
    }
    case 'gun':
      return (
        <Anchor x={e.x} y={e.y} sx={e.ax < -0.1 ? -1 : 1}>
          <B x={-5} y={-7} w={4} h={7} c="#2b1d2e" />
          <B x={1} y={-5} w={4} h={5} c="#2b1d2e" />
          <B x={-5} y={-17} w={10} h={10} c={fl || '#5d6b8a'} />
          <B x={-5} y={-17} w={10} h={2} c="#8b9ac0" />
          <B x={-3} y={-22} w={7} h={5} c={fl || '#3e4a66'} />
          <B x={1} y={-21} w={3} h={2} c={C.coral} />
          <Barrel x={0} y={-15} ang={Math.atan2(e.ay, Math.abs(e.ax))} len={10} th={3} c="#2b1d2e" />
          <B x={-9} y={-2} w={18} h={2} c="#7a5a3a" />
        </Anchor>
      );
    case 'tur':
      return (
        <Anchor x={e.x} y={e.y}>
          <B x={-10} y={-6} w={20} h={6} c="#3b2a44" />
          <B x={-8} y={-11} w={16} h={5} c={fl || '#5e3a66'} />
          <B x={-5} y={-14} w={10} h={3} c={fl || '#7b4b85'} />
          <Barrel x={0} y={-9} ang={e.ang} len={13} th={4} c="#2b1530" tip={C.coral} />
          {(fr >> 4) % 2 ? <B x={-1} y={-15} w={2} h={2} c={C.coral} /> : null}
        </Anchor>
      );
    case 'dro': {
      const spin = fr % 4 < 2;
      return (
        <Anchor x={e.x} y={e.y}>
          <B x={-8} y={-8} w={16} h={6} c={fl || '#8e9aa8'} />
          <B x={-6} y={-10} w={12} h={2} c="#5e6a78" />
          <B x={spin ? -10 : -6} y={-12} w={spin ? 20 : 12} h={1} c="#e6e6f0" />
          <B x={-1} y={-12} w={2} h={2} c="#5e6a78" />
          <B x={-3} y={-4} w={6} h={2} c={C.coral} />
        </Anchor>
      );
    }
    case 'cap': {
      const f = ((fr >> 2) % 2) * 2;
      return (
        <Anchor x={e.x} y={e.y}>
          <B x={-7} y={-8} w={14} h={6} c={C.gold} />
          <B x={-2} y={-7} w={4} h={4} c={C.orange} />
          <B x={-11} y={-8 + f} w={4} h={2} c="#fff" />
          <B x={7} y={-8 + f} w={4} h={2} c="#fff" />
          <B x={-7} y={-3} w={14} h={1} c="#b8860b" />
        </Anchor>
      );
    }
  }
}

function BossSprite({ g }: { g: Game }) {
  const b = g.boss;
  if (!b) return null;
  const x = BX;
  const fr = g.fr;
  const d = Math.round(b.open * 20);
  const lights = [0, 1, 2, 3, 4].map((i) => <B key={`li${i}`} x={x + 66 + i * 18} y={94} w={10} h={6} c={(fr >> 3) % 5 === i ? C.coral : '#6e3340'} />);
  const rivets = [0, 1, 2, 3, 4, 5].flatMap((i) => [
    <B key={`ra${i}`} x={x + 6 + i * 26} y={80} w={2} h={2} c="#2e2236" />,
    <B key={`rb${i}`} x={x + 6 + i * 26} y={186} w={2} h={2} c="#2e2236" />,
  ]);
  return (
    <>
      <B x={x + 16} y={196} w={22} h={24} c="#2e2236" />
      <B x={x + 96} y={196} w={22} h={24} c="#2e2236" />
      <B x={x + 12} y={214} w={30} h={6} c="#1b0f26" />
      <B x={x + 92} y={214} w={30} h={6} c="#1b0f26" />
      <B x={x} y={68} w={170} h={134} c="#4a3b52" />
      <B x={x} y={68} w={170} h={5} c="#8a6a8f" />
      <B x={x} y={196} w={170} h={6} c="#2e2236" />
      {rivets}
      <B x={x + 60} y={90} w={100} h={14} c="#3b2a44" />
      {lights}
      <B x={x + 8} y={128} w={42} h={40} c="#2e2236" />
      <View style={[styles.circle, { left: x + 17, top: 137, width: 22, height: 22, backgroundColor: b.fl ? '#fff' : (fr >> 2) % 2 ? C.coral : C.gold }]} />
      <B x={x + 24} y={144} w={4} h={4} c="#fff" />
      <B x={x + 8} y={128} w={21 - d} h={40} c="#6e5a78" />
      <B x={x + 29 + d} y={128} w={21 - d} h={40} c="#6e5a78" />
      {b.cn.map((cn, i) =>
        cn.hp > 0 ? (
          <View key={`cn${i}`}>
            <B x={x - 28} y={cn.y - 6} w={30} h={12} c={cn.fl ? '#fff' : '#2e2236'} />
            <B x={x - 30} y={cn.y - 4} w={4} h={8} c="#1b0f26" />
            <B x={x - 20} y={cn.y - 6} w={2} h={12} c="#5e3a66" />
          </View>
        ) : (
          <B key={`cn${i}`} x={x - 12} y={cn.y - 5} w={14} h={10} c="#1b0f26" />
        ),
      )}
      {b.dying && b.dying % 8 < 4 ? <B x={x} y={68} w={170} h={134} c="#ffffff33" /> : null}
    </>
  );
}

function Label({ x, y, size, color, align = 'left', w = 300, children }: { x: number; y: number; size: number; color: string; align?: 'left' | 'center' | 'right'; w?: number; children: ReactNode }) {
  const left = align === 'center' ? x - w / 2 : align === 'right' ? x - w : x;
  return (
    <Text numberOfLines={1} style={[styles.label, { left, top: y, width: w, fontSize: size, lineHeight: size * 1.25, color, textAlign: align }]}>
      {children}
    </Text>
  );
}

function Hud({ g }: { g: Game }) {
  const { vw, P } = g;
  const mid = vw / 2;
  if (g.mode === 'title')
    return (
      <View style={[styles.veil, { width: vw }]}>
        <Label x={mid} y={62} size={34} color={C.orange} align="center" w={vw}>Ember Ridge</Label>
        <Label x={mid} y={108} size={9} color={C.ink} align="center" w={vw}>A run-and-gun across the canyon</Label>
        {(g.fr >> 5) % 2 ? <Label x={mid} y={146} size={10} color={C.teal} align="center" w={vw}>Tap to start</Label> : null}
        <Label x={mid} y={186} size={8} color={C.muted} align="center" w={vw}>Left thumb: move and aim · Right thumb: jump and fire</Label>
        {g.hi ? <Label x={mid} y={204} size={8} color={C.muted} align="center" w={vw}>{`Best ${g.hi}`}</Label> : null}
      </View>
    );
  const lives = Array.from({ length: Math.min(Math.max(g.lives, 0), 8) }, (_, i) => (
    <View key={i}>
      <B x={8 + i * 9} y={8} w={6} h={8} c={C.teal} />
      <B x={9 + i * 9} y={16} w={4} h={2} c={C.coral} />
    </View>
  ));
  const b = g.boss;
  return (
    <>
      {lives}
      <Label x={8} y={20} size={9} color={C.ink}>{String(g.score).padStart(7, '0')}</Label>
      <Label x={8} y={32} size={8} color={P.w === 'N' ? C.muted : C.gold}>{WEAPONS[P.w].name}</Label>
      <Label x={vw - 64} y={8} size={8} color={C.muted} align="right" w={200}>{`Best ${Math.max(g.hi, g.score)}`}</Label>
      {b && !b.dying ? (
        <>
          <Label x={mid} y={4} size={8} color={C.ink} align="center">Siege Crab</Label>
          <B x={mid - 70} y={16} w={140} h={5} c="#331237" />
          <B x={mid - 70} y={16} w={(140 * Math.max(0, b.hp)) / b.max} h={5} c={C.coral} />
        </>
      ) : null}
      {g.PS.length > 1 && g.mode === 'play' && g.P.out ? (
        <Label x={mid} y={60} size={9} color={C.muted} align="center" w={vw}>Out of lives · back in when the team earns one</Label>
      ) : null}
      {g.banner > 0 && g.mode === 'play' ? <Label x={mid} y={96} size={18} color={C.gold} align="center">{`Ridge ${g.loop + 1}`}</Label> : null}
      {g.mode === 'play' && g.paused ? (
        <View style={[styles.veil, { width: vw }]}>
          <Label x={mid} y={104} size={20} color={C.ink} align="center">Paused</Label>
          <Label x={mid} y={134} size={9} color={C.teal} align="center">Tap to resume</Label>
        </View>
      ) : null}
      {g.mode === 'over' ? (
        <View style={[styles.veil, { width: vw }]}>
          <Label x={mid} y={84} size={28} color={C.coral} align="center">Game over</Label>
          <Label x={mid} y={126} size={10} color={C.ink} align="center">{`Score ${g.score}`}</Label>
          {g.modeT > 40 ? <Label x={mid} y={160} size={9} color={C.teal} align="center">Tap to try again</Label> : null}
        </View>
      ) : null}
      {g.mode === 'win' ? (
        <View style={[styles.veil, { width: vw }]}>
          <Label x={mid} y={78} size={26} color={C.gold} align="center" w={vw}>Ridge cleared</Label>
          <Label x={mid} y={120} size={10} color={C.ink} align="center">{`Score ${g.score}`}</Label>
          <Label x={mid} y={138} size={8} color={C.muted} align="center">The next ridge is faster and meaner</Label>
          {g.modeT > 40 ? <Label x={mid} y={168} size={9} color={C.teal} align="center">Tap to push on</Label> : null}
        </View>
      ) : null}
    </>
  );
}

// The whole stage, in world units: vw wide, H tall.
export function Stage({ g }: { g: Game }) {
  const { vw, camX, fr } = g;
  const camPx = g.mode === 'title' ? fr * 0.6 : camX;
  const sx = g.shakeX;
  const sy = g.shakeY;
  return (
    <View style={{ width: vw, height: H, overflow: 'hidden', backgroundColor: '#000' }}>
      <Sky vw={vw} />
      {LAYERS.map(({ L, par, base, col }, i) => {
        const off = (((camPx * par) % L.len) + L.len) % L.len;
        return (
          <View key={i} style={{ position: 'absolute', left: -Math.round(off), top: 0 }}>
            <Mesas L={L} base={base} col={col} />
          </View>
        );
      })}
      <View style={{ position: 'absolute', left: Math.round(-camX + sx), top: Math.round(sy) }}>
        <Terrain />
        <BossSprite g={g} />
        {g.items.map((it, i) =>
          it.l > 700 && (fr >> 2) % 2 ? null : (
            <View key={`it${i}`} style={[styles.badge, { left: it.x - 6, top: it.y - 13 }]}>
              <Text style={styles.badgeText}>{it.k}</Text>
            </View>
          ),
        )}
        {g.en.map((e, i) => <EnemySprite key={`e${i}`} e={e} fr={fr} />)}
        {g.PS.map((p, i) => (
          <PlayerSprite key={`p${i}`} p={p} fr={fr} col={SCOUT_COLORS[i % SCOUT_COLORS.length]} />
        ))}
        {/* Co-op: everyone else's name over their head */}
        {g.PS.length > 1
          ? g.PS.map((p, i) =>
              i === g.me || p.dead || p.out || p.left ? null : (
                <Label key={`n${i}`} x={p.x} y={p.y - (p.prone ? 20 : 36)} size={6} color={SCOUT_COLORS[i % SCOUT_COLORS.length]} align="center" w={80}>
                  {g.names[i] ?? `P${i + 1}`}
                </Label>
              ),
            )
          : null}
        {g.pb.map((b, i) =>
          b.w === 'L' ? (
            <Barrel key={`b${i}`} x={b.x - b.vx * 2.4} y={b.y} ang={Math.atan2(b.vy, b.vx)} len={20} th={3} c={C.teal} tip="#fff" />
          ) : b.w === 'S' ? (
            <B key={`b${i}`} x={b.x - 2} y={b.y - 2} w={4} h={4} c={C.orange} />
          ) : (
            <B key={`b${i}`} x={b.x - 1.5} y={b.y - 1.5} w={3} h={3} c="#fff6c8" />
          ),
        )}
        {g.eb.map((b, i) =>
          b.g ? (
            <View key={`x${i}`} style={{ position: 'absolute', left: b.x - 2, top: b.y - 2, width: 4, height: 4, backgroundColor: '#2b1530', borderWidth: 1, borderColor: C.coral }} />
          ) : (
            <B key={`x${i}`} x={b.x - 1.5} y={b.y - 1.5} w={3} h={3} c={(fr >> 2) % 2 ? C.coral : C.gold} />
          ),
        )}
        {g.fx.map((f, i) => <B key={`f${i}`} x={f.x} y={f.y} w={f.s} h={f.s} c={f.c} />)}
      </View>
      <Hud g={g} />
    </View>
  );
}

const styles = StyleSheet.create({
  circle: { position: 'absolute', borderRadius: 999 },
  veil: { position: 'absolute', left: 0, top: 0, height: H, backgroundColor: '#1b0f26b0' },
  label: { position: 'absolute', fontFamily: MONO, fontWeight: '700', textShadowColor: '#1b0f26', textShadowOffset: { width: 1, height: 1 }, textShadowRadius: 0 },
  badge: { position: 'absolute', width: 12, height: 12, backgroundColor: C.gold, borderTopWidth: 1, borderTopColor: '#fff', alignItems: 'center', justifyContent: 'center' },
  badgeText: { fontFamily: MONO, fontWeight: '700', fontSize: 9, lineHeight: 10, color: '#2b1530' },
});
