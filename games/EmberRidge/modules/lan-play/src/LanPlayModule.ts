import { NativeModule, requireOptionalNativeModule } from 'expo';

import { LanPlayModuleEvents } from './LanPlay.types';

declare class LanPlayModule extends NativeModule<LanPlayModuleEvents> {
  /** Opens the UDP socket on a free port; resolves to the port. */
  open(): Promise<number>;
  send(host: string, port: number, data: string): boolean;
  close(): void;
  /** Announces a game on the Wi-Fi under `name`, reachable on `port`. */
  advertise(name: string, port: number): Promise<void>;
  stopAdvertising(): Promise<void>;
  /** Looks for games: onFound / onLost events. */
  browse(): Promise<void>;
  stopBrowsing(): Promise<void>;
}

// Null in builds made before the module existed (or Expo Go), so the game can hide multiplayer there.
export default requireOptionalNativeModule<LanPlayModule>('LanPlay');
