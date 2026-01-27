/**
 * VS Code Extension Adapter for Stormee WebSocket
 * 
 * Provides VS Code-specific utilities:
 * - Webview messaging
 * - Extension context integration
 * - State persistence
 * - Command registration
 */

import { StormeeService } from '../core/StormeeService';
import type { StormeeConfig, StormeeState } from '../core/types';

export interface VSCodeAdapterConfig extends StormeeConfig {
  /** VS Code extension context (if running in extension host) */
  extensionContext?: any;
  
  /** Webview for messaging (if running in webview) */
  webview?: any;
  
  /** Enable state persistence in VS Code globalState */
  persistState?: boolean;
}

export interface VSCodeAdapterEvents {
  /** Called when state should be synced to webview */
  onStateSyncToWebview?: (state: StormeeState) => void;
  
  /** Called when receiving message from webview */
  onWebviewMessage?: (message: any) => void;
}

/**
 * VS Code Extension Adapter
 * 
 * Wraps StormeeService with VS Code-specific functionality
 */
export class StormeeVSCodeAdapter {
  private service: StormeeService;
  private config: VSCodeAdapterConfig;
  private events: VSCodeAdapterEvents;
  
  constructor(config: VSCodeAdapterConfig, events: VSCodeAdapterEvents = {}) {
    this.config = config;
    this.events = events;
    
    // Create service with VS Code-aware event handlers
    this.service = new StormeeService({
      ...config,
      eventHandlers: {
        ...config.eventHandlers,
        onStateChange: (state) => {
          // Sync state to webview if available
          if (this.events.onStateSyncToWebview) {
            this.events.onStateSyncToWebview(this.service.getState());
          }
          
          // Persist state if enabled
          if (this.config.persistState && this.config.extensionContext) {
            this.persistState();
          }
          
          // Call user handler
          config.eventHandlers?.onStateChange?.(state);
        },
      },
    });
  }
  
  /**
   * Initialize the service
   */
  async initialize(): Promise<void> {
    await this.service.initialize();
    
    // Restore persisted state if available
    if (this.config.persistState && this.config.extensionContext) {
      await this.restoreState();
    }
  }
  
  /**
   * Get the underlying StormeeService instance
   */
  getService(): StormeeService {
    return this.service;
  }
  
  /**
   * Send message to webview
   */
  postMessageToWebview(message: any): void {
    if (this.config.webview) {
      this.config.webview.postMessage(message);
    }
  }
  
  /**
   * Handle message from webview
   */
  handleWebviewMessage(message: any): void {
    if (this.events.onWebviewMessage) {
      this.events.onWebviewMessage(message);
    }
    
    // Handle common message types
    switch (message.type) {
      case 'connect':
        this.service.connect(message.sessionId);
        break;
      case 'disconnect':
        this.service.disconnect();
        break;
      case 'startStreaming':
        this.service.startStreaming(message.request);
        break;
      case 'stopStreaming':
        this.service.stopStreaming();
        break;
      case 'setVolume':
        this.service.setVolume(message.volume);
        break;
      case 'toggleMute':
        // Toggle between mute and unmute
        if (this.service.getAudioState().isMuted) {
          this.service.unmute();
        } else {
          this.service.mute();
        }
        break;
      case 'mute':
        this.service.mute();
        break;
      case 'unmute':
        this.service.unmute();
        break;
    }
  }
  
  /**
   * Persist state to VS Code globalState
   */
  private async persistState(): Promise<void> {
    if (!this.config.extensionContext) return;
    
    const state = this.service.getState();
    await this.config.extensionContext.globalState.update('stormee:state', {
      sessionId: state.sessionId,
      volume: state.audioState.volume,
      isMuted: state.audioState.isMuted,
    });
  }
  
  /**
   * Restore state from VS Code globalState
   */
  private async restoreState(): Promise<void> {
    if (!this.config.extensionContext) return;
    
    const savedState = this.config.extensionContext.globalState.get('stormee:state');
    if (savedState && typeof savedState === 'object') {
      const state = savedState as any;
      
      // Restore volume and mute state
      if (typeof state.volume === 'number') {
        this.service.setVolume(state.volume);
      }
      if (state.isMuted) {
        this.service.mute();
      }
    }
  }
  
  /**
   * Dispose and cleanup
   */
  dispose(): void {
    this.service.disconnect();
  }
}
