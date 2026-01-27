/**
 * @stormee-websocket/core
 * 
 * Framework-agnostic core library for WebSocket-based audio streaming
 * Works in any JavaScript environment (Browser, Node.js, VS Code extensions, etc.)
 */

// Export all types
export * from './types';

// Export core services
export { StormeeService } from './StormeeService';
export { WebSocketManager } from './WebSocketManager';
export { MsgPackOpusProcessor } from './MsgPackOpusProcessor';
