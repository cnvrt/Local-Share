import { z } from 'zod';

export const MAX_TRANSFER_FILES = 100;
export const MAX_TARGET_DEVICES = 20;
export const DEFAULT_MAX_FILE_SIZE_BYTES = 10 * 1024 * 1024 * 1024; // 10 GB

export const deviceTypeSchema = z.enum([
  'desktop',
  'laptop',
  'mobile',
  'tablet',
  'server',
]);

export const transportModeSchema = z.enum([
  'lan-direct',
  'lan-spool',
  'webrtc-p2p',
]);

export const transferStatusSchema = z.enum([
  'pending_acceptance',
  'accepted',
  'transferring',
  'verifying',
  'completed',
  'rejected',
  'cancelled',
  'failed',
]);

export const deviceRegisterSchema = z.object({
  deviceId: z.string().min(8).max(80),
  deviceName: z.string().trim().min(1).max(64),
  deviceType: deviceTypeSchema,
  os: z.string().trim().min(1).max(40).default('Unknown'),
  browser: z.string().trim().min(1).max(40).default('Browser'),
});

export const deviceUpdateSchema = z.object({
  deviceName: z.string().trim().min(1).max(64).optional(),
  deviceType: deviceTypeSchema.optional(),
});

export const transferFileOfferItemSchema = z.object({
  fileId: z.string().min(4).max(80),
  name: z.string().min(1).max(512),
  size: z.number().int().min(0).max(DEFAULT_MAX_FILE_SIZE_BYTES),
  mimeType: z.string().max(160).default('application/octet-stream'),
});

export const transferOfferSchema = z.object({
  groupId: z.string().min(4).max(80),
  targetDeviceIds: z
    .array(z.string().min(4).max(80))
    .min(1)
    .max(MAX_TARGET_DEVICES),
  files: z
    .array(transferFileOfferItemSchema)
    .min(1)
    .max(MAX_TRANSFER_FILES),
  transportMode: transportModeSchema.default('lan-direct'),
});

export const transferAcceptSchema = z.object({
  groupId: z.string().min(4).max(80),
  fileIds: z.array(z.string().min(4).max(80)).optional(),
});

export const transferRejectSchema = z.object({
  groupId: z.string().min(4).max(80),
  reason: z.string().max(200).optional(),
});

export const transferCancelSchema = z.object({
  groupId: z.string().min(4).max(80),
  fileId: z.string().min(4).max(80).optional(),
  receiverId: z.string().min(4).max(80).optional(),
});

export const transferRetrySchema = z.object({
  groupId: z.string().min(4).max(80),
  fileId: z.string().min(4).max(80),
  receiverId: z.string().min(4).max(80),
  transportMode: transportModeSchema.optional(),
});

export const transferChecksumSchema = z.object({
  groupId: z.string().min(4).max(80),
  fileId: z.string().min(4).max(80),
  receiverId: z.string().min(4).max(80).optional(),
  checksum: z.string().regex(/^[a-f0-9]{64}$/i),
});

export const webrtcSignalSchema = z.object({
  targetDeviceId: z.string().min(4).max(80),
  groupId: z.string().min(4).max(80),
  fileId: z.string().min(4).max(80).optional(),
  payload: z.unknown(),
});

export const pairingVerifySchema = z.object({
  token: z.string().min(16).max(128).optional(),
  code: z
    .string()
    .trim()
    .transform((s) => s.toUpperCase().replace(/[^A-Z0-9]/g, ''))
    .refine((s) => s.length === 6, 'Pairing code must be 6 characters')
    .optional(),
  deviceId: z.string().min(8).max(80),
  deviceName: z.string().trim().min(1).max(64),
  deviceType: deviceTypeSchema.default('desktop'),
}).refine((data) => Boolean(data.token || data.code), {
  message: 'Either pairing token or 6-character code is required',
});

export const pairingRevokeSchema = z.object({
  deviceId: z.string().min(8).max(80),
});

export const historyQuerySchema = z.object({
  direction: z.enum(['all', 'sent', 'received']).default('all'),
  status: z.enum(['all', 'completed', 'failed', 'cancelled', 'rejected']).default('all'),
  search: z.string().max(100).default(''),
  limit: z.coerce.number().int().min(1).max(500).default(100),
});

export const interfaceSelectSchema = z.object({
  address: z.string().ip({ version: 'v4' }),
});

export const walkieChannelSchema = z.enum([
  'ch-1',
  'ch-2',
  'ch-3',
  'ch-4',
  'ch-5',
  'ch-6',
  'ch-7',
  'ch-8',
]);

export const walkieJoinSchema = z.object({
  channel: walkieChannelSchema,
});

export const walkiePttStartSchema = z.object({
  channel: walkieChannelSchema,
  targetDeviceId: z.string().min(4).max(80).nullable().optional(),
});

export const walkieAudioChunkSchema = z.object({
  channel: walkieChannelSchema,
  targetDeviceId: z.string().min(4).max(80).nullable().optional(),
  pcmBase64: z.string().min(4).max(65536),
  sampleRate: z.number().int().min(8000).max(48000).default(16000),
});

export const walkiePttStopSchema = z.object({
  channel: walkieChannelSchema,
});

export const chatScopeSchema = z.enum(['local-room', 'global-room', 'direct']);

export const chatSendSchema = z.object({
  id: z.string().min(4).max(80).optional(),
  scope: chatScopeSchema,
  roomCode: z.string().trim().max(40).nullable().optional(),
  recipientId: z.string().min(4).max(80).nullable().optional(),
  text: z.string().trim().min(1).max(4000),
  replyTo: z
    .object({
      id: z.string().min(4).max(80),
      senderName: z.string().trim().min(1).max(80),
      text: z.string().max(400),
    })
    .nullable()
    .optional(),
  attachment: z
    .object({
      fileName: z.string().min(1).max(260),
      fileSize: z.number().int().min(0),
      mimeType: z.string().max(160),
    })
    .nullable()
    .optional(),
});

export const chatTypingSchema = z.object({
  scope: chatScopeSchema,
  roomCode: z.string().trim().max(40).nullable().optional(),
  recipientId: z.string().min(4).max(80).nullable().optional(),
  isTyping: z.boolean(),
});

export const chatReadSchema = z.object({
  conversationId: z.string().min(1).max(160),
  messageIds: z.array(z.string().min(4).max(80)).max(100),
  senderId: z.string().min(4).max(80),
});

export const chatJoinGlobalSchema = z.object({
  roomCode: z
    .string()
    .trim()
    .min(2)
    .max(32)
    .transform((s) => s.toUpperCase().replace(/[^A-Z0-9_-]/g, '')),
});
