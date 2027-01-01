export type ServerMode = 'lan-host' | 'vercel-cloud';

export type DeviceType = 'desktop' | 'laptop' | 'mobile' | 'tablet' | 'server';

export type DeviceStatus = 'online' | 'busy' | 'offline';

export interface PeerDevice {
  id: string;
  name: string;
  type: DeviceType;
  os: string;
  browser: string;
  ip: string;
  subnet: string;
  sameSubnet: boolean;
  status: DeviceStatus;
  isTrusted: boolean;
  connectedAt: number;
  lastSeen: number;
  isSelf?: boolean;
  isMeshPeer?: boolean;
  httpPort?: number;
  walkiePort?: number;
}

export type TransportMode = 'lan-direct' | 'lan-spool' | 'webrtc-p2p';

export type TransferStatus =
  | 'pending_acceptance'
  | 'accepted'
  | 'transferring'
  | 'verifying'
  | 'completed'
  | 'rejected'
  | 'cancelled'
  | 'failed';

export interface TransferFileMeta {
  fileId: string;
  name: string;
  sanitizedName: string;
  size: number;
  mimeType: string;
  isExecutableWarning: boolean;
}

export interface TransferFileState {
  groupId: string;
  fileId: string;
  fileName: string;
  sanitizedName: string;
  fileSize: number;
  mimeType: string;
  isExecutableWarning: boolean;
  senderId: string;
  senderName: string;
  receiverId: string;
  receiverName: string;
  direction: 'sent' | 'received';
  status: TransferStatus;
  transportMode: TransportMode;
  bytesTransferred: number;
  totalBytes: number;
  speedBps: number;
  etaSeconds: number | null;
  progress: number;
  senderChecksum?: string | null;
  serverChecksum?: string | null;
  receiverChecksum?: string | null;
  checksumVerified?: boolean | null;
  errorMessage?: string | null;
  uploadUrl?: string | null;
  uploadToken?: string | null;
  downloadUrl?: string | null;
  downloadToken?: string | null;
  savedUri?: string | null;
  savedFileName?: string | null;
  savedPath?: string | null;
  previewUrl?: string | null;
  createdAt: number;
  completedAt?: number | null;
}

export interface IncomingOffer {
  groupId: string;
  sender: {
    id: string;
    name: string;
    type: DeviceType;
    ip: string;
    isTrusted: boolean;
  };
  files: TransferFileMeta[];
  totalSize: number;
  transportMode: TransportMode;
  createdAt: number;
  expiresAt: number;
}

export interface HistoryRecord {
  id: string;
  groupId: string;
  fileId: string;
  fileName: string;
  fileSize: number;
  mimeType: string;
  senderId: string;
  senderName: string;
  receiverId: string;
  receiverName: string;
  direction: 'sent' | 'received';
  status: TransferStatus;
  transportMode: TransportMode;
  checksum: string | null;
  checksumVerified: boolean | null;
  errorMessage: string | null;
  savedUri?: string | null;
  savedFileName?: string | null;
  savedPath?: string | null;
  startedAt: number;
  completedAt: number | null;
}

export interface PairedDeviceRecord {
  deviceId: string;
  deviceName: string;
  deviceType: DeviceType;
  ip: string;
  pairedAt: number;
  lastSeen: number;
}

export interface NetworkInterfaceInfo {
  name: string;
  address: string;
  netmask: string;
  cidr: string | null;
  mac: string;
  isVirtual: boolean;
  isPreferred: boolean;
  score: number;
  url: string;
}

export interface MdnsPeerInfo {
  hostId: string;
  name: string;
  host: string;
  port: number;
  addresses: string[];
  url: string;
  discoveredAt: number;
}

export interface NetworkInfoResponse {
  mode?: ServerMode;
  roomId?: string;
  hostId: string;
  hostName: string;
  port: number;
  activeLanIp: string;
  activeLanUrl: string;
  interfaces: NetworkInterfaceInfo[];
  mdnsStatus: 'active' | 'unavailable';
  mdnsError?: string | null;
  mdnsPeers: MdnsPeerInfo[];
  clientIp: string;
  clientSameSubnet: boolean;
  maxFileSizeBytes: number;
  warnings: string[];
  firewallTips: {
    windows: string;
    macos: string;
    linux: string;
  };
}

export interface PairingCreateResponse {
  token: string;
  code: string;
  qrDataUrl: string;
  url: string;
  expiresAt: number;
  roomId?: string;
}

export type ThemePreference = 'light' | 'dark' | 'system';

export interface AppSettings {
  deviceId: string;
  deviceName: string;
  deviceType: DeviceType;
  deviceNameCustomized?: boolean;
  securityEnabled: boolean;
  autoAccept: boolean;
  maxSimultaneousTransfers: number;
  defaultTransportMode: TransportMode;
  theme: ThemePreference;
}

export type WalkieChannel =
  | 'ch-1'
  | 'ch-2'
  | 'ch-3'
  | 'ch-4'
  | 'ch-5'
  | 'ch-6'
  | 'ch-7'
  | 'ch-8';

export interface WalkieMember {
  id: string;
  name: string;
  type: DeviceType;
}

export interface WalkieSpeakerState {
  deviceId: string;
  deviceName: string;
  channel: WalkieChannel;
  targetDeviceId?: string | null;
  startedAt: number;
}

export interface WalkieChannelState {
  channel: WalkieChannel;
  members: WalkieMember[];
  activeSpeaker: WalkieSpeakerState | null;
}

export type ConnectionState = 'connecting' | 'connected' | 'disconnected';

export type ChatScope = 'local-room' | 'global-room' | 'direct';

export type ChatMessageStatus = 'sending' | 'sent' | 'delivered' | 'read';

export interface ChatReplyRef {
  id: string;
  senderName: string;
  text: string;
}

export interface ChatAttachmentRef {
  fileName: string;
  fileSize: number;
  mimeType: string;
}

export interface ChatMessage {
  id: string;
  conversationId: string;
  scope: ChatScope;
  roomCode?: string | null;
  senderId: string;
  senderName: string;
  senderType: DeviceType;
  recipientId?: string | null;
  text: string;
  replyTo?: ChatReplyRef | null;
  attachment?: ChatAttachmentRef | null;
  status: ChatMessageStatus;
  createdAt: number;
}

export interface ChatTypingEvent {
  conversationId: string;
  deviceId: string;
  deviceName: string;
  isTyping: boolean;
}
