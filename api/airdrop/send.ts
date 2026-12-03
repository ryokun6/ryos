import { apiHandler } from "../_utils/api-handler.js";
import { triggerRealtimeEvent } from "../_utils/realtime.js";
import * as RateLimit from "../_utils/_rate-limit.js";
import { AIRDROP_PRESENCE_TTL_SECONDS } from "./heartbeat.js";
import { redisKeys } from "../../src/shared/redisKeys.js";
import { getAirDropChannelName } from "../../src/shared/constants/realtime.js";

const TRANSFER_TTL_SECONDS = 300;
const MAX_CONTENT_SIZE = 2 * 1024 * 1024; // 2MB
const AIRDROP_SEND_RL_LIMIT = 15;
const AIRDROP_SEND_RL_WINDOW_SECONDS = 60;

interface SendBody {
  recipient: string;
  fileName: string;
  fileType?: string;
  content: string;
}

export default apiHandler<SendBody>(
  { methods: ["POST"], auth: "required", parseJsonBody: true },
  async ({ res, user, body, redis }) => {
    const senderUsername = user!.username;

    const rl = await RateLimit.checkCounterLimit({
      redis,
      key: RateLimit.makeKey(["rl", "airdrop", "send", "user", senderUsername]),
      windowSeconds: AIRDROP_SEND_RL_WINDOW_SECONDS,
      limit: AIRDROP_SEND_RL_LIMIT,
    });
    if (!rl.allowed) {
      res.setHeader("Retry-After", String(rl.resetSeconds));
      res.status(429).json({ error: "Too many AirDrop transfers. Please wait a moment." });
      return;
    }

    if (!body?.recipient || !body?.fileName || !body?.content) {
      res.status(400).json({ error: "Missing required fields: recipient, fileName, content" });
      return;
    }

    const { recipient, fileName, fileType, content } = body;

    if (content.length > MAX_CONTENT_SIZE) {
      res.status(413).json({ error: "File too large (max 2MB)" });
      return;
    }

    const cutoff = Date.now() - AIRDROP_PRESENCE_TTL_SECONDS * 1000;
    const canonicalPresenceKey = redisKeys.presence.airdropLobby();
    await redis.zremrangebyscore(canonicalPresenceKey, 0, cutoff);
    const onlineUsers = await redis.zrange(canonicalPresenceKey, 0, -1);

    if (!onlineUsers.includes(recipient)) {
      res.status(404).json({ error: "Recipient is not available" });
      return;
    }

    const transferId = crypto.randomUUID();
    const transferKey = redisKeys.session.airdropTransfer(transferId);
    const transferData = {
      id: transferId,
      sender: senderUsername,
      recipient,
      fileName,
      fileType: fileType || "text",
      content,
      createdAt: Date.now(),
    };

    await redis.set(transferKey, JSON.stringify(transferData), {
      ex: TRANSFER_TTL_SECONDS,
    });

    await triggerRealtimeEvent(getAirDropChannelName(recipient), "airdrop-request", {
      transferId,
      sender: senderUsername,
      fileName,
      fileType: fileType || "text",
    });

    res.status(200).json({ success: true, transferId });
  }
);
