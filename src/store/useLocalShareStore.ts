import { create } from 'zustand';
import type {
  AppSettings,
  ChatMessage,
  ChatMessageStatus,
  ConnectionState,
  IncomingOffer,
  NetworkInfoResponse,
  PeerDevice,
  ServerMode,
  TransferFileState,
  WalkieChannel,
  WalkieMember,
  WalkieSpeakerState,
} from '@/types';
import { generateId } from '@/lib/security/random';
import {
  detectClientDevice,
  isGenericDefaultDeviceName,
} from '@/lib/networking/deviceDetect';

const SETTINGS_STORAGE_KEY = 'localshare_settings_v1';
const CHAT_STORAGE_KEY = 'localshare_chat_v1';
const GLOBAL_ROOMS_STORAGE_KEY = 'localshare_global_rooms_v1';

export function resolveClientConversationId(msg: ChatMessage, myId: string): string {
  if (msg.scope === 'local-room') return 'room:local';
  if (msg.scope === 'global-room') {
    const code = (msg.roomCode || 'GLOBAL').toUpperCase();
    return `room:global:${code}`;
  }
  const otherId = msg.senderId === myId ? msg.recipientId : msg.senderId;
  return `dm:${otherId || msg.senderId}`;
}

function saveChatToStorage(data: Record<string, ChatMessage[]>): void {
  if (typeof window === 'undefined') return;
  try {
    const trimmed: Record<string, ChatMessage[]> = {};
    for (const [k, list] of Object.entries(data)) {
      trimmed[k] = list.slice(-120);
    }
    window.localStorage.setItem(CHAT_STORAGE_KEY, JSON.stringify(trimmed));
  } catch {
    // ignore storage quota errors
  }
}

function saveGlobalRoomsToStorage(rooms: string[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(GLOBAL_ROOMS_STORAGE_KEY, JSON.stringify(rooms));
  } catch {
    // ignore
  }
}

export interface SelectedFileItem {
  fileId: string;
  file: File;
  sanitizedName: string;
  isExecutableWarning: boolean;
}

export interface ToastItem {
  id: string;
  title: string;
  description?: string;
  variant?: 'default' | 'success' | 'warning' | 'error';
  actionLabel?: string;
  onAction?: () => void;
}

function loadInitialSettings(): AppSettings {
  const detected = detectClientDevice();
  const fallback: AppSettings = {
    deviceId: generateId(),
    deviceName: detected.defaultName,
    deviceType: detected.deviceType,
    deviceNameCustomized: false,
    securityEnabled: false,
    autoAccept: true,
    maxSimultaneousTransfers: 3,
    defaultTransportMode: 'lan-direct',
    theme: 'system',
  };

  if (typeof window === 'undefined') return fallback;

  try {
    const raw = window.localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) {
      window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(fallback));
      return fallback;
    }
    const parsed = JSON.parse(raw) as Partial<AppSettings>;
    const shouldUpgradeName =
      !parsed.deviceNameCustomized &&
      parsed.deviceName &&
      isGenericDefaultDeviceName(parsed.deviceName) &&
      !isGenericDefaultDeviceName(detected.defaultName);

    const merged: AppSettings = {
      ...fallback,
      ...parsed,
      deviceId: parsed.deviceId || fallback.deviceId,
      deviceName: shouldUpgradeName
        ? detected.defaultName
        : parsed.deviceName || fallback.deviceName,
      deviceType: parsed.deviceType || fallback.deviceType,
      deviceNameCustomized: Boolean(parsed.deviceNameCustomized),
    };
    window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(merged));
    return merged;
  } catch {
    return fallback;
  }
}

export function transferKey(groupId: string, fileId: string, receiverId: string): string {
  return `${groupId}:${fileId}:${receiverId}`;
}

interface LocalShareStore {
  initialized: boolean;
  serverMode: ServerMode;
  activeRoomId: string | null;
  connectionState: ConnectionState;
  latencyMs: number | null;
  selfDevice: PeerDevice | null;
  devices: PeerDevice[];
  networkInfo: NetworkInfoResponse | null;
  selectedFiles: SelectedFileItem[];
  selectedTargetIds: string[];
  incomingOffers: IncomingOffer[];
  transfers: Record<string, TransferFileState>;
  settings: AppSettings;
  directoryHandle: FileSystemDirectoryHandle | null;
  directoryName: string | null;
  qrModalOpen: boolean;
  diagnosticsModalOpen: boolean;
  serverSwitcherModalOpen: boolean;
  downloadAppsModalOpen: boolean;
  toasts: ToastItem[];
  walkieChannel: WalkieChannel;
  walkieTargetDeviceId: string | null;
  walkieMembers: WalkieMember[];
  walkieActiveSpeaker: WalkieSpeakerState | null;
  walkieIsTalking: boolean;
  walkieMuted: boolean;
  walkieRogerBeep: boolean;
  walkieInputLevel: number;
  walkieOutputLevel: number;

  // WhatsApp-style Chat State
  chatMessagesByConv: Record<string, ChatMessage[]>;
  chatUnreadByConv: Record<string, number>;
  chatTypingByConv: Record<
    string,
    Array<{ deviceId: string; deviceName: string; expiresAt: number }>
  >;
  activeChatConvId: string;
  globalChatRooms: string[];
  globalRoomMemberCounts: Record<string, number>;

  initSettings: () => AppSettings;
  updateSettings: (partial: Partial<AppSettings>) => void;
  setServerMode: (mode: ServerMode) => void;
  setActiveRoomId: (roomId: string | null) => void;
  setConnectionState: (state: ConnectionState) => void;
  setLatencyMs: (ms: number | null) => void;
  setSelfDevice: (device: PeerDevice | null) => void;
  setDevices: (devices: PeerDevice[]) => void;
  setNetworkInfo: (info: NetworkInfoResponse) => void;
  addSelectedFiles: (items: SelectedFileItem[]) => void;
  removeSelectedFile: (fileId: string) => void;
  clearSelectedFiles: () => void;
  setSelectedTargetIds: (ids: string[]) => void;
  toggleTargetDevice: (deviceId: string) => void;
  addIncomingOffer: (offer: IncomingOffer) => void;
  removeIncomingOffer: (groupId: string) => void;
  upsertTransfer: (transfer: TransferFileState) => void;
  patchTransfer: (
    groupId: string,
    fileId: string,
    receiverId: string,
    patch: Partial<TransferFileState>
  ) => void;
  setDirectoryHandle: (handle: FileSystemDirectoryHandle | null) => void;
  setQrModalOpen: (open: boolean) => void;
  setDiagnosticsModalOpen: (open: boolean) => void;
  setServerSwitcherModalOpen: (open: boolean) => void;
  setDownloadAppsModalOpen: (open: boolean) => void;
  pushToast: (toast: Omit<ToastItem, 'id'>) => void;
  dismissToast: (id: string) => void;
  setWalkieChannel: (channel: WalkieChannel) => void;
  setWalkieTargetDeviceId: (id: string | null) => void;
  setWalkieChannelState: (members: WalkieMember[], activeSpeaker: WalkieSpeakerState | null) => void;
  setWalkieActiveSpeaker: (speaker: WalkieSpeakerState | null) => void;
  setWalkieIsTalking: (talking: boolean) => void;
  setWalkieMuted: (muted: boolean) => void;
  setWalkieRogerBeep: (enabled: boolean) => void;
  setWalkieInputLevel: (level: number) => void;
  setWalkieOutputLevel: (level: number) => void;

  initChatStorage: () => void;
  addChatMessage: (
    convId: string,
    msg: ChatMessage,
    options?: { incrementUnread?: boolean }
  ) => void;
  mergeChatMessages: (convId: string, msgs: ChatMessage[]) => void;
  updateChatMessagesStatus: (
    convId: string,
    messageIds: string[],
    status: ChatMessageStatus
  ) => void;
  setActiveChatConvId: (convId: string) => void;
  markConversationReadLocal: (convId: string) => void;
  setChatTyping: (
    convId: string,
    deviceId: string,
    deviceName: string,
    isTyping: boolean
  ) => void;
  addGlobalChatRoom: (code: string) => void;
  removeGlobalChatRoom: (code: string) => void;
  setGlobalRoomMemberCount: (code: string, count: number) => void;
  clearConversationMessages: (convId: string) => void;
}

export const useLocalShareStore = create<LocalShareStore>((set, get) => ({
  initialized: false,
  serverMode: 'lan-host',
  activeRoomId: null,
  connectionState: 'connecting',
  latencyMs: null,
  selfDevice: null,
  devices: [],
  networkInfo: null,
  selectedFiles: [],
  selectedTargetIds: [],
  incomingOffers: [],
  transfers: {},
  settings: {
    deviceId: '',
    deviceName: 'Local Device',
    deviceType: 'desktop',
    securityEnabled: false,
    autoAccept: true,
    maxSimultaneousTransfers: 3,
    defaultTransportMode: 'lan-direct',
    theme: 'system',
  },
  directoryHandle: null,
  directoryName: null,
  qrModalOpen: false,
  diagnosticsModalOpen: false,
  serverSwitcherModalOpen: false,
  downloadAppsModalOpen: false,
  toasts: [],
  walkieChannel: 'ch-1',
  walkieTargetDeviceId: null,
  walkieMembers: [],
  walkieActiveSpeaker: null,
  walkieIsTalking: false,
  walkieMuted: false,
  walkieRogerBeep: true,
  walkieInputLevel: 0,
  walkieOutputLevel: 0,

  chatMessagesByConv: {},
  chatUnreadByConv: {},
  chatTypingByConv: {},
  activeChatConvId: 'room:local',
  globalChatRooms: ['GLOBAL'],
  globalRoomMemberCounts: {},

  initSettings: () => {
    const existing = get();
    if (existing.initialized && existing.settings.deviceId) {
      return existing.settings;
    }
    const loaded = loadInitialSettings();
    set({ initialized: true, settings: loaded });
    return loaded;
  },

  updateSettings: (partial) => {
    set((state) => {
      const next = { ...state.settings, ...partial };
      if (typeof window !== 'undefined') {
        try {
          window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(next));
        } catch {
          // ignore storage quota errors
        }
      }
      return { settings: next };
    });
  },

  setServerMode: (serverMode) => set({ serverMode }),
  setActiveRoomId: (activeRoomId) => set({ activeRoomId }),
  setConnectionState: (connectionState) => set({ connectionState }),
  setLatencyMs: (latencyMs) => set({ latencyMs }),
  setSelfDevice: (selfDevice) => set({ selfDevice }),
  setDevices: (devices) => set({ devices }),
  setNetworkInfo: (networkInfo) => set({ networkInfo }),

  addSelectedFiles: (items) =>
    set((state) => ({
      selectedFiles: [...state.selectedFiles, ...items],
    })),

  removeSelectedFile: (fileId) =>
    set((state) => ({
      selectedFiles: state.selectedFiles.filter((f) => f.fileId !== fileId),
    })),

  clearSelectedFiles: () => set({ selectedFiles: [] }),

  setSelectedTargetIds: (selectedTargetIds) => set({ selectedTargetIds }),

  toggleTargetDevice: (deviceId) =>
    set((state) => {
      const exists = state.selectedTargetIds.includes(deviceId);
      return {
        selectedTargetIds: exists
          ? state.selectedTargetIds.filter((id) => id !== deviceId)
          : [...state.selectedTargetIds, deviceId],
      };
    }),

  addIncomingOffer: (offer) =>
    set((state) => {
      const filtered = state.incomingOffers.filter((o) => o.groupId !== offer.groupId);
      return { incomingOffers: [offer, ...filtered] };
    }),

  removeIncomingOffer: (groupId) =>
    set((state) => ({
      incomingOffers: state.incomingOffers.filter((o) => o.groupId !== groupId),
    })),

  upsertTransfer: (transfer) =>
    set((state) => {
      const key = transferKey(transfer.groupId, transfer.fileId, transfer.receiverId);
      return {
        transfers: {
          ...state.transfers,
          [key]: transfer,
        },
      };
    }),

  patchTransfer: (groupId, fileId, receiverId, patch) =>
    set((state) => {
      const key = transferKey(groupId, fileId, receiverId);
      const current = state.transfers[key];
      if (!current) return state;
      return {
        transfers: {
          ...state.transfers,
          [key]: { ...current, ...patch },
        },
      };
    }),

  setDirectoryHandle: (directoryHandle) =>
    set({
      directoryHandle,
      directoryName: directoryHandle?.name ?? null,
    }),

  setQrModalOpen: (qrModalOpen) => set({ qrModalOpen }),
  setDiagnosticsModalOpen: (diagnosticsModalOpen) => set({ diagnosticsModalOpen }),
  setServerSwitcherModalOpen: (serverSwitcherModalOpen) =>
    set({ serverSwitcherModalOpen }),
  setDownloadAppsModalOpen: (downloadAppsModalOpen) => set({ downloadAppsModalOpen }),

  pushToast: (toast) => {
    const id = generateId();
    set((state) => ({
      toasts: [...state.toasts.slice(-4), { ...toast, id }],
    }));
    setTimeout(() => {
      set((state) => ({
        toasts: state.toasts.filter((t) => t.id !== id),
      }));
    }, 5000);
  },

  dismissToast: (id) =>
    set((state) => ({
      toasts: state.toasts.filter((t) => t.id !== id),
    })),

  setWalkieChannel: (walkieChannel) => set({ walkieChannel }),
  setWalkieTargetDeviceId: (walkieTargetDeviceId) => set({ walkieTargetDeviceId }),
  setWalkieChannelState: (walkieMembers, walkieActiveSpeaker) =>
    set({ walkieMembers, walkieActiveSpeaker }),
  setWalkieActiveSpeaker: (walkieActiveSpeaker) => set({ walkieActiveSpeaker }),
  setWalkieIsTalking: (walkieIsTalking) => set({ walkieIsTalking }),
  setWalkieMuted: (walkieMuted) => set({ walkieMuted }),
  setWalkieRogerBeep: (walkieRogerBeep) => set({ walkieRogerBeep }),
  setWalkieInputLevel: (walkieInputLevel) => set({ walkieInputLevel }),
  setWalkieOutputLevel: (walkieOutputLevel) => set({ walkieOutputLevel }),

  initChatStorage: () => {
    if (typeof window === 'undefined') return;
    try {
      const rawMsgs = window.localStorage.getItem(CHAT_STORAGE_KEY);
      const parsedMsgs = rawMsgs
        ? (JSON.parse(rawMsgs) as Record<string, ChatMessage[]>)
        : {};
      const rawRooms = window.localStorage.getItem(GLOBAL_ROOMS_STORAGE_KEY);
      const parsedRooms = rawRooms ? (JSON.parse(rawRooms) as string[]) : ['GLOBAL'];
      const rooms = Array.from(
        new Set(['GLOBAL', ...parsedRooms.map((r) => r.toUpperCase())])
      );
      set({
        chatMessagesByConv: parsedMsgs && typeof parsedMsgs === 'object' ? parsedMsgs : {},
        globalChatRooms: rooms,
      });
    } catch {
      // ignore corrupted storage
    }
  },

  addChatMessage: (convId, msg, options) => {
    set((state) => {
      const list = state.chatMessagesByConv[convId] ?? [];
      const existingIdx = list.findIndex((m) => m.id === msg.id);
      let nextList: ChatMessage[];
      if (existingIdx >= 0) {
        nextList = list.map((m, idx) => (idx === existingIdx ? { ...m, ...msg } : m));
      } else {
        nextList = [...list, msg].sort((a, b) => a.createdAt - b.createdAt).slice(-200);
      }
      const nextByConv = { ...state.chatMessagesByConv, [convId]: nextList };
      saveChatToStorage(nextByConv);

      const nextUnread = { ...state.chatUnreadByConv };
      if (options?.incrementUnread && existingIdx < 0) {
        nextUnread[convId] = (nextUnread[convId] ?? 0) + 1;
      }
      return { chatMessagesByConv: nextByConv, chatUnreadByConv: nextUnread };
    });
  },

  mergeChatMessages: (convId, msgs) => {
    if (msgs.length === 0) return;
    set((state) => {
      const existing = state.chatMessagesByConv[convId] ?? [];
      const map = new Map<string, ChatMessage>();
      for (const m of existing) map.set(m.id, m);
      for (const m of msgs) map.set(m.id, m);
      const merged = Array.from(map.values())
        .sort((a, b) => a.createdAt - b.createdAt)
        .slice(-200);
      const nextByConv = { ...state.chatMessagesByConv, [convId]: merged };
      saveChatToStorage(nextByConv);
      return { chatMessagesByConv: nextByConv };
    });
  },

  updateChatMessagesStatus: (convId, messageIds, status) => {
    const idSet = new Set(messageIds);
    set((state) => {
      const list = state.chatMessagesByConv[convId];
      if (!list) return state;
      const nextList = list.map((m) => (idSet.has(m.id) ? { ...m, status } : m));
      const nextByConv = { ...state.chatMessagesByConv, [convId]: nextList };
      saveChatToStorage(nextByConv);
      return { chatMessagesByConv: nextByConv };
    });
  },

  setActiveChatConvId: (convId) =>
    set((state) => ({
      activeChatConvId: convId,
      chatUnreadByConv: { ...state.chatUnreadByConv, [convId]: 0 },
    })),

  markConversationReadLocal: (convId) =>
    set((state) => ({
      chatUnreadByConv: { ...state.chatUnreadByConv, [convId]: 0 },
    })),

  setChatTyping: (convId, deviceId, deviceName, isTyping) => {
    set((state) => {
      const now = Date.now();
      const current = (state.chatTypingByConv[convId] ?? []).filter(
        (t) => t.expiresAt > now && t.deviceId !== deviceId
      );
      if (isTyping) {
        current.push({ deviceId, deviceName, expiresAt: now + 4000 });
      }
      return {
        chatTypingByConv: { ...state.chatTypingByConv, [convId]: current },
      };
    });
  },

  addGlobalChatRoom: (code) => {
    const norm = code
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9_-]/g, '')
      .slice(0, 32);
    if (norm.length < 2) return;
    set((state) => {
      const next = Array.from(new Set([...state.globalChatRooms, norm]));
      saveGlobalRoomsToStorage(next);
      return { globalChatRooms: next };
    });
  },

  removeGlobalChatRoom: (code) => {
    const norm = code.toUpperCase();
    if (norm === 'GLOBAL') return;
    set((state) => {
      const next = state.globalChatRooms.filter((r) => r !== norm);
      saveGlobalRoomsToStorage(next);
      return { globalChatRooms: next };
    });
  },

  setGlobalRoomMemberCount: (code, count) =>
    set((state) => ({
      globalRoomMemberCounts: {
        ...state.globalRoomMemberCounts,
        [code.toUpperCase()]: count,
      },
    })),

  clearConversationMessages: (convId) =>
    set((state) => {
      const nextByConv = { ...state.chatMessagesByConv };
      delete nextByConv[convId];
      saveChatToStorage(nextByConv);
      return {
        chatMessagesByConv: nextByConv,
        chatUnreadByConv: { ...state.chatUnreadByConv, [convId]: 0 },
      };
    }),
}));
