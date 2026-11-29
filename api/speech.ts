import { generateSpeech as generateSpeech } from "ai";
import { openai } from "@ai-sdk/openai";
import * as RateLimit from "./_utils/_rate-limit.js";
import { getClientIp } from "./_utils/_rate-limit.js";
import { apiHandler } from "./_utils/api-handler.js";
import {
  evaluateRyoVoiceGate,
  requestResolvesToRyoVoice,
} from "./_utils/speech-policy.js";
import { consumeSpeechPermit } from "./_utils/speech-permit-store.js";
import {
  SPEECH_PERMIT_ERRORS,
  resolveSpeechOwner,
} from "./_utils/speech-permit.js";
import {
  DEFAULT_ELEVENLABS_MODEL_ID,
  DEFAULT_ELEVENLABS_OUTPUT_FORMAT,
  DEFAULT_ELEVENLABS_VOICE_ID,
  DEFAULT_OPENAI_TTS_SPEED,
  DEFAULT_OPENAI_TTS_VOICE,
  DEFAULT_TTS_MODEL,
  STREAMING_ELEVENLABS_MODEL_ID,
  elevenLabsMimeType,
  generateElevenLabsSpeech,
  isValidElevenLabsVoiceId,
  streamElevenLabsSpeech,
  type ElevenLabsOutputFormat,
  type ElevenLabsVoiceSettings,
} from "./_utils/voice.js";

/** OpenAI `tts-1` rejects longer input; enforce it before spending a call. */
export const OPENAI_TTS_MAX_CHARS = 4096;

interface SpeechRequest {
  text?: string;
  voice?: string | null;
  speed?: number;
  // New ElevenLabs-specific options
  model?: "openai" | "elevenlabs" | null;
  voice_id?: string | null;
  model_id?: string;
  output_format?: ElevenLabsOutputFormat;
  voice_settings?: ElevenLabsVoiceSettings;
  /**
   * Client-declared speech intent. Ryo ElevenLabs voices (including Control
   * Panels Default → ElevenLabs + Ryo PVC) require `source: "ryo-chat"`.
   * This flag is spoofable — first gate only. Permits are the binding layer.
   */
  source?: string | null;
  /** Opaque id from POST /api/speech/permits. Required for Ryo voices. */
  permitId?: string | null;
  /** Optional SHA-256 of the cleaned permit text. */
  contentHash?: string | null;
  /**
   * ElevenLabs only: write audio as it is synthesized instead of buffering
   * the whole clip. Defaults to the flash model when `model_id` is unset.
   */
  stream?: boolean;
}

export default apiHandler<SpeechRequest>(
  {
    methods: ["POST"],
    parseJsonBody: true,
    auth: "required",
    contentType: null,
  },
  async ({ req, res, redis, logger, startTime, body, user }) => {
    const username = user?.username ?? null;
    const isAuthenticated = !!user;
    const isAuthenticatedRyo = isAuthenticated && username === "ryo";
    const identifier = username;

    logger.info("Processing speech request", {
      username,
      isAuthenticated,
      isAuthenticatedRyo,
    });

    // ---------------------------
    // Rate limiting (burst + daily)
    // ---------------------------
    try {
      // Skip rate limiting for authenticated ryo user
      if (!isAuthenticatedRyo) {
        const ip = getClientIp(req);
        const rateLimitIdentifier = isAuthenticated && identifier ? identifier : `anon:${ip}`;

        const BURST_WINDOW = 60;
        const BURST_LIMIT = 10;
        const DAILY_WINDOW = 60 * 60 * 24;
        const DAILY_LIMIT = 50;

        const burstKey = RateLimit.makeKey(["rl", "tts", "burst", rateLimitIdentifier]);
        const dailyKey = RateLimit.makeKey(["rl", "tts", "daily", rateLimitIdentifier]);

        const burst = await RateLimit.checkCounterLimit({
          key: burstKey,
          windowSeconds: BURST_WINDOW,
          limit: BURST_LIMIT,
        });

        if (!burst.allowed) {
          logger.warn("Rate limit exceeded (burst)", { rateLimitIdentifier });
          logger.response(429, Date.now() - startTime);
          res.setHeader("Retry-After", String(burst.resetSeconds ?? BURST_WINDOW));
          res.setHeader("X-RateLimit-Limit", String(burst.limit));
          res.setHeader(
            "X-RateLimit-Remaining",
            String(Math.max(0, burst.limit - burst.count))
          );
          res.setHeader("X-RateLimit-Reset", String(burst.resetSeconds ?? BURST_WINDOW));
          res.status(429).json({
            error: "rate_limit_exceeded",
            scope: "burst",
            limit: burst.limit,
            windowSeconds: burst.windowSeconds,
            resetSeconds: burst.resetSeconds,
            identifier: rateLimitIdentifier,
          });
          return;
        }

        const daily = await RateLimit.checkCounterLimit({
          key: dailyKey,
          windowSeconds: DAILY_WINDOW,
          limit: DAILY_LIMIT,
        });

        if (!daily.allowed) {
          logger.warn("Rate limit exceeded (daily)", { rateLimitIdentifier });
          logger.response(429, Date.now() - startTime);
          res.setHeader("Retry-After", String(daily.resetSeconds ?? DAILY_WINDOW));
          res.setHeader("X-RateLimit-Limit", String(daily.limit));
          res.setHeader(
            "X-RateLimit-Remaining",
            String(Math.max(0, daily.limit - daily.count))
          );
          res.setHeader("X-RateLimit-Reset", String(daily.resetSeconds ?? DAILY_WINDOW));
          res.status(429).json({
            error: "rate_limit_exceeded",
            scope: "daily",
            limit: daily.limit,
            windowSeconds: daily.windowSeconds,
            resetSeconds: daily.resetSeconds,
            identifier: rateLimitIdentifier,
          });
          return;
        }
      } else {
        logger.info("Rate limit bypassed for authenticated ryo user");
      }
    } catch (e) {
      // Fail closed: a Redis/limiter outage must not unlock unlimited TTS.
      logger.error("Rate limit check failed (tts)", e);
      logger.response(503, Date.now() - startTime);
      res.status(503).json({
        error: "rate_limit_unavailable",
        message: "Rate limiting is temporarily unavailable. Please try again shortly.",
      });
      return;
    }

    try {
      const {
        text,
        voice,
        speed,
        model,
        voice_id,
        model_id,
        output_format,
        voice_settings,
        source,
        permitId,
        contentHash,
        stream,
      } = body ?? {};

      logger.info("Parsed request body", {
        textLength: text?.length,
        model,
        voice,
        voice_id,
        model_id,
        speed,
        output_format,
        voice_settings,
        source,
        hasPermit: Boolean(permitId),
      });

      let synthesisText = typeof text === "string" ? text.trim() : "";
      const hasPermitId = typeof permitId === "string" && permitId.trim().length > 0;

      if (!synthesisText && !hasPermitId) {
        logger.error("'text' is required");
        logger.response(400, Date.now() - startTime);
        res.status(400).json({ error: "'text' is required" });
        return;
      }

      const ryoVoiceGate = evaluateRyoVoiceGate({ model, voice_id, source });
      if (!ryoVoiceGate.allowed) {
        logger.warn("Rejected Ryo voice request", {
          source: source ?? null,
          model: model ?? null,
          voice_id: voice_id ?? null,
          username,
          isAuthenticated,
        });
        logger.response(403, Date.now() - startTime);
        res.status(403).json({
          error: ryoVoiceGate.error,
          message: ryoVoiceGate.message,
          source: source ?? null,
        });
        return;
      }

      if (requestResolvesToRyoVoice(model, voice_id)) {
        if (!permitId || typeof permitId !== "string") {
          logger.warn("Rejected Ryo voice request without permit", {
            source: source ?? null,
            username,
            isAuthenticated,
          });
          logger.response(403, Date.now() - startTime);
          res.status(403).json({
            error: SPEECH_PERMIT_ERRORS.required,
            message: "A speech permit is required for Ryo ElevenLabs voices.",
          });
          return;
        }

        const permit = await consumeSpeechPermit({
          redis,
          owner: resolveSpeechOwner({ username, ip: getClientIp(req) }),
          permitId,
          text: synthesisText || null,
          contentHash: contentHash ?? null,
        });
        if (!permit.ok) {
          logger.warn("Rejected Ryo voice permit", {
            error: permit.error,
            username,
            isAuthenticated,
          });
          logger.response(permit.status, Date.now() - startTime);
          res.status(permit.status).json({
            error: permit.error,
            message: permit.message,
          });
          return;
        }
        synthesisText = permit.text;
      } else if (!synthesisText) {
        logger.error("'text' is required");
        logger.response(400, Date.now() - startTime);
        res.status(400).json({ error: "'text' is required" });
        return;
      }

      let audioData: ArrayBuffer;
      let mimeType = "audio/mpeg";

      const selectedModel = model || DEFAULT_TTS_MODEL;

      if (selectedModel === "elevenlabs") {
        if (!process.env.ELEVENLABS_API_KEY) {
          logger.response(503, Date.now() - startTime);
          res.status(503).json({ error: "ElevenLabs API key not configured" });
          return;
        }

        const elevenlabsVoiceId = voice_id || DEFAULT_ELEVENLABS_VOICE_ID;
        if (!isValidElevenLabsVoiceId(elevenlabsVoiceId)) {
          logger.warn("Rejected invalid ElevenLabs voice_id", {
            voice_id: elevenlabsVoiceId,
            username,
          });
          logger.response(400, Date.now() - startTime);
          res.status(400).json({ error: "Invalid voice_id" });
          return;
        }
        if (stream === true) {
          const outputFormat = output_format || DEFAULT_ELEVENLABS_OUTPUT_FORMAT;
          const audioStream = await streamElevenLabsSpeech({
            text: synthesisText,
            voiceId: elevenlabsVoiceId,
            modelId: model_id || STREAMING_ELEVENLABS_MODEL_ID,
            outputFormat,
            voiceSettings: voice_settings,
          });
          res.setHeader("Content-Type", elevenLabsMimeType(outputFormat));
          res.setHeader("Cache-Control", "no-store");
          res.status(200);
          let bytes = 0;
          const reader = audioStream.getReader();
          try {
            for (;;) {
              const { done, value } = await reader.read();
              if (done) break;
              if (value && value.length > 0) {
                bytes += value.length;
                res.write(Buffer.from(value));
              }
            }
          } catch (streamError) {
            logger.error("ElevenLabs speech stream interrupted", streamError);
          } finally {
            res.end();
          }
          logger.info("ElevenLabs speech streamed", {
            bytes,
            voice_id: elevenlabsVoiceId,
            output_format: outputFormat,
          });
          logger.response(200, Date.now() - startTime);
          return;
        }
        audioData = await generateElevenLabsSpeech({
          text: synthesisText,
          voiceId: elevenlabsVoiceId,
          modelId: model_id || DEFAULT_ELEVENLABS_MODEL_ID,
          outputFormat: output_format,
          voiceSettings: voice_settings,
        });
        logger.info("ElevenLabs speech generated", {
          bytes: audioData.byteLength,
          voice_id: elevenlabsVoiceId,
        });
      } else {
        if (synthesisText.length > OPENAI_TTS_MAX_CHARS) {
          logger.warn("Rejected OpenAI speech request over the character cap", {
            length: synthesisText.length,
          });
          logger.response(413, Date.now() - startTime);
          res.status(413).json({
            error: "text_too_long",
            maxLength: OPENAI_TTS_MAX_CHARS,
          });
          return;
        }
        const openaiVoice = voice || DEFAULT_OPENAI_TTS_VOICE;
        const { audio } = await generateSpeech({
          model: openai.speech("tts-1"),
          text: synthesisText,
          voice: openaiVoice,
          outputFormat: "mp3",
          speed: speed ?? DEFAULT_OPENAI_TTS_SPEED,
        });

        audioData = audio.uint8Array.slice().buffer;
        mimeType = audio.mediaType ?? "audio/mpeg";
        logger.info("OpenAI speech generated", {
          bytes: audioData.byteLength,
          voice: openaiVoice,
        });
      }

      const buffer = Buffer.from(audioData);

      logger.response(200, Date.now() - startTime);
      res.setHeader("Content-Type", mimeType);
      res.setHeader("Content-Length", buffer.length.toString());
      res.setHeader("Cache-Control", "no-store");
      res.status(200).send(buffer);
    } catch (error: unknown) {
      logger.error("Speech API error", error);
      const rawMessage =
        error instanceof Error ? error.message : "Failed to generate speech";

      const isMissingKey = rawMessage.includes("ElevenLabs API key not configured");
      const isInvalidVoice = rawMessage.includes("Invalid ElevenLabs voice_id");
      const status = isMissingKey ? 503 : isInvalidVoice ? 400 : 500;
      const clientMessage = isMissingKey
        ? "ElevenLabs API key not configured"
        : isInvalidVoice
          ? "Invalid voice_id"
          : "Failed to generate speech";

      logger.response(status, Date.now() - startTime);
      res.status(status).json({ error: clientMessage });
    }
  }
);
