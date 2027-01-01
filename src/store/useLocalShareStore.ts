import { create } from 'zustand';
import type {
  AppSettings,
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
}));
