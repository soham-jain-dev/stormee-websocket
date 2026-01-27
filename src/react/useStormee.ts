/**
 * React Hook for Stormee Service
 * 
 * Provides easy integration with React components
 * Manages service lifecycle, state updates, and automatic cleanup
 * 
 * Features:
 * - Automatic service initialization and cleanup
 * - React state synchronization with service state
 * - Auto-connect and auto-disconnect options
 * - Periodic audio state polling during playback
 * - Wraps callbacks to update React state
 */

import { useState, useEffect, useCallback, useRef } from 'react';
import { StormeeService } from '../core/StormeeService';
import {
  StormeeConfig,
  StormeeState,
  WebSocketState,
  ProcessedChunk,
  StartStreamRequest,
  AudioPlaybackState,
  ControlCommand,
} from '../core/types';

// ============================================================================
// HOOK RETURN TYPE
// ============================================================================

export interface UseStormeeReturn {
  // State - React state synchronized with service state
  state: StormeeState; // Overall service state (connection, streaming, chunks, etc.)
  audioState: AudioPlaybackState; // Audio-specific state (playing, muted, volume, buffered duration)
  isConnected: boolean; // Quick access: Is WebSocket connected?
  isStreaming: boolean; // Quick access: Is actively receiving chunks?
  isInitialized: boolean; // Quick access: Is service initialized and ready?
  error: Error | null; // Latest error (if any)
  
  // Connection methods - Manage WebSocket connection
  connect: (sessionId: string) => Promise<void>; // Connect to WebSocket with session ID
  disconnect: () => void; // Disconnect from WebSocket
  
  // Streaming methods - Manage audio streaming
  startStreaming: (request: StartStreamRequest) => Promise<void>; // Start receiving audio/transcription
  stopStreaming: () => void; // Stop streaming and audio playback
  
  // Audio controls - Control audio playback
  mute: () => void; // Mute audio (volume to 0)
  unmute: () => void; // Unmute audio (restore volume)
  setVolume: (volume: number) => void; // Set volume (0.0 to 1.0)
  stopAudio: () => void; // Stop audio playback without ending stream
  
  // Control commands - Send control messages to server
  sendControl: (command: ControlCommand, params?: Record<string, any>) => void;
  
  // UI Events (Stormee-specific) - Stormee protocol commands
  endSession: () => boolean; // End entire WebSocket session
  endCurrentQuery: () => boolean; // End current query stream
  pauseConnection: () => boolean; // Pause connection (server buffers chunks)
  resumeConnection: () => boolean; // Resume connection
  sendPing: () => boolean; // Send heartbeat ping
  
  // Payload access - Get last request payload for trace/analytics
  getLastRequestPayload: () => import('../core/types').StormeeRequestPayload | null; // Get last sent payload
  
  // Service instance (for advanced usage) - Direct access to service
  service: StormeeService | null; // Access underlying service for advanced use cases
}

// ============================================================================
// HOOK OPTIONS
// ============================================================================

export interface UseStormeeOptions extends StormeeConfig {
  /** Auto-connect on mount - Automatically connects when component mounts */
  autoConnect?: boolean;
  
  /** Session ID for auto-connect - UUID to use if autoConnect is true */
  sessionId?: string;
  
  /** Auto-disconnect on unmount - Automatically disconnects and cleans up when component unmounts */
  autoDisconnect?: boolean;
}

// ============================================================================
// MAIN HOOK
// ============================================================================

/**
 * Hook for using Stormee service in React components
 * 
 * Creates and manages StormeeService instance with React integration
 * Automatically updates React state when service state changes
 * Handles initialization, connection, and cleanup
 * 
 * @param options - Configuration including websocket, audio settings, and lifecycle options
 * @returns Service interface with state and control methods
 * 
 * @example
 * ```tsx
 * function MyComponent() {
 *   const stormee = useStormee({
 *     websocket: {
 *       url: 'ws://localhost:8000/ws',
 *     },
 *     audio: {
 *       sampleRate: 24000,
 *       autoPlay: true,
 *     },
 *     autoConnect: true,
 *     sessionId: 'my-session-uuid',
 *     eventHandlers: {
 *       onTranscription: (text) => console.log('Transcription:', text),
 *       onAudioChunk: (data) => console.log('Audio chunk received'),
 *     },
 *   });
 *   
 *   return (
 *     <div>
 *       <button onClick={() => stormee.startStreaming(request)}>Start</button>
 *       <button onClick={stormee.stopStreaming}>Stop</button>
 *       <button onClick={stormee.mute}>Mute</button>
 *       <p>Status: {stormee.isConnected ? 'Connected' : 'Disconnected'}</p>
 *       <p>Transcription: {stormee.state.latestTranscription}</p>
 *     </div>
 *   );
 * }
 * ```
 */
export function useStormee(options: UseStormeeOptions): UseStormeeReturn {
  const serviceRef = useRef<StormeeService | null>(null); // Persistent service instance across renders
  const [isInitialized, setIsInitialized] = useState(false); // Whether service is ready
  const [state, setState] = useState<StormeeState>({
    connectionState: WebSocketState.DISCONNECTED,
    audioState: {
      isPlaying: false,
      isMuted: false,
      volume: options.audio?.initialVolume ?? 1.0,
      bufferedDuration: 0,
      currentTime: 0,
    },
    isStreaming: false,
    chunksReceived: 0,
    chunksProcessed: 0,
  });
  const [audioState, setAudioState] = useState<AudioPlaybackState>(state.audioState); // Separate audio state for frequent updates
  const [error, setError] = useState<Error | null>(null); // Latest error
  
  // Create service instance (only once on mount)
  useEffect(() => {
    // Create enhanced config with state update handlers
    // Wraps user callbacks to update React state after calling user callback
    const enhancedConfig: StormeeConfig = {
      ...options,
      eventHandlers: {
        ...options.eventHandlers,
        
        // Wrap original handlers with state updates
        onTranscription: (transcription, chunkNumber) => {
          if (options.eventHandlers?.onTranscription) {
            options.eventHandlers.onTranscription(transcription, chunkNumber);
          }
        },
        
        onAudioChunk: (audioData, chunkNumber) => {
          if (options.eventHandlers?.onAudioChunk) {
            options.eventHandlers.onAudioChunk(audioData, chunkNumber);
          }
        },
        
        onChunkProcessed: (chunk: ProcessedChunk) => {
          // Update state after each chunk (triggers re-render with latest data)
          if (serviceRef.current) {
            setState(serviceRef.current.getState());
            setAudioState(serviceRef.current.getAudioState());
          }
          
          if (options.eventHandlers?.onChunkProcessed) {
            options.eventHandlers.onChunkProcessed(chunk);
          }
        },
        
        onStreamEnd: () => {
          // Update state when stream ends
          if (serviceRef.current) {
            setState(serviceRef.current.getState());
            setAudioState(serviceRef.current.getAudioState());
          }
          
          if (options.eventHandlers?.onStreamEnd) {
            options.eventHandlers.onStreamEnd();
          }
        },
        
        onError: (err) => {
          setError(err); // Update error state
          
          if (options.eventHandlers?.onError) {
            options.eventHandlers.onError(err);
          }
        },
        
        onReconnectFailed: () => {
          if (options.eventHandlers?.onReconnectFailed) {
            options.eventHandlers.onReconnectFailed();
          }
        },
        
        onStateChange: (wsState) => {
          // Update state when connection state changes
          if (serviceRef.current) {
            setState(serviceRef.current.getState());
          }
          
          if (options.eventHandlers?.onStateChange) {
            options.eventHandlers.onStateChange(wsState);
          }
        },
      },
    };
    
    // Create service
    const service = new StormeeService(enhancedConfig);
    console.log('wss 222', service );
    serviceRef.current = service;
    
    // Initialize service (loads Opus decoder)
    service.initialize()
      .then(() => {
        setIsInitialized(true);
        setState(service.getState());
        setAudioState(service.getAudioState());
        
        // ✅ FIX: Auto-connect AFTER initialization completes
        if (options.autoConnect && options.sessionId) {
          return service.connect(options.sessionId);
        }
      })
      .catch((err) => {
        console.error('Failed to initialize or auto-connect Stormee service:', err);
        setError(err);
      });
    
    // Cleanup on unmount
    return () => {
      if (options.autoDisconnect !== false) {
        service.dispose(); // Cleanup resources
      }
    };
  }, []); // Empty deps - only create once
  
  // Poll audio state periodically when playing (for real-time buffered duration updates)
  useEffect(() => {
    if (!state.audioState.isPlaying) {
      return;
    }
    
    const interval = setInterval(() => {
      if (serviceRef.current) {
        setAudioState(serviceRef.current.getAudioState());
      }
    }, 100); // Update every 100ms
    
    return () => clearInterval(interval);
  }, [state.audioState.isPlaying]);
  
  // ============================================================================
  // CONNECTION METHODS
  // ============================================================================
  
  const connect = useCallback(async (sessionId: string) => {
    if (!serviceRef.current) {
      throw new Error('Service not initialized');
    }
    
    try {
      await serviceRef.current.connect(sessionId);
      setState(serviceRef.current.getState());
    } catch (err) {
      setError(err as Error);
      throw err;
    }
  }, []);
  
  const disconnect = useCallback(() => {
    if (!serviceRef.current) {
      return;
    }
    
    serviceRef.current.disconnect();
    setState(serviceRef.current.getState());
    setAudioState(serviceRef.current.getAudioState());
  }, []);
  
  // ============================================================================
  // STREAMING METHODS
  // ============================================================================
  
  const startStreaming = useCallback(async (request: StartStreamRequest) => {
    if (!serviceRef.current) {
      throw new Error('Service not initialized');
    }
    
    try {
      await serviceRef.current.startStreaming(request);
      setState(serviceRef.current.getState());
    } catch (err) {
      setError(err as Error);
      throw err;
    }
  }, []);
  
  const stopStreaming = useCallback(() => {
    if (!serviceRef.current) {
      return;
    }
    
    serviceRef.current.stopStreaming();
    setState(serviceRef.current.getState());
    setAudioState(serviceRef.current.getAudioState());
  }, []);
  
  // ============================================================================
  // AUDIO CONTROLS
  // ============================================================================
  
  const mute = useCallback(() => {
    if (!serviceRef.current) {
      return;
    }
    
    serviceRef.current.mute();
    setState(serviceRef.current.getState());
    setAudioState(serviceRef.current.getAudioState());
  }, []);
  
  const unmute = useCallback(() => {
    if (!serviceRef.current) {
      return;
    }
    
    serviceRef.current.unmute();
    setState(serviceRef.current.getState());
    setAudioState(serviceRef.current.getAudioState());
  }, []);
  
  const setVolume = useCallback((volume: number) => {
    if (!serviceRef.current) {
      return;
    }
    
    serviceRef.current.setVolume(volume);
    setState(serviceRef.current.getState());
    setAudioState(serviceRef.current.getAudioState());
  }, []);
  
  const stopAudio = useCallback(() => {
    if (!serviceRef.current) {
      return;
    }
    
    serviceRef.current.stopAudio();
    setState(serviceRef.current.getState());
    setAudioState(serviceRef.current.getAudioState());
  }, []);
  
  // ============================================================================
  // CONTROL COMMANDS
  // ============================================================================
  
  const sendControl = useCallback((command: ControlCommand, params?: Record<string, any>) => {
    if (!serviceRef.current) {
      return;
    }
    
    serviceRef.current.sendControl(command, params);
  }, []);
  
  // ============================================================================
  // UI EVENTS (Stormee-specific)
  // ============================================================================
  
  const endSession = useCallback(() => {
    if (!serviceRef.current) {
      return false;
    }
    
    const success = serviceRef.current.endSession();
    if (success) {
      setState(serviceRef.current.getState());
    }
    return success;
  }, []);
  
  const endCurrentQuery = useCallback(() => {
    if (!serviceRef.current) {
      return false;
    }
    
    const success = serviceRef.current.endCurrentQuery();
    if (success) {
      setState(serviceRef.current.getState());
      setAudioState(serviceRef.current.getAudioState());
    }
    return success;
  }, []);
  
  const pauseConnection = useCallback(() => {
    if (!serviceRef.current) {
      return false;
    }
    
    return serviceRef.current.pauseConnection();
  }, []);
  
  const resumeConnection = useCallback(() => {
    if (!serviceRef.current) {
      return false;
    }
    
    return serviceRef.current.resumeConnection();
  }, []);
  
  const sendPing = useCallback(() => {
    if (!serviceRef.current) {
      return false;
    }
    
    return serviceRef.current.sendPing();
  }, []);
  
  // ============================================================================
  // PAYLOAD ACCESS
  // ============================================================================
  
  const getLastRequestPayload = useCallback(() => {
    if (!serviceRef.current) {
      return null;
    }
    
    return serviceRef.current.getLastRequestPayload();
  }, []);
  
  // ============================================================================
  // RETURN
  // ============================================================================
  
  return {
    // State
    state,
    audioState,
    isConnected: serviceRef.current?.isConnected() ?? false,
    isStreaming: state.isStreaming,
    isInitialized,
    error,
    
    // Connection methods
    connect,
    disconnect,
    
    // Streaming methods
    startStreaming,
    stopStreaming,
    
    // Audio controls
    mute,
    unmute,
    setVolume,
    stopAudio,
    
    // Control commands
    sendControl,
    
    // UI Events (Stormee-specific)
    endSession,
    endCurrentQuery,
    pauseConnection,
    resumeConnection,
    sendPing,
    
    // Payload access
    getLastRequestPayload,
    
    // Service instance
    service: serviceRef.current,
  };
}
