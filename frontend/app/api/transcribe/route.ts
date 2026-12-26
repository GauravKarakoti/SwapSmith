import { NextRequest, NextResponse } from 'next/server';
import Groq from 'groq-sdk';
import { rateLimitMiddleware, RATE_LIMITS } from '@/lib/rate-limiter';
import { applyAPISecurityHeaders } from '@/lib/security-headers';
import { loadSecret } from '../../../../shared/utils/secrets-loader';

const MAX_AUDIO_BYTES = 25 * 1024 * 1024;
const ALLOWED_MIME_SUBTYPES = ['webm', 'ogg', 'mp4', 'wav', 'mpeg', 'mp3', 'm4a', 'x-m4a', 'flac'];

function getGroqClient(): Groq {
  const apiKey = loadSecret('groq_api_key', 'GROQ_API_KEY');
  return new Groq({ apiKey });
}

async function transcribeHandler(request: NextRequest) {
  try {
    const formData = await request.formData();
    const entry = formData.get('file');
    const language = (formData.get('language') as string | null) || 'en';

    if (!(entry instanceof File)) {
      return NextResponse.json({ error: 'No audio file provided' }, { status: 400 });
    }

    if (entry.size === 0 || entry.size > MAX_AUDIO_BYTES) {
      return NextResponse.json(
        { error: 'Audio file must be between 1 byte and 25MB.' },
        { status: 400 }
      );
    }

    const mime = (entry.type || '').toLowerCase();
    const subtype = mime.split('/')[1] || '';
    if (!mime.startsWith('audio/') || !ALLOWED_MIME_SUBTYPES.some((s) => subtype.includes(s))) {
      return NextResponse.json(
        { error: 'Invalid audio format. Supported formats: webm, ogg, mp4, wav, mp3, m4a, flac' },
        { status: 400 }
      );
    }

    const buffer = Buffer.from(await entry.arrayBuffer());
    const file = new File([buffer], entry.name || 'recording.webm', {
      type: entry.type || 'audio/webm',
    });

    const groq = getGroqClient();
    const transcription = await groq.audio.transcriptions.create({
      file,
      model: 'whisper-large-v3',
      response_format: 'json',
      language,
      temperature: 0.0,
    });

    if (!transcription.text || transcription.text.trim().length === 0) {
      return NextResponse.json(
        { error: 'No speech detected in audio. Please try again.' },
        { status: 400 }
      );
    }

    return NextResponse.json({ text: transcription.text.trim() });
  } catch (error) {
    console.error('Transcription error:', error);

    if (error instanceof Error) {
      if (error.message.toLowerCase().includes('rate limit')) {
        return NextResponse.json(
          { error: 'Too many requests. Please wait a moment and try again.' },
          { status: 429 }
        );
      }
      if (error.message.toLowerCase().includes('invalid')) {
        return NextResponse.json(
          { error: 'Invalid audio format. Please try recording again.' },
          { status: 400 }
        );
      }
    }

    return NextResponse.json(
      { error: 'Failed to transcribe audio. Please try again.' },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  const rateLimitResponse = rateLimitMiddleware(req, RATE_LIMITS.strict);
  if (rateLimitResponse) {
    return applyAPISecurityHeaders(rateLimitResponse);
  }

  const response = await transcribeHandler(req);
  return applyAPISecurityHeaders(response);
}
