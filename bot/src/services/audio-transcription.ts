import { promises as fs } from 'fs';
import path from 'path';
import crypto from 'crypto';
import Groq from 'groq-sdk';
import {
  convertAudio,
  validateAudioFile,
  cleanupAudioFiles,
  AudioProcessingOptions,
} from '../utils/audio-processor';
import logger from './logger';

export interface TranscriptionOptions {
  inputPath: string;
  language?: string;
  model?: string;
}

export interface TranscriptionResult {
  success: boolean;
  text?: string;
  error?: string;
  confidence?: number;
}

export async function transcribeAudio(options: TranscriptionOptions): Promise<TranscriptionResult> {
  const { inputPath, language = 'en', model = 'whisper-large-v3' } = options;
  const tempFiles: string[] = [];

  try {
    const validation = await validateAudioFile(inputPath);
    if (!validation.valid) {
      return { success: false, error: validation.error };
    }

    const tempDir = path.join(process.cwd(), 'temp');
    await fs.mkdir(tempDir, { recursive: true });

    const tempOutputPath = path.join(
      tempDir,
      `audio_${Date.now()}_${crypto.randomUUID().slice(0, 8)}.wav`
    );
    tempFiles.push(tempOutputPath);

    const conversionOptions: AudioProcessingOptions = {
      inputPath,
      outputPath: tempOutputPath,
      format: 'wav',
      sampleRate: 16000,
      channels: 1,
    };

    logger.info('Converting audio for transcription', { inputPath, outputPath: tempOutputPath });

    const conversionResult = await convertAudio(conversionOptions);
    if (!conversionResult.success) {
      return {
        success: false,
        error: `Audio conversion failed: ${conversionResult.error}`,
      };
    }

    const transcriptionResult = await performTranscription(tempOutputPath, language, model);

    logger.info('Audio transcription completed', {
      success: transcriptionResult.success,
      textLength: transcriptionResult.text?.length || 0,
    });

    return transcriptionResult;
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    logger.error('Audio transcription error', { error: errorMessage });
    return { success: false, error: errorMessage };
  } finally {
    if (tempFiles.length > 0) {
      await cleanupAudioFiles(tempFiles);
    }
  }
}

async function performTranscription(
  audioPath: string,
  language: string,
  model: string
): Promise<TranscriptionResult> {
  try {
    const audioBuffer = await fs.readFile(audioPath);
    const audioFile = new File([audioBuffer], 'audio.wav', { type: 'audio/wav' });
    const transcription = await callTranscriptionAPI(audioFile, language, model);

    if (!transcription.text || transcription.text.trim().length === 0) {
      return { success: false, error: 'No speech detected in audio' };
    }

    return {
      success: true,
      text: transcription.text.trim(),
      confidence: transcription.confidence ?? 0.9,
    };
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : 'Transcription service error';
    logger.error('Transcription API error', { error: errorMessage });
    return { success: false, error: errorMessage };
  }
}

async function callTranscriptionAPI(
  audioFile: File,
  language: string,
  model: string
): Promise<{ text: string; confidence?: number }> {
  const apiKey = process.env['GROQ_API_KEY'];
  if (!apiKey) {
    throw new Error('GROQ_API_KEY is not configured');
  }

  const groq = new Groq({ apiKey });
  const transcription = await groq.audio.transcriptions.create({
    file: audioFile,
    model,
    response_format: 'json',
    language,
    temperature: 0.0,
  });

  return { text: transcription.text, confidence: 0.9 };
}

export async function transcribeAudioBatch(
  filePaths: string[],
  options: Partial<TranscriptionOptions> = {}
): Promise<TranscriptionResult[]> {
  return Promise.all(
    filePaths.map((filePath) => transcribeAudio({ inputPath: filePath, ...options }))
  );
}

export function getSupportedAudioFormats(): string[] {
  return ['wav', 'mp3', 'ogg', 'webm', 'm4a', 'flac'];
}

export function estimateTranscriptionTime(audioDurationSeconds: number): number {
  return Math.max(5, audioDurationSeconds * 0.15);
}
