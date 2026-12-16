/**
 * Type definitions for the new Stormee WebSocket architecture
 */

// ============================================================================
// MESSAGE PACK TYPES
// ============================================================================

/**
 * Structure of a MessagePack chunk from the server
 */
export interface MessagePackChunk {
  /** Audio data as array of Opus frames (Uint8Array[]) or single Opus blob */
  audio_data?: Uint8Array | Uint8Array[];
  
  /** Text transcription */
  transcription?: string;
  
  /** Chunk number from server */
  chunk_number?: number;
  
  /** Whether this is the final chunk */
  isEnd?: boolean;
  
  /** Header/system message */
  header_message?: string;
  
  /** Custom content for watch_me_work thinking steps */
  custom_content?: Record<string, string>;
  
  /** Error message if any */
  error?: string;
  
  /** Resumption token for continuing after failure */
  resumption_token?: string;
  
  /** Additional metadata */
  metadata?: Record<string, any>;
}

/**
 * Result from processing MessagePack data
 */
export interface ProcessedChunk {
  /** Token ID from the server */
  tokenId?: string | number;
  
  /** Decoded PCM16 audio data ready for playback */
  audioData?: Uint8Array;
  
  /** Transcription text */
  transcription?: string;
  
  /** Chunk number */
  chunkNumber?: number;
  
  /** Is final chunk */
  isEnd?: boolean;
  
  /** Header message */
  header_message?: string;
  
  /** Error message */
  error?: string;
  
  /** Resumption token for recovery */
  resumptionToken?: string;
  
  custom_content?:any;
  /** Additional metadata */
  metadata?: Record<string, any>;
}

// ============================================================================
// WEBSOCKET TYPES
// ============================================================================

/**
 * WebSocket connection states
 */
export enum WebSocketState {
  CONNECTING = 'CONNECTING',
  CONNECTED = 'CONNECTED',
  DISCONNECTED = 'DISCONNECTED',
  ERROR = 'ERROR',
  RECONNECTING = 'RECONNECTING',
}

/**
 * WebSocket configuration options
 */
export interface WebSocketConfig {
  /** WebSocket server URL */
  url: string;
  
  /** Auto-reconnect on disconnect */
  autoReconnect?: boolean;
  
  /** Max reconnection attempts */
  maxReconnectAttempts?: number;
  
  /** Reconnection delay in milliseconds */
  reconnectDelay?: number;
  
  /** Connection timeout in milliseconds */
  connectionTimeout?: number;
  
  /** Heartbeat interval in milliseconds */
  heartbeatInterval?: number;
  
  /** Custom headers for WebSocket handshake */
  headers?: Record<string, string>;
  
  /** Protocols */
  protocols?: string | string[];

  /** Resolve protocols before each connection attempt, including automatic reconnects. */
  getProtocols?: (sessionId: string | null, signal: AbortSignal) => Promise<string[]>;
}

/**
 * WebSocket message types
 */
export enum MessageType {
  /** Audio data chunk */
  AUDIO_CHUNK = 'AUDIO_CHUNK',
  
  /** Transcription update */
  TRANSCRIPTION = 'TRANSCRIPTION',
  
  /** Control message */
  CONTROL = 'CONTROL',
  
  /** Error message */
  ERROR = 'ERROR',
  
  /** Heartbeat/ping */
  HEARTBEAT = 'HEARTBEAT',
  
  /** Session info */
  SESSION = 'SESSION',
}

/**
 * WebSocket event handlers
 */
export interface WebSocketEventHandlers {
  /** Called when connection is established */
  onConnect?: () => void;
  
  /** Called when connection is closed */
  onDisconnect?: (event: CloseEvent) => void;
  
  /** Called when an error occurs */
  onError?: (error: Error | Event) => void;
  
  /** Called when a message is received */
  onMessage?: (data: any) => void;
  
  /** Called when reconnecting */
  onReconnecting?: (attempt: number) => void;
  
  /** Called when reconnection succeeds */
  onReconnected?: () => void;
  
  /** Called when reconnection fails */
  onReconnectFailed?: () => void;
  
  /** Called when connection state changes */
  onStateChange?: (state: WebSocketState) => void;
  
  /** Called to check if MongoDB ID has been received (for retry count logic) */
  shouldResetRetryCount?: () => boolean;
}

// ============================================================================
// AUDIO TYPES
// ============================================================================

/**
 * Audio configuration
 */
export interface AudioConfig {
  /** Sample rate in Hz (e.g., 24000, 48000) */
  sampleRate?: number;
  
  /** Number of audio channels (1 = mono, 2 = stereo) */
  channels?: number;
  
  /** Bits per sample (usually 16) */
  bitsPerSample?: number;
  
  /** Enable/disable audio playback */
  enablePlayback?: boolean;
  
  /** Initial volume (0-1) */
  initialVolume?: number;
  
  /** Auto-play audio chunks as they arrive */
  autoPlay?: boolean;
}

/**
 * Audio playback state
 */
export interface AudioPlaybackState {
  /** Is audio currently playing */
  isPlaying: boolean;
  
  /** Is audio muted */
  isMuted: boolean;
  
  /** Current volume (0-1) */
  volume: number;
  
  /** Total duration of buffered audio in seconds */
  bufferedDuration: number;
  
  /** Current playback position in seconds */
  currentTime: number;
}

// ============================================================================
// STORMEE SERVICE TYPES
// ============================================================================

/**
 * Stormee service configuration
 */
export interface StormeeConfig {
  /** WebSocket configuration */
  websocket: WebSocketConfig;
  
  /** Audio configuration */
  audio?: AudioConfig;
  
  /** Enable debug logging */
  debug?: boolean;
  
  /** Custom event handlers */
  eventHandlers?: StormeeEventHandlers;
}

/**
 * Stormee event handlers
 */
export interface StormeeEventHandlers {
  /** Called when transcription is received */
  onTranscription?: (transcription: string, chunkNumber?: number) => void;
  
  /** Called when audio chunk is received */
  onAudioChunk?: (audioData: Uint8Array, chunkNumber?: number) => void;
  
  /** Called when a chunk is fully processed */
  onChunkProcessed?: (chunk: ProcessedChunk) => void;
  
  /** Called when streaming ends */
  onStreamEnd?: () => void;
  
  /** Called when all audio playback completes */
  onAudioPlaybackComplete?: () => void;
  
  /** Called when an error occurs */
  onError?: (error: Error) => void;
  
  /** Called when connection state changes */
  onStateChange?: (state: WebSocketState) => void;
  
  /** Called when header message is received */
  onHeaderMessage?: (message: string) => void;
  
  /** Called when max reconnection attempts are reached */
  onReconnectFailed?: () => void;
}

/**
 * Stormee service state
 */
export interface StormeeState {
  /** WebSocket connection state */
  connectionState: WebSocketState;
  
  /** Audio playback state */
  audioState: AudioPlaybackState;
  
  /** Is currently streaming */
  isStreaming: boolean;
  
  /** Current session ID */
  sessionId?: string;
  
  /** Total chunks received */
  chunksReceived: number;
  
  /** Total chunks processed */
  chunksProcessed: number;
  
  /** Latest transcription */
  latestTranscription?: string;
  
  /** Any error that occurred */
  error?: Error;
}

// ============================================================================
// STREAMING TYPES
// ============================================================================

/**
 * Chat message for chat history
 */
export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

/**
 * Stormee request payload
 */
export interface StormeeRequestPayload {
  concierge_name: string;
  request_id: string;
  agent_arguments: {
    user_query: string;
  };
  chat_history: ChatMessage[];
  metadata: string; // JSON string
  session_id: string;
  query_number: string;
  resumption_token: string;
}

/**
 * Streaming session info
 */
export interface StreamingSession {
  /** Unique session ID */
  id: string;
  
  /** Session start time */
  startTime: Date;
  
  /** Session end time */
  endTime?: Date;
  
  /** Total chunks received */
  totalChunks: number;
  
  /** Total audio duration in seconds */
  totalDuration: number;
  
  /** Current resumption token */
  resumptionToken?: string;
  
  /** Session metadata */
  metadata?: Record<string, any>;
}

/**
 * Request to start streaming
 */
export interface StartStreamRequest {
  /** Session ID (required) */
  sessionId: string;
  
  /** Concierge name (default: "stormee") */
  conciergeName?: string;
  
  /** User query */
  userQuery: string;
  
  /** Chat history */
  chat_history: any;
  
  /** Metadata as object (will be stringified) */
  metadata: Record<string, any>;
  
  /** Query number */
  queryNumber: string;
  
  /** Resumption token (for resuming after failure) */
  resumptionToken?: string;
}

/**
 * Response from start streaming
 */
export interface StartStreamResponse {
  /** Session ID */
  sessionId: string;
  
  /** Success status */
  success: boolean;
  
  /** Error message if failed */
  error?: string;
  
  /** Server configuration */
  serverConfig?: {
    sampleRate: number;
    channels: number;
    format: string;
  };
}

// ============================================================================
// CONTROL TYPES
// ============================================================================

/**
 * Stormee UI Events - sent from client to server
 * Matches Python StormeeUIEvents model
 */
export interface StormeeUIEvents {
  /** Pause the WebSocket connection */
  pause_websocket?: boolean;
  
  /** End the entire WebSocket session */
  end_websocket?: boolean;
  
  /** Resume the WebSocket connection */
  resume_websocket?: boolean;
  
  /** Resumption token for continuing from last position */
  resumption_token?: string | number;
  
  /** End current query stream (stop current response) */
  end_current_query_stream?: boolean;
  
  /** Ping for keep-alive */
  ping?: boolean;
  
  /** Acknowledgment message */
  ack?: string;
}

/**
 * Control commands for Stormee service
 */
export enum ControlCommand {
  /** Start streaming */
  START = 'START',
  
  /** Stop streaming */
  STOP = 'STOP',
  
  /** Pause streaming */
  PAUSE = 'PAUSE',
  
  /** Resume streaming */
  RESUME = 'RESUME',
  
  /** Mute audio */
  MUTE = 'MUTE',
  
  /** Unmute audio */
  UNMUTE = 'UNMUTE',
  
  /** Skip current chunk */
  SKIP = 'SKIP',
  
  /** End entire session */
  END_SESSION = 'END_SESSION',
  
  /** End current query */
  END_QUERY = 'END_QUERY',
  
  /** Ping */
  PING = 'PING',
}

/**
 * Control message structure
 */
export interface ControlMessage {
  /** Command type */
  command: ControlCommand;
  
  /** Command parameters */
  params?: Record<string, any>;
  
  /** Timestamp */
  timestamp: number;
}
