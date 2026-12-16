import { StatusBar } from 'expo-status-bar';
import { useEffect, useRef, useState } from 'react';
import { AppState, type GestureResponderEvent, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { setAudioModeAsync, useAudioPlayer } from 'expo-audio';
import * as Haptics from 'expo-haptics';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { C, Game, H, type Sfx } from './src/game';
import { Stage } from './src/render';

const STATS_KEY = 'emberridge:stats'; // { hi, muted }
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

  // Touch state: which touches are a joystick (and where it started), which are on the jump button,
  // and which landed on a menu or button and must not steer the scout.
  const touch = useRef({ origin: new Map<string, { x: number; y: number }>(), jump: new Set<string>(), ui: new Set<string>(), stick: null as Stick | null });

  useEffect(() => {
    game.setView(vw);
  }, [game, vw]);

  const saveStats = () => {
    AsyncStorage.setItem(STATS_KEY, JSON.stringify({ hi: game.hi, muted: game.muted })).catch(() => {});
  };

  useEffect(() => {
    setAudioModeAsync({ playsInSilentMode: true }).catch(() => {});
    AsyncStorage.getItem(STATS_KEY)
      .then((s) => {
        if (!s) return;
        const v = JSON.parse(s) as { hi?: number; muted?: boolean };
        game.hi = Math.max(game.hi, v.hi ?? 0);
        game.muted = !!v.muted;
      })
      .catch(() => {});
    const sub = AppState.addEventListener('change', (st) => {
      if (st !== 'active' && game.mode === 'play') game.paused = true;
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
      while (acc >= STEP_MS) {
        game.step();
        acc -= STEP_MS;
        steps++;
      }
      if (steps) {
        const evs = game.events.splice(0);
        for (const e of new Set(evs)) {
          if (e === 'over' || e === 'win') {
            AsyncStorage.setItem(STATS_KEY, JSON.stringify({ hi: game.hi, muted: game.muted })).catch(() => {});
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
        if (g.mode === 'play') g.paused = !g.paused;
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

  return (
    <View style={styles.root}>
      <StatusBar hidden />
      <View style={{ position: 'absolute', left: 0, top: (sh - stageH) / 2, width: vw, height: H, transformOrigin: '0% 0%', transform: [{ scale }] }}>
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
              <Text style={styles.cornerText}>{game.paused ? '▶' : 'II'}</Text>
            </View>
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
});
