import OpenAI from "openai";
import { toFile } from "openai/uploads";

/** Unset client `ttsModel` (`null` / omitted) uses this provider (ElevenLabs / Ryo PVC). Stored OpenAI stays OpenAI. */
export const DEFAULT_TTS_MODEL = "elevenlabs";
export const DEFAULT_OPENAI_TTS_VOICE = "alloy";
export const DEFAULT_OPENAI_TTS_SPEED = 1.1;
export const DEFAULT_TRANSCRIPTION_MODEL = "whisper-1";

export const DEFAULT_ELEVENLABS_VOICE_ID = "OHP6tMHkOsRKrsDdbPah"; // Ryo PVC
export const DEFAULT_ELEVENLABS_MODEL_ID = "eleven_turbo_v2_5"; // 2.5 turbo
export const DEFAULT_ELEVENLABS_OUTPUT_FORMAT = "mp3_44100_128";
export const DEFAULT_ELEVENLABS_VOICE_SETTINGS = {
  stability: 0.3,
  similarity_boost: 0.8,
  use_speaker_boost: true,
  speed: 1.1,
} as const;

export type ElevenLabsOutputFormat =
  | "mp3_44100_128"
  | "mp3_22050_32"
  | "pcm_16000"
  | "pcm_22050"
  | "pcm_24000"
  | "pcm_44100"
  | "ulaw_8000";

export interface ElevenLabsVoiceSettings {
  stability?: number;
  similarity_boost?: number;
  use_speaker_boost?: boolean;
  speed?: number;
}

let openai: OpenAI | null = null;

function getOpenAIClient(): OpenAI {
  openai ??= new OpenAI({
    apiKey: process.env.OPENAI_API_KEY,
  });
  return openai;
}

type TranscribeAudioBufferDeps = {
  toFileImpl?: typeof toFile;
  createTranscription?: (options: {
    file: Awaited<ReturnType<typeof toFile>>;
    model: string;
  }) => Promise<{ text: string }>;
};

export async function transcribeAudioBuffer({
  buffer,
  fileName,
  mimeType,
  model = DEFAULT_TRANSCRIPTION_MODEL,
  deps = {},
}: {
  buffer: Uint8Array | Buffer | ArrayBuffer;
  fileName: string;
  mimeType: string;
  model?: string;
  deps?: TranscribeAudioBufferDeps;
}): Promise<string> {
  const toFileImpl = deps.toFileImpl ?? toFile;
  const createTranscription =
    deps.createTranscription ??
    ((options: {
      file: Awaited<ReturnType<typeof toFile>>;
      model: string;
    }) => getOpenAIClient().audio.transcriptions.create(options));

  const file = await toFileImpl(buffer, fileName, { type: mimeType });
  const transcription = await createTranscription({
    file,
    model,
  });

  return transcription.text;
}

/** Lowest-latency ElevenLabs model; used when a caller streams speech. */
export const STREAMING_ELEVENLABS_MODEL_ID = "eleven_flash_v2_5";

export function elevenLabsMimeType(outputFormat: ElevenLabsOutputFormat): string {
  if (outputFormat.startsWith("pcm_")) return "audio/pcm";
  if (outputFormat.startsWith("ulaw_")) return "audio/basic";
  return "audio/mpeg";
}

type ElevenLabsSpeechOptions = {
  text: string;
  voiceId?: string;
  modelId?: string;
  outputFormat?: ElevenLabsOutputFormat;
  voiceSettings?: ElevenLabsVoiceSettings;
  apiKey?: string;
  fetchImpl?: typeof fetch;
};

const ELEVENLABS_VOICE_ID_PATTERN = /^[A-Za-z0-9]{10,64}$/;

export function isValidElevenLabsVoiceId(voiceId: string): boolean {
  return ELEVENLABS_VOICE_ID_PATTERN.test(voiceId);
}

/**
 * Opens an ElevenLabs stream and returns the upstream body as it arrives, so
 * the caller can start playback before the whole clip is synthesized.
 */
export async function streamElevenLabsSpeech({
  text,
  voiceId = DEFAULT_ELEVENLABS_VOICE_ID,
  modelId = STREAMING_ELEVENLABS_MODEL_ID,
  outputFormat = DEFAULT_ELEVENLABS_OUTPUT_FORMAT,
  voiceSettings = DEFAULT_ELEVENLABS_VOICE_SETTINGS,
  apiKey = process.env.ELEVENLABS_API_KEY,
  fetchImpl = fetch,
}: ElevenLabsSpeechOptions): Promise<ReadableStream<Uint8Array>> {
  if (!apiKey) {
    throw new Error("ElevenLabs API key not configured");
  }
  if (!isValidElevenLabsVoiceId(voiceId)) {
    throw new Error("Invalid ElevenLabs voice_id");
  }

  // ElevenLabs reads output_format from the query string.
  const url = new URL(
    `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}/stream`
  );
  url.searchParams.set("output_format", outputFormat);
  const response = await fetchImpl(url.toString(), {
    method: "POST",
    headers: {
      Accept: elevenLabsMimeType(outputFormat),
      "Content-Type": "application/json",
      "xi-api-key": apiKey,
    },
    body: JSON.stringify({
      text,
      model_id: modelId,
      voice_settings: voiceSettings,
    }),
  });

  if (!response.ok || !response.body) {
    const errorText = await response.text();
    throw new Error(`ElevenLabs API error (${response.status}): ${errorText}`);
  }

  return response.body;
}

export async function generateElevenLabsSpeech({
  text,
  voiceId = DEFAULT_ELEVENLABS_VOICE_ID,
  modelId = DEFAULT_ELEVENLABS_MODEL_ID,
  outputFormat = DEFAULT_ELEVENLABS_OUTPUT_FORMAT,
  voiceSettings = DEFAULT_ELEVENLABS_VOICE_SETTINGS,
  apiKey = process.env.ELEVENLABS_API_KEY,
  fetchImpl = fetch,
}: ElevenLabsSpeechOptions): Promise<ArrayBuffer> {
  if (!apiKey) {
    throw new Error("ElevenLabs API key not configured");
  }
  if (!isValidElevenLabsVoiceId(voiceId)) {
    throw new Error("Invalid ElevenLabs voice_id");
  }

  const response = await fetchImpl(
    `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}/stream`,
    {
      method: "POST",
      headers: {
        Accept: "audio/mpeg",
        "Content-Type": "application/json",
        "xi-api-key": apiKey,
      },
      body: JSON.stringify({
        text,
        model_id: modelId,
        output_format: outputFormat,
        voice_settings: voiceSettings,
      }),
    }
  );

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`ElevenLabs API error (${response.status}): ${errorText}`);
  }

  return response.arrayBuffer();
}
