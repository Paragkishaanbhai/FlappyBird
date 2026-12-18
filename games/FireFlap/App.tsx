import { StatusBar } from 'expo-status-bar';
import { useEffect, useRef, useState } from 'react';
import {
  AppState,
  Image,
  ImageSourcePropType,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';
import { requestRecordingPermissionsAsync, setAudioModeAsync, useAudioPlayer, useAudioStream } from 'expo-audio';
import * as Haptics from 'expo-haptics';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Accelerometer } from 'expo-sensors';
import { Directory, File, Paths } from 'expo-file-system';
import * as Updates from 'expo-updates';
import * as ImagePicker from 'expo-image-picker';
import {
  browseGames,
  FoundGame,
  lanAvailable,
  LanSession,
  MAX_PLAYERS,
  RacePlayer,
  rankPlayers,
  RoomState,
  seededRandom,
} from './multiplayer';

// Same-Wi-Fi races (multiplayer.ts). Everyone flies the same course at the same speed; other players
// show as see-through ghost birds at your bird's x. Last bird flying wins.
const RACE_LEAD = 420; // first pillar this far ahead of the bird, so it arrives at the same moment on every phone
const RACE_START_Y = 0.45; // where birds wait during the countdown, as a share of the play area
const GHOST_OPACITY = 0.45;
const PLAYER_ID = Math.random().toString(36).slice(2, 10); // this phone, for this launch
const DEFAULT_NAME = `Player ${(parseInt(PLAYER_ID.slice(0, 4), 36) % 90) + 10}`;
type Ghost = { id: string; name: string; character: 'eagle' | 'face'; y: number; alive: boolean; score: number };

// Motion control: a sudden jolt of the phone flaps. Measured as the change in acceleration
// between two readings, in g, so slow tilting or holding the phone at an angle never triggers it.
type ControlMode = 'tap' | 'motion' | 'voice';
// Voice mode (shout to fly) and the catchphrase are kept in the code but not shown in this build:
// players get Tap and Tap + Flick, and a crash always plays "faaah". Set to true to bring them back.
const VOICE_FEATURES = false;
const FLICK_THRESHOLD_G = 0.55;
const FLICK_COOLDOWN_MS = 220; // one flick shouldn't count as several flaps
const SENSOR_INTERVAL_MS = 20;
// Voice: a shout flaps, a louder shout flaps harder, and holding the shout keeps flapping.
const VOICE_SAMPLE_RATE = 16000;
const VOICE_MIN_RMS = 0.04; // never trigger below this, however quiet the room is
const VOICE_OVER_NOISE = 4; // ...and only when this many times louder than the room's background noise
const VOICE_COOLDOWN_MS = 230;
// After the game plays a sound, the mic ignores itself for this long so the speaker can't trigger a flap.
const FLAP_SOUND_MS = 170;
const COIN_SOUND_MS = 400;
// Catchphrase: in voice games the mic audio around each crash (2.5s before, 2.5s after) is kept, and the
// player's longest phrase in it ("gaya main toh!") is saved on the phone. The phrase they say most often
// becomes their catchphrase, and from then on it plays the instant they crash, in place of "faaah".
const CLIP_WINDOW_S = 5;
const AFTER_CRASH_MS = 2500;
const MIN_PHRASE_S = 0.3; // shorter than this is a flap shout, not a phrase
const MAX_PHRASE_S = 2.5;
const MAX_CLIPS = 8;
const VOICE_KEY = 'fireflap:voice'; // saved clips: file names and fingerprints
const VOICE_DIR = 'voice'; // folder in the app's documents
const GAME_OVER_SOUND_MS = 1750;
const HIT_SOUND_MS = 650;
type VoiceClip = { name: string; dur: number; fp: number[] };

// Wall-clock time for event handlers (mic buffers, crashes). The lint rule can't tell these never run during render.
const clockMs = () => Date.now();

// Progress kept on the phone between launches.
type Stats = {
  best: number; // best score
  bestLevel: number;
  lastScore: number;
  lastLevel: number;
  totalCoins: number;
  games: number;
};
const EMPTY_STATS: Stats = { best: 0, bestLevel: 0, lastScore: 0, lastLevel: 0, totalCoins: 0, games: 0 };
const STATS_KEY = 'fireflap:stats';
const SETTINGS_KEY = 'fireflap:settings'; // { muted, catchphrase, character, photo, playerName, perf }
// Performance monitor: stats are averaged over this window; a frame longer than SLOW_FRAME_MS counts as slow.
const PERF_EVERY_MS = 500;
const SLOW_FRAME_MS = 25;
type PerfStats = { fps: number; avg: number; worst: number; work: number; slow: number };

const BG = {
  sky: require('./assets/background/sky.png'),
  moon: require('./assets/background/moon.png'),
  mountains: require('./assets/background/mountains.png'),
  smoke: require('./assets/background/smoke.png'),
  rocks: require('./assets/background/rocks.png'),
  ground: require('./assets/background/ground.png'),
  lavaGlow: require('./assets/background/lava-glow.png'),
  lavaWave: require('./assets/background/lava-wave.png'),
};

// Haptics are a nice-to-have: never let a failure interrupt the game.
const buzz = (fn: () => Promise<void>) => {
  fn().catch(() => {});
};

// Characters, chosen on the start screen. The hitbox is always the PLAYER_SIZE circle.
type Character = 'eagle' | 'face' | 'photo';
const FACE_IMAGE: ImageSourcePropType = require('./assets/player.png');
// Burning eagle: a sheet of EAGLE_FRAMES wing-flap frames stacked top to bottom (scripts/gen_eagle.py).
const EAGLE_SHEET = require('./assets/player/eagle.png');
const EAGLE_FRAMES = 8;
const EAGLE_ASPECT = 1.5; // frame width / height
const EAGLE_SCALE = 2.2; // frame width, in player sizes
const EAGLE_BODY = { x: 150 / 270, y: 112 / 180 }; // where the body sits in a frame, as fractions
const WING_SOUND = require('./assets/sounds/wing.wav'); // the eagle's flap (scripts/gen_wing_sound.py)
const WING_SOUND_MS = 250; // the loud part; the soft tail is below the voice threshold

// Played on game over. Swap in any clip by changing this path.
const GAME_OVER_SOUND = require('./assets/sounds/faaah.wav'); // faaah.mp3 with its leading silence cut, so it plays on impact
const FLAP_SOUND = require('./assets/sounds/flap.wav');
const COIN_SOUND = require('./assets/sounds/coin.wav');

// Obstacle kinds. Each has its own fire colours, an optional picture shown on the pillar,
// and its own crash sound. To use your own: put files in assets/obstacles/ and assets/sounds/,
// then set image: require('./assets/obstacles/your-picture.png') or change the sound path.
type Palette = { outer: string; core: string; hot: string; edge: string };
type ObstacleKind = {
  name: string;
  palette: Palette;
  textures: { body: number; cap: number; flames: number; glow: number };
  image: ImageSourcePropType | null;
  sound: number;
};
const OBSTACLES: ObstacleKind[] = [
  {
    name: 'Fire',
    textures: {
      body: require('./assets/obstacles/fire-body.png'),
      cap: require('./assets/obstacles/fire-cap.png'),
      flames: require('./assets/obstacles/fire-flames.png'),
      glow: require('./assets/obstacles/fire-glow.png'),
    },
    palette: { outer: '#8b1a0a', core: '#d9411e', hot: '#ffb02e', edge: '#4a0b04' },
    image: null,
    sound: require('./assets/sounds/hit-1.wav'),
  },
  {
    name: 'Blue fire',
    textures: {
      body: require('./assets/obstacles/blue-body.png'),
      cap: require('./assets/obstacles/blue-cap.png'),
      flames: require('./assets/obstacles/blue-flames.png'),
      glow: require('./assets/obstacles/blue-glow.png'),
    },
    palette: { outer: '#0d2f7a', core: '#2f6fe0', hot: '#9fd8ff', edge: '#071a45' },
    image: null,
    sound: require('./assets/sounds/hit-2.wav'),
  },
  {
    name: 'Green fire',
    textures: {
      body: require('./assets/obstacles/green-body.png'),
      cap: require('./assets/obstacles/green-cap.png'),
      flames: require('./assets/obstacles/green-flames.png'),
      glow: require('./assets/obstacles/green-glow.png'),
    },
    palette: { outer: '#145c1a', core: '#2fb23a', hot: '#c4ff7a', edge: '#0a330e' },
    image: null,
    sound: require('./assets/sounds/hit-3.wav'),
  },
];

const GRAVITY = 1800; // px/s²
const FLAP_VELOCITY = -560; // px/s
// Levels: every POINTS_PER_LEVEL points the game speeds up and the gaps narrow.
const POINTS_PER_LEVEL = 5;
const MAX_LEVEL = 10;
const levelFor = (score: number) => Math.min(MAX_LEVEL, 1 + Math.floor(score / POINTS_PER_LEVEL));
const speedFor = (level: number) => 170 + (level - 1) * 22; // px/s: 170 at level 1, 368 at level 10
const gapFor = (level: number) => 190 - (level - 1) * 6; // px: 190 at level 1, 136 at level 10
// From level 3 the gaps slide up and down; this is how far (px) at each level.
const swayFor = (level: number) => (level < 3 ? 0 : Math.min(70, (level - 2) * 14));
const PILLAR_WIDTH = 74;
const PILLAR_SPACING = 240; // horizontal distance between pillars
// Sizes and speeds here are for a portrait phone; the game multiplies them by its world scale `k`.
const PLAYER_SIZE = 46;
const GROUND = 70;
const LAVA_TOP = 24; // the lava's rolling surface rises this far above the ground line (looks only, no collision)
const HITBOX_INSET = 7; // forgive near-misses a little
const COIN_CHANCE = 0.5; // share of gaps that hold a coin
const COIN_SIZE = 30;
const PICTURE_SIZE = 62;
const BODY_TILE_H = 256; // matches the body texture size
const CAP_WIDTH = 88; // matches the cap texture size
const CAP_HEIGHT = 34;
const FLAME_FRAME_H = 64; // flame sprite sheet: frames of 88 x 64, stacked
const FLAME_FRAMES = 12;
const FLAME_FPS = 16;
const GLOW_W = 130; // matches the glow texture size
const GLOW_H = 70;
const CLOSE_CALL_PX = 14; // passing this close to the fire earns a bonus

// Weather: changes every WEATHER_PILLARS pillars, starting clear. It's picked from the run's seed,
// so in a race every phone gets the same weather at the same pillar.
// wind: strongest up/down push on the bird (px/s²); fog: share of the screen's right side hidden.
type Weather = 'clear' | 'ash' | 'fireRain' | 'wind' | 'fog' | 'storm';
type WeatherInfo = { label: string; tint: string; tintOpacity: number; wind: number; fog: number; lightning: boolean };
const WEATHER: Record<Weather, WeatherInfo> = {
  clear: { label: '☀️ Clear skies', tint: '#000', tintOpacity: 0, wind: 0, fog: 0, lightning: false },
  ash: { label: '🌫️ Ash fall', tint: '#3d3a3a', tintOpacity: 0.35, wind: 0, fog: 0, lightning: false },
  fireRain: { label: '☄️ Fire rain', tint: '#5a1000', tintOpacity: 0.3, wind: 0, fog: 0, lightning: false },
  wind: { label: '🌪️ Strong wind', tint: '#000', tintOpacity: 0.12, wind: 320, fog: 0, lightning: false },
  fog: { label: '🌁 Smoke fog', tint: '#3a3236', tintOpacity: 0.25, wind: 0, fog: 0.4, lightning: false },
  storm: { label: '⛈️ Ash storm', tint: '#0b0f24', tintOpacity: 0.5, wind: 220, fog: 0, lightning: true },
};
const WEATHER_ORDER: Weather[] = ['ash', 'fireRain', 'wind', 'fog', 'storm', 'clear'];
const WEATHER_PILLARS = 8;
const WEATHER_FADE_S = 2; // seconds for weather to fade in (and half that to fade out)
const weatherFor = (seed: number, segment: number): Weather => {
  if (segment <= 0) return 'clear';
  let i = Math.floor(seededRandom(seed ^ 0x5eed, 100000 + segment)() * WEATHER_ORDER.length);
  if (WEATHER_ORDER[i] === 'storm' && segment < 2) i = WEATHER_ORDER.indexOf('wind'); // no storm straight away
  if (WEATHER_ORDER[i] === weatherFor(seed, segment - 1)) i = (i + 1) % WEATHER_ORDER.length; // never the same twice
  return WEATHER_ORDER[i];
};
// Wind gusts swing slowly between up and down; -1..1.
const gustAt = (t: number, seed: number) => Math.sin(t * 0.8 + (seed % 628) / 100) * (0.65 + 0.35 * Math.sin(t * 2.3));
// Storm lightning: at most one strike in each 3 s slot; 0..1 brightness, a bright flash then a flicker.
const lightningAt = (t: number) => {
  const slot = Math.floor(t / 3);
  const r = seededRandom(7919, slot)();
  if (r > 0.55) return 0;
  const since = t - (slot * 3 + r * 4);
  if (since < 0) return 0;
  if (since < 0.12) return 1;
  if (since < 0.2) return 0.2;
  if (since < 0.3) return 0.7;
  return Math.max(0, 0.7 - (since - 0.3) * 3);
};
const wrap = (v: number, m: number) => ((v % m) + m) % m;
// Weather sounds (scripts/gen_weather_sounds.py): a loop for each weather, and thunder with each lightning flash.
const WEATHER_LOOPS = [
  require('./assets/sounds/rain.wav'),
  require('./assets/sounds/wind.wav'),
  require('./assets/sounds/fire-rain.wav'),
  require('./assets/sounds/rumble.wav'),
];
// Which loop each weather plays (index into WEATHER_LOOPS) and how loud, at full strength.
const WEATHER_SOUND: Record<Weather, { loop: number; volume: number } | null> = {
  clear: null,
  ash: { loop: 3, volume: 0.45 },
  fireRain: { loop: 2, volume: 0.55 },
  wind: { loop: 1, volume: 0.7 },
  fog: { loop: 3, volume: 0.35 },
  storm: { loop: 0, volume: 0.6 },
};
const THUNDER_SOUND = require('./assets/sounds/thunder.wav');

type Phase = 'ready' | 'playing' | 'over';
type Pillar = {
  x: number;
  baseY: number; // gap top before sway
  gapY: number; // gap top this frame
  gap: number;
  sway: number;
  swayPhase: number;
  scored: boolean;
  coin: 'none' | 'here' | 'taken';
  kind: number; // index into OBSTACLES
  minClear: number; // closest the player got to the fire while passing
  passed: boolean; // has gone by the bird (counted for the race course's level, even after a crash)
};
type Spark = { x: number; y: number; born: number };
type Popup = { text: string; x: number; y: number; born: number; color: string };
type Snapshot = {
  y: number;
  vy: number;
  pillars: Pillar[];
  sparks: Spark[];
  popups: Popup[];
  t: number;
  levelUpAt: number;
  scoreAt: number;
  deathAt: number;
  scroll: number; // how far the world has scrolled, for the background
  mic: number; // mic loudness 0..1, for the meter in voice games
  ghosts: Ghost[]; // the other racers, y in px
  passed: number; // pillars the course has gone by: a race's level
  countdown: number; // seconds until a race starts, 0 when none is coming
  weather: Weather;
  weatherAmt: number; // 0..1: how far it has faded in
  gust: number; // -1..1: the wind's direction and strength right now
  weatherAt: number; // game time the weather last changed, for the banner
};

export default function App() {
  const { width, height } = useWindowDimensions();
  const landscape = width > height;
  const ground = landscape ? 44 : GROUND;
  const playH = height - ground;
  // World scale: 1 on a portrait phone; in landscape everything zooms out to fit the shorter height.
  // Gravity and flap scale too, so a jump covers the same share of the screen and feels the same.
  const k = Math.min(1, Math.max(0.6, playH / 850));
  const playerSize = PLAYER_SIZE * k;
  const pillarW = PILLAR_WIDTH * k;
  const spacing = PILLAR_SPACING * k;
  const playerX = width * (landscape ? 0.14 : 0.28);
  const startY = playH * 0.86; // below the start-screen panel
  const MOON = 290 * k; // moon sprite size (the disc is about a fifth of it, the rest is haze)

  const gameOverSound = useAudioPlayer(GAME_OVER_SOUND);
  const catchPlayer = useAudioPlayer(null);
  const flapSound = useAudioPlayer(FLAP_SOUND);
  // Two wing players take turns, so a quick second flap doesn't cut the last whoosh off mid-sound.
  const wingSoundA = useAudioPlayer(WING_SOUND);
  const wingSoundB = useAudioPlayer(WING_SOUND);
  const nextWing = useRef(0);
  const coinSound = useAudioPlayer(COIN_SOUND);
  const weatherLoop0 = useAudioPlayer(WEATHER_LOOPS[0]);
  const weatherLoop1 = useAudioPlayer(WEATHER_LOOPS[1]);
  const weatherLoop2 = useAudioPlayer(WEATHER_LOOPS[2]);
  const weatherLoop3 = useAudioPlayer(WEATHER_LOOPS[3]);
  const weatherLoops = [weatherLoop0, weatherLoop1, weatherLoop2, weatherLoop3];
  const thunderSound = useAudioPlayer(THUNDER_SOUND);
  const loopVolume = useRef([0, 0, 0, 0]); // the volume each weather loop was last set to
  const hitSound0 = useAudioPlayer(OBSTACLES[0].sound);
  const hitSound1 = useAudioPlayer(OBSTACLES[1].sound);
  const hitSound2 = useAudioPlayer(OBSTACLES[2].sound);
  const hitSounds = [hitSound0, hitSound1, hitSound2];

  const [phase, setPhase] = useState<Phase>('ready');
  const [score, setScore] = useState(0);
  const [stats, setStats] = useState<Stats>(EMPTY_STATS);
  const statsRef = useRef<Stats>(EMPTY_STATS);
  const newBestRef = useRef(false);
  const [newBest, setNewBest] = useState(false);
  const [controlMode, setControlMode] = useState<ControlMode>('tap');
  const [motionAvailable, setMotionAvailable] = useState(false);
  const [micDenied, setMicDenied] = useState(false);
  const [muted, setMuted] = useState(false);
  const [catchOn, setCatchOn] = useState(true);
  const [character, setCharacter] = useState<Character>('eagle');
  const characterRef = useRef<Character>('eagle');
  const [photo, setPhoto] = useState<string | null>(null); // file name of the player's own photo
  const photoRef = useRef<string | null>(null);
  // Over-the-air updates: checked and downloaded on launch; applied on the next start, or now with the button.
  const { isUpdatePending } = Updates.useUpdates();
  const catchOnRef = useRef(true);
  const mutedRef = useRef(false);
  // Performance monitor: frame stats gathered in the game loop, shown every PERF_EVERY_MS.
  const [perfOn, setPerfOn] = useState(false);
  const perfOnRef = useRef(false);
  const [perf, setPerf] = useState<PerfStats | null>(null);
  const perfAcc = useRef({ since: 0, frames: 0, total: 0, worst: 0, work: 0, slow: 0 });
  const micLevel = useRef(0);
  const noiseFloor = useRef(0.01);
  const lastShout = useRef(0);
  const micIgnoreUntil = useRef(0);
  const controlModeRef = useRef<ControlMode>('tap');
  const clipRing = useRef<Float32Array | null>(null); // last CLIP_WINDOW_S of mic audio
  const clipPos = useRef(0);
  const clipFilled = useRef(0);
  const clipRate = useRef(VOICE_SAMPLE_RATE);
  const capturing = useRef(false); // mic audio is going into clipRing
  const captureTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [micOn, setMicOn] = useState(false);
  const voiceClipsRef = useRef<VoiceClip[]>([]);
  const [voiceClips, setVoiceClips] = useState<VoiceClip[]>([]);
  const catchphrase = useRef<VoiceClip | null>(null);
  const [voiceNote, setVoiceNote] = useState<'listening' | 'saved' | null>(null);
  const best = stats.best;
  const [coins, setCoins] = useState(0);
  // A copy of the game state taken each frame; the screen is drawn from this.
  const [view, setView] = useState<Snapshot>({
    y: startY,
    vy: 0,
    pillars: [],
    sparks: [],
    popups: [],
    t: 0,
    levelUpAt: -10,
    weather: 'clear',
    weatherAmt: 0,
    gust: 0,
    weatherAt: -10,
    scoreAt: -10,
    deathAt: -10,
    scroll: 0,
    mic: 0,
    ghosts: [],
    passed: 0,
    countdown: 0,
  });

  const y = useRef(startY);
  const vy = useRef(0);
  const pillars = useRef<Pillar[]>([]);
  const sparks = useRef<Spark[]>([]);
  const popups = useRef<Popup[]>([]);
  const time = useRef(0);
  const phaseRef = useRef<Phase>('ready');
  const overAt = useRef(0);
  const scoreRef = useRef(0);
  const coinsRef = useRef(0);
  const levelUpAt = useRef(-10); // game time of the last level-up, for the banner
  const weatherSeed = useRef(0);
  const weatherKind = useRef<Weather>('clear');
  const weatherAmt = useRef(0);
  const weatherAt = useRef(-10);
  const scoreAt = useRef(-10); // game time of the last point, for the score bounce
  const deathAt = useRef(-10); // game time of the crash, for shake and flash
  const scroll = useRef(0);
  const lastSpark = useRef(0);
  const gameScreen = useRef(''); // screen size the current game started on

  // Wi-Fi race.
  const sessionRef = useRef<LanSession | null>(null);
  const [room, setRoom] = useState<RoomState | null>(null); // the race room this phone is in
  const [mpMenu, setMpMenu] = useState(false); // the "Race friends" screen is open
  const [games, setGames] = useState<FoundGame[]>([]); // races found on the Wi-Fi
  const [mpNote, setMpNote] = useState<string | null>(null); // why a room closed, or a Wi-Fi problem
  const [mpBusy, setMpBusy] = useState(false);
  const [playerName, setPlayerName] = useState(DEFAULT_NAME);
  const playerNameRef = useRef(DEFAULT_NAME);
  // The race being flown: its course, the game time it started, and how long this bird lasted.
  const raceRef = useRef<{ seed: number; startT: number; started: boolean; live: boolean; survived: number } | null>(null);
  const preparedSeed = useRef(0); // the course already laid out
  const pendingStart = useRef<{ startAt: number } | null>(null); // Date.now() at which to start flying
  const startTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pillarCount = useRef(0); // pillars made this game: a race's course is built from (seed, pillar number)
  const coursePassed = useRef(0);
  const ghostY = useRef(new Map<string, number>()); // smoothed ghost heights, px

  useEffect(() => {
    setAudioModeAsync({ playsInSilentMode: true }).catch(() => {});
    AsyncStorage.getItem(STATS_KEY)
      .then((raw) => {
        if (!raw) return;
        const saved: Stats = { ...EMPTY_STATS, ...JSON.parse(raw) };
        statsRef.current = saved;
        setStats(saved);
      })
      .catch(() => {}); // unreadable save: start fresh
    AsyncStorage.getItem(SETTINGS_KEY)
      .then((raw) => {
        if (!raw) return;
        const saved = JSON.parse(raw) as {
          muted?: boolean;
          catchphrase?: boolean;
          character?: Character;
          photo?: string;
          playerName?: string;
          perf?: boolean;
        };
        perfOnRef.current = !!saved.perf;
        setPerfOn(perfOnRef.current);
        if (saved.playerName) {
          playerNameRef.current = saved.playerName;
          setPlayerName(saved.playerName);
        }
        mutedRef.current = !!saved.muted;
        setMuted(mutedRef.current);
        catchOnRef.current = saved.catchphrase !== false; // on unless turned off
        setCatchOn(catchOnRef.current);
        const savedPhoto = saved.photo && new File(Paths.document, saved.photo).exists ? saved.photo : null;
        photoRef.current = savedPhoto;
        setPhoto(savedPhoto);
        const savedCharacter = saved.character === 'photo' && !savedPhoto ? 'eagle' : (saved.character ?? 'eagle');
        characterRef.current = savedCharacter;
        setCharacter(savedCharacter);
      })
      .catch(() => {});
  }, []);

  const allSounds = [gameOverSound, flapSound, wingSoundA, wingSoundB, coinSound, catchPlayer, thunderSound, ...hitSounds, ...weatherLoops];

  // Weather loops repeat forever; the game loop sets their volume. Silence them while the app is in the background.
  useEffect(() => {
    weatherLoops.forEach((player) => {
      player.loop = true;
    });
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') return;
      weatherLoops.forEach((player) => player.pause());
      loopVolume.current = [0, 0, 0, 0]; // the game loop starts them again when it runs
    });
    return () => sub.remove();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Fade each weather loop toward its volume: the current weather's loop by how strong the weather is, the rest silent.
  const setWeatherSound = (kind: Weather, amt: number) => {
    const sound = WEATHER_SOUND[kind];
    const quiet = mutedRef.current || controlModeRef.current === 'voice'; // a loop would set off the voice mic
    const level = phaseRef.current === 'over' ? 0.5 : 1;
    weatherLoops.forEach((player, i) => {
      const want = !quiet && sound?.loop === i ? sound.volume * amt * level : 0;
      const had = loopVolume.current[i];
      if (Math.abs(want - had) < 0.02 && !(want === 0 && had > 0)) return;
      loopVolume.current[i] = want;
      player.volume = want;
      if (want > 0 && had === 0) player.play();
      else if (want === 0) player.pause();
    });
  };

  // ms: how long the mic should ignore the speaker after this sound starts (voice games).
  const playSound = (player: ReturnType<typeof useAudioPlayer>, ms = 0) => {
    if (mutedRef.current) return;
    player.seekTo(0);
    player.play();
    micIgnoreUntil.current = Math.max(micIgnoreUntil.current, clockMs() + ms);
  };

  const saveSettings = () => {
    const settings = {
      muted: mutedRef.current,
      catchphrase: catchOnRef.current,
      character: characterRef.current,
      photo: photoRef.current,
      playerName: playerNameRef.current,
      perf: perfOnRef.current,
    };
    AsyncStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)).catch(() => {});
  };

  const toggleMute = () => {
    mutedRef.current = !mutedRef.current;
    setMuted(mutedRef.current);
    if (mutedRef.current) allSounds.forEach((player) => player.pause());
    saveSettings();
    buzz(() => Haptics.selectionAsync());
  };

  const togglePerf = () => {
    perfOnRef.current = !perfOnRef.current;
    perfAcc.current = { since: 0, frames: 0, total: 0, worst: 0, work: 0, slow: 0 };
    setPerfOn(perfOnRef.current);
    setPerf(null);
    saveSettings();
    buzz(() => Haptics.selectionAsync());
  };

  const chooseCharacter = (c: Character) => {
    characterRef.current = c;
    setCharacter(c);
    saveSettings();
    buzz(() => Haptics.selectionAsync());
  };

  // Play as any photo: picked from the gallery, cropped square, and kept in the app's own files.
  const pickPhoto = async () => {
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      allowsEditing: true,
      aspect: [1, 1],
      quality: 0.7,
    }).catch(() => null); // picker unavailable: keep the current character
    const picked = result && !result.canceled ? result.assets[0] : null;
    if (!picked) return;
    try {
      const name = `player-photo-${clockMs()}.jpg`; // a new name each time, so the picture refreshes
      new File(picked.uri).copySync(new File(Paths.document, name));
      const old = photoRef.current;
      if (old) {
        const oldFile = new File(Paths.document, old);
        if (oldFile.exists) oldFile.delete();
      }
      photoRef.current = name;
      setPhoto(name);
      chooseCharacter('photo');
    } catch {
      // couldn't copy the picture; keep the current character
    }
  };

  // The photo button picks a photo when there isn't one yet, or changes it when it's already chosen.
  const onCharacterPress = (c: Character) => {
    if (c === 'photo' && (!photoRef.current || characterRef.current === 'photo')) pickPhoto();
    else chooseCharacter(c);
  };

  // Catchphrase off: nothing is recorded, and "faaah" plays at a crash. Saved clips stay until "Forget my voice".
  const toggleCatchphrase = () => {
    catchOnRef.current = !catchOnRef.current;
    setCatchOn(catchOnRef.current);
    saveSettings();
    buzz(() => Haptics.selectionAsync());
  };

  // A new pillar uses the current level's settings, so pillars already on screen don't change.
  // In a race the pillar's number sets its level and its random numbers, so every phone builds the same course.
  const newPillar = (x: number): Pillar => {
    const race = raceRef.current;
    const index = pillarCount.current++;
    const rnd = race ? seededRandom(race.seed, index) : Math.random;
    const level = race ? levelFor(index) : levelFor(scoreRef.current);
    const gap = gapFor(level) * k;
    const sway = swayFor(level) * k;
    const margin = 90 * k + sway;
    const baseY = margin + rnd() * (playH - gap - margin * 2);
    const swayPhase = rnd() * Math.PI * 2;
    return {
      x,
      baseY,
      gapY: baseY + Math.sin(swayPhase) * sway, // where the sway starts, so a waiting course doesn't jump
      gap,
      sway,
      swayPhase,
      scored: false,
      coin: rnd() < COIN_CHANCE ? 'here' : 'none',
      kind: Math.floor(rnd() * OBSTACLES.length),
      minClear: Infinity,
      passed: false,
    };
  };

  const addPopup = (text: string, color: string) => {
    popups.current.push({ text, color, x: playerX, y: y.current - 20 * k, born: time.current });
  };

  const addPoints = (n: number) => {
    const before = levelFor(scoreRef.current);
    scoreRef.current += n;
    setScore(scoreRef.current);
    scoreAt.current = time.current;
    if (!raceRef.current && levelFor(scoreRef.current) > before) {
      levelUpAt.current = time.current;
      buzz(() => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success));
    }
  };

  const reset = () => {
    y.current = startY;
    vy.current = 0;
    scoreRef.current = 0;
    coinsRef.current = 0;
    pillars.current = [];
    sparks.current = [];
    popups.current = [];
    pillarCount.current = 0;
    coursePassed.current = 0;
    // A race's first pillar is the same distance from the bird on every phone, whatever the screen width.
    const firstX = raceRef.current ? playerX + RACE_LEAD * k : width + 120 * k;
    const count = Math.ceil((width + 120 * k) / spacing) + 2; // enough to fill a wide screen
    for (let i = 0; i < count; i++) {
      pillars.current.push(newPillar(firstX + i * spacing));
    }
    setScore(0);
    setCoins(0);
    levelUpAt.current = -10;
    scoreAt.current = -10;
    deathAt.current = -10;
    weatherSeed.current = raceRef.current ? raceRef.current.seed : Math.floor(clockMs() * 1000) % 2 ** 31; // any number differs run to run
    weatherAt.current = -10;
  };


  // hitKind: which obstacle was hit, or null for the ground/ceiling.
  const endGame = (hitKind: number | null) => {
    phaseRef.current = 'over';
    overAt.current = clockMs();
    deathAt.current = time.current;
    setPhase('over');
    const race = raceRef.current;
    if (race) race.survived = time.current - race.startT;
    const level = race ? levelFor(coursePassed.current) : levelFor(scoreRef.current);
    const prev = statsRef.current;
    const next: Stats = {
      best: Math.max(prev.best, scoreRef.current),
      bestLevel: Math.max(prev.bestLevel, level),
      lastScore: scoreRef.current,
      lastLevel: level,
      totalCoins: prev.totalCoins + coinsRef.current,
      games: prev.games + 1,
    };
    newBestRef.current = scoreRef.current > prev.best;
    setNewBest(newBestRef.current);
    statsRef.current = next;
    setStats(next);
    AsyncStorage.setItem(STATS_KEY, JSON.stringify(next)).catch(() => {});
    buzz(() => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy));
    buzz(() => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error));
    // The player's own catchphrase (or "faaah" until one is learned) starts the instant they crash,
    // with the obstacle's crash sound along with it.
    const phrase = VOICE_FEATURES && catchOnRef.current ? catchphrase.current : null;
    if (phrase) playSound(catchPlayer, phrase.dur * 1000 + 150);
    else playSound(gameOverSound, GAME_OVER_SOUND_MS);
    if (hitKind !== null) playSound(hitSounds[hitKind], HIT_SOUND_MS);
    if (capturing.current) {
      // Keep listening a moment: people say it as they crash and just after.
      setVoiceNote('listening');
      captureTimer.current = setTimeout(finishCapture, AFTER_CRASH_MS);
    }
  };

  const clipFile = (name: string) => new File(Paths.document, VOICE_DIR, name);

  // Remember the clips and pick the catchphrase: the clip most like the others.
  const applyClips = (clips: VoiceClip[]) => {
    voiceClipsRef.current = clips;
    setVoiceClips(clips);
    const pick = pickCatchphrase(clips);
    if (pick && pick.name !== catchphrase.current?.name) {
      try {
        catchPlayer.replace({ uri: clipFile(pick.name).uri });
      } catch {
        catchphrase.current = null;
        return;
      }
    }
    catchphrase.current = pick;
  };

  // After a voice game's crash: find the player's phrase in the mic audio and save it.
  const finishCapture = () => {
    if (captureTimer.current) clearTimeout(captureTimer.current);
    captureTimer.current = null;
    if (!capturing.current) return;
    capturing.current = false;
    setMicOn(false);
    const rate = clipRate.current;
    const phrase = findPhrase(readRing(clipRing.current, clipPos.current, clipFilled.current), rate, noiseFloor.current);
    if (!phrase) {
      setVoiceNote(null);
      return;
    }
    try {
      new Directory(Paths.document, VOICE_DIR).create({ idempotent: true });
      const name = `phrase-${clockMs()}.wav`;
      const file = clipFile(name);
      file.create();
      file.writeSync(encodeWav(phrase, rate));
      const clips = [...voiceClipsRef.current, { name, dur: phrase.length / rate, fp: fingerprint(phrase, rate) }];
      while (clips.length > MAX_CLIPS) {
        const oldest = clips.shift();
        if (oldest) deleteClipFile(oldest.name);
      }
      applyClips(clips);
      AsyncStorage.setItem(VOICE_KEY, JSON.stringify(clips)).catch(() => {});
      setVoiceNote('saved');
    } catch {
      setVoiceNote(null);
    }
  };

  const deleteClipFile = (name: string) => {
    try {
      const file = clipFile(name);
      if (file.exists) file.delete();
    } catch {
      // already gone
    }
  };

  const forgetVoice = () => {
    catchPlayer.pause();
    voiceClipsRef.current.forEach((c) => deleteClipFile(c.name));
    catchphrase.current = null;
    voiceClipsRef.current = [];
    setVoiceClips([]);
    AsyncStorage.removeItem(VOICE_KEY).catch(() => {});
    buzz(() => Haptics.selectionAsync());
  };

  useEffect(() => {
    AsyncStorage.getItem(VOICE_KEY)
      .then((raw) => {
        if (!raw) return;
        const saved = (JSON.parse(raw) as VoiceClip[]).filter((c) => clipFile(c.name).exists);
        applyClips(saved);
      })
      .catch(() => {});
    return () => {
      if (captureTimer.current) clearTimeout(captureTimer.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Main game loop.
  useEffect(() => {
    let raf = 0;
    let last = 0;
    const loop = (now: number) => {
      const frameMs = last ? now - last : 0;
      const dt = last ? Math.min(frameMs / 1000, 1 / 30) : 0;
      last = now;
      const workStart = perfOnRef.current ? performance.now() : 0;
      time.current += dt;
      const t = time.current;
      // A race's speed comes from the course, so it's the same on every phone; solo, from the score.
      const speed = speedFor(raceRef.current ? levelFor(coursePassed.current) : levelFor(scoreRef.current)) * k;

      // Rotating mid-game changes the whole layout: go back to the start screen, uncounted.
      // In a race it counts as a crash instead, and the race goes on.
      if (phaseRef.current !== 'ready' && gameScreen.current !== `${width}x${height}` && raceRef.current) {
        gameScreen.current = `${width}x${height}`;
        if (phaseRef.current === 'playing') endGame(null);
      } else if (phaseRef.current !== 'ready' && gameScreen.current !== `${width}x${height}`) {
        phaseRef.current = 'ready';
        setPhase('ready');
        pillars.current = [];
        sparks.current = [];
        popups.current = [];
        vy.current = 0;
      }

      // The world keeps drifting slowly on the start screen and stops after a crash,
      // except in a race, where it keeps going so you can watch the others.
      const moving = phaseRef.current === 'playing' || (phaseRef.current === 'over' && !!raceRef.current?.live);
      if (moving) scroll.current += speed * dt;
      else if (phaseRef.current === 'ready') scroll.current += 40 * k * dt;

      if (moving) {
        const swayT = t - (raceRef.current?.startT ?? 0); // a race's sway is timed from its start, like everyone else's
        for (const p of pillars.current) {
          p.x -= speed * dt;
          p.gapY = p.baseY + Math.sin(swayT * 1.8 + p.swayPhase) * p.sway;
          if (!p.passed && p.x + pillarW < playerX) {
            p.passed = true;
            coursePassed.current += 1;
            const levelUp = levelFor(coursePassed.current) > levelFor(coursePassed.current - 1);
            if (raceRef.current && levelUp && phaseRef.current === 'playing') {
              levelUpAt.current = t;
              buzz(() => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success));
            }
          }
        }
        // Recycle pillars that left the screen.
        const first = pillars.current[0];
        if (first && first.x < -pillarW) {
          const lastPillar = pillars.current[pillars.current.length - 1];
          pillars.current.shift();
          pillars.current.push(newPillar(lastPillar.x + spacing));
        }
      }

      // Weather: fade the old one out, switch, then fade the new one in. The start screen is clear.
      const wantWeather: Weather =
        phaseRef.current === 'ready' && !raceRef.current
          ? 'clear'
          : weatherFor(weatherSeed.current, Math.floor(coursePassed.current / WEATHER_PILLARS));
      if (wantWeather !== weatherKind.current) {
        weatherAmt.current = Math.max(0, weatherAmt.current - (dt * 2) / WEATHER_FADE_S);
        if (weatherAmt.current === 0) {
          weatherKind.current = wantWeather;
          if (phaseRef.current === 'playing') weatherAt.current = t;
        }
      } else {
        weatherAmt.current = Math.min(1, weatherAmt.current + dt / WEATHER_FADE_S);
      }
      const weather = WEATHER[weatherKind.current];
      const gust = weather.wind ? gustAt(t, weatherSeed.current) * weatherAmt.current : 0;
      setWeatherSound(weatherKind.current, weatherAmt.current);
      if (weather.lightning && phaseRef.current !== 'ready' && lightningAt(t) > 0 && lightningAt(t - dt) === 0) {
        thunderSound.volume = weatherAmt.current;
        playSound(thunderSound);
      }

      if (phaseRef.current === 'playing') {
        vy.current += (GRAVITY + gust * weather.wind) * k * dt; // wind pushes the bird up or down
        y.current += vy.current * dt;

        // Hitbox for this frame.
        const inset = HITBOX_INSET * k;
        const top = y.current + inset;
        const bottom = y.current + playerSize - inset;
        const left = playerX + inset;
        const right = playerX + playerSize - inset;
        const cx = playerX + playerSize / 2;
        const cy = y.current + playerSize / 2;
        let hit = bottom >= playH || top <= 0;
        let hitKind: number | null = null;

        for (const p of pillars.current) {
          const overlapping = right > p.x && left < p.x + pillarW;
          if (overlapping) {
            if (top < p.gapY || bottom > p.gapY + p.gap) {
              hit = true;
              hitKind = p.kind;
            }
            p.minClear = Math.min(p.minClear, top - p.gapY, p.gapY + p.gap - bottom);
          }

          // Coin sits in the middle of the gap.
          if (p.coin === 'here') {
            const coinX = p.x + pillarW / 2;
            const coinY = p.gapY + p.gap / 2;
            if (Math.hypot(coinX - cx, coinY - cy) < ((PLAYER_SIZE + COIN_SIZE) / 2 - 4) * k) {
              p.coin = 'taken';
              coinsRef.current += 1;
              setCoins(coinsRef.current);
              addPoints(1);
              addPopup('+1 🪙', '#ffe066');
              playSound(coinSound, COIN_SOUND_MS);
              buzz(() => Haptics.selectionAsync());
            }
          }

          if (!p.scored && p.x + pillarW < playerX) {
            p.scored = true;
            addPoints(1);
            if (!hit && p.minClear < CLOSE_CALL_PX * k) {
              addPoints(1);
              addPopup('CLOSE CALL! +1', '#ff7a1a');
              buzz(() => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium));
            }
          }
        }

        // Spark trail behind the player.
        if (t - lastSpark.current > 0.03) {
          lastSpark.current = t;
          sparks.current.push({ x: playerX + 6 * k, y: cy + (Math.random() - 0.5) * 16 * k, born: t });
        }

        if (hit) {
          y.current = Math.min(y.current, playH - playerSize);
          endGame(hitKind);
        }
      } else if (phaseRef.current === 'ready') {
        // Gentle hover on the start screen, or mid-air while a race counts down.
        const restY = raceRef.current ? playH * RACE_START_Y - playerSize / 2 : startY;
        y.current = restY + Math.sin(t * 3) * 10 * k;
      } else if (y.current < playH - playerSize) {
        // Fall to the ground after crashing.
        vy.current += GRAVITY * k * dt;
        y.current = Math.min(y.current + vy.current * dt, playH - playerSize);
      }

      // Sparks drift back with the world and fade; popups float up and fade.
      for (const s of sparks.current) s.x -= speed * 0.6 * dt;
      sparks.current = sparks.current.filter((s) => t - s.born < 0.45);
      for (const p of popups.current) p.y -= 60 * k * dt;
      popups.current = popups.current.filter((p) => t - p.born < 1);

      // Race: tell the others where this bird is, and move their ghosts (smoothed between updates).
      const session = sessionRef.current;
      const race = raceRef.current;
      let ghosts: Ghost[] = [];
      if (session && race) {
        if (race.started) {
          const alive = phaseRef.current === 'playing';
          if (alive) race.survived = t - race.startT;
          session.report({ y: (y.current + playerSize / 2) / playH, score: scoreRef.current, alive, survived: race.survived });
        }
        ghosts = session.state.players
          .filter((p) => p.id !== PLAYER_ID)
          .map((p) => {
            const target = p.y * playH - playerSize / 2;
            const prev = ghostY.current.get(p.id) ?? target;
            const gy = prev + (target - prev) * Math.min(1, dt * 12);
            ghostY.current.set(p.id, gy);
            return { id: p.id, name: p.name, character: p.character, y: gy, alive: p.alive, score: p.score };
          });
      }

      setView({
        y: y.current,
        vy: vy.current,
        pillars: pillars.current.map((p) => ({ ...p })),
        sparks: sparks.current.map((s) => ({ ...s })),
        popups: popups.current.map((p) => ({ ...p })),
        t,
        levelUpAt: levelUpAt.current,
        scoreAt: scoreAt.current,
        deathAt: deathAt.current,
        scroll: scroll.current,
        mic: micLevel.current,
        ghosts,
        passed: coursePassed.current,
        countdown: pendingStart.current ? Math.max(0, (pendingStart.current.startAt - Date.now()) / 1000) : 0,
        weather: weatherKind.current,
        weatherAmt: weatherAmt.current,
        gust,
        weatherAt: weatherAt.current,
      });
      if (perfOnRef.current && frameMs > 0) {
        const a = perfAcc.current;
        if (!a.since) a.since = now;
        a.frames += 1;
        a.total += frameMs;
        a.worst = Math.max(a.worst, frameMs);
        a.work += performance.now() - workStart;
        if (frameMs > SLOW_FRAME_MS) a.slow += 1;
        if (now - a.since >= PERF_EVERY_MS) {
          setPerf({
            fps: Math.round((a.frames * 1000) / (now - a.since)),
            avg: a.total / a.frames,
            worst: a.worst,
            work: a.work / a.frames,
            slow: a.slow,
          });
          perfAcc.current = { since: now, frames: 0, total: 0, worst: 0, work: 0, slow: 0 };
        }
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [width, height]);

  // strength: 1 for a tap or flick; a voice flap is weaker or stronger with loudness.
  const flap = (strength = 1) => {
    vy.current = FLAP_VELOCITY * k * strength;
    if (characterRef.current === 'eagle') {
      playSound(nextWing.current === 0 ? wingSoundA : wingSoundB, WING_SOUND_MS);
      nextWing.current = 1 - nextWing.current;
    }
    else playSound(flapSound, FLAP_SOUND_MS);
    buzz(() => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light));
  };

  // Asked before every game: the start screen's buttons call this. `race`: the countdown of a
  // Wi-Fi race just ended (its course was laid out by prepareRace).
  const startGame = (mode: ControlMode, race = false) => {
    finishCapture(); // a quick restart still keeps what was heard after the last crash
    setVoiceNote(null);
    setControlMode(mode);
    controlModeRef.current = mode;
    clipRing.current = null;
    clipPos.current = 0;
    clipFilled.current = 0;
    capturing.current = mode === 'voice' && catchOnRef.current;
    setMicOn(mode === 'voice');
    gameScreen.current = `${width}x${height}`;
    const prepared = raceRef.current;
    raceRef.current =
      race && prepared ? { ...prepared, startT: time.current, started: true, live: true, survived: 0 } : null;
    reset();
    if (race) y.current = playH * RACE_START_Y - playerSize / 2;
    phaseRef.current = 'playing';
    setPhase('playing');
    flap();
  };

  // Keep the latest flap() for the sensor listener, which is set up once per game.
  const flapRef = useRef(flap);
  useEffect(() => {
    flapRef.current = flap;
  });

  useEffect(() => {
    Accelerometer.isAvailableAsync()
      .then(setMotionAvailable)
      .catch(() => setMotionAvailable(false));
  }, []);

  useEffect(() => {
    if (phase !== 'playing' || controlMode !== 'motion') return;
    Accelerometer.setUpdateInterval(SENSOR_INTERVAL_MS);
    let last: { x: number; y: number; z: number } | null = null;
    let lastFlick = 0;
    const sub = Accelerometer.addListener((a) => {
      if (last) {
        const jolt = Math.hypot(a.x - last.x, a.y - last.y, a.z - last.z);
        const now = Date.now();
        if (jolt > FLICK_THRESHOLD_G && now - lastFlick > FLICK_COOLDOWN_MS) {
          lastFlick = now;
          if (phaseRef.current === 'playing') flapRef.current();
        }
      }
      last = a;
    });
    return () => sub.remove();
  }, [phase, controlMode]);

  // Voice: measure the loudness of each mic buffer and flap on a shout.
  const { stream: micStream } = useAudioStream({
    sampleRate: VOICE_SAMPLE_RATE,
    channels: 1,
    encoding: 'float32',
    onBuffer: (buf) => {
      const samples = new Float32Array(buf.data, 0, Math.floor(buf.data.byteLength / 4));
      if (samples.length === 0) return;
      let sum = 0;
      for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
      const rms = Math.sqrt(sum / samples.length);
      const now = clockMs();
      const ignoring = now < micIgnoreUntil.current; // the game's own sound
      if (capturing.current) keepForCatchphrase(samples, buf.sampleRate, buf.channels, ignoring);
      if (ignoring) return;
      const threshold = Math.max(VOICE_MIN_RMS, noiseFloor.current * VOICE_OVER_NOISE);
      micLevel.current = Math.min(1, rms / (threshold * 2.5));
      if (rms < threshold) {
        // Learn the room's background noise, from quiet moments only.
        noiseFloor.current = noiseFloor.current * 0.95 + rms * 0.05;
        return;
      }
      if (phaseRef.current !== 'playing' || now - lastShout.current < VOICE_COOLDOWN_MS) return;
      lastShout.current = now;
      flapRef.current(Math.min(1.25, 0.8 + 0.15 * (rms / threshold)));
    },
  });

  // Rolling buffer of the last CLIP_WINDOW_S of mic audio (mono), with the game's own sounds blanked out.
  const keepForCatchphrase = (samples: Float32Array, rate: number, channels: number, blank: boolean) => {
    const size = Math.round(rate * CLIP_WINDOW_S);
    if (!clipRing.current || clipRing.current.length !== size) {
      clipRing.current = new Float32Array(size);
      clipPos.current = 0;
      clipFilled.current = 0;
      clipRate.current = rate;
    }
    const ring = clipRing.current;
    const step = Math.max(1, channels);
    for (let i = 0; i < samples.length; i += step) {
      ring[clipPos.current] = blank ? 0 : samples[i];
      clipPos.current = (clipPos.current + 1) % size;
    }
    clipFilled.current = Math.min(size, clipFilled.current + Math.ceil(samples.length / step));
  };

  // The mic runs through a voice game and a moment after its crash.
  useEffect(() => {
    if (!micOn) return;
    let cancelled = false;
    noiseFloor.current = 0.01;
    micLevel.current = 0;
    setAudioModeAsync({ playsInSilentMode: true, allowsRecording: true })
      .then(() => (cancelled ? undefined : micStream.start()))
      .then(() => {
        if (cancelled) micStream.stop(); // the game ended while the mic was starting
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      try {
        micStream.stop();
      } catch {
        // wasn't started
      }
      micLevel.current = 0;
      setAudioModeAsync({ playsInSilentMode: true, allowsRecording: false }).catch(() => {});
    };
  }, [micOn, micStream]);

  const startVoiceGame = async () => {
    const granted = await requestRecordingPermissionsAsync()
      .then((r) => r.granted)
      .catch(() => false);
    setMicDenied(!granted);
    if (granted && phaseRef.current === 'ready') startGame('voice');
  };

  // Wi-Fi race: lay out the shared course and wait in mid-air for the countdown.
  const prepareRace = (seed: number, startAt: number) => {
    preparedSeed.current = seed;
    finishCapture();
    setVoiceNote(null);
    setControlMode('tap');
    controlModeRef.current = 'tap';
    raceRef.current = { seed, startT: time.current, started: false, live: false, survived: 0 };
    gameScreen.current = `${width}x${height}`;
    reset();
    y.current = playH * RACE_START_Y - playerSize / 2;
    vy.current = 0;
    phaseRef.current = 'ready';
    setPhase('ready');
    scheduleStart(startAt);
    ghostY.current.clear();
    sessionRef.current?.report({ y: RACE_START_Y, score: 0, alive: true, survived: 0 });
  };

  // The race starts at the same moment on every phone.
  const scheduleStart = (startAt: number) => {
    if (startTimer.current) clearTimeout(startTimer.current);
    pendingStart.current = { startAt };
    startTimer.current = setTimeout(
      () => {
        startTimer.current = null;
        if (!pendingStart.current || phaseRef.current !== 'ready' || !raceRef.current) return;
        pendingStart.current = null;
        startGame('tap', true);
      },
      Math.max(0, startAt - clockMs()),
    );
  };

  // Back to the plain start screen, out of any race.
  const leaveRace = () => {
    raceRef.current = null;
    if (startTimer.current) clearTimeout(startTimer.current);
    startTimer.current = null;
    pendingStart.current = null;
    preparedSeed.current = 0;
    ghostY.current.clear();
    phaseRef.current = 'ready';
    setPhase('ready');
    pillars.current = [];
    sparks.current = [];
    popups.current = [];
    vy.current = 0;
  };

  const onRoom = (state: RoomState | null, ended?: string) => {
    if (!state) {
      // The room closed under us: back to the race menu, saying why.
      sessionRef.current = null;
      setRoom(null);
      leaveRace();
      setMpNote(ended ?? null);
      setMpMenu(true);
      return;
    }
    setRoom(state);
    if ((state.phase === 'countdown' || state.phase === 'race') && state.seed !== preparedSeed.current) {
      prepareRace(state.seed, state.startAt); // a race that already began starts at once
    } else if (pendingStart.current && state.seed === preparedSeed.current && state.startAt < pendingStart.current.startAt - 15) {
      scheduleStart(state.startAt); // a better guess of the start time
    }
    if (state.phase === 'results' && raceRef.current) raceRef.current.live = false;
  };
  const onRoomRef = useRef(onRoom);
  useEffect(() => {
    onRoomRef.current = onRoom;
  });

  const me = () => ({
    id: PLAYER_ID,
    name: playerNameRef.current.trim() || DEFAULT_NAME,
    character: characterRef.current === 'eagle' ? ('eagle' as const) : ('face' as const),
  });

  const enterRoom = async (open: () => Promise<LanSession>) => {
    if (mpBusy || sessionRef.current) return;
    setMpBusy(true);
    setMpNote(null);
    saveSettings(); // keeps the name
    try {
      sessionRef.current = await open();
      setMpMenu(false);
    } catch (e) {
      setMpNote(e instanceof Error ? e.message : "Couldn't use the Wi-Fi");
    } finally {
      setMpBusy(false);
    }
  };
  const hostRace = () => enterRoom(() => LanSession.host(me(), (st, why) => onRoomRef.current(st, why)));
  const joinRace = (game: FoundGame) =>
    enterRoom(() => LanSession.join(game, me(), (st, why) => onRoomRef.current(st, why)));

  const leaveRoom = () => {
    sessionRef.current?.leave();
    sessionRef.current = null;
    setRoom(null);
    leaveRace();
    setMpMenu(true);
    buzz(() => Haptics.selectionAsync());
  };

  const onNameChange = (name: string) => {
    playerNameRef.current = name;
    setPlayerName(name);
  };

  // Look for races on the Wi-Fi while the race menu is open.
  useEffect(() => {
    if (!mpMenu || room) return;
    const stop = browseGames(setGames, setMpNote);
    return () => {
      stop();
      setGames([]);
    };
  }, [mpMenu, room]);

  useEffect(
    () => () => {
      sessionRef.current?.leave();
      if (startTimer.current) clearTimeout(startTimer.current);
    },
    [],
  );

  const onTap = () => {
    if (phaseRef.current === 'ready') {
      // The start screen asks how to play; its buttons start the game.
      return;
    } else if (phaseRef.current === 'playing') {
      flap();
    } else if (raceRef.current) {
      // A race's results screen has its own buttons.
      return;
    } else if (Date.now() - overAt.current > 700) {
      // Short delay so a panicked tap doesn't skip the game-over screen.
      phaseRef.current = 'ready';
      setPhase('ready');
      pillars.current = [];
      sparks.current = [];
      popups.current = [];
      vy.current = 0;
    }
  };

  const t = view.t;
  const tilt = Math.max(-25, Math.min(80, view.vy / (9 * k)));
  // Crash: shake for 0.4s and flash red for 0.3s.
  const sinceDeath = t - view.deathAt;
  const shake = sinceDeath < 0.4 ? (1 - sinceDeath / 0.4) * 14 : 0;
  const flash = sinceDeath < 0.3 ? 0.55 * (1 - sinceDeath / 0.3) : 0;
  // Score bounces for 0.25s after each point.
  const sinceScore = t - view.scoreAt;
  const scoreScale = sinceScore < 0.25 ? 1 + 0.45 * (1 - sinceScore / 0.25) : 1;
  // In a race (countdown, flying or results), levels come from the course.
  const racing = room !== null && room.phase !== 'lobby';
  const shownLevel = racing ? levelFor(view.passed) : levelFor(score);
  // Live standings: who's still flying, then by score.
  const standings = [
    { id: PLAYER_ID, name: playerName.trim() || DEFAULT_NAME, score, alive: phase === 'playing' },
    ...view.ghosts,
  ].sort((a, b) => Number(b.alive) - Number(a.alive) || b.score - a.score);
  const ranked: RacePlayer[] = room?.phase === 'results' ? rankPlayers(room.players) : [];

  return (
    <Pressable style={styles.container} onPressIn={onTap}>
      <StatusBar style="light" />
      <View
        style={[
          StyleSheet.absoluteFill,
          { transform: [{ translateX: Math.sin(t * 70) * shake }, { translateY: Math.cos(t * 55) * shake }] },
        ]}
        pointerEvents="none"
      >
        {/* Background: sky, then layers that scroll slower the further away they are */}
        <Image source={BG.sky} resizeMode="stretch" style={{ position: 'absolute', left: 0, top: 0, width, height: playH }} />
        <Image
          source={BG.moon}
          style={{ position: 'absolute', left: width * 0.72 - MOON / 2, top: playH * 0.2 - MOON / 2, width: MOON, height: MOON }}
        />
        <ParallaxStrip source={BG.mountains} tileW={600 * k} tileH={240 * k} bottom={playH - 50 * k} width={width} offset={view.scroll * 0.06} />
        <ParallaxStrip source={BG.smoke} tileW={500 * k} tileH={180 * k} bottom={playH - 110 * k} width={width} offset={view.scroll * 0.15 + t * 12 * k} />
        <ParallaxStrip source={BG.rocks} tileW={420 * k} tileH={170 * k} bottom={playH} width={width} offset={view.scroll * 0.4} />

        {/* Embers drifting in the background */}
        {Array.from({ length: 14 }).map((_, i) => {
          const ex = ((i * 97 + t * (20 + (i % 5) * 8)) % (width + 40)) - 20;
          const ey = playH - ((i * 131 + t * (40 + (i % 3) * 25)) % playH);
          return (
            <View
              key={`e${i}`}
              style={[styles.ember, { left: width - ex, top: ey, opacity: 0.25 + (i % 4) * 0.12 }]}
            />
          );
        })}

        <WeatherSky weather={view.weather} amt={view.weatherAmt} width={width} height={playH} />

        {view.pillars.map((p, i) => (
          <View key={i}>
            <FirePillar x={p.x} top={0} height={p.gapY} flameAt="bottom" t={t + i} kind={OBSTACLES[p.kind]} k={k} />
            <FirePillar
              x={p.x}
              top={p.gapY + p.gap}
              height={playH - p.gapY - p.gap}
              flameAt="top"
              t={t + i + 0.5}
              kind={OBSTACLES[p.kind]}
              k={k}
            />
            {p.coin === 'here' && (
              <Text
                style={[
                  styles.coin,
                  {
                    left: p.x + pillarW / 2 - (COIN_SIZE * k) / 2,
                    top: p.gapY + p.gap / 2 - (COIN_SIZE * k) / 2,
                    width: COIN_SIZE * k,
                    fontSize: (COIN_SIZE - 4) * k,
                    transform: [{ scaleX: Math.cos(t * 5 + i) }], // spinning
                  },
                ]}
              >
                🪙
              </Text>
            )}
          </View>
        ))}

        <WeatherFront
          weather={view.weather}
          amt={view.weatherAmt}
          gust={view.gust}
          t={t}
          width={width}
          height={playH}
          k={k}
        />

        {view.sparks.map((s, i) => {
          const age = (t - s.born) / 0.45;
          const size = (10 * (1 - age) + 2) * k;
          return (
            <View
              key={`s${i}`}
              style={[
                styles.spark,
                {
                  left: s.x - size / 2,
                  top: s.y - size / 2,
                  width: size,
                  height: size,
                  borderRadius: size / 2,
                  opacity: 1 - age,
                  backgroundColor: age < 0.4 ? '#ffe066' : '#ff6a1a',
                },
              ]}
            />
          );
        })}

        {/* The other racers, see-through, at the same x as this bird */}
        {view.ghosts.map(
          (g) =>
            g.alive && (
              <View
                key={g.id}
                style={[styles.player, { left: playerX, top: g.y, width: playerSize, height: playerSize, opacity: GHOST_OPACITY }]}
              >
                {g.character === 'eagle' ? (
                  <EagleSprite size={playerSize} frame={Math.floor(t * 12 + g.id.charCodeAt(0)) % EAGLE_FRAMES} />
                ) : (
                  <Image
                    source={FACE_IMAGE}
                    style={[styles.playerImage, { width: playerSize, height: playerSize, borderRadius: playerSize / 2 }]}
                  />
                )}
                <Text style={[styles.ghostName, { left: playerSize / 2 - 60, bottom: playerSize + 2 }]} numberOfLines={1}>
                  {g.name}
                </Text>
              </View>
            ),
        )}

        <View
          style={[
            styles.player,
            { left: playerX, top: view.y, width: playerSize, height: playerSize, transform: [{ rotate: `${tilt}deg` }] },
          ]}
        >
          {character === 'eagle' ? (
            <EagleSprite
              size={playerSize}
              // beats fast while climbing, glides slower while falling, wings spread when it's down
              frame={phase === 'over' ? 2 : Math.floor(t * (phase === 'playing' && view.vy < 0 ? 18 : 9)) % EAGLE_FRAMES}
            />
          ) : (
            <Image
              source={character === 'photo' && photo ? { uri: new File(Paths.document, photo).uri } : FACE_IMAGE}
              style={[styles.playerImage, { width: playerSize, height: playerSize, borderRadius: playerSize / 2 }]}
            />
          )}
        </View>

        {/* Lava ground moves with the pillars; a darker crest behind it rolls the other way so the surface churns */}
        <ParallaxStrip
          source={BG.lavaWave}
          tileW={(300 * ground) / GROUND}
          tileH={((GROUND + LAVA_TOP) * ground) / GROUND}
          bottom={playH + ground}
          width={width}
          offset={view.scroll * 1.25 - t * 45}
        />
        <ParallaxStrip
          source={BG.ground}
          tileW={(300 * ground) / GROUND}
          tileH={((GROUND + LAVA_TOP) * ground) / GROUND}
          bottom={playH + ground}
          width={width}
          offset={view.scroll}
        />
        {/* Molten glow drifting over it at its own speed and pulsing, so the lava looks liquid */}
        <View style={[StyleSheet.absoluteFill, { opacity: 0.6 + 0.3 * Math.sin(t * 3.5) }]} pointerEvents="none">
          <ParallaxStrip
            source={BG.lavaGlow}
            tileW={(300 * ground) / GROUND}
            tileH={ground}
            bottom={playH + ground}
            width={width}
            offset={view.scroll * 0.6 + t * 35}
          />
        </View>

        {view.popups.map((p, i) => (
          <Text
            key={`p${i}`}
            style={[styles.popup, { left: p.x - 40, top: p.y, color: p.color, opacity: 1 - (t - p.born) }]}
          >
            {p.text}
          </Text>
        ))}
      </View>

      <View style={[StyleSheet.absoluteFill, styles.flash, { opacity: flash }]} pointerEvents="none" />

      {phase !== 'ready' && (
        <Text style={[styles.score, landscape && styles.scoreLandscape, { transform: [{ scale: scoreScale }] }]}>
          {score}
        </Text>
      )}
      {phase !== 'ready' && (
        <Text style={[styles.level, landscape && styles.levelLandscape]}>
          Level {shownLevel} · 🪙 {coins}
        </Text>
      )}
      {phase === 'playing' && t - view.weatherAt < 2.2 && (
        <Text
          style={[styles.weatherBanner, landscape && styles.weatherBannerLandscape, { opacity: Math.min(1, (2.2 - (t - view.weatherAt)) * 2) }]}
          pointerEvents="none"
        >
          {WEATHER[view.weather].label}
        </Text>
      )}
      {phase === 'playing' && t - view.levelUpAt < 1.5 && (
        <Text
          style={[styles.levelUp, landscape && styles.levelUpLandscape, { opacity: 1 - (t - view.levelUpAt) / 1.5 }]}
          pointerEvents="none"
        >
          LEVEL {shownLevel}!
        </Text>
      )}

      {racing && phase !== 'ready' && (
        <View style={[styles.standings, { top: landscape ? 44 : 56 }]} pointerEvents="none">
          {standings.map((p) => (
            <Text key={p.id} style={[styles.standingRow, !p.alive && styles.standingOut]} numberOfLines={1}>
              {p.alive ? '🔥' : '💀'} {p.id === PLAYER_ID ? 'You' : p.name} · {p.score}
            </Text>
          ))}
        </View>
      )}

      {phase === 'ready' && view.countdown > 0 && (
        <View style={[styles.overlay, styles.overlayCentered]} pointerEvents="none">
          <Text style={styles.countdown}>{Math.ceil(view.countdown)}</Text>
          <Text style={styles.hint}>Get ready to tap!</Text>
        </View>
      )}

      {phase === 'ready' && mpMenu && !room && (
        <View style={[styles.overlay, styles.overlayReady, landscape && styles.overlayLandscape]} pointerEvents="box-none">
          <View style={styles.panel}>
            <Text style={styles.title}>Race friends</Text>
            <Text style={styles.hint}>Everyone on the same Wi‑Fi</Text>
            <View style={styles.nameRow}>
              <Text style={styles.nameLabel}>Your name</Text>
              <TextInput
                value={playerName}
                onChangeText={onNameChange}
                onEndEditing={saveSettings}
                maxLength={14}
                autoCorrect={false}
                returnKeyType="done"
                style={styles.nameInput}
                placeholder={DEFAULT_NAME}
                placeholderTextColor="rgba(255,226,201,0.5)"
              />
            </View>
            <Pressable style={[styles.bigButton, mpBusy && styles.choiceDisabled]} onPress={hostRace}>
              <Text style={styles.bigButtonText}>🏠 Host a race</Text>
            </Pressable>
            <Text style={styles.chooseTitle}>Or join one</Text>
            {games.length === 0 ? (
              <Text style={styles.searching}>Looking for races on this Wi‑Fi…</Text>
            ) : (
              games.map((g) => (
                <Pressable
                  key={g.name}
                  style={[styles.gameRow, mpBusy && styles.choiceDisabled]}
                  onPress={() => joinRace(g)}
                >
                  <Text style={styles.gameRowText} numberOfLines={1}>
                    🔥 {g.name}&apos;s race
                  </Text>
                  <Text style={styles.gameRowJoin}>Join ›</Text>
                </Pressable>
              ))
            )}
            {mpNote && <Text style={styles.mpNote}>{mpNote}</Text>}
            <Pressable
              onPress={() => {
                setMpMenu(false);
                setMpNote(null);
              }}
              hitSlop={8}
              style={styles.backLink}
            >
              <Text style={styles.forgetLink}>‹ Back</Text>
            </Pressable>
          </View>
        </View>
      )}

      {phase === 'ready' && room?.phase === 'lobby' && (
        <View style={[styles.overlay, styles.overlayReady, landscape && styles.overlayLandscape]} pointerEvents="box-none">
          <View style={styles.panel}>
            <Text style={styles.title}>{room.role === 'host' ? 'Your race' : `${room.hostName}'s race`}</Text>
            {!room.connected ? (
              <Text style={styles.hint}>Joining…</Text>
            ) : (
              <>
                <Text style={styles.hint}>
                  {room.players.length} of {MAX_PLAYERS} players
                </Text>
                <View style={styles.playerList}>
                  {room.players.map((p) => (
                    <Text key={p.id} style={styles.playerRow} numberOfLines={1}>
                      {p.character === 'eagle' ? '🦅' : '🙂'} {p.name}
                      {p.id === PLAYER_ID ? ' (you)' : ''}
                    </Text>
                  ))}
                </View>
                {room.role === 'host' ? (
                  <Pressable
                    style={[styles.bigButton, room.players.length < 2 && styles.choiceDisabled]}
                    onPress={() => sessionRef.current?.startRace()}
                  >
                    <Text style={styles.bigButtonText}>
                      {room.players.length < 2 ? 'Waiting for friends…' : '🔥 Start race'}
                    </Text>
                  </Pressable>
                ) : (
                  <Text style={styles.best}>Waiting for {room.hostName} to start…</Text>
                )}
                <Text style={styles.searching}>Tap to flap. Last bird flying wins!</Text>
              </>
            )}
            <Pressable onPress={leaveRoom} hitSlop={8} style={styles.backLink}>
              <Text style={styles.forgetLink}>Leave</Text>
            </Pressable>
          </View>
        </View>
      )}

      {phase === 'over' && room?.phase === 'race' && (
        <View style={[styles.overlay, landscape && styles.overlayCentered]} pointerEvents="none">
          <View style={styles.panel}>
            <Text style={styles.title}>💥 Crashed!</Text>
            <Text style={styles.hint}>
              Score {score} · Level {shownLevel}
            </Text>
            <Text style={styles.best}>Watching the others…</Text>
          </View>
        </View>
      )}

      {room?.phase === 'results' && ranked.length > 0 && (
        <View style={[styles.overlay, styles.overlayCentered]} pointerEvents="box-none">
          <View style={styles.panel}>
            <Text style={styles.title}>
              {ranked[0].id === PLAYER_ID ? '🏆 You win!' : `🏆 ${ranked[0].name} wins!`}
            </Text>
            <View style={styles.playerList}>
              {ranked.map((p, i) => (
                <Text key={p.id} style={[styles.playerRow, p.id === PLAYER_ID && styles.resultMe]} numberOfLines={1}>
                  {i + 1}. {p.name} · {p.survived.toFixed(1)}s · {p.score} pts
                </Text>
              ))}
            </View>
            {room.role === 'host' ? (
              <Pressable
                style={[styles.bigButton, room.players.length < 2 && styles.choiceDisabled]}
                onPress={() => sessionRef.current?.startRace()}
              >
                <Text style={styles.bigButtonText}>
                  {room.players.length < 2 ? 'Everyone left' : '🔁 Race again'}
                </Text>
              </Pressable>
            ) : (
              <Text style={styles.best}>Waiting for {room.hostName} to race again…</Text>
            )}
            <Pressable onPress={leaveRoom} hitSlop={8} style={styles.backLink}>
              <Text style={styles.forgetLink}>Leave</Text>
            </Pressable>
          </View>
        </View>
      )}

      {phase === 'ready' && !mpMenu && !room && (
        <View style={[styles.overlay, styles.overlayReady, landscape && styles.overlayLandscape]} pointerEvents="box-none">
          {isUpdatePending && (
            <Pressable style={styles.updateBanner} onPress={() => Updates.reloadAsync().catch(() => {})}>
              <Text style={styles.updateText}>✨ New version ready · Tap to restart</Text>
            </Pressable>
          )}
          <View style={[styles.panel, landscape && styles.panelRow]}>
            <View style={styles.panelColumn}>
            <Text style={styles.title}>Fire Flap</Text>
            <Text style={styles.hint}>Don&apos;t touch the fire.</Text>
            <View style={styles.characters}>
              <CharacterButton label="Eagle" selected={character === 'eagle'} onPress={() => onCharacterPress('eagle')}>
                <EagleSprite size={22} frame={0} still />
              </CharacterButton>
              <CharacterButton label="Face" selected={character === 'face'} onPress={() => onCharacterPress('face')}>
                <Image source={FACE_IMAGE} style={styles.characterThumb} />
              </CharacterButton>
              <CharacterButton
                label={character === 'photo' ? 'Change' : 'My photo'}
                selected={character === 'photo'}
                onPress={() => onCharacterPress('photo')}
              >
                {photo ? (
                  <Image source={{ uri: new File(Paths.document, photo).uri }} style={styles.characterThumb} />
                ) : (
                  <Text style={styles.characterIcon}>📷</Text>
                )}
              </CharacterButton>
            </View>
            <Text style={styles.chooseTitle}>How do you want to fly?</Text>
            <View style={styles.choices}>
              <Pressable style={styles.choice} onPress={() => startGame('tap')}>
                <Text style={styles.choiceIcon}>👆</Text>
                <Text style={styles.choiceLabel}>Tap</Text>
                <Text style={styles.choiceHint}>Tap the screen</Text>
              </Pressable>
              <Pressable
                style={[styles.choice, !motionAvailable && styles.choiceDisabled]}
                onPress={() => motionAvailable && startGame('motion')}
              >
                <Text style={styles.choiceIcon}>📱</Text>
                <Text style={styles.choiceLabel}>Tap + Flick</Text>
                <Text style={styles.choiceHint}>
                  {motionAvailable ? 'Flick phone up' : 'No motion sensor'}
                </Text>
              </Pressable>
              {VOICE_FEATURES && (
                <Pressable style={styles.choice} onPress={startVoiceGame}>
                  <Text style={styles.choiceIcon}>🎤</Text>
                  <Text style={styles.choiceLabel}>Tap + Voice</Text>
                  <Text style={styles.choiceHint}>{micDenied ? 'Allow the mic to play' : 'Shout to fly'}</Text>
                </Pressable>
              )}
            </View>
            {lanAvailable && (
              <Pressable
                style={styles.friendsButton}
                onPress={() => {
                  setMpNote(null);
                  setMpMenu(true);
                }}
              >
                <Text style={styles.friendsText}>👥 Race friends on Wi‑Fi</Text>
              </Pressable>
            )}
            {VOICE_FEATURES && (
            <View style={styles.catchRow}>
              <Pressable
                style={[styles.catchToggle, catchOn && styles.catchToggleOn]}
                onPress={toggleCatchphrase}
                hitSlop={8}
                accessibilityRole="switch"
                accessibilityState={{ checked: catchOn }}
                accessibilityHint={catchOn ? 'Your crash yell becomes the game-over sound' : 'Game-over sound stays faaah'}
              >
                <Text style={styles.catchToggleText}>🎙️ Catchphrase: {catchOn ? 'ON' : 'OFF'}</Text>
              </Pressable>
              {voiceClips.length > 0 && (
                <Pressable onPress={forgetVoice} hitSlop={8}>
                  <Text style={styles.forgetLink}>Forget my voice ({voiceClips.length})</Text>
                </Pressable>
              )}
            </View>
            )}
            </View>
          {stats.games > 0 && (
            <View style={[styles.records, landscape && styles.recordsSide]}>
              <Text style={styles.recordsLine}>
                🏆 Best {stats.best} · Level {stats.bestLevel} · 🪙 {stats.totalCoins}
              </Text>
            </View>
          )}
          </View>
        </View>
      )}
      {phase === 'playing' && controlMode === 'voice' && (
        <View style={[styles.micMeter, { bottom: ground + 12 }]} pointerEvents="none">
          <Text style={styles.micIcon}>🎤</Text>
          <View style={styles.micTrack}>
            <View style={[styles.micFill, { width: `${Math.round(view.mic * 100)}%` }]} />
          </View>
        </View>
      )}

      <Pressable
        style={[styles.muteButton, { top: landscape ? 44 : 56 }]}
        onPress={toggleMute}
        hitSlop={10}
        accessibilityRole="button"
        accessibilityLabel={muted ? 'Turn sound on' : 'Turn sound off'}
      >
        <Text style={styles.muteIcon}>{muted ? '🔇' : '🔊'}</Text>
      </Pressable>
      <Pressable
        style={[styles.muteButton, { top: (landscape ? 44 : 56) + 52 }, !perfOn && styles.perfButtonOff]}
        onPress={togglePerf}
        hitSlop={6}
        accessibilityRole="button"
        accessibilityLabel={perfOn ? 'Hide performance monitor' : 'Show performance monitor'}
      >
        <Text style={styles.muteIcon}>📊</Text>
      </Pressable>
      {perfOn && (
        <View style={[styles.perfPanel, { top: landscape ? 44 : 56 }]} pointerEvents="none">
          <Text
            style={[
              styles.perfFps,
              { color: !perf ? '#fff' : perf.fps >= 55 ? '#5be37d' : perf.fps >= 40 ? '#ffd23f' : '#ff5a5a' },
            ]}
          >
            {perf ? `${perf.fps} FPS` : '… FPS'}
          </Text>
          {perf && (
            <>
              <Text style={styles.perfLine}>frame {perf.avg.toFixed(1)} ms · worst {perf.worst.toFixed(0)} ms</Text>
              <Text style={styles.perfLine}>logic {perf.work.toFixed(1)} ms · slow {perf.slow}</Text>
            </>
          )}
        </View>
      )}

      {phase === 'over' && !racing && (
        <View style={[styles.overlay, landscape && styles.overlayCentered]} pointerEvents="none">
          <View style={styles.panel}>
            <Text style={styles.title}>Game over</Text>
            <Text style={styles.hint}>
              Score {score} · Level {levelFor(score)} · 🪙 {coins}
            </Text>
            <Text style={styles.best}>{newBest ? '🏆 New best!' : `Best ${best}`}</Text>
            {voiceNote === 'listening' && <Text style={styles.best}>🎙️ Say it! Listening for your catchphrase…</Text>}
            {voiceNote === 'saved' && (
              <Text style={styles.best}>
                🎙️ Got it ({voiceClips.length} {voiceClips.length === 1 ? 'clip' : 'clips'}) — that plays next time you crash
              </Text>
            )}
            <Text style={styles.best}>Tap to continue</Text>
          </View>
        </View>
      )}
    </Pressable>
  );
}

function CharacterButton({
  label,
  selected,
  onPress,
  children,
}: {
  label: string;
  selected: boolean;
  onPress: () => void;
  children: React.ReactNode;
}) {
  return (
    <Pressable
      style={[styles.character, selected && styles.characterOn]}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected }}
    >
      {children}
      <Text style={styles.characterLabel}>{label}</Text>
    </Pressable>
  );
}

// The burning eagle, centred on the player's hitbox. `still` shows one frame in place (for the picker).
function EagleSprite({ size, frame, still = false }: { size: number; frame: number; still?: boolean }) {
  const w = size * EAGLE_SCALE;
  const h = w / EAGLE_ASPECT;
  return (
    <View
      style={[
        { width: w, height: h, overflow: 'hidden' },
        !still && { position: 'absolute', left: size / 2 - EAGLE_BODY.x * w, top: size / 2 - EAGLE_BODY.y * h },
      ]}
    >
      <Image source={EAGLE_SHEET} style={{ width: w, height: h * EAGLE_FRAMES, transform: [{ translateY: -frame * h }] }} />
    </View>
  );
}

function FirePillar({
  x,
  top,
  height,
  flameAt,
  t,
  kind,
  k,
}: {
  x: number;
  top: number;
  height: number;
  flameAt: 'top' | 'bottom';
  t: number;
  kind: ObstacleKind;
  k: number; // world scale
}) {
  if (height <= 0) return null;
  const PILLAR_W = PILLAR_WIDTH * k;
  const CAP_W = CAP_WIDTH * k;
  const CAP_H = CAP_HEIGHT * k;
  const TILE_H = BODY_TILE_H * k;
  const FRAME_H = FLAME_FRAME_H * k;
  const G_W = GLOW_W * k;
  const G_H = GLOW_H * k;
  const PIC = PICTURE_SIZE * k;
  const { palette, image, textures } = kind;
  const capAtBottom = flameAt === 'bottom'; // top pillar: its cap and flames face down into the gap
  const capTop = capAtBottom ? top + height - CAP_H : top;
  const capLeft = x - (CAP_W - PILLAR_W) / 2;
  const flip = capAtBottom ? 1 : -1; // textures are drawn for a downward-facing cap
  // Picture sits on the pillar, a little back from the cap.
  const imageTop = capAtBottom ? top + height - CAP_H - 14 * k - PIC : top + CAP_H + 14 * k;
  return (
    <>
      {/* Column: rock texture repeated down its length */}
      {/* Tiles are stacked from the gap end, so the rock doesn't slide when a moving gap changes the height. */}
      <View style={[styles.pillar, { left: x, top, height, width: PILLAR_W }]}>
        {Array.from({ length: Math.ceil(height / TILE_H) }).map((_, i) => (
          <Image
            key={i}
            source={textures.body}
            resizeMode="stretch"
            style={{
              position: 'absolute',
              left: 0,
              top: capAtBottom ? height - (i + 1) * TILE_H : i * TILE_H,
              width: PILLAR_W,
              height: TILE_H,
            }}
          />
        ))}
      </View>

      {/* Soft glow spilling into the gap, pulsing */}
      <Image
        source={textures.glow}
        style={{
          position: 'absolute',
          left: x + PILLAR_W / 2 - G_W / 2,
          top: (capAtBottom ? capTop + CAP_H : capTop) - G_H / 2,
          width: G_W,
          height: G_H,
          opacity: 0.75 + 0.25 * Math.sin(t * 9),
        }}
      />

      {image && height > PIC + CAP_H + 40 * k && (
        <Image
          source={image}
          style={[styles.picture, { left: x + (PILLAR_W - PIC) / 2, top: imageTop, width: PIC, height: PIC, borderRadius: PIC / 2, borderColor: palette.hot }]}
        />
      )}

      {/* Animated fire on the cap: a looping sprite sheet, one frame shown at a time */}
      <View
        style={{
          position: 'absolute',
          left: capLeft,
          top: capAtBottom ? capTop + CAP_H - 6 * k : capTop - FRAME_H + 6 * k,
          width: CAP_W,
          height: FRAME_H,
          overflow: 'hidden',
          transform: [{ scaleY: -flip }], // fire is drawn rising; flip it on the top pillars
        }}
      >
        <Image
          source={textures.flames}
          style={{
            width: CAP_W,
            height: FRAME_H * FLAME_FRAMES,
            transform: [{ translateY: -(Math.floor(t * FLAME_FPS) % FLAME_FRAMES) * FRAME_H }],
          }}
        />
      </View>

      {/* Cap block at the gap end */}
      <Image
        source={textures.cap}
        style={{
          position: 'absolute',
          left: capLeft,
          top: capTop,
          width: CAP_W,
          height: CAP_H,
          transform: [{ scaleY: flip }],
        }}
      />
    </>
  );
}

// A horizontally tiling image, shifted left by `offset` to scroll; enough copies to cover the width.
function ParallaxStrip({
  source,
  tileW,
  tileH,
  bottom,
  width,
  offset,
}: {
  source: number;
  tileW: number;
  tileH: number;
  bottom: number;
  width: number;
  offset: number;
}) {
  const shift = ((offset % tileW) + tileW) % tileW; // also right for offsets that run backwards
  return (
    <>
      {Array.from({ length: Math.ceil(width / tileW) + 1 }).map((_, i) => (
        <Image
          key={i}
          source={source}
          resizeMode="stretch"
          // 1px overlap hides hairline gaps between tiles from rounding
          style={{ position: 'absolute', left: i * tileW - shift - i, top: bottom - tileH, width: tileW + 1, height: tileH }}
        />
      ))}
    </>
  );
}

function readRing(ring: Float32Array | null, pos: number, filled: number): Float32Array {
  if (!ring || filled === 0) return new Float32Array(0);
  const n = Math.min(filled, ring.length);
  const start = (pos - n + ring.length) % ring.length;
  const audio = new Float32Array(n);
  for (let i = 0; i < n; i++) audio[i] = ring[(start + i) % ring.length];
  return audio;
}

// Loudness of each 20ms frame.
function frameLevels(audio: Float32Array, frame: number): number[] {
  const levels: number[] = [];
  for (let at = 0; at < audio.length; at += frame) {
    const end = Math.min(audio.length, at + frame);
    let sum = 0;
    for (let i = at; i < end; i++) sum += audio[i] * audio[i];
    levels.push(Math.sqrt(sum / (end - at)));
  }
  return levels;
}

// The player's phrase in the audio: the longest stretch of voice, allowing short pauses between words.
// Short bursts are flap shouts, not a phrase. Returns null if there's no phrase.
function findPhrase(audio: Float32Array, rate: number, noiseFloor: number): Float32Array | null {
  if (audio.length === 0) return null;
  const frame = Math.max(1, Math.round(rate * 0.02));
  const levels = frameLevels(audio, frame);
  const threshold = Math.max(VOICE_MIN_RMS * 0.6, noiseFloor * 3);
  const maxPause = 12; // frames: pauses up to 240ms still count as one phrase
  let best: [number, number] | null = null;
  let segStart = -1;
  let lastVoiced = -1;
  const close = () => {
    if (segStart >= 0 && (!best || lastVoiced - segStart > best[1] - best[0])) best = [segStart, lastVoiced];
  };
  levels.forEach((level, f) => {
    if (level <= threshold) return;
    if (segStart < 0 || f - lastVoiced > maxPause) {
      close();
      segStart = f;
    }
    lastVoiced = f;
  });
  close();
  if (!best) return null;
  const [first, last] = best as [number, number];
  if ((last - first + 1) * frame < rate * MIN_PHRASE_S) return null;
  const from = Math.max(0, (first - 3) * frame);
  const clip = audio.slice(from, Math.min(audio.length, (last + 6) * frame, from + Math.round(rate * MAX_PHRASE_S)));

  let peak = 0;
  for (let i = 0; i < clip.length; i++) peak = Math.max(peak, Math.abs(clip[i]));
  const gain = Math.min(6, 0.9 / Math.max(peak, 1e-4));
  const fade = Math.max(1, Math.min(Math.round(rate * 0.01), Math.floor(clip.length / 2)));
  for (let i = 0; i < clip.length; i++) {
    const edge = Math.min(1, i / fade, (clip.length - 1 - i) / fade);
    clip[i] *= gain * edge;
  }
  return clip;
}

// A rough sound-shape of a phrase, for telling which clips are the same phrase:
// length, number of syllable beats, loudness shape over time, and how hissy each part is.
function fingerprint(audio: Float32Array, rate: number): number[] {
  const frame = Math.max(1, Math.round(rate * 0.02));
  const levels = frameLevels(audio, frame);
  const peak = Math.max(...levels, 1e-6);
  const crossings: number[] = [];
  for (let at = 0; at < audio.length; at += frame) {
    const end = Math.min(audio.length, at + frame);
    let zc = 0;
    for (let i = at + 1; i < end; i++) if (audio[i - 1] < 0 !== audio[i] < 0) zc++;
    crossings.push(zc / Math.max(1, end - at));
  }
  const bins = (values: number[], n: number, scale: number) =>
    Array.from({ length: n }, (_, b) => {
      const from = Math.floor((b * values.length) / n);
      const to = Math.max(from + 1, Math.floor(((b + 1) * values.length) / n));
      const part = values.slice(from, to);
      return (part.reduce((a, v) => a + v, 0) / part.length) * scale;
    });
  let beats = 0;
  for (let f = 1; f < levels.length - 1; f++) {
    if (levels[f] > peak * 0.5 && levels[f] >= levels[f - 1] && levels[f] > levels[f + 1]) {
      beats++;
      f += 4; // beats are at least 100ms apart
    }
  }
  return [audio.length / rate, beats, ...bins(levels, 12, 1 / peak), ...bins(crossings, 6, 10)];
}

function fingerprintDistance(a: number[], b: number[]): number {
  let shape = 0;
  for (let i = 2; i < a.length; i++) shape += (a[i] - b[i]) ** 2;
  return Math.abs(a[0] - b[0]) * 2 + Math.abs(a[1] - b[1]) * 0.6 + Math.sqrt(shape);
}

// The catchphrase is the clip most like all the others: the thing they keep saying when they crash.
// Ties go to the newest clip.
function pickCatchphrase(clips: VoiceClip[]): VoiceClip | null {
  let best: VoiceClip | null = null;
  let bestScore = Infinity;
  clips.forEach((c) => {
    const score = clips.reduce((sum, o) => sum + fingerprintDistance(c.fp, o.fp), 0);
    if (score <= bestScore) {
      best = c;
      bestScore = score;
    }
  });
  return best;
}

// 16-bit mono WAV. Writing a lower sample rate than the audio was recorded at plays it slower and deeper.
function encodeWav(samples: Float32Array, sampleRate: number): Uint8Array {
  const bytes = new Uint8Array(44 + samples.length * 2);
  const view = new DataView(bytes.buffer);
  const text = (at: number, str: string) => {
    for (let i = 0; i < str.length; i++) view.setUint8(at + i, str.charCodeAt(i));
  };
  text(0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
  text(8, 'WAVE');
  text(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, 'data');
  view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    view.setInt16(44 + i * 2, Math.round(Math.max(-1, Math.min(1, samples[i])) * 32767), true);
  }
  return bytes;
}

// Weather behind the pillars: the sky darkens or tints.
function WeatherSky({ weather, amt, width, height }: { weather: Weather; amt: number; width: number; height: number }) {
  const info = WEATHER[weather];
  if (!info.tintOpacity || amt <= 0) return null;
  return (
    <View
      pointerEvents="none"
      style={{ position: 'absolute', left: 0, top: 0, width, height, backgroundColor: info.tint, opacity: info.tintOpacity * amt }}
    />
  );
}

const WEATHER_PARTICLES: Record<Weather, number> = { clear: 0, ash: 36, fireRain: 24, wind: 14, fog: 0, storm: 44 };

// Weather in front of the pillars: falling ash, fire or rain, wind streaks, fog and lightning.
// Every particle's position comes from the clock alone, so nothing has to be stored or updated.
function WeatherFront({
  weather,
  amt,
  gust,
  t,
  width,
  height,
  k,
}: {
  weather: Weather;
  amt: number;
  gust: number;
  t: number;
  width: number;
  height: number;
  k: number;
}) {
  if (amt <= 0) return null;
  const info = WEATHER[weather];
  const bits = [];
  const n = Math.round(WEATHER_PARTICLES[weather] * amt);
  for (let i = 0; i < n; i++) {
    // Spread-out fractions for this particle (golden-ratio steps), so particles don't line up.
    const a = (i * 0.618034) % 1;
    const b = (i * 0.754878) % 1;
    const c = (i * 0.56984) % 1;
    if (weather === 'ash') {
      const size = (2 + c * 3) * k;
      const x = wrap(a * (width + 20) - t * (25 + b * 30) * k + Math.sin(t * 1.5 + i) * 8 * k, width + 20) - 10;
      const y = wrap(b * (height + 10) + t * (35 + c * 40) * k, height + 10) - 10;
      bits.push(
        <View
          key={i}
          style={{ position: 'absolute', left: x, top: y, width: size, height: size, borderRadius: size / 2, backgroundColor: '#c9c1ba', opacity: 0.45 + c * 0.4 }}
        />,
      );
    } else if (weather === 'fireRain' || weather === 'storm') {
      const fire = weather === 'fireRain';
      const vx = (fire ? -120 : -260) * k;
      const vy = (fire ? 300 + c * 150 : 700 + c * 200) * k;
      const len = (fire ? 16 : 18 + c * 10) * k;
      const x = wrap(a * (width + 80) + t * vx, width + 80) - 40;
      const y = wrap(b * (height + 40) + t * vy, height + 40) - 40;
      bits.push(
        <View
          key={i}
          style={{
            position: 'absolute',
            left: x,
            top: y,
            width: (fire ? 3 : 1.5) * k,
            height: len,
            borderRadius: 2,
            backgroundColor: fire ? (i % 3 ? '#ff8a2a' : '#ffd23f') : 'rgba(170,190,255,0.6)',
            transform: [{ rotate: `${(Math.atan2(-vx, vy) * 180) / Math.PI}deg` }],
          }}
        />,
      );
    } else if (weather === 'wind') {
      const w = (40 + c * 60) * k;
      const x = wrap(a * (width + 200) - t * (500 + c * 300) * k, width + 200) - 100;
      const y = b * height + Math.sin(t * 2 + i) * 10 * k;
      bits.push(
        <View
          key={i}
          style={{
            position: 'absolute',
            left: x,
            top: y,
            width: w,
            height: 2 * k,
            borderRadius: k,
            backgroundColor: '#fff',
            opacity: 0.18 + c * 0.17,
            transform: [{ rotate: `${-gust * 10}deg` }],
          }}
        />,
      );
    }
  }
  // Fog: bands getting thicker towards the right, so pillars show up late.
  if (info.fog) {
    const x0 = width * (1 - info.fog - 0.15);
    const bands = 7;
    const bw = (width - x0) / bands;
    for (let j = 0; j < bands; j++) {
      bits.push(
        <View
          key={`f${j}`}
          style={{
            position: 'absolute',
            left: x0 + j * bw,
            top: 0,
            width: bw + 1,
            height,
            backgroundColor: '#2e2629',
            opacity: ((j + 1) / bands) * (0.88 + Math.sin(t * 0.7 + j) * 0.06) * amt,
          }}
        />,
      );
    }
  }
  if (info.lightning) {
    const f = lightningAt(t) * amt;
    if (f > 0) {
      bits.push(
        <View key="bolt" style={{ position: 'absolute', left: 0, top: 0, width, height, backgroundColor: '#e8ecff', opacity: f * 0.55 }} />,
      );
    }
  }
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      {bits}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#1a0b0b', overflow: 'hidden' },
  ember: { position: 'absolute', width: 4, height: 4, borderRadius: 2, backgroundColor: '#ff9a3c' },

  pillar: { position: 'absolute', overflow: 'hidden' },

  player: { position: 'absolute', width: PLAYER_SIZE, height: PLAYER_SIZE },
  playerImage: {
    width: PLAYER_SIZE,
    height: PLAYER_SIZE,
    borderRadius: PLAYER_SIZE / 2,
    borderWidth: 2,
    borderColor: '#fff',
  },
  score: {
    position: 'absolute',
    top: 70,
    alignSelf: 'center',
    color: '#fff',
    fontSize: 56,
    fontWeight: '900',
    textShadowColor: '#000',
    textShadowRadius: 6,
  },
  level: {
    position: 'absolute',
    top: 140,
    alignSelf: 'center',
    color: '#ffb27a',
    fontSize: 18,
    fontWeight: '700',
    textShadowColor: '#000',
    textShadowRadius: 4,
  },
  scoreLandscape: { top: 6, fontSize: 44 },
  levelLandscape: { top: 62, fontSize: 16 },
  levelUpLandscape: { top: 96, fontSize: 32 },
  weatherBanner: {
    position: 'absolute',
    top: 290,
    alignSelf: 'center',
    color: '#fff',
    fontSize: 22,
    fontWeight: '800',
    textShadowColor: '#000',
    textShadowRadius: 8,
  },
  weatherBannerLandscape: { top: 140, fontSize: 18 },
  levelUp: {
    position: 'absolute',
    top: 230,
    alignSelf: 'center',
    color: '#ffd23f',
    fontSize: 40,
    fontWeight: '900',
    textShadowColor: '#ff3d00',
    textShadowRadius: 12,
  },
  picture: {
    position: 'absolute',
    width: PICTURE_SIZE,
    height: PICTURE_SIZE,
    borderRadius: PICTURE_SIZE / 2,
    borderWidth: 3,
  },
  coin: { position: 'absolute', fontSize: COIN_SIZE - 4, width: COIN_SIZE, textAlign: 'center' },
  spark: { position: 'absolute' },
  popup: {
    position: 'absolute',
    width: 200,
    fontSize: 20,
    fontWeight: '900',
    textShadowColor: '#000',
    textShadowRadius: 6,
  },
  flash: { backgroundColor: '#ff2a00' },
  overlay: {
    ...StyleSheet.absoluteFill,
    alignItems: 'center',
    paddingTop: 190, // sits below the score, above where the player hovers
  },
  title: { color: '#ffd23f', fontSize: 46, fontWeight: '900', textShadowColor: '#000', textShadowRadius: 8 },
  hint: { color: '#fff', fontSize: 18, marginTop: 10 },
  best: { color: '#ffb27a', fontSize: 16, marginTop: 8 },
  overlayReady: { paddingTop: 130 }, // no score on the start screen, so the taller panel can sit higher
  overlayLandscape: { paddingTop: 0, justifyContent: 'center', paddingBottom: 20 },
  overlayCentered: { paddingTop: 0, justifyContent: 'center' },
  panelRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 12 },
  panelColumn: { alignItems: 'center' },
  recordsSide: { marginTop: 0, marginLeft: 22 },
  panel: {
    alignItems: 'center',
    paddingVertical: 18,
    paddingHorizontal: 22,
    borderRadius: 20,
    backgroundColor: 'rgba(12,4,6,0.62)',
  },
  chooseTitle: { color: '#fff', fontSize: 16, fontWeight: '700', marginTop: 16 },
  choices: { flexDirection: 'row', marginTop: 10 },
  choice: {
    width: 104,
    marginHorizontal: 4,
    paddingVertical: 12,
    borderRadius: 16,
    alignItems: 'center',
    backgroundColor: 'rgba(255,120,40,0.22)',
    borderWidth: 1.5,
    borderColor: '#ff9a3c',
  },
  choiceDisabled: { opacity: 0.4 },
  choiceIcon: { fontSize: 26 },
  choiceLabel: { color: '#ffd23f', fontSize: 15, fontWeight: '800', marginTop: 4 },
  choiceHint: { color: '#ffe2c9', fontSize: 11.5, marginTop: 2, textAlign: 'center', paddingHorizontal: 4 },
  updateBanner: {
    marginBottom: 10,
    paddingVertical: 8,
    paddingHorizontal: 16,
    borderRadius: 16,
    backgroundColor: 'rgba(255,120,40,0.85)',
  },
  updateText: { color: '#fff', fontSize: 14, fontWeight: '800' },
  characters: { flexDirection: 'row', marginTop: 12 },
  character: {
    width: 68,
    height: 54,
    marginHorizontal: 4,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(0,0,0,0.35)',
    borderWidth: 1,
    borderColor: 'rgba(255,160,80,0.35)',
  },
  characterOn: { backgroundColor: 'rgba(255,120,40,0.3)', borderColor: '#ffd23f', borderWidth: 2 },
  characterThumb: { width: 26, height: 26, borderRadius: 13, borderWidth: 1.5, borderColor: '#fff' },
  characterIcon: { fontSize: 21 },
  characterLabel: { color: '#ffe2c9', fontSize: 11, fontWeight: '700', marginTop: 2 },
  catchRow: { flexDirection: 'row', alignItems: 'center', marginTop: 14 },
  catchToggle: {
    paddingVertical: 6,
    paddingHorizontal: 12,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: 'rgba(255,160,80,0.45)',
    backgroundColor: 'rgba(0,0,0,0.35)',
    marginRight: 12,
  },
  catchToggleOn: { backgroundColor: 'rgba(255,120,40,0.35)', borderColor: '#ff9a3c' },
  catchToggleText: { color: '#ffe2c9', fontSize: 13, fontWeight: '700' },
  forgetLink: { color: '#ff9a3c', fontSize: 13, fontWeight: '700', textDecorationLine: 'underline' },
  muteButton: {
    position: 'absolute',
    right: 14,
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(0,0,0,0.45)',
    borderWidth: 1,
    borderColor: 'rgba(255,160,80,0.45)',
  },
  muteIcon: { fontSize: 20 },
  perfButtonOff: { opacity: 0.55 },
  perfPanel: {
    position: 'absolute',
    right: 66,
    paddingVertical: 6,
    paddingHorizontal: 10,
    borderRadius: 10,
    backgroundColor: 'rgba(0,0,0,0.6)',
  },
  perfFps: { fontSize: 18, fontWeight: '800', fontVariant: ['tabular-nums'] },
  perfLine: { fontSize: 11, color: '#ddd', fontVariant: ['tabular-nums'] },
  micMeter: { position: 'absolute', left: 14, flexDirection: 'row', alignItems: 'center', opacity: 0.85 },
  micIcon: { fontSize: 18, marginRight: 6 },
  micTrack: { width: 90, height: 8, borderRadius: 4, backgroundColor: 'rgba(0,0,0,0.5)', overflow: 'hidden' },
  micFill: { height: 8, borderRadius: 4, backgroundColor: '#ffd23f' },
  records: {
    marginTop: 12,
    paddingVertical: 7,
    paddingHorizontal: 14,
    borderRadius: 14,
    backgroundColor: 'rgba(0,0,0,0.45)',
    borderWidth: 1,
    borderColor: 'rgba(255,160,80,0.35)',
    alignItems: 'center',
  },
  recordsLine: { color: '#ffe2c9', fontSize: 13, fontWeight: '700' },
  friendsButton: {
    marginTop: 14,
    paddingVertical: 10,
    paddingHorizontal: 18,
    borderRadius: 16,
    backgroundColor: 'rgba(255,210,63,0.18)',
    borderWidth: 1.5,
    borderColor: '#ffd23f',
  },
  friendsText: { color: '#ffd23f', fontSize: 15, fontWeight: '800' },
  nameRow: { flexDirection: 'row', alignItems: 'center', marginTop: 14 },
  nameLabel: { color: '#ffe2c9', fontSize: 14, fontWeight: '700', marginRight: 10 },
  nameInput: {
    minWidth: 150,
    paddingVertical: 6,
    paddingHorizontal: 12,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#ff9a3c',
    backgroundColor: 'rgba(0,0,0,0.35)',
    color: '#fff',
    fontSize: 16,
    fontWeight: '700',
  },
  bigButton: {
    marginTop: 14,
    paddingVertical: 12,
    paddingHorizontal: 26,
    borderRadius: 18,
    backgroundColor: '#ff7a1a',
  },
  bigButtonText: { color: '#fff', fontSize: 17, fontWeight: '900' },
  searching: { color: '#ffe2c9', fontSize: 13, marginTop: 8, opacity: 0.8 },
  gameRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    width: 250,
    marginTop: 8,
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderRadius: 14,
    backgroundColor: 'rgba(255,120,40,0.22)',
    borderWidth: 1,
    borderColor: '#ff9a3c',
  },
  gameRowText: { color: '#fff', fontSize: 15, fontWeight: '700', flexShrink: 1 },
  gameRowJoin: { color: '#ffd23f', fontSize: 15, fontWeight: '900', marginLeft: 10 },
  mpNote: { color: '#ff9a7a', fontSize: 13, marginTop: 10, textAlign: 'center', maxWidth: 260 },
  backLink: { marginTop: 14 },
  playerList: { marginTop: 10, alignSelf: 'stretch', alignItems: 'center' },
  playerRow: { color: '#fff', fontSize: 16, fontWeight: '700', marginTop: 4, maxWidth: 280 },
  resultMe: { color: '#ffd23f' },
  countdown: { color: '#ffd23f', fontSize: 96, fontWeight: '900', textShadowColor: '#ff3d00', textShadowRadius: 16 },
  ghostName: {
    position: 'absolute',
    width: 120,
    textAlign: 'center',
    color: '#fff',
    fontSize: 12,
    fontWeight: '800',
    textShadowColor: '#000',
    textShadowRadius: 4,
  },
  standings: { position: 'absolute', left: 14, maxWidth: 160 },
  standingRow: {
    color: '#fff',
    fontSize: 13,
    fontWeight: '800',
    marginBottom: 2,
    textShadowColor: '#000',
    textShadowRadius: 4,
  },
  standingOut: { opacity: 0.5 },
});
