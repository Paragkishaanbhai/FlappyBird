import { StatusBar } from 'expo-status-bar';
import { useEffect, useRef, useState } from 'react';
import { AppState, type GestureResponderEvent, Pressable, StyleSheet, Text, TextInput, useWindowDimensions, View } from 'react-native';
import { setAudioModeAsync, useAudioPlayer } from 'expo-audio';
import * as Haptics from 'expo-haptics';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { browseGames, CoopSession, lanAvailable, type CoopRoom, type FoundGame, type RemoteInput } from './src/coop';
import { C, Game, H, MAX_SCOUTS, SCOUT_COLORS, type Sfx } from './src/game';
import { Stage } from './src/render';

const STATS_KEY = 'emberridge:stats'; // { hi, muted, name }
const PLAYER_ID = Math.random().toString(36).slice(2, 10); // this phone, for this launch
const DEFAULT_NAME = `Scout ${(parseInt(PLAYER_ID.slice(0, 4), 36) % 90) + 10}`;
const LEAVE_CONFIRM_MS = 2500; // co-op: tap ✕ twice within this to leave
const STEP_MS = 1000 / 60;
const SHOT_GAP_MS = 70; // rapid fire shouldn't restart the shot sound every frame
const DEADZONE = 14; // joystick: px the thumb must move before it counts
const STICK_RANGE = 44; // joystick: the base follows the thumb past this distance
const UI = 52; // size of the pause and sound buttons in the top-right corner
// 8 directions from the joystick angle, in 45-degree steps clockwise from "right".
const DIRS: Record<string, string> = { '0': 'r', '1': 'rd', '2': 'd', '3': 'ld', '4': 'l', '-4': 'l', '-3': 'lu', '-2': 'u', '-1': 'ru' };

const SOUNDS = {
  shot: require('./assets/sounds/shot.wav'),
  laser: require('./assets/sounds/laser.wav'),
  jump: require('./assets/sounds/jump.wav'),
  hit: require('./assets/sounds/hit.wav'),
  boom: require('./assets/sounds/boom.wav'),
  die: require('./assets/sounds/die.wav'),
  pow: require('./assets/sounds/pow.wav'),
  life: require('./assets/sounds/life.wav'),
};

const clockMs = () => Date.now();
const buzz = (fn: () => Promise<void>) => {
  fn().catch(() => {});
};

type Stick = { ox: number; oy: number; x: number; y: number };

export default function App() {
  const { width: sw, height: sh } = useWindowDimensions();
  // Fit the 270-unit-tall stage to the screen; wide screens show more of the level, never less than 480.
  const scale = Math.min(sh / H, sw / 480);
  const vw = Math.max(480, Math.floor(sw / scale));
  const [game] = useState(() => new Game());
  const [, setTick] = useState(0);

  const players: Record<Sfx, ReturnType<typeof useAudioPlayer>> = {
    shot: useAudioPlayer(SOUNDS.shot),
    laser: useAudioPlayer(SOUNDS.laser),
    jump: useAudioPlayer(SOUNDS.jump),
    hit: useAudioPlayer(SOUNDS.hit),
    boom: useAudioPlayer(SOUNDS.boom),
    die: useAudioPlayer(SOUNDS.die),
    pow: useAudioPlayer(SOUNDS.pow),
    life: useAudioPlayer(SOUNDS.life),
  };
  const playersRef = useRef(players);
  useEffect(() => {
    playersRef.current = players;
  });
  const lastShot = useRef(0);

  // Same-Wi-Fi co-op (src/coop.ts). The host's phone runs the game; a guest's only shows it and sends its controls.
  const sessionRef = useRef<CoopSession | null>(null);
  const [room, setRoom] = useState<CoopRoom | null>(null);
  const [coopMenu, setCoopMenu] = useState(false); // the co-op screen is open
  const [games, setGames] = useState<FoundGame[]>([]); // games found on the Wi-Fi
  const [coopNote, setCoopNote] = useState<string | null>(null); // why a game closed, or a Wi-Fi problem
  const [coopBusy, setCoopBusy] = useState(false);
  const [name, setName] = useState(DEFAULT_NAME);
  const nameRef = useRef(DEFAULT_NAME);
  const [leaveArmed, setLeaveArmed] = useState(false);
  const leaveArmedAt = useRef(0);
  const presses = useRef({ j: 0, s: 0 }); // guest: jump and start presses so far
  const seen = useRef<{ j: number; s: number }[]>([]); // host: each guest's last press counts

  // Touch state: which touches are a joystick (and where it started), which are on the jump button,
  // and which landed on a menu or button and must not steer the scout.
  const touch = useRef({ origin: new Map<string, { x: number; y: number }>(), jump: new Set<string>(), ui: new Set<string>(), stick: null as Stick | null });

  useEffect(() => {
    game.setView(vw);
  }, [game, vw]);

  const saveStats = () => {
    AsyncStorage.setItem(STATS_KEY, JSON.stringify({ hi: game.hi, muted: game.muted, name: nameRef.current })).catch(() => {});
  };

  useEffect(() => {
    setAudioModeAsync({ playsInSilentMode: true }).catch(() => {});
    AsyncStorage.getItem(STATS_KEY)
      .then((s) => {
        if (!s) return;
        const v = JSON.parse(s) as { hi?: number; muted?: boolean; name?: string };
        game.hi = Math.max(game.hi, v.hi ?? 0);
        game.muted = !!v.muted;
        if (v.name) {
          nameRef.current = v.name;
          setName(v.name);
        }
      })
      .catch(() => {});
    const sub = AppState.addEventListener('change', (st) => {
      // Co-op can't pause: the others are still playing.
      if (st !== 'active' && game.mode === 'play' && !sessionRef.current) game.paused = true;
    });
    return () => sub.remove();
  }, [game]);

  // Fixed 60 Hz steps; one render per animation frame that advanced the game.
  useEffect(() => {
    let raf = 0;
    let last = performance.now();
    let acc = 0;
    const play = (k: Sfx) => {
      if (game.muted) return;
      if (k === 'shot' || k === 'laser') {
        const now = clockMs();
        if (now - lastShot.current < SHOT_GAP_MS) return;
        lastShot.current = now;
      }
      const p = playersRef.current[k];
      p.seekTo(0);
      p.play();
    };
    const tick = (t: number) => {
      acc += Math.min(100, t - last);
      last = t;
      let steps = 0;
      const session = sessionRef.current;
      const coop = session?.room.phase === 'play' ? session : null;
      if (coop?.room.role === 'guest') {
        // Guest: the host runs the game; only the sparks move here between its snapshots.
        while (acc >= STEP_MS) {
          game.stepFx();
          acc -= STEP_MS;
          steps++;
        }
        if (game.jPress) presses.current.j++;
        if (game.startPress) presses.current.s++;
        game.jPress = false;
        game.startPress = false;
        const input: RemoteInput = { inp: game.inp, j: presses.current.j, s: presses.current.s };
        coop.sendInput(input);
      } else {
        while (acc >= STEP_MS) {
          game.step();
          acc -= STEP_MS;
          steps++;
        }
        if (steps && coop) coop.sendSnapshot(game.snapshot());
      }
      if (steps) {
        const evs = game.events.splice(0);
        for (const e of new Set(evs)) {
          if (e === 'over' || e === 'win') {
            AsyncStorage.setItem(STATS_KEY, JSON.stringify({ hi: game.hi, muted: game.muted, name: nameRef.current })).catch(() => {});
            buzz(() => Haptics.notificationAsync(e === 'win' ? Haptics.NotificationFeedbackType.Success : Haptics.NotificationFeedbackType.Error));
            continue;
          }
          play(e);
          if (e === 'die') buzz(() => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy));
          if (e === 'pow' || e === 'life') buzz(() => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success));
        }
        setTick((n) => (n + 1) % 1000000);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [game]);

  // Button centres, in screen pixels.
  const fireBtn = { x: sw - 78, y: sh - 82, r: 46 };
  const jumpBtn = { x: sw - 180, y: sh - 60, r: 38 };

  // Back to a one-scout game on the title screen.
  const soloAgain = () => {
    game.net = false;
    game.me = 0;
    game.names = [];
    game.setPlayers(1);
    game.setView(vw);
    game.mode = 'title';
    game.modeT = 0;
    game.paused = false;
    game.fx = [];
  };

  const handlers = {
    onRoom: (r: CoopRoom | null, ended?: string) => {
      if (!r) {
        sessionRef.current = null;
        setRoom(null);
        soloAgain();
        setCoopNote(ended ?? null);
        setCoopMenu(true);
        return;
      }
      setRoom(r);
      game.names = r.members.map((m) => m.name);
      if (r.role === 'guest') game.me = sessionRef.current?.scout ?? 0;
    },
    onInput: (scout: number, { inp, j, s }: RemoteInput) => {
      const p = game.PS[scout];
      if (!p) return;
      p.inp = inp;
      const last = seen.current[scout];
      if (last) {
        if (j > last.j) p.jp = true;
        if (s > last.s) game.startPress = true;
      }
      seen.current[scout] = { j, s };
    },
    onDrop: (scout: number) => game.dropPlayer(scout),
    onSnapshot: (snap: Parameters<Game['applySnapshot']>[0]) => game.applySnapshot(snap),
  };
  const handlersRef = useRef(handlers);
  useEffect(() => {
    handlersRef.current = handlers;
  });
  // The session lives longer than a render: it always calls the latest handlers.
  const liveHandlers = {
    onRoom: (r: CoopRoom | null, ended?: string) => handlersRef.current.onRoom(r, ended),
    onInput: (scout: number, input: RemoteInput) => handlersRef.current.onInput(scout, input),
    onDrop: (scout: number) => handlersRef.current.onDrop(scout),
    onSnapshot: (snap: Parameters<Game['applySnapshot']>[0]) => handlersRef.current.onSnapshot(snap),
  };

  const me = () => ({ id: PLAYER_ID, name: nameRef.current.trim() || DEFAULT_NAME, vw });

  const enterCoop = async (open: () => Promise<CoopSession>) => {
    if (coopBusy || sessionRef.current) return;
    setCoopBusy(true);
    setCoopNote(null);
    saveStats(); // keeps the name
    try {
      sessionRef.current = await open();
      presses.current = { j: 0, s: 0 };
      setCoopMenu(false);
    } catch (e) {
      setCoopNote(e instanceof Error ? e.message : "Couldn't use the Wi-Fi");
    } finally {
      setCoopBusy(false);
    }
  };
  const hostCoop = () => enterCoop(() => CoopSession.host(me(), liveHandlers));
  const joinCoop = (g: FoundGame) => enterCoop(() => CoopSession.join(g, me(), liveHandlers));

  // Host: one scout per phone, a view every screen can show, and go.
  const startCoop = () => {
    const session = sessionRef.current;
    if (!session || session.room.members.length < 2) return;
    const members = session.room.members;
    seen.current = [];
    game.names = members.map((m) => m.name);
    game.me = 0;
    game.net = true;
    game.setPlayers(members.length);
    game.setView(Math.max(480, Math.min(...members.map((m) => m.vw))));
    game.reset(true);
    session.startGame();
  };

  const leaveCoop = () => {
    sessionRef.current?.leave();
    sessionRef.current = null;
    setRoom(null);
    setLeaveArmed(false);
    soloAgain();
    setCoopMenu(true);
  };

  // Look for games on the Wi-Fi while the co-op screen is open.
  useEffect(() => {
    if (!coopMenu || room) return;
    const stop = browseGames(setGames, setCoopNote);
    return () => {
      stop();
      setGames([]);
    };
  }, [coopMenu, room]);

  useEffect(() => () => sessionRef.current?.leave(), []);

  const onTouch = (e: GestureResponderEvent, kind: 'start' | 'move' | 'end') => {
    const st = touch.current;
    const g = game;
    const ended = new Set<string>();
    for (const t of e.nativeEvent.changedTouches) {
      const id = String(t.identifier);
      if (kind === 'end') {
        ended.add(id);
        continue;
      }
      if (kind !== 'start') continue;
      if (t.pageY < UI && t.pageX > sw - UI) {
        st.ui.add(id);
        if (sessionRef.current) {
          // Co-op: ✕ leaves, on a second tap so a stray thumb can't end it for everyone.
          if (clockMs() - leaveArmedAt.current < LEAVE_CONFIRM_MS) leaveCoop();
          else {
            leaveArmedAt.current = clockMs();
            setLeaveArmed(true);
            setTimeout(() => setLeaveArmed(false), LEAVE_CONFIRM_MS);
          }
        } else if (g.mode === 'play') g.paused = !g.paused;
        buzz(() => Haptics.selectionAsync());
      } else if (t.pageY < UI && t.pageX > sw - UI * 2) {
        st.ui.add(id);
        g.muted = !g.muted;
        saveStats();
        buzz(() => Haptics.selectionAsync());
      } else if (g.mode !== 'play' || g.paused) {
        st.ui.add(id);
        if (g.paused) g.paused = false;
        else g.startPress = true;
      } else if (t.pageX < sw / 2) st.origin.set(id, { x: t.pageX, y: t.pageY });
    }
    const inp = { l: false, r: false, u: false, d: false, f: false };
    const live = new Set<string>();
    const jumpNow = new Set<string>();
    let stick: Stick | null = null;
    for (const t of e.nativeEvent.touches) {
      const id = String(t.identifier);
      if (ended.has(id)) continue;
      live.add(id);
      if (st.ui.has(id)) continue;
      const o = st.origin.get(id);
      if (o) {
        let dx = t.pageX - o.x;
        let dy = t.pageY - o.y;
        const d = Math.hypot(dx, dy);
        if (d > STICK_RANGE) {
          // Drag the base along so reversing direction never needs a long swipe back.
          o.x = t.pageX - (dx / d) * STICK_RANGE;
          o.y = t.pageY - (dy / d) * STICK_RANGE;
          dx = t.pageX - o.x;
          dy = t.pageY - o.y;
        }
        stick = { ox: o.x, oy: o.y, x: t.pageX, y: t.pageY };
        if (d > DEADZONE) for (const ch of DIRS[String(Math.round(Math.atan2(dy, dx) / (Math.PI / 4)))]) inp[ch as 'l'] = true;
      } else if (t.pageX >= sw / 2) {
        if (Math.hypot(t.pageX - jumpBtn.x, t.pageY - jumpBtn.y) < Math.hypot(t.pageX - fireBtn.x, t.pageY - fireBtn.y)) jumpNow.add(id);
        else inp.f = true;
      }
    }
    for (const id of jumpNow) if (!st.jump.has(id)) g.jPress = true;
    st.jump = jumpNow;
    for (const id of [...st.origin.keys()]) if (!live.has(id)) st.origin.delete(id);
    for (const id of [...st.ui]) if (!live.has(id)) st.ui.delete(id);
    st.stick = stick;
    g.inp = inp;
  };

  const playing = game.mode === 'play' && !game.paused;
  const st = touch.current;
  const firing = game.inp.f;
  const jumping = st.jump.size > 0;
  const stageH = H * scale;
  // Co-op shares one view width, the narrowest screen's; a wider screen shows it centred.
  const stageLeft = Math.max(0, (sw - game.vw * scale) / 2);
  const inCoop = room !== null;
  const lobby = room?.phase === 'lobby';

  return (
    <View style={styles.root}>
      <StatusBar hidden />
      <View style={{ position: 'absolute', left: stageLeft, top: (sh - stageH) / 2, width: game.vw, height: H, transformOrigin: '0% 0%', transform: [{ scale }] }}>
        <Stage g={game} />
      </View>
      <View
        style={StyleSheet.absoluteFill}
        onStartShouldSetResponder={() => true}
        onResponderTerminationRequest={() => false}
        onTouchStart={(e) => onTouch(e, 'start')}
        onTouchMove={(e) => onTouch(e, 'move')}
        onTouchEnd={(e) => onTouch(e, 'end')}
        onTouchCancel={(e) => onTouch(e, 'end')}
      >
        {game.mode === 'play' ? (
          <>
            <View pointerEvents="none" style={[styles.corner, { left: sw - UI }]}>
              <Text style={styles.cornerText}>{inCoop ? '✕' : game.paused ? '▶' : 'II'}</Text>
            </View>
            {leaveArmed ? (
              <Text pointerEvents="none" style={[styles.leaveHint, { right: UI * 2 + 4 }]}>
                Tap ✕ again to leave
              </Text>
            ) : null}
            <View pointerEvents="none" style={[styles.corner, { left: sw - UI * 2 }]}>
              <Text style={[styles.cornerText, game.muted && { opacity: 0.4 }]}>♪</Text>
            </View>
          </>
        ) : null}
        {playing ? (
          <>
            {st.stick ? (
              <>
                <View pointerEvents="none" style={[styles.ring, { left: st.stick.ox - 50, top: st.stick.oy - 50 }]} />
                <View pointerEvents="none" style={[styles.knob, { left: st.stick.x - 24, top: st.stick.y - 24 }]} />
              </>
            ) : (
              <View pointerEvents="none" style={[styles.ring, styles.hint, { left: 40, top: sh - 150 }]}>
                <Text style={styles.hintText}>Move</Text>
              </View>
            )}
            <View pointerEvents="none" style={[styles.btn, { left: jumpBtn.x - jumpBtn.r, top: jumpBtn.y - jumpBtn.r, width: jumpBtn.r * 2, height: jumpBtn.r * 2, borderColor: C.teal, opacity: jumping ? 0.85 : 0.45 }]}>
              <Text style={[styles.btnText, { color: C.teal }]}>Jump</Text>
            </View>
            <View pointerEvents="none" style={[styles.btn, { left: fireBtn.x - fireBtn.r, top: fireBtn.y - fireBtn.r, width: fireBtn.r * 2, height: fireBtn.r * 2, borderColor: C.orange, opacity: firing ? 0.85 : 0.45 }]}>
              <Text style={[styles.btnText, { color: C.orange }]}>Fire</Text>
            </View>
          </>
        ) : null}
      </View>

      {lanAvailable && game.mode === 'title' && !coopMenu && !inCoop ? (
        <Pressable
          style={styles.coopButton}
          onPress={() => {
            setCoopNote(null);
            setCoopMenu(true);
          }}
        >
          <Text style={styles.coopButtonText}>👥 Co-op on Wi‑Fi</Text>
        </Pressable>
      ) : null}

      {coopMenu && !inCoop ? (
        <View style={styles.sheet}>
          <View style={styles.panel}>
            <Text style={styles.panelTitle}>Co-op</Text>
            <Text style={styles.panelHint}>Up to {MAX_SCOUTS} players on the same Wi‑Fi</Text>
            <View style={styles.nameRow}>
              <Text style={styles.nameLabel}>Your name</Text>
              <TextInput
                value={name}
                onChangeText={(v) => {
                  nameRef.current = v;
                  setName(v);
                }}
                onEndEditing={saveStats}
                maxLength={12}
                autoCorrect={false}
                returnKeyType="done"
                style={styles.nameInput}
                placeholder={DEFAULT_NAME}
                placeholderTextColor="#c9a9c480"
              />
            </View>
            <View style={styles.row}>
              <Pressable style={[styles.bigButton, coopBusy && styles.dim]} onPress={hostCoop}>
                <Text style={styles.bigButtonText}>Host a game</Text>
              </Pressable>
            </View>
            <Text style={styles.panelSub}>Or join one</Text>
            {games.length === 0 ? (
              <Text style={styles.panelHint}>Looking for games on this Wi‑Fi…</Text>
            ) : (
              games.map((g) => (
                <Pressable key={g.name} style={[styles.gameRow, coopBusy && styles.dim]} onPress={() => joinCoop(g)}>
                  <Text style={styles.gameRowText} numberOfLines={1}>
                    {g.name}&apos;s game
                  </Text>
                  <Text style={styles.gameRowJoin}>Join ›</Text>
                </Pressable>
              ))
            )}
            {coopNote ? <Text style={styles.note}>{coopNote}</Text> : null}
            <Pressable
              hitSlop={8}
              style={styles.link}
              onPress={() => {
                setCoopMenu(false);
                setCoopNote(null);
              }}
            >
              <Text style={styles.linkText}>‹ Back</Text>
            </Pressable>
          </View>
        </View>
      ) : null}

      {lobby && room ? (
        <View style={styles.sheet}>
          <View style={styles.panel}>
            <Text style={styles.panelTitle}>{room.role === 'host' ? 'Your game' : `${room.hostName}'s game`}</Text>
            {!room.connected ? (
              <Text style={styles.panelHint}>Joining…</Text>
            ) : (
              <>
                <Text style={styles.panelHint}>
                  {room.members.length} of {MAX_SCOUTS} players · shared lives
                </Text>
                <View style={styles.members}>
                  {room.members.map((m, i) => (
                    <Text key={m.id} style={[styles.member, { color: SCOUT_COLORS[i % SCOUT_COLORS.length] }]} numberOfLines={1}>
                      ■ {m.name}
                      {m.id === PLAYER_ID ? ' (you)' : ''}
                    </Text>
                  ))}
                </View>
                {room.role === 'host' ? (
                  <Pressable style={[styles.bigButton, room.members.length < 2 && styles.dim]} onPress={startCoop}>
                    <Text style={styles.bigButtonText}>{room.members.length < 2 ? 'Waiting for friends…' : 'Start'}</Text>
                  </Pressable>
                ) : (
                  <Text style={styles.panelHint}>Waiting for {room.hostName} to start…</Text>
                )}
              </>
            )}
            <Pressable hitSlop={8} style={styles.link} onPress={leaveCoop}>
              <Text style={styles.linkText}>Leave</Text>
            </Pressable>
          </View>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: C.night, overflow: 'hidden' },
  corner: { position: 'absolute', top: 0, width: UI, height: UI, alignItems: 'center', justifyContent: 'center' },
  cornerText: { color: C.ink, fontSize: 18, fontWeight: '800' },
  ring: { position: 'absolute', width: 100, height: 100, borderRadius: 50, borderWidth: 2, borderColor: '#ffffff55', backgroundColor: '#1b0f2633' },
  hint: { alignItems: 'center', justifyContent: 'center', opacity: 0.6 },
  hintText: { color: C.ink, fontSize: 12, fontWeight: '700' },
  knob: { position: 'absolute', width: 48, height: 48, borderRadius: 24, backgroundColor: '#ffffff44' },
  btn: { position: 'absolute', borderRadius: 999, borderWidth: 3, backgroundColor: '#1b0f2655', alignItems: 'center', justifyContent: 'center' },
  btnText: { fontSize: 13, fontWeight: '800' },
  leaveHint: { position: 'absolute', top: 16, color: C.coral, fontSize: 13, fontWeight: '800' },
  coopButton: {
    position: 'absolute',
    right: 18,
    bottom: 18,
    paddingVertical: 10,
    paddingHorizontal: 16,
    borderRadius: 14,
    borderWidth: 2,
    borderColor: C.teal,
    backgroundColor: '#1b0f26cc',
  },
  coopButtonText: { color: C.teal, fontSize: 14, fontWeight: '800' },
  sheet: { ...StyleSheet.absoluteFill, backgroundColor: '#1b0f26d9', alignItems: 'center', justifyContent: 'center' },
  panel: {
    minWidth: 320,
    maxWidth: 440,
    alignItems: 'center',
    paddingVertical: 16,
    paddingHorizontal: 22,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: '#ff8a3d66',
    backgroundColor: '#2a1145',
  },
  panelTitle: { color: C.orange, fontSize: 26, fontWeight: '900' },
  panelHint: { color: C.muted, fontSize: 13, marginTop: 6, textAlign: 'center' },
  panelSub: { color: C.ink, fontSize: 14, fontWeight: '800', marginTop: 12 },
  row: { flexDirection: 'row' },
  nameRow: { flexDirection: 'row', alignItems: 'center', marginTop: 12 },
  nameLabel: { color: C.ink, fontSize: 14, fontWeight: '700', marginRight: 10 },
  nameInput: {
    minWidth: 150,
    paddingVertical: 5,
    paddingHorizontal: 10,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: C.teal,
    backgroundColor: '#1b0f26',
    color: C.ink,
    fontSize: 15,
    fontWeight: '700',
  },
  bigButton: { marginTop: 12, paddingVertical: 10, paddingHorizontal: 26, borderRadius: 14, backgroundColor: C.orange },
  bigButtonText: { color: '#1b0f26', fontSize: 16, fontWeight: '900' },
  dim: { opacity: 0.45 },
  gameRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    alignSelf: 'stretch',
    marginTop: 8,
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: C.teal,
  },
  gameRowText: { color: C.ink, fontSize: 15, fontWeight: '700', flexShrink: 1 },
  gameRowJoin: { color: C.teal, fontSize: 15, fontWeight: '900', marginLeft: 10 },
  note: { color: C.coral, fontSize: 13, marginTop: 10, textAlign: 'center' },
  link: { marginTop: 12 },
  linkText: { color: C.teal, fontSize: 14, fontWeight: '800', textDecorationLine: 'underline' },
  members: { marginTop: 8, alignItems: 'center' },
  member: { fontSize: 16, fontWeight: '800', marginTop: 3 },
});
