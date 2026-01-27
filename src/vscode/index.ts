/**
 * @stormee-websocket/vscode
 * 
 * VS Code extension adapter for Stormee WebSocket
 */

// Re-export core
export * from '../core';

// Export VS Code adapter
export { StormeeVSCodeAdapter } from './StormeeVSCodeAdapter';
export type { VSCodeAdapterConfig, VSCodeAdapterEvents } from './StormeeVSCodeAdapter';
