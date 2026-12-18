// Re-export the native module. On web, it will be resolved to LanPlayModule.web.ts
// and on native platforms to LanPlayModule.ts
export { default } from './src/LanPlayModule';
export * from './src/LanPlay.types';
