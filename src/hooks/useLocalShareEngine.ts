'use client';

import { useEffect } from 'react';
import type {
  ChatAttachmentRef,
  ChatMessage,
  ChatReplyRef,
  ChatScope,
  ChatTypingEvent,
  DeviceType,
  IncomingOffer,
  NetworkInfoResponse,
  PeerDevice,
  ServerMode,
  TransferStatus,
  TransportMode,
  WalkieChannel,
  WalkieMember,
  WalkieSpeakerState,
} from '@/types';
import {
  getAndroidBridge,
  getDesktopBridge,
  openReceivedFile,
} from '@/lib/networking/androidBridge';
import {
  detectClientDevice,
  detectEnhancedDeviceName,
  isGenericDefaultDeviceName,
} from '@/lib/networking/deviceDetect';
import {
  createCloudRealtimeClient,
  createSocketIoRealtimeClient,
  type RealtimeClient,
} from '@/lib/realtime/realtimeClient';
import { generateId } from '@/lib/security/random';
import { upsertBrowserHistory } from '@/lib/storage/browserPersistence';
import {
  downloadFileStream,
  uploadFileChunkedSpool,
  uploadFileLivePipe,
} from '@/lib/transfer/httpTransferClient';
import {
  attachWebRtcReceiver,
  sendFileViaWebRtc,
} from '@/lib/transfer/webrtcTransfer';
import { walkieAudioEngine } from '@/lib/walkie/walkieAudio';
import {
  resolveClientConversationId,
  transferKey,
  useLocalShareStore,
  type SelectedFileItem,
} from '@/store/useLocalShareStore';

// Module-level registries so active File blobs, AbortControllers, and RealtimeClient persist across navigation
const outgoingFileRegistry = new Map<string, File>();
const activeAbortControllers = new Map<string, AbortController>();
let activeClient: RealtimeClient | null = null;
let engineBootstrapped = false;

async function runWithConcurrency<T>(
  tasks: Array<() => Promise<T>>,
  limit: number
): Promise<void> {
  const max = Math.max(1, Math.min(limit, 6));
  let idx = 0;

  async function worker() {
    while (idx < tasks.length) {
      const current = idx++;
      await tasks[current]();
    }
  }

  await Promise.all(Array.from({ length: Math.min(max, tasks.length) }, worker));
}

function persistCloudHistoryIfNeeded(
  groupId: string,
  fileId: string,
  receiverId: string
): void {
  const st = useLocalShareStore.getState();
  if (st.serverMode !== 'vercel-cloud') return;
  const t = st.transfers[transferKey(groupId, fileId, receiverId)];
  if (!t) return;
  if (
    t.status !== 'completed' &&
    t.status !== 'failed' &&
    t.status !== 'cancelled' &&
    t.status !== 'rejected'
  ) {
    return;
  }

  upsertBrowserHistory({
    id: `${t.groupId}:${t.fileId}:${t.receiverId}:${t.direction}`,
    groupId: t.groupId,
    fileId: t.fileId,
    fileName: t.sanitizedName,
    fileSize: t.fileSize,
    mimeType: t.mimeType,
    senderId: t.senderId,
    senderName: t.senderName,
    receiverId: t.receiverId,
    receiverName: t.receiverName,
    direction: t.direction,
    status: t.status,
    transportMode: t.transportMode,
    checksum: t.serverChecksum ?? t.senderChecksum ?? t.receiverChecksum ?? null,
    checksumVerified: t.checksumVerified ?? null,
    errorMessage: t.errorMessage ?? null,
    savedUri: t.savedUri ?? null,
    savedFileName: t.savedFileName ?? null,
    startedAt: t.createdAt,
    completedAt: t.completedAt ?? Date.now(),
  });
}

export async function refreshNetworkInfo(): Promise<void> {
  try {
    const res = await fetch('/api/network/info', { cache: 'no-store' });
    if (res.ok) {
      const data = (await res.json()) as NetworkInfoResponse;
      const st = useLocalShareStore.getState();
      st.setNetworkInfo(data);
      if (data.mode) st.setServerMode(data.mode);
      if (data.roomId && !st.activeRoomId) st.setActiveRoomId(data.roomId);
    }
  } catch {
    // ignore transient fetch errors
  }
}

export function joinCloudRoom(roomId: string): void {
  const st = useLocalShareStore.getState();
  st.setActiveRoomId(roomId);
  if (activeClient && activeClient.kind === 'cloud') {
    activeClient.setRoomId?.(roomId);
    activeClient.emit('room:join', { roomId });
  }
}

export function useLocalShareEngine(): void {
  useEffect(() => {
    if (engineBootstrapped) return;
    engineBootstrapped = true;

    let pingInterval: ReturnType<typeof setInterval> | null = null;

    (async () => {
      const store = useLocalShareStore.getState();
      const settings = store.initSettings();
      store.initChatStorage();
      const detected = detectClientDevice();

      let mode: ServerMode = 'lan-host';
      try {
        const healthRes = await fetch('/api/health', { cache: 'no-store' });
        if (healthRes.ok) {
          const health = (await healthRes.json()) as { mode?: ServerMode };
          if (health.mode === 'vercel-cloud' || health.mode === 'lan-host') {
            mode = health.mode;
          }
        }
      } catch {
        // default to lan-host
      }

      store.setServerMode(mode);
      if (mode === 'vercel-cloud' && settings.defaultTransportMode !== 'webrtc-p2p') {
        store.updateSettings({ defaultTransportMode: 'webrtc-p2p' });
      }

      await refreshNetworkInfo();

      // Upgrade generic default name ("Windows PC" / "Android Phone") when hostName or hardware model is available
      const latestState = useLocalShareStore.getState();
      if (
        !latestState.settings.deviceNameCustomized &&
        isGenericDefaultDeviceName(latestState.settings.deviceName)
      ) {
        const enhanced = await detectEnhancedDeviceName(latestState.networkInfo);
        if (enhanced && enhanced !== latestState.settings.deviceName) {
          latestState.updateSettings({ deviceName: enhanced });
        }
      }

      // Handle ?room=<roomId> (Simple Mode direct link) or ?pair=<token> (Security Mode)
      let pairedRoomId: string | undefined;
      if (typeof window !== 'undefined') {
        const url = new URL(window.location.href);
        const directRoom = url.searchParams.get('room');
        const pairToken = url.searchParams.get('pair');
        if (directRoom) {
          pairedRoomId = directRoom;
          useLocalShareStore.getState().setActiveRoomId(directRoom);
          url.searchParams.delete('room');
          window.history.replaceState({}, '', url.pathname + url.search);
        } else if (pairToken) {
          try {
            const r = await fetch('/api/pairing/verify', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                token: pairToken,
                deviceId: settings.deviceId,
                deviceName: settings.deviceName,
                deviceType: settings.deviceType,
              }),
            });
            if (r.ok) {
              const data = (await r.json()) as { roomId?: string };
              if (data.roomId) {
                pairedRoomId = data.roomId;
                useLocalShareStore.getState().setActiveRoomId(data.roomId);
              }
              useLocalShareStore.getState().pushToast({
                title: 'Device paired',
                description:
                  mode === 'vercel-cloud'
                    ? 'Joined shared pairing room for direct P2P transfer.'
                    : 'This device is now trusted on the local network.',
                variant: 'success',
              });
            } else {
              const err = await r.json().catch(() => ({}));
              useLocalShareStore.getState().pushToast({
                title: 'Pairing failed',
                description: err.error || 'QR pairing token expired or invalid.',
                variant: 'warning',
              });
            }
          } finally {
            url.searchParams.delete('pair');
            window.history.replaceState({}, '', url.pathname + url.search);
          }
        }
      }

      const client: RealtimeClient =
        mode === 'vercel-cloud'
          ? createCloudRealtimeClient(
              settings.deviceId,
              pairedRoomId ?? useLocalShareStore.getState().activeRoomId ?? undefined
            )
          : createSocketIoRealtimeClient();

      activeClient = client;

      if (typeof window !== 'undefined') {
        window.__onAndroidDownloadSaved = (savedName, uri, mimeType) => {
          const st = useLocalShareStore.getState();
          const matching = Object.values(st.transfers)
            .filter((t) => t.direction === 'received')
            .sort((a, b) => b.createdAt - a.createdAt)[0];
          if (matching) {
            st.patchTransfer(matching.groupId, matching.fileId, matching.receiverId, {
              savedFileName: savedName,
              savedUri: uri,
              mimeType,
            });
          }
          st.pushToast({
            title: `Received ${savedName}`,
            description: 'Tap Open to launch this file.',
            variant: 'success',
            actionLabel: 'Open',
            onAction: () => {
              openReceivedFile({ uri, savedName, mimeType });
            },
          });
        };
      }

      const registerSelf = () => {
        const currentSettings = useLocalShareStore.getState().settings;
        client.emit(
          'device:register',
          {
            deviceId: currentSettings.deviceId,
            deviceName: currentSettings.deviceName,
            deviceType: currentSettings.deviceType,
            os: detected.os,
            browser: detected.browser,
          },
          (ack?: { ok: boolean; self?: PeerDevice; devices?: PeerDevice[] }) => {
            if (ack?.ok) {
              const st = useLocalShareStore.getState();
              if (ack.self) st.setSelfDevice({ ...ack.self, isSelf: true });
              if (ack.devices) st.setDevices(ack.devices);
              client.emit('walkie:join', { channel: st.walkieChannel });
              if (mode === 'lan-host') {
                client.emit(
                  'chat:history',
                  { limit: 150 },
                  (hAck?: { ok: boolean; messages?: ChatMessage[] }) => {
                    if (hAck?.ok && Array.isArray(hAck.messages)) {
                      const grouped = new Map<string, ChatMessage[]>();
                      for (const m of hAck.messages) {
                        const cid = resolveClientConversationId(m, st.settings.deviceId);
                        const arr = grouped.get(cid) ?? [];
                        arr.push(m);
                        grouped.set(cid, arr);
                      }
                      for (const [cid, list] of grouped.entries()) {
                        useLocalShareStore.getState().mergeChatMessages(cid, list);
                      }
                    }
                  }
                );
              } else {
                for (const code of st.globalChatRooms) {
                  void joinGlobalChatRoomAndSync(code);
                }
              }
            }
          }
        );
      };

      client.on('connect', () => {
        useLocalShareStore.getState().setConnectionState('connected');
        registerSelf();
        refreshNetworkInfo();
      });

      client.on('disconnect', () => {
        useLocalShareStore.getState().setConnectionState('disconnected');
      });

      client.on('connect_error', () => {
        useLocalShareStore.getState().setConnectionState('disconnected');
      });

      client.on('devices:list', (devices: PeerDevice[]) => {
        const myId = useLocalShareStore.getState().settings.deviceId;
        const marked = devices.map((d) => ({ ...d, isSelf: d.id === myId }));
        const self = marked.find((d) => d.id === myId) ?? null;
        useLocalShareStore.getState().setDevices(marked);
        if (self) useLocalShareStore.getState().setSelfDevice(self);
      });

      client.on('chat:message', (msg: ChatMessage) => {
        const st = useLocalShareStore.getState();
        const myId = st.settings.deviceId;
        const convId = resolveClientConversationId(msg, myId);
        const onChatPage =
          typeof window !== 'undefined' && window.location.pathname === '/chat';
        const isViewingThis = onChatPage && st.activeChatConvId === convId;
        const isFromOther = msg.senderId !== myId;

        st.addChatMessage(convId, msg, {
          incrementUnread: isFromOther && !isViewingThis,
        });

        if (isFromOther && !isViewingThis) {
          const preview =
            msg.text.length > 60 ? `${msg.text.slice(0, 60)}...` : msg.text;
          st.pushToast({
            title:
              msg.scope === 'global-room'
                ? `${msg.senderName} (${msg.roomCode || 'GLOBAL'})`
                : msg.scope === 'local-room'
                ? `${msg.senderName} (Nearby Chat)`
                : msg.senderName,
            description: preview,
            variant: 'default',
          });
        }
      });

      client.on('chat:typing', (ev: ChatTypingEvent) => {
        const st = useLocalShareStore.getState();
        if (ev.deviceId === st.settings.deviceId) return;
        st.setChatTyping(ev.conversationId, ev.deviceId, ev.deviceName, ev.isTyping);
      });

      client.on(
        'chat:read',
        (ev: { conversationId: string; messageIds: string[] }) => {
          useLocalShareStore
            .getState()
            .updateChatMessagesStatus(ev.conversationId, ev.messageIds, 'read');
        }
      );

      client.on('device:updated', (device: PeerDevice) => {
        const st = useLocalShareStore.getState();
        const myId = st.settings.deviceId;
        const updatedList = st.devices.map((d) =>
          d.id === device.id ? { ...device, isSelf: d.id === myId } : d
        );
        st.setDevices(updatedList);
        if (device.id === myId) {
          st.setSelfDevice({ ...device, isSelf: true });
        }
      });

      client.on('transfer:incoming', (offer: IncomingOffer) => {
        const st = useLocalShareStore.getState();
        st.addIncomingOffer(offer);

        if (st.settings.autoAccept) {
          acceptIncomingOffer(offer);
        } else {
          st.pushToast({
            title: `Incoming files from ${offer.sender.name}`,
            description: `${offer.files.length} file${
              offer.files.length > 1 ? 's' : ''
            } ready for acceptance`,
            variant: 'default',
          });
        }
      });

      client.on(
        'transfer:accepted-ack',
        async (payload: {
          groupId: string;
          receiverId: string;
          files: Array<{
            fileId: string;
            downloadUrl: string | null;
            downloadToken: string | null;
            transportMode: TransportMode;
          }>;
        }) => {
          const st = useLocalShareStore.getState();
          const maxConc = st.settings.maxSimultaneousTransfers;

          const tasks = payload.files
            .filter((f) => f.transportMode === 'lan-direct' && f.downloadUrl)
            .map((f) => async () => {
              const key = transferKey(payload.groupId, f.fileId, payload.receiverId);
              const stateItem = useLocalShareStore.getState().transfers[key];
              if (!stateItem || !f.downloadUrl) return;

              const controller = new AbortController();
              activeAbortControllers.set(key, controller);

              try {
                useLocalShareStore
                  .getState()
                  .patchTransfer(payload.groupId, f.fileId, payload.receiverId, {
                    status: 'transferring',
                    downloadUrl: f.downloadUrl,
                    downloadToken: f.downloadToken,
                  });

                const res = await downloadFileStream({
                  downloadUrl: f.downloadUrl,
                  fileName: stateItem.sanitizedName,
                  fileSize: stateItem.fileSize,
                  directoryHandle: useLocalShareStore.getState().directoryHandle,
                  signal: controller.signal,
                  onProgress: (received, total, speedBps, etaSec) => {
                    useLocalShareStore
                      .getState()
                      .patchTransfer(payload.groupId, f.fileId, payload.receiverId, {
                        bytesTransferred: received,
                        totalBytes: total,
                        speedBps,
                        etaSeconds: etaSec,
                        progress:
                          total > 0 ? Math.min(100, (received / total) * 100) : 100,
                      });
                  },
                });

                if (res.receiverChecksum) {
                  client.emit('transfer:receiver-verified', {
                    groupId: payload.groupId,
                    fileId: f.fileId,
                    receiverId: payload.receiverId,
                    checksum: res.receiverChecksum,
                  });
                  useLocalShareStore
                    .getState()
                    .patchTransfer(payload.groupId, f.fileId, payload.receiverId, {
                      receiverChecksum: res.receiverChecksum,
                      status: 'completed',
                      progress: 100,
                      savedFileName: res.savedName ?? stateItem.sanitizedName,
                      savedUri: res.savedUri ?? null,
                      previewUrl: res.previewUrl ?? null,
                      mimeType: res.mimeType ?? stateItem.mimeType,
                      completedAt: Date.now(),
                    });
                  persistCloudHistoryIfNeeded(payload.groupId, f.fileId, payload.receiverId);
                  if (!res.usedNativeBrowserDownload) {
                    const finalName = res.savedName ?? stateItem.sanitizedName;
                    useLocalShareStore.getState().pushToast({
                      title: `Received ${finalName}`,
                      description: 'File is ready.',
                      variant: 'success',
                      actionLabel:
                        res.savedUri || res.previewUrl || getAndroidBridge() ? 'Open' : undefined,
                      onAction: () => {
                        openReceivedFile({
                          uri: res.savedUri,
                          savedName: finalName,
                          mimeType: res.mimeType ?? stateItem.mimeType,
                          previewUrl: res.previewUrl,
                        });
                      },
                    });
                  }
                }
              } catch (err) {
                if (!(err instanceof DOMException && err.name === 'AbortError')) {
                  useLocalShareStore
                    .getState()
                    .patchTransfer(payload.groupId, f.fileId, payload.receiverId, {
                      status: 'failed',
                      errorMessage:
                        err instanceof Error ? err.message : 'Download failed',
                    });
                }
              } finally {
                activeAbortControllers.delete(key);
              }
            });

          await runWithConcurrency(tasks, maxConc);
        }
      );

      client.on(
        'transfer:ready-for-download',
        async (payload: {
          groupId: string;
          fileId: string;
          receiverId: string;
          downloadUrl: string;
          serverChecksum: string | null;
        }) => {
          const key = transferKey(payload.groupId, payload.fileId, payload.receiverId);
          const stateItem = useLocalShareStore.getState().transfers[key];
          if (!stateItem) return;

          const controller = new AbortController();
          activeAbortControllers.set(key, controller);

          try {
            useLocalShareStore
              .getState()
              .patchTransfer(payload.groupId, payload.fileId, payload.receiverId, {
                status: 'transferring',
                downloadUrl: payload.downloadUrl,
                serverChecksum: payload.serverChecksum,
              });

            const res = await downloadFileStream({
              downloadUrl: payload.downloadUrl,
              fileName: stateItem.sanitizedName,
              fileSize: stateItem.fileSize,
              directoryHandle: useLocalShareStore.getState().directoryHandle,
              signal: controller.signal,
              onProgress: (received, total, speedBps, etaSec) => {
                useLocalShareStore
                  .getState()
                  .patchTransfer(payload.groupId, payload.fileId, payload.receiverId, {
                    bytesTransferred: received,
                    totalBytes: total,
                    speedBps,
                    etaSeconds: etaSec,
                    progress: total > 0 ? Math.min(100, (received / total) * 100) : 100,
                  });
              },
            });

            if (res.receiverChecksum) {
              client.emit('transfer:receiver-verified', {
                groupId: payload.groupId,
                fileId: payload.fileId,
                receiverId: payload.receiverId,
                checksum: res.receiverChecksum,
              });
              useLocalShareStore
                .getState()
                .patchTransfer(payload.groupId, payload.fileId, payload.receiverId, {
                  receiverChecksum: res.receiverChecksum,
                  status: 'completed',
                  progress: 100,
                  savedFileName: res.savedName ?? stateItem.sanitizedName,
                  savedUri: res.savedUri ?? null,
                  previewUrl: res.previewUrl ?? null,
                  mimeType: res.mimeType ?? stateItem.mimeType,
                  completedAt: Date.now(),
                });
              persistCloudHistoryIfNeeded(payload.groupId, payload.fileId, payload.receiverId);
              if (!res.usedNativeBrowserDownload) {
                const finalName = res.savedName ?? stateItem.sanitizedName;
                useLocalShareStore.getState().pushToast({
                  title: `Received ${finalName}`,
                  description: 'File is ready.',
                  variant: 'success',
                  actionLabel:
                    res.savedUri || res.previewUrl || getAndroidBridge() ? 'Open' : undefined,
                  onAction: () => {
                    openReceivedFile({
                      uri: res.savedUri,
                      savedName: finalName,
                      mimeType: res.mimeType ?? stateItem.mimeType,
                      previewUrl: res.previewUrl,
                    });
                  },
                });
              }
            }
          } catch (err) {
            if (!(err instanceof DOMException && err.name === 'AbortError')) {
              useLocalShareStore
                .getState()
                .patchTransfer(payload.groupId, payload.fileId, payload.receiverId, {
                  status: 'failed',
                  errorMessage: err instanceof Error ? err.message : 'Download failed',
                });
            }
          } finally {
            activeAbortControllers.delete(key);
          }
        }
      );

      client.on(
        'transfer:accepted',
        async (payload: {
          groupId: string;
          receiverId: string;
          files: Array<{
            fileId: string;
            uploadUrl: string | null;
            uploadToken: string | null;
            transportMode: TransportMode;
          }>;
        }) => {
          const st = useLocalShareStore.getState();
          const maxConc = st.settings.maxSimultaneousTransfers;
          const useStun = st.serverMode === 'vercel-cloud';

          const tasks = payload.files.map((f) => async () => {
            const fileObj = outgoingFileRegistry.get(f.fileId);
            if (!fileObj) return;

            const key = transferKey(payload.groupId, f.fileId, payload.receiverId);
            const controller = new AbortController();
            activeAbortControllers.set(key, controller);

            try {
              useLocalShareStore
                .getState()
                .patchTransfer(payload.groupId, f.fileId, payload.receiverId, {
                  status: 'transferring',
                  uploadUrl: f.uploadUrl,
                  uploadToken: f.uploadToken,
                  transportMode: f.transportMode,
                });

              if (f.transportMode === 'webrtc-p2p') {
                const checksum = await sendFileViaWebRtc({
                  client,
                  targetDeviceId: payload.receiverId,
                  groupId: payload.groupId,
                  fileId: f.fileId,
                  file: fileObj,
                  useStun,
                  signal: controller.signal,
                  onProgress: (sent, total, speedBps, etaSec) => {
                    useLocalShareStore
                      .getState()
                      .patchTransfer(payload.groupId, f.fileId, payload.receiverId, {
                        bytesTransferred: sent,
                        totalBytes: total,
                        speedBps,
                        etaSeconds: etaSec,
                        progress: total > 0 ? Math.min(100, (sent / total) * 100) : 100,
                      });
                  },
                });

                client.emit('transfer:sender-checksum', {
                  groupId: payload.groupId,
                  fileId: f.fileId,
                  checksum,
                });

                useLocalShareStore
                  .getState()
                  .patchTransfer(payload.groupId, f.fileId, payload.receiverId, {
                    senderChecksum: checksum,
                    status: 'completed',
                    progress: 100,
                    completedAt: Date.now(),
                  });
                persistCloudHistoryIfNeeded(payload.groupId, f.fileId, payload.receiverId);
              } else if (f.transportMode === 'lan-direct' && f.uploadUrl) {
                const res = await uploadFileLivePipe(
                  fileObj,
                  f.uploadUrl,
                  (sent, total) => {
                    useLocalShareStore
                      .getState()
                      .patchTransfer(payload.groupId, f.fileId, payload.receiverId, {
                        bytesTransferred: sent,
                        totalBytes: total,
                        progress: total > 0 ? Math.min(100, (sent / total) * 100) : 100,
                      });
                  },
                  controller.signal
                );

                client.emit('transfer:sender-checksum', {
                  groupId: payload.groupId,
                  fileId: f.fileId,
                  checksum: res.senderChecksum,
                });

                useLocalShareStore
                  .getState()
                  .patchTransfer(payload.groupId, f.fileId, payload.receiverId, {
                    senderChecksum: res.senderChecksum,
                    serverChecksum: res.serverChecksum,
                    checksumVerified:
                      res.serverChecksum !== null
                        ? res.senderChecksum === res.serverChecksum
                        : null,
                  });
              } else if (f.transportMode === 'lan-spool' && f.uploadToken) {
                const res = await uploadFileChunkedSpool(
                  fileObj,
                  payload.groupId,
                  f.fileId,
                  f.uploadToken,
                  (sent, total, speedBps, etaSec) => {
                    useLocalShareStore
                      .getState()
                      .patchTransfer(payload.groupId, f.fileId, payload.receiverId, {
                        bytesTransferred: sent,
                        totalBytes: total,
                        speedBps,
                        etaSeconds: etaSec,
                        progress: total > 0 ? Math.min(100, (sent / total) * 100) : 100,
                      });
                  },
                  controller.signal
                );

                client.emit('transfer:sender-checksum', {
                  groupId: payload.groupId,
                  fileId: f.fileId,
                  checksum: res.senderChecksum,
                });
              }
            } catch (err) {
              if (!(err instanceof DOMException && err.name === 'AbortError')) {
                useLocalShareStore
                  .getState()
                  .patchTransfer(payload.groupId, f.fileId, payload.receiverId, {
                    status: 'failed',
                    errorMessage: err instanceof Error ? err.message : 'Upload failed',
                  });
                persistCloudHistoryIfNeeded(payload.groupId, f.fileId, payload.receiverId);
              }
            } finally {
              activeAbortControllers.delete(key);
            }
          });

          await runWithConcurrency(tasks, maxConc);
        }
      );

      client.on(
        'transfer:retry-ready',
        async (payload: {
          groupId: string;
          fileId: string;
          receiverId: string;
          uploadUrl?: string;
          uploadToken?: string;
          downloadUrl?: string;
          downloadToken?: string;
          uploadAlreadyComplete?: boolean;
          transportMode: TransportMode;
        }) => {
          const st = useLocalShareStore.getState();
          const myId = st.settings.deviceId;
          const useStun = st.serverMode === 'vercel-cloud';
          const key = transferKey(payload.groupId, payload.fileId, payload.receiverId);
          const item = st.transfers[key];
          if (!item) return;

          const controller = new AbortController();
          activeAbortControllers.set(key, controller);

          st.patchTransfer(payload.groupId, payload.fileId, payload.receiverId, {
            status: 'transferring',
            errorMessage: null,
            transportMode: payload.transportMode,
            downloadUrl: payload.downloadUrl ?? item.downloadUrl,
            uploadUrl: payload.uploadUrl ?? item.uploadUrl,
          });

          try {
            if (item.direction === 'sent') {
              const fileObj = outgoingFileRegistry.get(payload.fileId);
              if (!fileObj) return;

              if (payload.transportMode === 'webrtc-p2p') {
                const checksum = await sendFileViaWebRtc({
                  client,
                  targetDeviceId: payload.receiverId,
                  groupId: payload.groupId,
                  fileId: payload.fileId,
                  file: fileObj,
                  useStun,
                  signal: controller.signal,
                  onProgress: (sent, total, speedBps, etaSec) => {
                    useLocalShareStore
                      .getState()
                      .patchTransfer(payload.groupId, payload.fileId, payload.receiverId, {
                        bytesTransferred: sent,
                        totalBytes: total,
                        speedBps,
                        etaSeconds: etaSec,
                        progress: total > 0 ? (sent / total) * 100 : 100,
                      });
                  },
                });
                client.emit('transfer:sender-checksum', {
                  groupId: payload.groupId,
                  fileId: payload.fileId,
                  checksum,
                });
                useLocalShareStore
                  .getState()
                  .patchTransfer(payload.groupId, payload.fileId, payload.receiverId, {
                    senderChecksum: checksum,
                    status: 'completed',
                    progress: 100,
                    completedAt: Date.now(),
                  });
                persistCloudHistoryIfNeeded(payload.groupId, payload.fileId, payload.receiverId);
              } else if (payload.transportMode === 'lan-direct' && payload.uploadUrl) {
                const res = await uploadFileLivePipe(
                  fileObj,
                  payload.uploadUrl,
                  undefined,
                  controller.signal
                );
                client.emit('transfer:sender-checksum', {
                  groupId: payload.groupId,
                  fileId: payload.fileId,
                  checksum: res.senderChecksum,
                });
              } else if (payload.uploadToken && !payload.uploadAlreadyComplete) {
                const res = await uploadFileChunkedSpool(
                  fileObj,
                  payload.groupId,
                  payload.fileId,
                  payload.uploadToken,
                  (sent, total, speedBps, etaSec) => {
                    useLocalShareStore
                      .getState()
                      .patchTransfer(payload.groupId, payload.fileId, payload.receiverId, {
                        bytesTransferred: sent,
                        totalBytes: total,
                        speedBps,
                        etaSeconds: etaSec,
                        progress: total > 0 ? (sent / total) * 100 : 100,
                      });
                  },
                  controller.signal
                );
                client.emit('transfer:sender-checksum', {
                  groupId: payload.groupId,
                  fileId: payload.fileId,
                  checksum: res.senderChecksum,
                });
              }
            } else if (item.receiverId === myId && payload.downloadUrl) {
              const res = await downloadFileStream({
                downloadUrl: payload.downloadUrl,
                fileName: item.sanitizedName,
                fileSize: item.fileSize,
                directoryHandle: useLocalShareStore.getState().directoryHandle,
                signal: controller.signal,
                onProgress: (received, total, speedBps, etaSec) => {
                  useLocalShareStore
                    .getState()
                    .patchTransfer(payload.groupId, payload.fileId, payload.receiverId, {
                      bytesTransferred: received,
                      totalBytes: total,
                      speedBps,
                      etaSeconds: etaSec,
                      progress: total > 0 ? (received / total) * 100 : 100,
                    });
                },
              });
              if (res.receiverChecksum) {
                client.emit('transfer:receiver-verified', {
                  groupId: payload.groupId,
                  fileId: payload.fileId,
                  receiverId: payload.receiverId,
                  checksum: res.receiverChecksum,
                });
              }
            }
          } catch (err) {
            if (!(err instanceof DOMException && err.name === 'AbortError')) {
              useLocalShareStore
                .getState()
                .patchTransfer(payload.groupId, payload.fileId, payload.receiverId, {
                  status: 'failed',
                  errorMessage: err instanceof Error ? err.message : 'Retry failed',
                });
              persistCloudHistoryIfNeeded(payload.groupId, payload.fileId, payload.receiverId);
            }
          } finally {
            activeAbortControllers.delete(key);
          }
        }
      );

      client.on(
        'transfer:progress',
        (payload: {
          groupId: string;
          fileId: string;
          receiverId: string;
          status: TransferStatus;
          bytesTransferred?: number;
          totalBytes?: number;
          speedBps?: number;
          etaSeconds?: number | null;
          progress?: number;
          serverChecksum?: string | null;
          senderChecksum?: string | null;
          checksumVerified?: boolean | null;
          errorMessage?: string | null;
        }) => {
          const st = useLocalShareStore.getState();
          const current = st.transfers[transferKey(payload.groupId, payload.fileId, payload.receiverId)];
          st.patchTransfer(payload.groupId, payload.fileId, payload.receiverId, {
            status: payload.status,
            bytesTransferred: payload.bytesTransferred ?? current?.bytesTransferred ?? 0,
            totalBytes: payload.totalBytes ?? current?.totalBytes ?? 0,
            speedBps: payload.speedBps ?? current?.speedBps ?? 0,
            etaSeconds: payload.etaSeconds !== undefined ? payload.etaSeconds : current?.etaSeconds ?? null,
            progress: payload.progress ?? current?.progress ?? 0,
            serverChecksum: payload.serverChecksum ?? undefined,
            senderChecksum: payload.senderChecksum ?? undefined,
            checksumVerified: payload.checksumVerified ?? undefined,
            errorMessage: payload.errorMessage ?? undefined,
            completedAt: payload.status === 'completed' ? Date.now() : undefined,
          });
          if (payload.status === 'completed' || payload.status === 'failed') {
            persistCloudHistoryIfNeeded(payload.groupId, payload.fileId, payload.receiverId);
          }
        }
      );

      client.on(
        'transfer:checksum',
        (payload: {
          groupId: string;
          fileId: string;
          receiverId?: string;
          senderChecksum?: string | null;
          serverChecksum?: string | null;
          receiverChecksum?: string | null;
          checksumVerified?: boolean | null;
        }) => {
          const st = useLocalShareStore.getState();
          for (const t of Object.values(st.transfers)) {
            if (
              t.groupId === payload.groupId &&
              t.fileId === payload.fileId &&
              (!payload.receiverId || t.receiverId === payload.receiverId)
            ) {
              const verified =
                payload.checksumVerified ??
                (payload.senderChecksum && t.receiverChecksum
                  ? payload.senderChecksum.toLowerCase() === t.receiverChecksum.toLowerCase()
                  : t.checksumVerified);
              st.patchTransfer(t.groupId, t.fileId, t.receiverId, {
                senderChecksum: payload.senderChecksum ?? t.senderChecksum,
                serverChecksum: payload.serverChecksum ?? t.serverChecksum,
                receiverChecksum: payload.receiverChecksum ?? t.receiverChecksum,
                checksumVerified: verified,
              });
              persistCloudHistoryIfNeeded(t.groupId, t.fileId, t.receiverId);
            }
          }
        }
      );

      client.on(
        'transfer:rejected',
        (payload: { groupId: string; receiverId: string; reason?: string }) => {
          const st = useLocalShareStore.getState();
          for (const t of Object.values(st.transfers)) {
            if (t.groupId === payload.groupId && t.receiverId === payload.receiverId) {
              st.patchTransfer(t.groupId, t.fileId, t.receiverId, {
                status: 'rejected',
                errorMessage: payload.reason ?? 'Declined by receiver',
                completedAt: Date.now(),
              });
              persistCloudHistoryIfNeeded(t.groupId, t.fileId, t.receiverId);
            }
          }
        }
      );

      client.on(
        'transfer:cancelled',
        (payload: { groupId: string; fileId?: string; receiverId: string }) => {
          const st = useLocalShareStore.getState();
          for (const t of Object.values(st.transfers)) {
            if (
              t.groupId === payload.groupId &&
              (!payload.fileId || t.fileId === payload.fileId) &&
              t.receiverId === payload.receiverId
            ) {
              const key = transferKey(t.groupId, t.fileId, t.receiverId);
              activeAbortControllers.get(key)?.abort();
              activeAbortControllers.delete(key);
              st.patchTransfer(t.groupId, t.fileId, t.receiverId, {
                status: 'cancelled',
                errorMessage: 'Transfer cancelled',
                completedAt: Date.now(),
              });
              persistCloudHistoryIfNeeded(t.groupId, t.fileId, t.receiverId);
            }
          }
        }
      );

      client.on(
        'webrtc:offer',
        (data: {
          fromDeviceId: string;
          groupId: string;
          fileId?: string;
          payload: RTCSessionDescriptionInit;
        }) => {
          if (!data.fileId) return;
          const st = useLocalShareStore.getState();
          const myId = st.settings.deviceId;
          const useStun = st.serverMode === 'vercel-cloud';
          const fileId = data.fileId;

          attachWebRtcReceiver({
            client,
            fromDeviceId: data.fromDeviceId,
            groupId: data.groupId,
            fileId,
            offer: data.payload,
            useStun,
            directoryHandle: st.directoryHandle,
            onProgress: (received, total, speedBps, etaSec) => {
              useLocalShareStore
                .getState()
                .patchTransfer(data.groupId, fileId, myId, {
                  status: 'transferring',
                  bytesTransferred: received,
                  totalBytes: total,
                  speedBps,
                  etaSeconds: etaSec,
                  progress: total > 0 ? Math.min(100, (received / total) * 100) : 100,
                });
            },
            onComplete: (checksum, saved) => {
              client.emit('transfer:receiver-verified', {
                groupId: data.groupId,
                fileId,
                receiverId: myId,
                checksum,
              });
              const cur =
                useLocalShareStore.getState().transfers[transferKey(data.groupId, fileId, myId)];
              const verified = cur?.senderChecksum
                ? cur.senderChecksum.toLowerCase() === checksum.toLowerCase()
                : true;
              const finalName = saved?.savedName ?? cur?.sanitizedName ?? 'received-file';
              useLocalShareStore
                .getState()
                .patchTransfer(data.groupId, fileId, myId, {
                  status: 'completed',
                  progress: 100,
                  receiverChecksum: checksum,
                  checksumVerified: verified,
                  savedFileName: finalName,
                  savedUri: saved?.savedUri ?? null,
                  previewUrl: saved?.previewUrl ?? null,
                  mimeType: saved?.mimeType ?? cur?.mimeType,
                  completedAt: Date.now(),
                });
              persistCloudHistoryIfNeeded(data.groupId, fileId, myId);
              useLocalShareStore.getState().pushToast({
                title: `Received ${finalName}`,
                description: 'Tap Open to launch this file.',
                variant: 'success',
                actionLabel:
                  saved?.savedUri || saved?.previewUrl || getAndroidBridge() ? 'Open' : undefined,
                onAction: () => {
                  openReceivedFile({
                    uri: saved?.savedUri,
                    savedName: finalName,
                    mimeType: saved?.mimeType ?? cur?.mimeType,
                    previewUrl: saved?.previewUrl,
                  });
                },
              });
            },
            onError: (err) => {
              useLocalShareStore
                .getState()
                .patchTransfer(data.groupId, fileId, myId, {
                  status: 'failed',
                  errorMessage: err.message,
                });
              persistCloudHistoryIfNeeded(data.groupId, fileId, myId);
            },
          });
        }
      );

      client.on(
        'walkie:channel-state',
        (payload: {
          channel: WalkieChannel;
          members: WalkieMember[];
          activeSpeaker: WalkieSpeakerState | null;
        }) => {
          const st = useLocalShareStore.getState();
          if (payload.channel === st.walkieChannel) {
            st.setWalkieChannelState(payload.members, payload.activeSpeaker);
          }
        }
      );

      client.on(
        'walkie:speaker',
        (payload: { channel: WalkieChannel; speaker: WalkieSpeakerState | null }) => {
          const st = useLocalShareStore.getState();
          if (payload.channel !== st.walkieChannel) return;
          const prev = st.walkieActiveSpeaker;
          st.setWalkieActiveSpeaker(payload.speaker);

          if (!st.walkieMuted && st.walkieRogerBeep) {
            if (!prev && payload.speaker && payload.speaker.deviceId !== st.settings.deviceId) {
              walkieAudioEngine.playRogerBeep('start');
              getAndroidBridge()?.vibrate(35);
            } else if (prev && !payload.speaker && prev.deviceId !== st.settings.deviceId) {
              walkieAudioEngine.playRogerBeep('end');
            }
          }
          if (!payload.speaker) {
            st.setWalkieOutputLevel(0);
          }
        }
      );

      client.on(
        'walkie:audio-chunk',
        (payload: {
          fromDeviceId: string;
          fromDeviceName: string;
          channel: WalkieChannel;
          pcmBase64: string;
          sampleRate: number;
        }) => {
          const st = useLocalShareStore.getState();
          if (st.walkieMuted || payload.channel !== st.walkieChannel) return;
          const level = walkieAudioEngine.playIncomingChunk(
            payload.pcmBase64,
            payload.sampleRate
          );
          st.setWalkieOutputLevel(level);
        }
      );

      client.on(
        'transfer:peer-received',
        (payload: {
          groupId: string;
          fileId: string;
          fileName: string;
          savedFileName: string;
          savedPath: string;
          fileSize: number;
          mimeType: string;
          senderId: string;
          senderName: string;
          receiverId: string;
          receiverName: string;
          checksum: string;
          startedAt: number;
          completedAt: number;
        }) => {
          const st = useLocalShareStore.getState();
          st.upsertTransfer({
            groupId: payload.groupId,
            fileId: payload.fileId,
            fileName: payload.fileName,
            sanitizedName: payload.savedFileName,
            savedFileName: payload.savedFileName,
            savedPath: payload.savedPath,
            fileSize: payload.fileSize,
            mimeType: payload.mimeType,
            isExecutableWarning: false,
            senderId: payload.senderId,
            senderName: payload.senderName,
            receiverId: payload.receiverId,
            receiverName: payload.receiverName,
            direction: 'received',
            status: 'completed',
            transportMode: 'lan-direct',
            bytesTransferred: payload.fileSize,
            totalBytes: payload.fileSize,
            speedBps: 0,
            etaSeconds: 0,
            progress: 100,
            serverChecksum: payload.checksum,
            checksumVerified: true,
            createdAt: payload.startedAt,
            completedAt: payload.completedAt,
          });
          st.pushToast({
            title: `Received ${payload.savedFileName}`,
            description: `From ${payload.senderName}`,
            variant: 'success',
            actionLabel: getDesktopBridge() ? 'Open' : undefined,
            onAction: () => {
              openReceivedFile({
                savedPath: payload.savedPath,
                savedName: payload.savedFileName,
                mimeType: payload.mimeType,
              });
            },
          });
        }
      );

      client.connect();

      pingInterval = setInterval(() => {
        if (!client.isConnected()) return;
        const sentAt = performance.now();
        client.emit('ping:measure', Date.now(), () => {
          const rtt = Math.max(1, Math.round(performance.now() - sentAt));
          useLocalShareStore.getState().setLatencyMs(rtt);
        });
      }, 10_000);
    })();

    return () => {
      if (pingInterval) clearInterval(pingInterval);
    };
  }, []);
}

export async function sendFilesToDevices(params: {
  files: SelectedFileItem[];
  targetDeviceIds: string[];
  transportMode: TransportMode;
}): Promise<{ ok: boolean; error?: string }> {
  const st = useLocalShareStore.getState();
  if (!activeClient || !activeClient.isConnected()) {
    return { ok: false, error: 'Not connected to the signaling server.' };
  }
  if (params.files.length === 0 || params.targetDeviceIds.length === 0) {
    return { ok: false, error: 'Select at least one file and one destination device.' };
  }

  const requestedMode: TransportMode =
    st.serverMode === 'vercel-cloud' ? 'webrtc-p2p' : params.transportMode;

  const effectiveMode: TransportMode =
    params.targetDeviceIds.length > 1 && requestedMode === 'lan-direct'
      ? 'lan-spool'
      : requestedMode;

  const groupId = generateId();
  for (const item of params.files) {
    outgoingFileRegistry.set(item.fileId, item.file);
  }

  const now = Date.now();
  const meshTargets = params.targetDeviceIds.filter((id) => {
    const dev = st.devices.find((d) => d.id === id);
    return Boolean(dev?.isMeshPeer);
  });
  const socketTargets = params.targetDeviceIds.filter((id) => !meshTargets.includes(id));

  // Direct stream to standalone offline mesh peers (Android/iOS/Desktop) via local proxy
  for (const targetId of meshTargets) {
    const target = st.devices.find((d) => d.id === targetId);
    for (const item of params.files) {
      st.upsertTransfer({
        groupId,
        fileId: item.fileId,
        fileName: item.file.name,
        sanitizedName: item.sanitizedName,
        fileSize: item.file.size,
        mimeType: item.file.type || 'application/octet-stream',
        isExecutableWarning: item.isExecutableWarning,
        senderId: st.settings.deviceId,
        senderName: st.settings.deviceName,
        receiverId: targetId,
        receiverName: target?.name ?? 'Offline Peer',
        direction: 'sent',
        status: 'transferring',
        transportMode: 'lan-direct',
        bytesTransferred: 0,
        totalBytes: item.file.size,
        speedBps: 0,
        etaSeconds: null,
        progress: 0,
        createdAt: now,
      });

      const qs = new URLSearchParams({
        targetDeviceId: targetId,
        name: item.file.name,
        size: String(item.file.size),
        mimeType: item.file.type || 'application/octet-stream',
        senderId: st.settings.deviceId,
        senderName: st.settings.deviceName,
        groupId,
        fileId: item.fileId,
      });
      void uploadFileLivePipe(
        item.file,
        `/api/peer/proxy-send?${qs.toString()}`,
        (sent, total) => {
          useLocalShareStore
            .getState()
            .patchTransfer(groupId, item.fileId, targetId, {
              bytesTransferred: sent,
              totalBytes: total,
              progress: total > 0 ? Math.min(100, (sent / total) * 100) : 100,
            });
        }
      ).then((res) => {
        useLocalShareStore
          .getState()
          .patchTransfer(groupId, item.fileId, targetId, {
            status: 'completed',
            progress: 100,
            serverChecksum: res.serverChecksum,
            senderChecksum: res.senderChecksum,
            checksumVerified: true,
            completedAt: Date.now(),
          });
      }).catch((err) => {
        useLocalShareStore
          .getState()
          .patchTransfer(groupId, item.fileId, targetId, {
            status: 'failed',
            errorMessage: err instanceof Error ? err.message : 'Peer transfer failed',
          });
      });
    }
  }

  if (socketTargets.length === 0) {
    st.clearSelectedFiles();
    return { ok: true };
  }

  for (const targetId of socketTargets) {
    const target = st.devices.find((d) => d.id === targetId);
    for (const item of params.files) {
      st.upsertTransfer({
        groupId,
        fileId: item.fileId,
        fileName: item.file.name,
        sanitizedName: item.sanitizedName,
        fileSize: item.file.size,
        mimeType: item.file.type || 'application/octet-stream',
        isExecutableWarning: item.isExecutableWarning,
        senderId: st.settings.deviceId,
        senderName: st.settings.deviceName,
        receiverId: targetId,
        receiverName: target?.name ?? 'Peer Device',
        direction: 'sent',
        status: 'pending_acceptance',
        transportMode: effectiveMode,
        bytesTransferred: 0,
        totalBytes: item.file.size,
        speedBps: 0,
        etaSeconds: null,
        progress: 0,
        createdAt: now,
      });
    }
  }

  return new Promise((resolve) => {
    activeClient!.emit(
      'transfer:offer',
      {
        groupId,
        targetDeviceIds: socketTargets,
        transportMode: requestedMode,
        files: params.files.map((f) => ({
          fileId: f.fileId,
          name: f.file.name,
          size: f.file.size,
          mimeType: f.file.type || 'application/octet-stream',
        })),
      },
      (ack?: { ok: boolean; error?: string }) => {
        if (!ack?.ok) {
          resolve({ ok: false, error: ack?.error || 'Failed to send offer' });
          return;
        }
        st.clearSelectedFiles();
        resolve({ ok: true });
      }
    );
  });
}

export function acceptIncomingOffer(offer: IncomingOffer): void {
  const st = useLocalShareStore.getState();
  if (!activeClient) return;
  const myId = st.settings.deviceId;
  const myName = st.settings.deviceName;

  for (const f of offer.files) {
    st.upsertTransfer({
      groupId: offer.groupId,
      fileId: f.fileId,
      fileName: f.name,
      sanitizedName: f.sanitizedName,
      fileSize: f.size,
      mimeType: f.mimeType,
      isExecutableWarning: f.isExecutableWarning,
      senderId: offer.sender.id,
      senderName: offer.sender.name,
      receiverId: myId,
      receiverName: myName,
      direction: 'received',
      status: 'accepted',
      transportMode: offer.transportMode,
      bytesTransferred: 0,
      totalBytes: f.size,
      speedBps: 0,
      etaSeconds: null,
      progress: 0,
      createdAt: Date.now(),
    });
  }

  st.removeIncomingOffer(offer.groupId);
  activeClient.emit('transfer:accept', { groupId: offer.groupId });
}

export function rejectIncomingOffer(groupId: string): void {
  const st = useLocalShareStore.getState();
  st.removeIncomingOffer(groupId);
  activeClient?.emit('transfer:reject', {
    groupId,
    reason: 'Declined by receiver',
  });
}

export function cancelTransferLeg(
  groupId: string,
  fileId: string,
  receiverId: string
): void {
  const key = transferKey(groupId, fileId, receiverId);
  activeAbortControllers.get(key)?.abort();
  activeAbortControllers.delete(key);
  activeClient?.emit('transfer:cancel', { groupId, fileId, receiverId });
  useLocalShareStore.getState().patchTransfer(groupId, fileId, receiverId, {
    status: 'cancelled',
    errorMessage: 'Transfer cancelled',
    completedAt: Date.now(),
  });
  persistCloudHistoryIfNeeded(groupId, fileId, receiverId);
}

export function retryTransferLeg(
  groupId: string,
  fileId: string,
  receiverId: string,
  transportMode?: TransportMode
): void {
  activeClient?.emit('transfer:retry', {
    groupId,
    fileId,
    receiverId,
    transportMode,
  });
}

export function updateDeviceIdentity(deviceName: string, deviceType: DeviceType): void {
  const st = useLocalShareStore.getState();
  st.updateSettings({ deviceName, deviceType, deviceNameCustomized: true });
  activeClient?.emit('device:update', { deviceName, deviceType });
}

export function joinWalkieChannel(channel: WalkieChannel): void {
  const st = useLocalShareStore.getState();
  st.setWalkieChannel(channel);
  st.setWalkieTargetDeviceId(null);
  activeClient?.emit(
    'walkie:join',
    { channel },
    (ack?: {
      ok: boolean;
      members?: WalkieMember[];
      activeSpeaker?: WalkieSpeakerState | null;
    }) => {
      if (ack?.ok) {
        useLocalShareStore
          .getState()
          .setWalkieChannelState(ack.members ?? [], ack.activeSpeaker ?? null);
      }
    }
  );
}

export async function startWalkiePtt(
  targetDeviceId?: string | null
): Promise<{ ok: boolean; error?: string }> {
  const st = useLocalShareStore.getState();
  if (!activeClient || !activeClient.isConnected()) {
    return { ok: false, error: 'Not connected to server.' };
  }
  if (st.walkieIsTalking) return { ok: true };

  const channel = st.walkieChannel;
  const ackRes = await new Promise<{ ok: boolean; error?: string }>((resolve) => {
    activeClient!.emit(
      'walkie:ptt-start',
      { channel, targetDeviceId: targetDeviceId ?? null },
      (ack?: { ok: boolean; error?: string }) => {
        resolve(ack ?? { ok: true });
      }
    );
  });

  if (!ackRes.ok) {
    return ackRes;
  }

  try {
    await walkieAudioEngine.startTransmitting((pcmBase64, level) => {
      useLocalShareStore.getState().setWalkieInputLevel(level);
      activeClient?.emit('walkie:audio-chunk', {
        channel,
        targetDeviceId: targetDeviceId ?? null,
        pcmBase64,
        sampleRate: 16000,
      });
    });

    if (st.walkieRogerBeep) {
      walkieAudioEngine.playRogerBeep('start');
    }
    getAndroidBridge()?.vibrate(30);
    st.setWalkieIsTalking(true);
    return { ok: true };
  } catch (err) {
    activeClient.emit('walkie:ptt-stop', { channel });
    st.setWalkieIsTalking(false);
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Microphone unavailable',
    };
  }
}

export function stopWalkiePtt(): void {
  const st = useLocalShareStore.getState();
  if (!st.walkieIsTalking) return;
  walkieAudioEngine.stopTransmitting();
  if (st.walkieRogerBeep) {
    walkieAudioEngine.playRogerBeep('end');
  }
  st.setWalkieIsTalking(false);
  st.setWalkieInputLevel(0);
  activeClient?.emit('walkie:ptt-stop', { channel: st.walkieChannel });
}

export async function sendChatMessage(params: {
  scope: ChatScope;
  roomCode?: string | null;
  recipientId?: string | null;
  text: string;
  replyTo?: ChatReplyRef | null;
  attachment?: ChatAttachmentRef | null;
}): Promise<{ ok: boolean; error?: string }> {
  const st = useLocalShareStore.getState();
  const trimmed = params.text.trim();
  if (!trimmed) return { ok: false, error: 'Message cannot be empty.' };

  const id = generateId();
  const normCode =
    params.scope === 'global-room'
      ? (params.roomCode || 'GLOBAL')
          .toUpperCase()
          .replace(/[^A-Z0-9_-]/g, '') || 'GLOBAL'
      : null;

  const optimistic: ChatMessage = {
    id,
    conversationId:
      params.scope === 'local-room'
        ? 'room:local'
        : params.scope === 'global-room'
        ? `room:global:${normCode}`
        : `dm:${params.recipientId ?? ''}`,
    scope: params.scope,
    roomCode: normCode,
    senderId: st.settings.deviceId,
    senderName: st.settings.deviceName,
    senderType: st.settings.deviceType,
    recipientId: params.scope === 'direct' ? params.recipientId ?? null : null,
    text: trimmed,
    replyTo: params.replyTo ?? null,
    attachment: params.attachment ?? null,
    status: 'sending',
    createdAt: Date.now(),
  };

  const clientConvId = resolveClientConversationId(optimistic, st.settings.deviceId);
  st.addChatMessage(clientConvId, optimistic);

  if (!activeClient || !activeClient.isConnected()) {
    return { ok: false, error: 'Not connected to server yet.' };
  }

  return new Promise((resolve) => {
    activeClient!.emit(
      'chat:send',
      {
        id,
        scope: params.scope,
        roomCode: normCode,
        recipientId: params.recipientId ?? null,
        text: trimmed,
        replyTo: params.replyTo ?? null,
        attachment: params.attachment ?? null,
      },
      (ack?: { ok: boolean; message?: ChatMessage; error?: string }) => {
        if (ack?.ok && ack.message) {
          useLocalShareStore
            .getState()
            .addChatMessage(clientConvId, { ...ack.message, status: 'delivered' });
          resolve({ ok: true });
        } else {
          resolve({ ok: false, error: ack?.error || 'Failed to send message.' });
        }
      }
    );
  });
}

export function sendChatTyping(params: {
  scope: ChatScope;
  roomCode?: string | null;
  recipientId?: string | null;
  isTyping: boolean;
}): void {
  if (!activeClient || !activeClient.isConnected()) return;
  activeClient.emit('chat:typing', {
    scope: params.scope,
    roomCode: params.roomCode ?? null,
    recipientId: params.recipientId ?? null,
    isTyping: params.isTyping,
  });
}

export function sendChatReadReceipt(params: {
  conversationId: string;
  messageIds: string[];
  senderId: string;
}): void {
  if (!activeClient || !activeClient.isConnected() || params.messageIds.length === 0) return;
  activeClient.emit('chat:read', params);
}

export async function joinGlobalChatRoomAndSync(
  roomCode: string
): Promise<{ ok: boolean; roomCode?: string; memberCount?: number }> {
  const norm = roomCode
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '')
    .slice(0, 32);
  if (norm.length < 2) return { ok: false };

  const st = useLocalShareStore.getState();
  st.addGlobalChatRoom(norm);

  if (st.serverMode === 'vercel-cloud') {
    await fetchGlobalChatRoomMessages(norm);
    return { ok: true, roomCode: norm };
  }

  if (!activeClient || !activeClient.isConnected()) {
    return { ok: true, roomCode: norm };
  }

  return new Promise((resolve) => {
    activeClient!.emit(
      'chat:join-global',
      { roomCode: norm },
      (ack?: {
        ok: boolean;
        roomCode?: string;
        messages?: ChatMessage[];
        memberCount?: number;
      }) => {
        if (ack?.ok) {
          const finalCode = ack.roomCode || norm;
          if (Array.isArray(ack.messages)) {
            useLocalShareStore
              .getState()
              .mergeChatMessages(`room:global:${finalCode}`, ack.messages);
          }
          if (typeof ack.memberCount === 'number') {
            useLocalShareStore
              .getState()
              .setGlobalRoomMemberCount(finalCode, ack.memberCount);
          }
          resolve({ ok: true, roomCode: finalCode, memberCount: ack.memberCount });
        } else {
          resolve({ ok: false });
        }
      }
    );
  });
}

export async function fetchGlobalChatRoomMessages(roomCode: string): Promise<void> {
  const st = useLocalShareStore.getState();
  if (st.serverMode !== 'vercel-cloud') return;
  const norm = roomCode
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '')
    .slice(0, 32) || 'GLOBAL';
  try {
    const qs = new URLSearchParams({
      roomCode: norm,
      deviceId: st.settings.deviceId,
    });
    const res = await fetch(`/api/cloud/chat?${qs.toString()}`, { cache: 'no-store' });
    if (!res.ok) return;
    const data = (await res.json()) as {
      roomCode: string;
      memberCount: number;
      messages: ChatMessage[];
    };
    const finalCode = data.roomCode || norm;
    if (Array.isArray(data.messages)) {
      useLocalShareStore
        .getState()
        .mergeChatMessages(`room:global:${finalCode}`, data.messages);
    }
    if (typeof data.memberCount === 'number') {
      useLocalShareStore
        .getState()
        .setGlobalRoomMemberCount(finalCode, data.memberCount);
    }
  } catch {
    // ignore transient poll errors
  }
}

export function clearChatHistory(conversationId: string): void {
  useLocalShareStore.getState().clearConversationMessages(conversationId);
  if (activeClient && activeClient.isConnected()) {
    activeClient.emit('chat:clear', { conversationId });
  }
}
