import { useState, useRef, useCallback, useEffect } from 'react';

export interface AudioRecorderConfig {
  sampleRate?: number;
  numberOfAudioChannels?: number;
}

export interface UseAudioRecorderReturn {
  isRecording: boolean;
  isSupported: boolean;
  startRecording: () => Promise<void>;
  stopRecording: () => Promise<Blob | null>;
  error: string | null;
  browserInfo: {
    browser: string;
    supportedMimeTypes: string[];
    recommendedMimeType: string;
    isFallback: boolean;
  };
}

function writeString(view: DataView, offset: number, value: string) {
  for (let i = 0; i < value.length; i++) {
    view.setUint8(offset + i, value.charCodeAt(i));
  }
}

function floatTo16BitPCM(output: DataView, offset: number, input: Float32Array) {
  for (let i = 0; i < input.length; i++, offset += 2) {
    const s = Math.max(-1, Math.min(1, input[i] ?? 0));
    output.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
}

function encodeWAV(samples: Float32Array, sampleRate: number): Blob {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);

  writeString(view, 0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
  writeString(view, 8, 'WAVE');
  writeString(view, 12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeString(view, 36, 'data');
  view.setUint32(40, samples.length * 2, true);

  floatTo16BitPCM(view, 44, samples);
  return new Blob([view], { type: 'audio/wav' });
}

class WebAudioRecorder {
  private context: AudioContext | null = null;
  private processor: ScriptProcessorNode | null = null;
  private input: MediaStreamAudioSourceNode | null = null;
  private chunks: Float32Array[] = [];
  private stream: MediaStream;
  private sampleRate: number;

  constructor(stream: MediaStream, config: AudioRecorderConfig) {
    this.stream = stream;
    this.sampleRate = config.sampleRate || 16000;
  }

  start() {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    this.context = new AudioContextClass({ sampleRate: this.sampleRate });
    this.input = this.context.createMediaStreamSource(this.stream);
    this.processor = this.context.createScriptProcessor(4096, 1, 1);

    this.processor.onaudioprocess = (e) => {
      const channelData = e.inputBuffer.getChannelData(0);
      this.chunks.push(new Float32Array(channelData));
    };

    this.input.connect(this.processor);
    this.processor.connect(this.context.destination);

    if (this.context.state === 'suspended') {
      this.context.resume().catch((err) => console.error('Failed to resume AudioContext', err));
    }
  }

  async stop(): Promise<Blob> {
    const sampleRate = this.context?.sampleRate || this.sampleRate;

    if (this.processor && this.input && this.context) {
      this.input.disconnect();
      this.processor.disconnect();
      if (this.context.state !== 'closed') {
        await this.context.close();
      }
    }

    const totalLength = this.chunks.reduce((acc, chunk) => acc + chunk.length, 0);
    const result = new Float32Array(totalLength);
    let offset = 0;
    for (const chunk of this.chunks) {
      result.set(chunk, offset);
      offset += chunk.length;
    }

    this.chunks = [];
    return encodeWAV(result, sampleRate);
  }
}

class AudioRecorderPolyfill {
  private mediaRecorder: MediaRecorder | null = null;
  private webAudioRecorder: WebAudioRecorder | null = null;
  private audioChunks: Blob[] = [];
  private stream: MediaStream | null = null;
  private mimeType = '';
  private browser = 'unknown';
  private useFallback = false;
  private isSpeechToText = false;
  private speechResult = '';
  private recognition: SpeechRecognition | null = null;

  constructor() {
    this.detectBrowser();

    if (typeof window !== 'undefined') {
      const SpeechRecognitionAPI = window.SpeechRecognition || window.webkitSpeechRecognition;
      if (SpeechRecognitionAPI) {
        this.recognition = new SpeechRecognitionAPI();
        this.recognition.continuous = true;
        this.recognition.interimResults = true;
        this.recognition.onresult = (event: SpeechRecognitionEvent) => {
          let transcript = '';
          for (let i = event.resultIndex; i < event.results.length; i++) {
            transcript += event.results[i]?.[0]?.transcript ?? '';
          }
          this.speechResult = transcript.trim();
        };
      }
    }
  }

  private detectBrowser(): void {
    if (typeof navigator === 'undefined') return;
    const ua = navigator.userAgent;

    if (ua.includes('Chrome') && !ua.includes('Edg')) this.browser = 'chrome';
    else if (ua.includes('Firefox')) this.browser = 'firefox';
    else if (ua.includes('Safari') && !ua.includes('Chrome')) this.browser = 'safari';
    else if (ua.includes('Edg')) this.browser = 'edge';
  }

  private getBestMimeType(): string {
    const mimeTypesByBrowser: Record<string, string[]> = {
      chrome: ['audio/webm;codecs=opus', 'audio/webm', 'audio/wav'],
      firefox: ['audio/ogg;codecs=opus', 'audio/ogg', 'audio/webm', 'audio/wav'],
      safari: ['audio/mp4', 'audio/wav', 'audio/webm'],
      edge: ['audio/webm;codecs=opus', 'audio/webm', 'audio/wav'],
    };

    const candidates = mimeTypesByBrowser[this.browser] || mimeTypesByBrowser.chrome!;
    for (const mimeType of candidates) {
      try {
        if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported?.(mimeType)) {
          return mimeType;
        }
      } catch {
        continue;
      }
    }
    return '';
  }

  private getOptimalConstraints(config: AudioRecorderConfig): MediaStreamConstraints {
    const audioConstraints: MediaTrackConstraints = {
      sampleRate: this.browser === 'safari' ? 44100 : config.sampleRate || 16000,
      channelCount: config.numberOfAudioChannels || 1,
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    };
    return { audio: audioConstraints };
  }

  async startRecording(config: AudioRecorderConfig = {}): Promise<void> {
    try {
      this.mimeType = this.getBestMimeType();
      this.useFallback = typeof window.MediaRecorder === 'undefined' || !this.mimeType;
      this.isSpeechToText = false;
      this.speechResult = '';

      if (this.useFallback && !(window.AudioContext || window.webkitAudioContext)) {
        if (this.recognition) {
          this.isSpeechToText = true;
          this.recognition.start();
          return;
        }
        throw new Error('No recording method supported');
      }

      this.stream = await navigator.mediaDevices.getUserMedia(this.getOptimalConstraints(config));

      if (this.useFallback) {
        this.webAudioRecorder = new WebAudioRecorder(this.stream, config);
        this.webAudioRecorder.start();
        return;
      }

      const options: MediaRecorderOptions = { audioBitsPerSecond: 128000 };
      if (this.mimeType) options.mimeType = this.mimeType;

      try {
        this.mediaRecorder = new MediaRecorder(this.stream, options);
      } catch {
        this.useFallback = true;
        this.webAudioRecorder = new WebAudioRecorder(this.stream, config);
        this.webAudioRecorder.start();
        return;
      }

      this.audioChunks = [];
      this.mediaRecorder.ondataavailable = (event: BlobEvent) => {
        if (event.data.size > 0) this.audioChunks.push(event.data);
      };
      this.mediaRecorder.start(this.browser === 'safari' ? 100 : 1000);
    } catch (error) {
      this.cleanup();
      throw error;
    }
  }

  async stopRecording(): Promise<Blob | null> {
    if (this.isSpeechToText) {
      this.recognition?.stop();
      const text = this.speechResult;
      this.cleanup();
      return text ? new Blob([text], { type: 'text/plain' }) : null;
    }

    if (this.useFallback) {
      if (!this.webAudioRecorder) return null;
      const blob = await this.webAudioRecorder.stop();
      this.cleanup();
      return blob;
    }

    if (!this.mediaRecorder || this.mediaRecorder.state === 'inactive') return null;

    return new Promise((resolve) => {
      this.mediaRecorder!.onstop = () => {
        const audioBlob = new Blob(this.audioChunks, { type: this.mimeType || 'audio/webm' });
        this.cleanup();
        resolve(audioBlob);
      };
      this.mediaRecorder!.stop();
    });
  }

  cleanup(): void {
    this.recognition?.abort();
    if (this.stream) {
      this.stream.getTracks().forEach((track) => track.stop());
      this.stream = null;
    }
    this.mediaRecorder = null;
    this.webAudioRecorder = null;
    this.audioChunks = [];
    this.isSpeechToText = false;
  }

  isSupported(): boolean {
    if (typeof navigator === 'undefined' || typeof window === 'undefined') return false;
    const hasGetUserMedia = typeof navigator.mediaDevices?.getUserMedia === 'function';
    const hasRecorder =
      !!window.MediaRecorder ||
      !!(window.AudioContext || window.webkitAudioContext) ||
      !!(window.SpeechRecognition || window.webkitSpeechRecognition);
    return hasGetUserMedia && hasRecorder;
  }

  getBrowserInfo() {
    const candidates = [
      'audio/webm;codecs=opus',
      'audio/webm',
      'audio/mp4',
      'audio/wav',
      'audio/ogg;codecs=opus',
      'audio/ogg',
    ];
    const supportedMimeTypes =
      typeof MediaRecorder !== 'undefined'
        ? candidates.filter((t) => {
            try {
              return MediaRecorder.isTypeSupported?.(t) ?? false;
            } catch {
              return false;
            }
          })
        : ['audio/wav'];

    return {
      browser: this.browser,
      supportedMimeTypes,
      recommendedMimeType: this.getBestMimeType(),
      isFallback: typeof window !== 'undefined' && !window.MediaRecorder,
    };
  }
}

export const useAudioRecorder = (config: AudioRecorderConfig = {}): UseAudioRecorderReturn => {
  const [isRecording, setIsRecording] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [browserInfo, setBrowserInfo] = useState({
    browser: 'unknown',
    supportedMimeTypes: [] as string[],
    recommendedMimeType: '',
    isFallback: false,
  });
  const [isSupported, setIsSupported] = useState(false);
  const polyfillRef = useRef<AudioRecorderPolyfill | null>(null);

  useEffect(() => {
    if (typeof window !== 'undefined') {
      const polyfill = new AudioRecorderPolyfill();
      polyfillRef.current = polyfill;
      setBrowserInfo(polyfill.getBrowserInfo());
      setIsSupported(polyfill.isSupported());
    }
    return () => {
      polyfillRef.current?.cleanup();
    };
  }, []);

  const startRecording = useCallback(async (): Promise<void> => {
    if (!isSupported || !polyfillRef.current) {
      setError('Audio recording is not supported in this browser');
      return;
    }
    if (isRecording) return;

    try {
      setError(null);
      await polyfillRef.current.startRecording(config);
      setIsRecording(true);
      setBrowserInfo(polyfillRef.current.getBrowserInfo());
    } catch (err: unknown) {
      const e = err as Error;
      if (e.name === 'NotAllowedError') {
        setError('Microphone access denied. Please enable microphone permissions and try again.');
      } else if (e.name === 'NotFoundError') {
        setError('No microphone found. Please connect a microphone and try again.');
      } else if (e.name === 'NotSupportedError') {
        setError('Audio recording is not supported in this browser.');
      } else {
        setError(`Failed to start recording: ${e.message || 'Unknown error'}`);
      }
      setIsRecording(false);
    }
  }, [isSupported, isRecording, config]);

  const stopRecording = useCallback(async (): Promise<Blob | null> => {
    if (!isRecording || !polyfillRef.current) return null;
    try {
      const audioBlob = await polyfillRef.current.stopRecording();
      setIsRecording(false);
      return audioBlob;
    } catch (err: unknown) {
      const e = err as Error;
      setError(`Failed to stop recording: ${e.message || 'Unknown error'}`);
      setIsRecording(false);
      return null;
    }
  }, [isRecording]);

  return { isRecording, isSupported, startRecording, stopRecording, error, browserInfo };
};
