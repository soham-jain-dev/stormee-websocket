/**
 * MessagePack + Opus Audio Decoder & Player
 * 
 * Handles:
 * - Decoding MessagePack data chunks
 * - Decoding Opus audio frames to PCM16
 * - Playing audio in the browser
 * - Mute/unmute controls
 * - Stop controls  
 * - Handling transcription
 */

import { decodeMultiStream } from '@msgpack/msgpack';
import { OpusDecoder } from 'opus-decoder';
import type { MessagePackChunk, ProcessedChunk, AudioConfig } from './types';

// ============================================================================
// OPUS DECODER SINGLETON
// ============================================================================

/**
 * Singleton Opus decoder instance
 * Reusing the same decoder across chunks improves performance
 * Handles initialization, decoding, and cleanup of Opus decoder
 */
class OpusDecoderSingleton {
  private static instance: OpusDecoderSingleton; // Singleton instance
  private decoder: any = null; // Opus decoder instance (from opus-decoder library)
  private initializationAttempted = false; // Whether initialization was attempted (prevents multiple attempts)
  private initializationError: Error | null = null; // Stored error if initialization failed
  
  private constructor() {}
  
  static getInstance(): OpusDecoderSingleton {
    if (!OpusDecoderSingleton.instance) {
      OpusDecoderSingleton.instance = new OpusDecoderSingleton();
    }
    return OpusDecoderSingleton.instance;
  }
  
  /**
   * Initialize the Opus decoder with specified audio parameters
   */
  async initialize(sampleRate: number = 24000, channels: number = 1): Promise<void> {
    if (this.initializationError) {
      throw new Error(`Opus decoder previously failed: ${this.initializationError.message}`);
    }
    
    if (!this.decoder && !this.initializationAttempted) {
      this.initializationAttempted = true;
      try {
        this.decoder = new OpusDecoder({
          sampleRate: sampleRate as any,
          channels: channels as any,
          streamCount: 1,
        });
        
        await this.decoder.ready;
      } catch (error) {
        this.initializationError = error as Error;
        console.error('[OpusDecoder] Initialization failed:', error);
        throw error;
      }
    }
  }
  
  /**
   * Decode a single Opus frame to Float32Array PCM
   */
  async decodeFrame(opusData: Uint8Array): Promise<Float32Array> {
    if (!this.decoder) {
      throw new Error('Decoder not initialized. Call initialize() first.');
    }
    
    if (!opusData || opusData.length === 0) {
      return new Float32Array(0);
    }
    
    try {
      const decodedData = await this.decoder.decodeFrame(opusData);
      
      if (!decodedData || !decodedData.channelData || decodedData.channelData.length === 0) {
        return new Float32Array(0);
      }
      
      // Return the first channel (mono audio)
      return decodedData.channelData[0];
    } catch (error) {
      console.error('[OpusDecoder] Frame decode error:', error);
      return new Float32Array(0);
    }
  }
  
  /**
   * Clean up decoder resources
   */
  async dispose(): Promise<void> {
    if (this.decoder) {
      await this.decoder.free();
      this.decoder = null;
      this.initializationAttempted = false;
      console.log('[OpusDecoder] Disposed');
    }
  }
}

// ============================================================================
// AUDIO UTILITIES
// ============================================================================

/**
 * Convert Float32 PCM audio [-1.0, 1.0] to Int16 PCM [-32768, 32767]
 */
export function float32ToPCM16(float32Array: Float32Array): Uint8Array {
  const pcm16 = new Int16Array(float32Array.length);
  
  for (let i = 0; i < float32Array.length; i++) {
    const sample = Math.max(-1, Math.min(1, float32Array[i]));
    pcm16[i] = Math.round(sample * 32767);
  }
  
  return new Uint8Array(pcm16.buffer);
}

/**
 * Concatenate multiple PCM audio chunks into a single buffer
 */
export function concatenatePCMChunks(chunks: Uint8Array[]): Uint8Array {
  if (chunks.length === 0) {
    return new Uint8Array(0);
  }
  
  if (chunks.length === 1) {
    return chunks[0];
  }
  
  let totalLength = 0;
  for (const chunk of chunks) {
    totalLength += chunk.length;
  }
  
  const result = new Uint8Array(totalLength);
  let offset = 0;
  
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.length;
  }
  
  return result;
}

/**
 * Calculate audio duration from PCM byte length
 */
export function calculateAudioDuration(
  pcmByteLength: number,
  sampleRate: number = 24000,
  channels: number = 1,
  bitsPerSample: number = 16
): number {
  const bytesPerSample = bitsPerSample / 8;
  const bytesPerSecond = sampleRate * channels * bytesPerSample;
  return pcmByteLength / bytesPerSecond;
}

// ============================================================================
// AUDIO PLAYER
// ============================================================================

/**
 * Audio player for PCM16 audio with mute/unmute and stop controls
 * Manages audio queue, playback, and stream completion detection
 */
export class AudioPlayer {
  private audioContext: AudioContext; // Web Audio API context for audio playback
  private gainNode: GainNode; // Volume control node (used for mute/unmute and volume)
  private sampleRate: number; // Audio sample rate (e.g., 24000 Hz)
  private channels: number; // Number of audio channels (1 for mono, 2 for stereo)
  private audioQueue: AudioBufferSourceNode[] = []; // Queue of audio chunks being played
  private nextStartTime = 0; // Scheduled start time for next audio chunk (in AudioContext time)
  private _isMuted = false; // Whether audio is currently muted
  private _volume = 1.0; // Current volume level (0.0 to 1.0)
  private streamEnded = false; // Whether the stream has ended (no more chunks coming from server)
  private playbackCompleteCallbackFired = false; // Prevent multiple callback invocations
  private onPlaybackComplete?: () => void; // Callback when all audio finishes playing
  private debug: boolean; // Enable debug logging
  
  constructor(sampleRate: number = 24000, channels: number = 1, debug: boolean = false) {
    this.audioContext = new AudioContext({ sampleRate });
    this.sampleRate = sampleRate;
    this.channels = channels;
    this.debug = debug;
    
    // Create gain node for volume control (connected to audio output)
    this.gainNode = this.audioContext.createGain();
    this.gainNode.connect(this.audioContext.destination);
    this.gainNode.gain.value = 1.0; // Full volume by default
    
    this.nextStartTime = this.audioContext.currentTime; // Initialize to current time
  }
  
  /**
   * Set callback for when all audio playback completes
   * Called when queue is empty AND stream has ended
   */
  setPlaybackCompleteCallback(callback: () => void): void {
    this.onPlaybackComplete = callback;
  }
  
  /**
   * Mark that the stream has ended (no more chunks coming)
   * Triggers completion check to see if playback is done
   */
  markStreamEnded(): void {
    if (this.debug) {
      console.log('[QUEUE] Stream marked as ended:', {
        queueLength: this.audioQueue.length,
        bufferedDuration: this.getBufferedDuration().toFixed(3) + 's',
      });
    }
    this.streamEnded = true;
    this.checkPlaybackComplete();
  }
  
  /**
   * Reset stream state for new stream
   * Clears streamEnded flag and callback fired flag
   */
  resetStreamState(): void {
    if (this.debug) {
      console.log('[QUEUE] Resetting stream state:', {
        wasStreamEnded: this.streamEnded,
        queueLength: this.audioQueue.length,
        wasCallbackFired: this.playbackCompleteCallbackFired,
      });
    }
    this.streamEnded = false;
    this.playbackCompleteCallbackFired = false; // Reset for new stream
  }
  
  /**
   * Check if playback is complete and trigger callback
   * Only fires callback once per stream when queue is empty AND stream ended
   */
  private checkPlaybackComplete(): void {
    if (this.debug) {
      console.log('[QUEUE] Checking playback complete:', {
        streamEnded: this.streamEnded,
        queueLength: this.audioQueue.length,
        hasCallback: !!this.onPlaybackComplete,
        callbackFired: this.playbackCompleteCallbackFired,
      });
    }
    
    // Only fire callback once per stream
    if (this.streamEnded && this.audioQueue.length === 0 && this.onPlaybackComplete && !this.playbackCompleteCallbackFired) {
      if (this.debug) {
        console.log('[QUEUE] Playback complete - triggering callback (ONCE)');
      }
      this.playbackCompleteCallbackFired = true;
      this.onPlaybackComplete();
    }
  }
  
  /**
   * Play PCM16 audio data
   * Converts PCM16 to AudioBuffer and queues for seamless playback
   * @param pcm16Data - PCM16 encoded audio data (Int16 samples as Uint8Array)
   */
  play(pcm16Data: Uint8Array): void {
    if (!pcm16Data || pcm16Data.length === 0) {
      if (this.debug) {
        console.warn('[QUEUE] Attempted to play empty audio data');
      }
      return;
    }
    
    // Convert PCM16 (Int16) to Float32 for Web Audio API
    const int16Array = new Int16Array(
      pcm16Data.buffer,
      pcm16Data.byteOffset,
      pcm16Data.byteLength / 2 // Divide by 2 because Int16 is 2 bytes
    );
    
    const float32Array = new Float32Array(int16Array.length);
    for (let i = 0; i < int16Array.length; i++) {
      float32Array[i] = int16Array[i] / 32768.0; // Normalize to -1.0 to 1.0
    }
    
    // Create AudioBuffer from Float32 samples
    const audioBuffer = this.audioContext.createBuffer(
      this.channels,
      float32Array.length,
      this.sampleRate
    );
    
    audioBuffer.getChannelData(0).set(float32Array); // Set mono channel data
    
    // Create source node and connect to gain node
    const source = this.audioContext.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(this.gainNode);
    
    const now = this.audioContext.currentTime;
    const startTime = Math.max(now, this.nextStartTime); // Start at next scheduled time or now
    const duration = audioBuffer.duration;
    
    if (this.debug) {
      console.log('[QUEUE] Adding audio to queue:', {
        queueLengthBefore: this.audioQueue.length,
        audioDataSize: pcm16Data.length,
        audioDuration: duration.toFixed(3) + 's',
        startTime: startTime.toFixed(3) + 's',
        currentTime: now.toFixed(3) + 's',
        nextStartTime: this.nextStartTime.toFixed(3) + 's',
        bufferedDuration: (this.nextStartTime - now).toFixed(3) + 's',
      });
    }
    
    source.start(startTime); // Schedule audio to start playing
    
    this.nextStartTime = startTime + audioBuffer.duration; // Update next start time for seamless playback
    
    // Set up onended callback to remove from queue and check completion
    source.onended = () => {
      const index = this.audioQueue.indexOf(source);
      if (this.debug) {
        console.log('[QUEUE] Audio chunk finished playing:', {
          queueLengthBefore: this.audioQueue.length,
          chunkIndex: index,
          remainingDuration: (this.nextStartTime - this.audioContext.currentTime).toFixed(3) + 's',
        });
      }
      
      if (index > -1) {
        this.audioQueue.splice(index, 1); // Remove from queue
        
        if (this.debug) {
          console.log('[QUEUE] Removed chunk from queue:', {
            queueLengthAfter: this.audioQueue.length,
          });
        }
      }
      // Check if all audio has finished playing (queue empty + stream ended)
      this.checkPlaybackComplete();
    };
    
    this.audioQueue.push(source); // Add to queue for tracking
    
    if (this.debug) {
      console.log('[QUEUE] Chunk added to queue:', {
        queueLengthAfter: this.audioQueue.length,
        totalBufferedDuration: (this.nextStartTime - now).toFixed(3) + 's',
      });
    }
  }
  
  /**
   * Mute audio playback
   */
  mute(): void {
    this.gainNode.gain.value = 0;
    this._isMuted = true;
  }
  
  /**
   * Unmute audio playback
   */
  unmute(): void {
    this.gainNode.gain.value = this._volume;
    this._isMuted = false;
  }
  
  /**
   * Check if audio is muted
   */
  isMuted(): boolean {
    return this._isMuted;
  }
  
  /**
   * Set volume (0-1)
   */
  setVolume(volume: number): void {
    this._volume = Math.max(0, Math.min(1, volume));
    if (!this._isMuted) {
      this.gainNode.gain.value = this._volume;
    }
  }
  
  /**
   * Get current volume
   */
  getVolume(): number {
    return this._volume;
  }
  
  /**
   * Check if audio is currently playing
   */
  isPlaying(): boolean {
    return this.audioQueue.length > 0;
  }
  
  /**
   * Get buffered duration
   */
  getBufferedDuration(): number {
    return Math.max(0, this.nextStartTime - this.audioContext.currentTime);
  }
  
  /**
   * Stop all playback and clear queue
   * Stops all currently playing and queued audio chunks
   */
  stop(): void {
    const queueLengthBefore = this.audioQueue.length;
    const bufferedDurationBefore = this.getBufferedDuration();
    
    if (this.debug) {
      console.log('[QUEUE] Stopping all audio playback:', {
        queueLength: queueLengthBefore,
        bufferedDuration: bufferedDurationBefore.toFixed(3) + 's',
        currentTime: this.audioContext.currentTime.toFixed(3) + 's',
        nextStartTime: this.nextStartTime.toFixed(3) + 's',
      });
    }
    
    // Stop each audio source in the queue
    this.audioQueue.forEach((source, index) => {
      try {
        source.stop(); // Stop playback immediately
        if (this.debug) {
          console.log(`  [QUEUE] Stopped chunk ${index + 1}/${queueLengthBefore}`);
        }
      } catch (e) {
        // Ignore if already stopped (can happen if audio already finished naturally)
        if (this.debug) {
          console.log(`  [QUEUE] Chunk ${index + 1} already stopped`);
        }
      }
    });
    
    this.audioQueue = []; // Clear the queue
    this.nextStartTime = this.audioContext.currentTime; // Reset next start time to now
    
    if (this.debug) {
      console.log('[QUEUE] All audio stopped and queue cleared');
    }
  }
  
  /**
   * Close the audio context
   */
  async close(): Promise<void> {
    this.stop();
    await this.audioContext.close();
  }
}

// ============================================================================
// MAIN PROCESSOR CLASS
// ============================================================================

/**
 * Main processor for MessagePack + Opus audio
 * Coordinates MessagePack decoding, Opus audio decoding, and audio playback
 */
export class MsgPackOpusProcessor {
  private opusDecoder: OpusDecoderSingleton; // Singleton Opus decoder instance
  private audioPlayer: AudioPlayer; // Audio playback manager
  private isInitialized = false; // Whether Opus decoder is ready
  private sampleRate: number; // Audio sample rate (e.g., 24000 Hz)
  private channels: number; // Number of audio channels (1 for mono)
  private debug: boolean; // Enable debug logging
  private lastTokenId: string | number | null = null; // Store last received token ID (for resumption)
  
  constructor(config?: AudioConfig, debug: boolean = false) {
    this.sampleRate = config?.sampleRate || 24000;
    this.channels = config?.channels || 1;
    this.debug = debug;
    this.opusDecoder = OpusDecoderSingleton.getInstance();
    this.audioPlayer = new AudioPlayer(this.sampleRate, this.channels, debug);
    
    if (config?.initialVolume !== undefined) {
      this.audioPlayer.setVolume(config.initialVolume);
    }
  }
  
  /**
   * Initialize the processor
   */
  async initialize(): Promise<void> {
    if (this.isInitialized) {
      return;
    }
    
    try {
      await this.opusDecoder.initialize(this.sampleRate, this.channels);
      this.isInitialized = true;
      if (this.debug) {
        console.log('[MsgPackOpusProcessor] Initialized');
      }
    } catch (error) {
      console.error('[MsgPackOpusProcessor] Initialization failed:', error);
      throw error;
    }
  }
  
  /**
   * Process MessagePack data and extract audio + transcription
   * Decodes MessagePack format: [token_id, chunk_data]
   * Returns ProcessedChunk with decoded audio (PCM16), transcription, metadata
   */
  async processMsgPackData(msgpackData: Uint8Array | ArrayBuffer): Promise<ProcessedChunk> {
    if (!this.isInitialized) {
      await this.initialize(); // Auto-initialize if needed
    }
    
    try {
      const uint8Data = msgpackData instanceof ArrayBuffer 
        ? new Uint8Array(msgpackData) 
        : msgpackData;
      
      // Create readable stream for MessagePack decoder
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(uint8Data);
          controller.close();
        }
      });
      
      const results: ProcessedChunk[] = [];
      let tokenId: string | number | null = null;
      
      // Decode MessagePack data (can contain multiple chunks)
      for await (const decoded of decodeMultiStream(stream)) {
        // Backend sends data as array: [token_id, chunk_data]
        if (Array.isArray(decoded) && decoded.length >= 2) {
          // Extract token_id from first element
          const tokenIdRaw = decoded[0];
          if (tokenIdRaw instanceof Uint8Array) {
            // Convert Uint8Array to string
            const textDecoder = new TextDecoder('utf-8');
            tokenId = textDecoder.decode(tokenIdRaw);
          } else {
            tokenId = tokenIdRaw as string | number;
          }
          
          // Store the latest token ID for resumption
          this.lastTokenId = tokenId;
          
          // Extract chunk data from second element
          const chunk = decoded[1] as MessagePackChunk;
          
          if (this.debug) {
            console.log('[MsgPackOpusProcessor] Decoded chunk:', {
              tokenId: tokenId,
              chunkNumber: chunk.chunk_number,
              hasAudio: !!chunk.audio_data,
              hasTranscription: !!chunk.transcription,
              isEnd: chunk.isEnd,
            });
          }
          
          let audioData: Uint8Array | undefined;
          if (chunk.audio_data) {
            audioData = await this.decodeOpusAudio(chunk.audio_data); // Decode Opus to PCM16
            if (this.debug && audioData.length > 0) {
              console.log(`[MsgPackOpusProcessor] Decoded audio: ${audioData.length} bytes`);
            }
          }
          
          // Build ProcessedChunk with decoded data
          results.push({
            tokenId: tokenId ?? undefined,
            audioData,
            transcription: chunk.transcription,
            chunkNumber: chunk.chunk_number,
            isEnd: chunk.isEnd, // Server signals stream end
            header_message: chunk.header_message, // Special messages (mongo_db_id, thinking_message, etc.)
            custom_content: chunk.custom_content, // Custom content for watch_me_work
            error: chunk.error,
            resumptionToken: chunk.resumption_token, // Legacy resumption token
            metadata: chunk.metadata,
          });
        }
      }
      
      // Return empty chunk if no data
      if (results.length === 0) {
        return { tokenId: tokenId ?? undefined };
      }
      
      // Return single chunk as-is
      if (results.length === 1) {
        return results[0];
      }
      
      // Combine multiple chunks into one
      return this.combineChunks(results, tokenId ?? undefined);
      
    } catch (error) {
      console.error('[MsgPackOpusProcessor] MessagePack processing error:', error);
      throw error;
    }
  }
  
  /**
   * Decode Opus audio data
   * Handles both single Opus frame and array of Opus frames
   * @returns PCM16 encoded audio data (ready for Web Audio API)
   */
  private async decodeOpusAudio(audioData: Uint8Array | Uint8Array[]): Promise<Uint8Array> {
    try {
      // Handle array of Opus frames (multiple frames in one chunk)
      if (Array.isArray(audioData)) {
        const decodedFrames: Uint8Array[] = [];
        
        for (const opusFrame of audioData) {
          if (opusFrame instanceof Uint8Array && opusFrame.length > 0) {
            const pcmFloat32 = await this.opusDecoder.decodeFrame(opusFrame); // Decode to Float32
            
            if (pcmFloat32.length > 0) {
              const pcm16 = float32ToPCM16(pcmFloat32); // Convert to PCM16
              decodedFrames.push(pcm16);
            }
          }
        }
        
        return concatenatePCMChunks(decodedFrames); // Combine all frames
      }
      // Handle single Opus frame
      else if (audioData instanceof Uint8Array) {
        const pcmFloat32 = await this.opusDecoder.decodeFrame(audioData);
        return float32ToPCM16(pcmFloat32);
      }
      
      return new Uint8Array(0); // Empty audio
    } catch (error) {
      console.error('[MsgPackOpusProcessor] Opus decode error:', error);
      return new Uint8Array(0);
    }
  }
  
  /**
   * Combine multiple processed chunks
   * Merges audio, transcription, and metadata from multiple chunks
   */
  private combineChunks(chunks: ProcessedChunk[], tokenId?: string | number): ProcessedChunk {
    const audioChunks: Uint8Array[] = [];
    let lastTranscription = '';
    let lastChunkNumber: number | undefined;
    let isEnd = false;
    let lastHeaderMessage: string | undefined;
    let lastCustomContent: Record<string, string> | undefined;
    let lastError: string | undefined;
    let lastResumptionToken: string | undefined;
    const metadata: Record<string, any> = {};
    
    // Collect data from all chunks (use last values for most fields)
    for (const chunk of chunks) {
      if (chunk.audioData) audioChunks.push(chunk.audioData);
      if (chunk.transcription) lastTranscription = chunk.transcription;
      if (chunk.chunkNumber !== undefined) lastChunkNumber = chunk.chunkNumber;
      if (chunk.isEnd) isEnd = true; // If any chunk signals end, mark as end
      if (chunk.header_message) lastHeaderMessage = chunk.header_message;
      if (chunk.custom_content) lastCustomContent = chunk.custom_content;
      if (chunk.error) lastError = chunk.error;
      if (chunk.resumptionToken) lastResumptionToken = chunk.resumptionToken;
      if (chunk.metadata) Object.assign(metadata, chunk.metadata);
    }
    
    return {
      tokenId,
      audioData: audioChunks.length > 0 ? concatenatePCMChunks(audioChunks) : undefined,
      transcription: lastTranscription || undefined,
      chunkNumber: lastChunkNumber,
      isEnd,
      header_message: lastHeaderMessage,
      custom_content: lastCustomContent,
      error: lastError,
      resumptionToken: lastResumptionToken,
      metadata: Object.keys(metadata).length > 0 ? metadata : undefined,
    };
  }
  
  /**
   * Play PCM16 audio data
   * Queues audio for playback (auto-plays if autoPlay enabled)
   */
  playAudio(pcm16Data?: Uint8Array): void {
    if (!pcm16Data || pcm16Data.length === 0) {
      if (this.debug) {
        console.warn('[MsgPackOpusProcessor] No audio data to play');
      }
      return;
    }
    this.audioPlayer.play(pcm16Data);
  }
  
  /**
   * Mute audio
   */
  mute(): void {
    this.audioPlayer.mute();
    if (this.debug) {
      console.log('[MsgPackOpusProcessor] Audio muted');
    }
  }
  
  /**
   * Unmute audio
   */
  unmute(): void {
    this.audioPlayer.unmute();
    if (this.debug) {
      console.log('[MsgPackOpusProcessor] Audio unmuted');
    }
  }
  
  /**
   * Set volume
   * @param volume - Volume level (0.0 to 1.0)
   */
  setVolume(volume: number): void {
    this.audioPlayer.setVolume(volume);
  }
  
  /**
   * Get volume
   * @returns Current volume level (0.0 to 1.0)
   */
  getVolume(): number {
    return this.audioPlayer.getVolume();
  }
  
  /**
   * Check if muted
   * @returns true if audio is muted, false otherwise
   */
  isMuted(): boolean {
    return this.audioPlayer.isMuted();
  }
  
  /**
   * Check if playing
   * @returns true if audio is currently playing (queue not empty)
   */
  isPlaying(): boolean {
    return this.audioPlayer.isPlaying();
  }
  
  /**
   * Get buffered duration
   * @returns How many seconds of audio are buffered and ready to play
   */
  getBufferedDuration(): number {
    return this.audioPlayer.getBufferedDuration();
  }
  
  /**
   * Set callback for when all audio playback completes
   * @param callback - Function called when queue is empty AND stream has ended
   */
  setPlaybackCompleteCallback(callback: () => void): void {
    this.audioPlayer.setPlaybackCompleteCallback(callback);
  }
  
  /**
   * Mark that the stream has ended (no more chunks coming)
   * Triggers completion check - if queue is also empty, fires completion callback
   */
  markStreamEnded(): void {
    this.audioPlayer.markStreamEnded();
    if (this.debug) {
      console.log('[MsgPackOpusProcessor] Stream marked as ended');
    }
  }
  
  /**
   * Reset stream state for new stream
   */
  resetStreamState(): void {
    this.audioPlayer.resetStreamState();
    if (this.debug) {
      console.log('[MsgPackOpusProcessor] Stream state reset');
    }
  }
  
  /**
   * Stop playback
   */
  stop(): void {
    this.audioPlayer.stop();
    if (this.debug) {
      console.log('[MsgPackOpusProcessor] Audio stopped');
    }
  }
  
  /**
   * Get the last received token ID for resumption
   * Used to resume stream from last received chunk after reconnection
   */
  getLastTokenId(): string | number | null {
    return this.lastTokenId;
  }
  
  /**
   * Clear the stored token ID
   * Called when starting a new stream
   */
  clearLastTokenId(): void {
    this.lastTokenId = null;
  }
  
  /**
   * Clean up resources
   * Closes audio context and disposes Opus decoder
   */
  async dispose(): Promise<void> {
    await this.audioPlayer.close();
    await this.opusDecoder.dispose();
    this.isInitialized = false;
    if (this.debug) {
      console.log('[MsgPackOpusProcessor] Disposed');
    }
  }
}
