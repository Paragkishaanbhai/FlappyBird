export type LanPlayModuleEvents = {
  onMessage: (event: { host: string; port: number; data: string }) => void;
  onFound: (event: { name: string; host: string; port: number }) => void;
  onLost: (event: { name: string }) => void;
  onError: (event: { message: string }) => void;
};
