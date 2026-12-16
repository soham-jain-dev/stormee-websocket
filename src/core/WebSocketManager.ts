/**
 * WebSocket Manager for Stormee Architecture
 * 
 * Handles:
 * - WebSocket connection lifecycle
 * - Auto-reconnection with exponential backoff
 * - Heartbeat/ping mechanism
 * - Message queue management
 * - Connection state management
 * - Error handling and recovery
 */

import {
  WebSocketConfig,
  WebSocketState,
  WebSocketEventHandlers,
} from './types';

// ============================================================================
// WEBSOCKET MANAGER
// ============================================================================

// Constants
const INACTIVITY_PING_INTERVAL = 10000; // Send ping after 10 seconds of no data received

export class WebSocketManager {
  // WebSocket instance
  private ws: WebSocket | null = null; // Active WebSocket connection
  
  // Configuration
  private config: Required<Omit<WebSocketConfig, 'protocols' | 'getProtocols'>> &
    Pick<WebSocketConfig, 'protocols' | 'getProtocols'>;
  private eventHandlers: WebSocketEventHandlers; // User-provided callback functions
  
  // State management
  private state: WebSocketState = WebSocketState.DISCONNECTED; // Current connection state
  private reconnectAttempts = 0; // Number of reconnection attempts made (resets on successful connection)
  
  // Timers
  private reconnectTimer: NodeJS.Timeout | null = null; // Timer for scheduling reconnection attempts
  private heartbeatTimer: NodeJS.Timeout | null = null; // Timer for sending periodic ping messages
  private connectionTimer: NodeJS.Timeout | null = null; // Timer for connection timeout
  private inactivityTimer: NodeJS.Timeout | null = null; // Timer for sending ping after initial payload if no data received (10s)
  
  // Message handling
  private messageQueue: any[] = []; // Queue for messages sent while disconnected (sent when reconnected)
  private waitingForInitialResponse = false; // Flag to track if we're waiting for response after initial payload
  
  // Connection control
  private isManualClose = false; // Whether disconnect was user-initiated (prevents auto-reconnect)
  private sessionId: string | null = null; // Session UUID appended to WebSocket URL
  private connectionAttempt?: { controller: AbortController; pending: Promise<void> };
  
  constructor(config: WebSocketConfig, eventHandlers: WebSocketEventHandlers = {}) {
    this.config = {
      url: config.url,
      autoReconnect: config.autoReconnect ?? true,
      maxReconnectAttempts: config.maxReconnectAttempts ?? 3, // Changed to 3 as per requirements
      reconnectDelay: config.reconnectDelay ?? 500,
      connectionTimeout: config.connectionTimeout ?? 10000,
      heartbeatInterval: config.heartbeatInterval ?? 30000,
      headers: config.headers ?? {},
      protocols: config.protocols,
      getProtocols: config.getProtocols,
    };
    this.eventHandlers = eventHandlers;
  }
  
  /**
   * Connect to WebSocket server
   * @param sessionId - Optional session ID to append to URL (e.g., ws://base-url/{sessionId})
   *                    Used to maintain session across page refreshes or reconnections
   */
  async connect(sessionId?: string): Promise<void> {
    if (!this.config.getProtocols) {
      return this.openConnection(sessionId);
    }

    if (!this.connectionAttempt) {
      const controller = new AbortController();
      const pending = Promise.resolve()
        .then(() => this.openConnection(sessionId, controller.signal))
        .finally(() => {
          if (this.connectionAttempt?.controller === controller) {
            this.connectionAttempt = undefined;
          }
        });
      this.connectionAttempt = { controller, pending };
    }
    return this.connectionAttempt.pending;
  }

  private async openConnection(sessionId?: string, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    if (this.ws && (this.ws.readyState === WebSocket.CONNECTING || this.ws.readyState === WebSocket.OPEN)) {
      console.warn('[WebSocketManager] WebSocket already connected or connecting');
      return;
    }
    
    this.isManualClose = false; // Clear manual close flag (allow auto-reconnect)
    this.setState(WebSocketState.CONNECTING);
    
    // Store session ID for reconnection (reuse same session ID)
    if (sessionId) {
      this.sessionId = sessionId;
    }
    
    // Build WebSocket URL with session ID if provided (e.g., ws://server/ws/uuid-here)
    const wsUrl = this.sessionId ? `${this.config.url}/${this.sessionId}` : this.config.url;
    let protocols = this.config.protocols;
    if (this.config.getProtocols && signal) {
      try {
        protocols = await this.config.getProtocols(this.sessionId, signal);
        signal.throwIfAborted();
      } catch (error) {
        if (!signal.aborted) {
          this.handleError(error as Error);
          if (!this.isManualClose && this.config.autoReconnect && this.reconnectAttempts > 0) {
            this.scheduleReconnect();
          }
        }
        throw error;
      }
    }
    
    return new Promise((resolve, reject) => {
      const abort = () => reject(signal?.reason);
      const clearAbort = () => signal?.removeEventListener('abort', abort);
      signal?.addEventListener('abort', abort, { once: true });
      try {
        // Create WebSocket connection
        this.ws = new WebSocket(wsUrl, protocols);
        
        // Set binary type for MessagePack (ArrayBuffer for efficient binary handling)
        this.ws.binaryType = 'arraybuffer';
        
        // Connection timeout - reject promise if connection takes too long
        this.connectionTimer = setTimeout(() => {
          if (this.ws?.readyState === WebSocket.CONNECTING) {
            clearAbort();
            this.ws?.close();
            this.handleError(new Error('Connection timeout'));
            reject(new Error('Connection timeout'));
          }
        }, this.config.connectionTimeout);
        
        // WebSocket event handlers
        this.ws.onopen = () => {
          clearAbort();
          this.clearConnectionTimer();
          
          // FIX: Only reset retry count if MongoDB ID was received (indicates successful server processing)
          // This prevents infinite retry loops when connection succeeds but server never processes the request
          const shouldReset = this.eventHandlers.shouldResetRetryCount?.() ?? true;
          if (shouldReset) {
            this.reconnectAttempts = 0; // Reset retry count - server successfully processed a request
            if (this.config.url.includes('debug')) {
              console.log('[RETRY] Reset retry count (MongoDB ID received)');
            }
          } else {
            // Keep retry count - server connected but hasn't processed request yet
            if (this.config.url.includes('debug')) {
              console.log('[RETRY] NOT resetting retry count (MongoDB ID not received yet) - current attempts:', this.reconnectAttempts);
            }
          }
          
          this.setState(WebSocketState.CONNECTED);
          this.startHeartbeat(); // Enabled: Using UI event ping format
          this.flushMessageQueue(); // Send any queued messages
          
          if (this.eventHandlers.onConnect) {
            this.eventHandlers.onConnect();
          }
          
          console.warn('[WebSocketManager] WebSocket connected');
          resolve();
        };
        
        this.ws.onmessage = (event) => {
          this.handleMessage(event);
        };
        
        this.ws.onerror = (event) => {
          console.error('[WebSocketManager] WebSocket error:', event);
          this.handleError(event);
        };
        
        this.ws.onclose = (event) => {
          clearAbort();
          if (signal) {
            reject(new Error('WebSocket closed before connecting'));
          }
          this.clearConnectionTimer();
          this.clearHeartbeat();
          this.clearInactivityTimer();
          this.setState(WebSocketState.DISCONNECTED);
          
          console.warn('[WebSocketManager] WebSocket disconnected:', event.code, event.reason);
          
          if (this.eventHandlers.onDisconnect) {
            this.eventHandlers.onDisconnect(event);
          }
          
          // Auto-reconnect if not manually closed and auto-reconnect is enabled
          if (!this.isManualClose && this.config.autoReconnect) {
            this.scheduleReconnect();
          }
        };
        
      } catch (error) {
        clearAbort();
        this.clearConnectionTimer();
        this.handleError(error as Error);
        reject(error);
      }
    });
  }
  
  /**
   * Disconnect from WebSocket
   * Marks as manual close to prevent auto-reconnection
   * Clears message queue to prevent stale messages on reconnect
   */
  disconnect(): void {
    this.isManualClose = true; // Prevent auto-reconnect
    this.connectionAttempt?.controller.abort();
    this.connectionAttempt = undefined;
    this.clearReconnectTimer();
    this.clearHeartbeat();
    this.clearInactivityTimer();
    this.clearConnectionTimer();
    this.messageQueue = []; // Clear message queue on manual disconnect
    
    if (this.ws) {
      if (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING) {
        this.ws.close(1000, 'Client disconnected');
      }
      this.ws = null;
    }
    
    this.setState(WebSocketState.DISCONNECTED);
  }
  
  /**
   * Send message through WebSocket
   * If not connected, queues message for later delivery (except UI control events)
   * @returns true if sent immediately, false if queued or not sent
   */
  send(data: any): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      // Check if this is a UI control event (should NOT be queued)
      const isUIControlEvent = data && typeof data === 'object' && (
        'end_current_query_stream' in data ||
        'end_websocket' in data ||
        'pause_websocket' in data ||
        'resume_websocket' in data ||
        'ping' in data
      );
      
      if (isUIControlEvent) {
        console.warn('[WebSocketManager] WebSocket not connected, UI control events are not queued:', data);
        return false; // Don't queue UI control events
      }
      
      console.warn('[WebSocketManager] WebSocket not connected, queueing message');
      this.messageQueue.push(data); // Queue for later
      return false;
    }
    
    try {
      // Send binary data as-is (MessagePack)
      if (data instanceof ArrayBuffer || data instanceof Uint8Array) {
        this.ws.send(data);
      } else {
        // Send JSON data as string
        this.ws.send(JSON.stringify(data));
      }
      return true;
    } catch (error) {
      console.error('[WebSocketManager] Failed to send message:', error);
      this.messageQueue.push(data); // Queue on send failure
      return false;
    }
  }
  
  /**
   * Start waiting for initial response after sending payload
   * Starts a 10-second timer that will send a ping if no data is received
   * Call this after sending the initial payload/query
   */
  startWaitingForResponse(): void {
    if (this.isConnected()) {
      this.waitingForInitialResponse = true;
      this.startInactivityTimer();
      console.log('[WebSocketManager] Started waiting for initial response (10s timeout)');
    }
  }
  
  /**
   * Get current connection state
   */
  getState(): WebSocketState {
    return this.state;
  }
  
  /**
   * Check if connected
   */
  isConnected(): boolean {
    return this.state === WebSocketState.CONNECTED && this.ws?.readyState === WebSocket.OPEN;
  }
  
  /**
   * Send UI event to server
   * Stormee-specific event format for control messages
   * @param event - StormeeUIEvents object (ping, pause, resume, end, etc.)
   */
  sendUIEvent(event: import('./types').StormeeUIEvents): boolean {
    return this.send(event);
  }
  
  /**
   * Clear the message queue
   * Used when stopping/ending queries to prevent stale messages from being sent on reconnect
   */
  clearMessageQueue(): void {
    if (this.messageQueue.length > 0) {
      console.log('[WebSocketManager] Clearing message queue:', this.messageQueue.length, 'messages');
      this.messageQueue = [];
    }
    // Stop inactivity monitoring when query ends
    this.waitingForInitialResponse = false;
    this.clearInactivityTimer();
  }
  
  /**
   * End the entire WebSocket session
   * Sends { end_websocket: true } to server and clears message queue
   */
  endSession(): boolean {
    this.clearMessageQueue(); // Clear any queued messages
    return this.sendUIEvent({ end_websocket: true });
  }
  
  /**
   * End current query stream
   * Sends { end_current_query_stream: true } to server and clears message queue
   * Used when user stops playback or stream completes
   */
  endCurrentQuery(): boolean {
    this.clearMessageQueue(); // Clear any queued messages
    return this.sendUIEvent({ end_current_query_stream: true });
  }
  
  /**
   * Pause WebSocket connection
   * Sends { pause_websocket: true } to server
   * Server will buffer chunks until resume
   */
  pauseConnection(): boolean {
    return this.sendUIEvent({ pause_websocket: true });
  }
  
  /**
   * Resume WebSocket connection
   * Sends { resume_websocket: true } with optional resumption token
   * @param resumptionToken - Optional token ID to resume from last position
   */
  resumeConnection(resumptionToken?: string | number): boolean {
    const event: import('./types').StormeeUIEvents = { resume_websocket: true };
    if (resumptionToken !== undefined && resumptionToken !== null) {
      event.resumption_token = resumptionToken; // Tell server where to resume from
    }
    return this.sendUIEvent(event);
  }
  
  /**
   * Send ping
   * Sends { ping: true } to server to keep connection alive
   */
  sendPing(): boolean {
    return this.sendUIEvent({ ping: true });
  }
  
  /**
   * Send acknowledgment
   * Sends { ack: message } to server to confirm receipt of chunk
   * @param message - Token ID or message to acknowledge
   */
  sendAck(message: string): boolean {
    return this.sendUIEvent({ ack: message });
  }
  
  /**
   * Reset reconnection attempts counter
   * Call this when fallback API is triggered to allow fresh retry attempts on next connection
   * Prevents being stuck at "max retries reached" after fallback recovers
   */
  resetReconnectAttempts(): void {
    if (this.reconnectAttempts > 0) {
      console.warn(`[RETRY] Resetting retry count (${this.reconnectAttempts} -> 0) for fallback recovery`);
      this.reconnectAttempts = 0;
    }
  }
  
  /**
   * Handle incoming messages
   * Routes binary data (MessagePack) and JSON messages to appropriate handlers
   */
  private handleMessage(event: MessageEvent): void {
    try {
      // Reset inactivity timer since we received data (restart 10-second countdown)
      this.resetInactivityTimer();
      
      let data: any;
      
      // Handle binary data (MessagePack - audio chunks with transcription)
      if (event.data instanceof ArrayBuffer) {
        data = new Uint8Array(event.data);
      }
      // Handle text data (JSON - session info, errors, confirmations)
      else if (typeof event.data === 'string') {
        try {
          data = JSON.parse(event.data);
        } catch {
          data = event.data; // Keep as string if not valid JSON
        }
      } else {
        data = event.data;
      }
      
      // Special handling for heartbeat/ping messages (respond with pong)
      if (typeof data === 'object' && data !== null && 'type' in data && data.type === 'ping') {
        this.send({ type: 'pong' });
        return;
      }
      
      // Call message handler
      if (this.eventHandlers.onMessage) {
        this.eventHandlers.onMessage(data);
      }
    } catch (error) {
      console.error('[WebSocketManager] Error handling message:', error);
      this.handleError(error as Error);
    }
  }
  
  /**
   * Handle errors
   */
  private handleError(error: Error | Event): void {
    this.setState(WebSocketState.ERROR);
    
    if (this.eventHandlers.onError) {
      const errorObj = error instanceof Error ? error : new Error('WebSocket error');
      this.eventHandlers.onError(errorObj);
    }
  }
  
  /**
   * Schedule reconnection attempt
   * Uses constant delay (no exponential backoff) with max attempts limit
   */
  private scheduleReconnect(): void {
    if (this.reconnectAttempts >= this.config.maxReconnectAttempts) {
      console.error('[WebSocketManager] Max reconnection attempts reached');
      if (this.eventHandlers.onReconnectFailed) {
        this.eventHandlers.onReconnectFailed(); // Trigger fallback API
      }
      return;
    }
    
    this.reconnectAttempts++; // Increment attempt counter
    this.setState(WebSocketState.RECONNECTING);
    
    // Use constant delay (no exponential backoff)
    const delay = this.config.reconnectDelay;
    
    console.warn(`[WebSocketManager] Reconnecting in ${delay}ms (attempt ${this.reconnectAttempts}/${this.config.maxReconnectAttempts})`);
    
    if (this.eventHandlers.onReconnecting) {
      this.eventHandlers.onReconnecting(this.reconnectAttempts);
    }
    
    this.reconnectTimer = setTimeout(() => {
      this.connect() // Reuse stored sessionId
        .then(() => {
          if (this.eventHandlers.onReconnected) {
            this.eventHandlers.onReconnected(); // Triggers stream resumption
          }
        })
        .catch((error) => {
          console.error('[WebSocketManager] Reconnection failed:', error);
        });
    }, delay);
  }
  
  /**
   * Clear reconnect timer
   */
  private clearReconnectTimer(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }
  
  /**
   * Clear connection timer
   */
  private clearConnectionTimer(): void {
    if (this.connectionTimer) {
      clearTimeout(this.connectionTimer);
      this.connectionTimer = null;
    }
  }
  
  /**
   * Start heartbeat mechanism (using UI event ping)
   * Sends periodic ping messages to keep connection alive
   */
  private startHeartbeat(): void {
    if (this.config.heartbeatInterval <= 0) {
      return; // Heartbeat disabled
    }
    
    this.heartbeatTimer = setInterval(() => {
      if (this.isConnected()) {
        this.sendPing(); // Use UI event ping instead of WebSocket ping frame
      }
    }, this.config.heartbeatInterval);
  }
  
  /**
   * Clear heartbeat timer
   */
  private clearHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }
  
  /**
   * Start inactivity ping timer
   * Continuously monitors for data - sends ping if no data received for 10 seconds
   * Automatically restarts after sending ping or receiving data
   */
  private startInactivityTimer(): void {
    this.clearInactivityTimer(); // Clear any existing timer
    
    this.inactivityTimer = setTimeout(() => {
      if (this.isConnected() && this.waitingForInitialResponse) {
        console.log('[WebSocketManager] No data received for 10s, sending ping');
        this.sendPing();
        // Restart timer to continue monitoring (wait another 10 seconds)
        this.startInactivityTimer();
      }
    }, INACTIVITY_PING_INTERVAL);
  }
  
  /**
   * Clear inactivity timer
   */
  private clearInactivityTimer(): void {
    if (this.inactivityTimer) {
      clearTimeout(this.inactivityTimer);
      this.inactivityTimer = null;
    }
  }
  
  /**
   * Reset inactivity timer when data is received
   * Called when data is received to restart the 10-second countdown
   */
  private resetInactivityTimer(): void {
    if (this.waitingForInitialResponse) {
      // Data received - restart the timer from 0
      this.startInactivityTimer();
    }
  }
  
  /**
   * Flush queued messages
   * Sends all messages that were queued while disconnected
   */
  private flushMessageQueue(): void {
    if (this.messageQueue.length === 0) {
      return;
    }
    
    const queue = [...this.messageQueue]; // Copy queue
    this.messageQueue = []; // Clear original
    
    for (const message of queue) {
      this.send(message); // Send each queued message
    }
  }
  
  /**
   * Set connection state
   * Only updates if state actually changed
   */
  private setState(state: WebSocketState): void {
    if (this.state === state) {
      return;
    }
    
    this.state = state;
    
    if (this.eventHandlers.onStateChange) {
      this.eventHandlers.onStateChange(state);
    }
  }
  
  /**
   * Clean up all resources
   * Removes event handlers, closes connection, clears timers and queues
   */
  destroy(): void {
    this.isManualClose = true; // Prevent auto-reconnect
    this.clearReconnectTimer();
    this.clearHeartbeat();
    this.clearInactivityTimer();
    this.clearConnectionTimer();
    
    if (this.ws) {
      // Remove event handlers to prevent memory leaks
      this.ws.onopen = null;
      this.ws.onmessage = null;
      this.ws.onerror = null;
      this.ws.onclose = null;
      
      if (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING) {
        this.ws.close();
      }
      
      this.ws = null;
    }
    
    this.messageQueue = []; // Clear message queue
    this.setState(WebSocketState.DISCONNECTED);
  }
}
