/**
 * Stormee Service - Main Orchestrator
 * 
 * Handles:
 * - WebSocket communication with session-based URLs
 * - MessagePack + Opus processing
 * - State management
 * - Event coordination
 * - Streaming lifecycle
 * - Resumption token management
 * - 3 retry attempts on connection failure
 * 
 * Usage:
 * ```typescript
 * const service = new StormeeService({
 *   websocket: {
 *     url: 'ws://your-server/ws', // Session ID will be appended: ws://server/ws/{sessionId}
 *     autoReconnect: true,
 *     maxReconnectAttempts: 3,
 *   },
 *   audio: {
 *     sampleRate: 24000,
 *     autoPlay: true,
 *   },
 *   eventHandlers: {
 *     onTranscription: (text) => console.log(text),
 *   },
 * });
 * 
 * await service.initialize();
 * await service.connect('your-session-uuid');
 * 
 * await service.startStreaming({
 *   sessionId: 'your-session-uuid',
 *   conciergeId: 'concierge-uuid',
 *   agentName: 'TTSAgent',
 *   agentId: 'agent-id',
 *   userQuery: 'User message',
 *   chatHistory: [{ role: 'user', content: 'Hello' }],
 *   metadata: { userName: 'John', ... },
 *   queryNumber: '0',
 *   resumptionToken: '', // Optional, for resuming after failure
 * });
 * 
 * // Resumption token is automatically stored from server responses
 * const resumptionToken = service.getResumptionToken();
 * ```
 */

import { WebSocketManager } from './WebSocketManager';
import { MsgPackOpusProcessor } from './MsgPackOpusProcessor';
import {
  StormeeConfig,
  StormeeState,
  StormeeEventHandlers,
  WebSocketState,
  StartStreamRequest,
  StartStreamResponse,
  ControlCommand,
  AudioPlaybackState,
  StormeeRequestPayload,
} from './types';

// ============================================================================
// STORMEE SERVICE
// ============================================================================

export class StormeeService {
  // Core components
  private wsManager: WebSocketManager; // Manages WebSocket connection, reconnection, and message sending
  private audioProcessor: MsgPackOpusProcessor; // Decodes MessagePack + Opus audio and handles playback
  private config: StormeeConfig; // Service configuration (websocket, audio settings, etc.)
  private eventHandlers: StormeeEventHandlers; // User-provided callbacks for events
  private state: StormeeState; // Current service state (connection, audio, streaming status)
  
  // Initialization state
  private isInitialized = false; // Whether the service has been initialized (audio processor ready)
  private debug: boolean; // Enable debug logging
  
  // Session and resumption tracking
  private currentResumptionToken: string = ''; // Token from server to resume from last position after disconnect
  private currentSessionId: string = ''; // Current WebSocket session UUID
  
  // Streaming control
  private isUserStopped: boolean = false; // Track if user manually stopped playback (prevents auto-play)
  private lastRequest: StartStreamRequest | null = null; // Store last request for resume after reconnection
  private lastRequestId: string = ''; // Store last request ID for resume (reuse on reconnect)
  private hasReceivedMongoId: boolean = false; // Track if MongoDB ID was received (indicates successful server processing, used for retry logic)
  private lastRequestPayload: StormeeRequestPayload | null = null; // Store last sent payload for trace/analytics
  
  constructor(config: StormeeConfig) {
    this.config = config;
    this.debug = config.debug ?? false;
    this.eventHandlers = config.eventHandlers ?? {};
    
    // Initialize state with default values
    this.state = {
      connectionState: WebSocketState.DISCONNECTED,
      audioState: {
        isPlaying: false,
        isMuted: false,
        volume: config.audio?.initialVolume ?? 1.0,
        bufferedDuration: 0, // How much audio is buffered and ready to play
        currentTime: 0,
      },
      isStreaming: false, // Whether actively receiving chunks from server
      chunksReceived: 0, // Total chunks received in current stream
      chunksProcessed: 0, // Total chunks processed (decoded and queued)
    };
    
    // Initialize WebSocket manager with callbacks
    this.wsManager = new WebSocketManager(config.websocket, {
      onConnect: () => this.handleConnect(), // Called when WebSocket connects
      onDisconnect: (event) => this.handleDisconnect(event), // Called when WebSocket disconnects
      onError: (error) => this.handleError(error), // Called on WebSocket errors
      onMessage: (data) => this.handleMessage(data), // Called when receiving data from server
      onReconnecting: (attempt) => this.handleReconnecting(attempt), // Called during reconnection attempts
      onReconnected: () => this.handleReconnected(), // Called after successful reconnection
      onReconnectFailed: () => this.handleReconnectFailed(), // Called when max reconnection attempts reached
      onStateChange: (state) => this.handleStateChange(state), // Called when connection state changes
      shouldResetRetryCount: () => this.hasReceivedMongoId, // Callback to determine if retry count should reset (only if server processed request)
    });
    
    // Initialize audio processor (MessagePack decoder + Opus decoder + audio player)
    this.audioProcessor = new MsgPackOpusProcessor(config.audio, this.debug);
    
    // Set up audio playback complete callback - called when all audio finishes playing
    this.audioProcessor.setPlaybackCompleteCallback(() => {
      // If stream ended naturally (isEnd: true), now send end_current_query_stream after audio finishes
      // Note: Resumption token is already cleared when isEnd: true was received
      if (!this.state.isStreaming && !this.isUserStopped) {
        this.wsManager.endCurrentQuery(); // Notify server that query is complete
      }
      
      if (this.eventHandlers.onAudioPlaybackComplete) {
        this.eventHandlers.onAudioPlaybackComplete(); // Notify user that audio finished
      }
    });
  }
  
  /**
   * Initialize the service
   */
  async initialize(): Promise<void> {
    if (this.isInitialized) {
      return;
    }
    
    try {
      await this.audioProcessor.initialize();
      this.isInitialized = true;
      
      if (this.debug) {
        console.log('[StormeeService] Initialized');
      }
    } catch (error) {
      console.error('[StormeeService] Failed to initialize:', error);
      throw error;
    }
  }
  
  /**
   * Connect to WebSocket server
   * @param sessionId - Session ID to use in WebSocket URL
   */
  async connect(sessionId: string): Promise<void> {
    if (!this.isInitialized) {
      await this.initialize();
    }
    
    this.currentSessionId = sessionId;
    
    try {
      await this.wsManager.connect(sessionId);
    } catch (error) {
      console.error('[StormeeService] Failed to connect:', error);
      throw error;
    }
  }
  
  /**
   * Disconnect from WebSocket server
   */
  disconnect(): void {
    this.stopStreaming();
    this.wsManager.disconnect();
  }
  
  /**
   * Start streaming session
   * Sends user query to server and begins receiving audio/transcription chunks
   * 
   * @param request - Request payload with user query, chat history, metadata
   * @param isResuming - Whether this is resuming after reconnection (preserves audio queue if true)
   */
  async startStreaming(request: StartStreamRequest, isResuming: boolean = false): Promise<StartStreamResponse> {
    if (!this.wsManager.isConnected()) {
      throw new Error('WebSocket not connected. Call connect() first.');
    }
    
    if (this.debug) {
      console.log('[STREAM] Starting streaming:', {
        isResuming,
        hasResumptionToken: !!request.resumptionToken,
        queryNumber: request.queryNumber,
        currentBufferedDuration: this.audioProcessor.getBufferedDuration(),
        isPlaying: this.audioProcessor.isPlaying(),
      });
    }
    
    // If there's an active stream, end it first
    if (this.state.isStreaming) {
      if (this.debug) {
        console.log('[STREAM] Ending previous active stream');
      }
      this.wsManager.endCurrentQuery(); // Send end_current_query_stream to server
      this.state.isStreaming = false;
    }
    
    // Reset user stop flag for new streaming request (allow auto-play again)
    this.isUserStopped = false;
    
    // Reset MongoDB ID flag for new streaming request (not resuming)
    // This flag is used to determine if we should reset retry count on reconnection
    if (!isResuming) {
      this.hasReceivedMongoId = false;
      if (this.debug) {
        console.log('[STREAM] Reset MongoDB ID flag for new request');
      }
    }
    
    // FIX: Only clear audio if NOT resuming (preserves buffered audio during reconnection)
    if (!isResuming) {
      if (this.debug) {
        console.log('[STREAM] New stream - clearing audio queue');
      }
      // Stop any currently playing audio and clear queue
      this.audioProcessor.stop();
      
      // Reset audio stream state for new request (clears streamEnded flag)
      this.audioProcessor.resetStreamState();
    } else if (this.debug) {
      console.log('[STREAM] Resuming stream - preserving audio queue:', {
        bufferedDuration: this.audioProcessor.getBufferedDuration().toFixed(3) + 's',
        isPlaying: this.audioProcessor.isPlaying(),
      });
    }
    
    // Store request for potential resume after disconnection
    this.lastRequest = request;
    
    try {
      // FIX: Reuse request ID when resuming, generate new one for fresh requests
      // This ensures server can track the same request across reconnections
      const requestId = isResuming && this.lastRequestId 
        ? this.lastRequestId 
        : `requestId-${crypto.randomUUID()}`;
      
      // Store for future resume
      this.lastRequestId = requestId;
      
      // Build Stormee payload
      const payload: StormeeRequestPayload = {
        concierge_name: request.conciergeName || '',
        request_id: requestId,
        agent_arguments: {
          user_query: request.userQuery,
        },
        chat_history: request.chat_history,
        metadata: JSON.stringify(request.metadata),
        session_id: request.sessionId,
        query_number: request.queryNumber,
        resumption_token: request.resumptionToken || this.currentResumptionToken,
      };
      
      // Store payload for trace/analytics (used when isEnd is true)
      this.lastRequestPayload = payload;
      
      // Send payload to server
      this.wsManager.send(payload);
      
      // Start waiting for initial response (10-second timeout for ping)
      this.wsManager.startWaitingForResponse();
      
      // Update state
      this.state.isStreaming = true;
      this.state.chunksReceived = 0;
      this.state.chunksProcessed = 0;
      this.state.sessionId = request.sessionId;
      
      if (this.debug) {
        console.log('[STREAM] Streaming started with request ID:', requestId, isResuming ? '(reused)' : '(new)');
      }
      
      return {
        sessionId: request.sessionId,
        success: true,
      };
    } catch (error) {
      console.error('[StormeeService] Failed to start streaming:', error);
      throw error;
    }
  }
  
  /**
   * Stop streaming session
   * Stops receiving chunks, sends end signal to server, and stops audio playback
   * User-initiated stop - prevents resumption
   */
  stopStreaming(): void {
    try {
      // Mark as user-initiated stop (prevents auto-play of future chunks)
      this.isUserStopped = true;
      
      // Send end current query event immediately for user stop
      this.wsManager.endCurrentQuery();
      
      // Update state
      this.state.isStreaming = false;
      
      // Clear resumption token, last request, request ID, and MongoDB ID flag - user stopped, don't resume
      this.currentResumptionToken = '';
      this.lastRequest = null;
      this.lastRequestId = '';
      this.hasReceivedMongoId = false;
      
      if (this.debug) {
        console.log('[STOP] User stopped streaming - cleared resumption token, request ID, and MongoDB ID flag');
      }
      
      // Stop audio playback
      this.audioProcessor.stop();
      
      if (this.eventHandlers.onStreamEnd) {
        this.eventHandlers.onStreamEnd();
      }
    } catch (error) {
      console.error('[StormeeService] Failed to stop streaming:', error);
    }
  }
  
  /**
   * Send UI event to server
   */
  sendUIEvent(event: import('./types').StormeeUIEvents): boolean {
    return this.wsManager.sendUIEvent(event);
  }
  
  /**
   * End the entire WebSocket session
   */
  endSession(): boolean {
    const success = this.wsManager.endSession();
    if (success) {
      this.state.isStreaming = false;
      if (this.debug) {
        console.log('[StormeeService] Session ended');
      }
    }
    return success;
  }
  
  /**
   * End current query stream (stop current response)
   * Internal method - just updates state, doesn't send event
   */
  endCurrentQuery(): boolean {
    this.state.isStreaming = false;
    if (this.debug) {
      console.log('[StormeeService] Current query state ended');
    }
    return true;
  }
  
  /**
   * Pause WebSocket connection
   */
  pauseConnection(): boolean {
    const success = this.wsManager.pauseConnection();
    if (success && this.debug) {
      console.log('[StormeeService] Connection paused');
    }
    return success;
  }
  
  /**
   * Resume WebSocket connection
   */
  resumeConnection(): boolean {
    const success = this.wsManager.resumeConnection();
    if (success && this.debug) {
      console.log('[StormeeService] Connection resumed');
    }
    return success;
  }
  
  /**
   * Send ping to server
   */
  sendPing(): boolean {
    return this.wsManager.sendPing();
  }
  
  /**
   * Send control command
   */
  sendControl(command: ControlCommand, params?: Record<string, any>): void {
    this.wsManager.send({
      type: 'control',
      command,
      params,
      timestamp: Date.now(),
    });
  }
  
  /**
   * Mute audio
   */
  mute(): void {
    this.audioProcessor.mute();
    this.state.audioState.isMuted = true;
    
    if (this.debug) {
      console.log('[StormeeService] Audio muted');
    }
  }
  
  /**
   * Unmute audio
   */
  unmute(): void {
    this.audioProcessor.unmute();
    this.state.audioState.isMuted = false;
    
    if (this.debug) {
      console.log('[StormeeService] Audio unmuted');
    }
  }
  
  /**
   * Set volume
   */
  setVolume(volume: number): void {
    this.audioProcessor.setVolume(volume);
    this.state.audioState.volume = volume;
  }
  
  /**
   * Stop audio playback
   */
  stopAudio(): void {
    this.isUserStopped = true; // Prevent new chunks from auto-playing
    this.audioProcessor.stop();
    this.state.audioState.isPlaying = false;
    this.state.audioState.bufferedDuration = 0;
  }
  
  /**
   * Get current state
   */
  getState(): StormeeState {
    return { ...this.state };
  }
  
  /**
   * Get audio playback state
   */
  getAudioState(): AudioPlaybackState {
    return {
      isPlaying: this.audioProcessor.isPlaying(),
      isMuted: this.audioProcessor.isMuted(),
      volume: this.audioProcessor.getVolume(),
      bufferedDuration: this.audioProcessor.getBufferedDuration(),
      currentTime: 0, // TODO: Implement if needed
    };
  }
  
  /**
   * Get current resumption token
   * This token is sent to server to resume from last received chunk after reconnection
   */
  getResumptionToken(): string {
    return this.currentResumptionToken;
  }
  
  /**
   * Get current session ID
   * UUID used in WebSocket URL path (ws://server/ws/{sessionId})
   */
  getSessionId(): string {
    return this.currentSessionId;
  }
  
  /**
   * Check if MongoDB ID has been received (indicates successful server processing)
   * Used to determine if retry count should be reset on reconnection
   */
  hasMongoDbId(): boolean {
    return this.hasReceivedMongoId;
  }
  
  /**
   * Get last request payload (for trace/analytics)
   * Returns the payload that was sent to the server for the current/last request
   */
  getLastRequestPayload(): StormeeRequestPayload | null {
    return this.lastRequestPayload;
  }
  
  /**
   * Check if connected
   */
  isConnected(): boolean {
    return this.wsManager.isConnected();
  }
  
  /**
   * Check if streaming
   */
  isStreamingActive(): boolean {
    return this.state.isStreaming;
  }
  
  // ============================================================================
  // PRIVATE METHODS - Event Handlers
  // ============================================================================
  
  /**
   * Handle WebSocket connection established
   */
  private handleConnect(): void {
    if (this.debug) {
      console.log('[StormeeService] Connected to Stormee server');
    }
  }
  
  /**
   * Handle WebSocket disconnection
   * Preserves audio queue and stream state for potential resumption
   */
  private handleDisconnect(_event: CloseEvent): void {
    if (this.debug) {
      console.log('[CONNECTION] Disconnected from Stormee server:', {
        wasStreaming: this.state.isStreaming,
        chunksReceived: this.state.chunksReceived,
        bufferedDuration: this.audioProcessor.getBufferedDuration(),
        hasResumptionToken: !!this.currentResumptionToken,
      });
    }
    
    // Stop streaming if active
    if (this.state.isStreaming) {
      this.state.isStreaming = false;
      
      if (this.debug) {
        console.log('[CONNECTION] Stopping streaming due to disconnect - preserving audio queue');
      }
      
      // DON'T stop audio processor here - let buffered audio play
      // Audio will continue playing from queue while we attempt reconnection
      // this.audioProcessor.stop();
      
      if (this.eventHandlers.onStreamEnd) {
        this.eventHandlers.onStreamEnd();
      }
    }
  }
  
  /**
   * Handle WebSocket or audio processing errors
   */
  private handleError(error: Error | Event): void {
    const errorObj = error instanceof Error ? error : new Error('WebSocket error');
    this.state.error = errorObj;
    
    console.error('[StormeeService] Error:', errorObj);
    
    if (this.eventHandlers.onError) {
      this.eventHandlers.onError(errorObj);
    }
  }
  
  /**
   * Handle incoming WebSocket messages (binary MessagePack or JSON)
   */
  private async handleMessage(data: any): Promise<void> {
    try {
      // Handle MessagePack binary data (audio chunks with transcription)
      if (data instanceof Uint8Array || data instanceof ArrayBuffer) {
        // Discard in-flight MessagePack chunks if user has stopped
        if (this.isUserStopped) {
          if (this.debug) {
            console.log('[MESSAGE] Discarding in-flight MessagePack chunk - user has stopped');
          }
          return;
        }
        await this.processMessagePackChunk(data);
      }
      // Handle JSON messages (session info, errors, confirmations)
      // JSON messages are still processed (e.g., stream_stopped confirmation from server)
      else if (typeof data === 'object') {
        await this.processJSONMessage(data);
      }
    } catch (error) {
      console.error('[StormeeService] Error processing message:', error);
      this.handleError(error as Error);
    }
  }
  
  /**
   * Process MessagePack chunk containing audio and transcription data
   * Extracts token ID, decodes audio, handles transcription, and manages stream state
   */
  private async processMessagePackChunk(data: Uint8Array | ArrayBuffer): Promise<void> {
    try {
      this.state.chunksReceived++;
      
      // Process the MessagePack data (decode Opus, extract transcription, token ID)
      const chunk = await this.audioProcessor.processMsgPackData(data);
      
      if (this.debug) {
        console.log('[CHUNK] Processed chunk:', {
          chunkNumber: chunk.chunkNumber,
          hasAudio: !!chunk.audioData,
          audioSize: chunk.audioData?.length || 0,
          hasTranscription: !!chunk.transcription,
          transcriptionPreview: chunk.transcription?.substring(0, 50),
          isEnd: chunk.isEnd,
          headerMessage: chunk.header_message,
          tokenId: chunk.tokenId,
          totalChunksReceived: this.state.chunksReceived,
        });
      }
      
      // Handle transcription (skip if it's session metadata or thinking message)
      if (chunk.transcription && 
          chunk.header_message !== 'mongo_db_id' && 
          chunk.header_message !== 'thinking_message') {
        this.state.latestTranscription = chunk.transcription;
        
        if (this.eventHandlers.onTranscription) {
          this.eventHandlers.onTranscription(chunk.transcription, chunk.chunkNumber);
        }
      }
      
      // Handle MongoDB ID message - indicates successful server processing
      // This flag is used to reset retry count on reconnection (prevents infinite retries)
      if (chunk.header_message === 'mongo_db_id') {
        this.hasReceivedMongoId = true;
        if (this.debug) {
          console.log('[MONGO_DB_ID] MongoDB ID received - request successfully processed by server');
        }
      }
      
      // Store resumption token from chunk (legacy method - deprecated)
      if (chunk.resumptionToken) {
        this.currentResumptionToken = chunk.resumptionToken;
        if (this.debug) {
          console.log('[TOKEN] Resumption token stored (from chunk):', chunk.resumptionToken);
        }
      }
      
      // Store token ID as resumption token (new architecture - preferred)
      // Token ID is sent back to server to resume from this chunk after reconnection
      if (chunk.tokenId) {
        this.currentResumptionToken = String(chunk.tokenId);
        if (this.debug) {
          console.log('[TOKEN] Resumption token stored (from tokenId):', chunk.tokenId);
        }
        
        // Send ACK to server with the token ID (confirms receipt of chunk)
        // Only send ACK if user hasn't stopped (prevents ACKs for in-flight chunks)
        if (!this.isUserStopped) {
          this.wsManager.sendUIEvent({
            ack: String(chunk.tokenId),
          });
          
          if (this.debug) {
            console.log('[ACK] Sent acknowledgment for tokenId:', chunk.tokenId);
          }
        } else if (this.debug) {
          console.log('[ACK] Skipping acknowledgment - user has stopped streaming');
        }
      }
      
      // Handle audio - decode Opus and queue for playback
      if (chunk.audioData && chunk.audioData.length > 0) {
        if (this.debug) {
          console.log('[AUDIO] Processing audio chunk:', {
            chunkNumber: chunk.chunkNumber,
            audioSize: chunk.audioData.length,
            autoPlay: this.config.audio?.autoPlay !== false,
            isUserStopped: this.isUserStopped,
          });
        }
        
        if (this.eventHandlers.onAudioChunk) {
          this.eventHandlers.onAudioChunk(chunk.audioData, chunk.chunkNumber);
        }
        
        // Auto-play if enabled AND user hasn't stopped playback
        if (this.config.audio?.autoPlay !== false && !this.isUserStopped) {
          if (this.debug) {
            console.log('[AUDIO] Auto-playing audio chunk', chunk.chunkNumber);
          }
          this.audioProcessor.playAudio(chunk.audioData);
          this.state.audioState.isPlaying = true;
        } else if (this.debug) {
          console.log('[AUDIO] Skipping auto-play:', {
            autoPlayDisabled: this.config.audio?.autoPlay === false,
            userStopped: this.isUserStopped,
          });
        }
      }
      
      // Handle header message
      if (chunk.header_message) {
        if (this.eventHandlers.onHeaderMessage) {
          this.eventHandlers.onHeaderMessage(chunk.header_message);
        }
      }
      
      // Handle error
      if (chunk.error) {
        this.handleError(new Error(chunk.error));
      }
      
      // Call chunk processed handler
      if (this.eventHandlers.onChunkProcessed) {
        this.eventHandlers.onChunkProcessed(chunk);
      }
      
      this.state.chunksProcessed++;
      
      // Update audio state
      this.state.audioState = this.getAudioState();
      
      // Handle stream end - server signals no more chunks coming
      if (chunk.isEnd) {
        // Update state - stream is no longer active
        this.state.isStreaming = false;
        
        // Clear last request, resumption token, request ID, and MongoDB ID flag since stream completed successfully
        // No resumption needed for completed streams
        // Note: lastRequestPayload is NOT cleared here - it's kept for trace/analytics
        this.lastRequest = null;
        this.currentResumptionToken = '';
        this.lastRequestId = '';
        this.hasReceivedMongoId = false;
        
        // Mark stream as ended in audio processor - it will call onAudioPlaybackComplete when queue is empty
        // The playback complete callback will send end_current_query_stream after audio finishes
        this.audioProcessor.markStreamEnded();
        
        if (this.eventHandlers.onStreamEnd) {
          this.eventHandlers.onStreamEnd();
        }
      }
    } catch (error) {
      console.error('[StormeeService] Error processing MessagePack chunk:', error);
      throw error;
    }
  }
  
  /**
   * Process JSON messages from server (session info, errors, stream confirmations)
   */
  private async processJSONMessage(data: any): Promise<void> {
    const messageType = data.type;
    
    switch (messageType) {
      case 'session_info':
        this.state.sessionId = data.sessionId;
        if (this.debug) {
          console.log('[StormeeService] Session info:', data);
        }
        break;
        
      case 'error':
        this.handleError(new Error(data.message || 'Server error'));
        break;
        
      case 'stream_started':
        this.state.isStreaming = true;
        if (this.debug) {
          console.log('[StormeeService] Stream started confirmation');
        }
        break;
        
      case 'stream_stopped':
        this.state.isStreaming = false;
        if (this.eventHandlers.onStreamEnd) {
          this.eventHandlers.onStreamEnd();
        }
        if (this.debug) {
          console.log('[StormeeService] Stream stopped confirmation');
        }
        break;
        
      default:
        if (this.debug) {
          console.log('[StormeeService] Unknown message type:', messageType);
        }
    }
  }
  
  /**
   * Handle WebSocket reconnection in progress
   */
  private handleReconnecting(attempt: number): void {
    if (this.debug) {
      console.log(`[StormeeService] Reconnecting (attempt ${attempt})...`);
    }
  }
  
  /**
   * Handle successful WebSocket reconnection
   * Automatically resumes streaming if there was an active request
   */
  private handleReconnected(): void {
    if (this.debug) {
      console.log('[CONNECTION] Reconnected to Stormee server:', {
        hasLastRequest: !!this.lastRequest,
        hasResumptionToken: !!this.currentResumptionToken,
        resumptionToken: this.currentResumptionToken,
        bufferedDuration: this.audioProcessor.getBufferedDuration().toFixed(3) + 's',
        isPlaying: this.audioProcessor.isPlaying(),
        chunksReceived: this.state.chunksReceived,
        sessionId: this.currentSessionId,
      });
    }
    
    // Resume streaming if there was an active request when disconnection occurred
    if (this.lastRequest) {
      if (this.debug) {
        console.log('[CONNECTION] Resuming stream:', {
          hasResumptionToken: !!this.currentResumptionToken,
          resumptionToken: this.currentResumptionToken || '(none - starting fresh)',
        });
      }
      
      // FIX: Pass isResuming=true to preserve audio queue during reconnection
      // Resend the request with resumption token (if available) or start fresh
      this.startStreaming({
        ...this.lastRequest,
        resumptionToken: this.currentResumptionToken || '', // Send empty string if no token (server will start from beginning)
      }, true).catch((error) => {
        console.error('[StormeeService] Failed to resume stream:', error);
      });
    } else if (this.debug) {
      // No active stream to resume - connection is ready for next user query
      console.log('[CONNECTION] No active request to resume - ready for next query');
    }
  }
  
  /**
   * Handle reconnection failure after max attempts reached
   * Triggers fallback API and resets retry count for next manual attempt
   */
  private handleReconnectFailed(): void {
    console.error('[StormeeService] Failed to reconnect to Stormee server');
    
    // FIX: Reset retry count so next manual connection can retry fresh
    // This allows the user to send a new message after fallback without being blocked by max retries
    this.wsManager.resetReconnectAttempts();
    
    // FIX: Trigger error handler to invoke fallback API
    // Create a specific error for max reconnection attempts reached
    const reconnectError = new Error('Max reconnection attempts reached - WebSocket connection failed');
    this.handleError(reconnectError);
    
    // Also call the onReconnectFailed handler if provided
    if (this.eventHandlers.onReconnectFailed) {
      this.eventHandlers.onReconnectFailed();
    }
  }
  
  /**
   * Handle WebSocket connection state changes
   */
  private handleStateChange(state: WebSocketState): void {
    this.state.connectionState = state;
    
    if (this.eventHandlers.onStateChange) {
      this.eventHandlers.onStateChange(state);
    }
  }
  
  /**
   * Clean up all resources
   */
  async dispose(): Promise<void> {
    this.stopStreaming();
    this.wsManager.destroy();
    await this.audioProcessor.dispose();
    this.isInitialized = false;
    
    if (this.debug) {
      console.log('[StormeeService] Disposed');
    }
  }
}
