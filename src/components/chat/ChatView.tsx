'use client';

import * as React from 'react';
import Link from 'next/link';
import {
  ArrowLeft,
  Check,
  CheckCheck,
  Copy,
  Globe,
  Hash,
  MessageCircle,
  Paperclip,
  Plus,
  Radio,
  Reply,
  Search,
  Send,
  Smile,
  Trash2,
  Users,
  Wifi,
  X,
} from 'lucide-react';
import type { ChatMessage, ChatReplyRef, ChatScope } from '@/types';
import {
  clearChatHistory,
  fetchGlobalChatRoomMessages,
  joinGlobalChatRoomAndSync,
  sendChatMessage,
  sendChatReadReceipt,
  sendChatTyping,
  sendFilesToDevices,
} from '@/hooks/useLocalShareEngine';
import { isPotentiallyDangerousFile, sanitizeFilename } from '@/lib/security/sanitize';
import { generateId } from '@/lib/security/random';
import { formatBytes } from '@/lib/utils';
import { useLocalShareStore } from '@/store/useLocalShareStore';
import { DeviceIcon } from '@/components/devices/DeviceIcon';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

const QUICK_EMOJIS = ['👍', '❤️', '😂', '🔥', '🎉', '🙏', '👌', '✅', '📁', '🚀', '👋', '😊'];

function formatMsgTime(ts: number): string {
  return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function formatDayLabel(ts: number): string {
  const d = new Date(ts);
  const today = new Date();
  if (d.toDateString() === today.toDateString()) return 'Today';
  const yesterday = new Date(Date.now() - 86_400_000);
  if (d.toDateString() === yesterday.toDateString()) return 'Yesterday';
  return d.toLocaleDateString();
}

export function ChatView() {
  const serverMode = useLocalShareStore((s) => s.serverMode);
  const connectionState = useLocalShareStore((s) => s.connectionState);
  const settings = useLocalShareStore((s) => s.settings);
  const devices = useLocalShareStore((s) => s.devices);
  const chatMessagesByConv = useLocalShareStore((s) => s.chatMessagesByConv);
  const chatUnreadByConv = useLocalShareStore((s) => s.chatUnreadByConv);
  const chatTypingByConv = useLocalShareStore((s) => s.chatTypingByConv);
  const activeChatConvId = useLocalShareStore((s) => s.activeChatConvId);
  const setActiveChatConvId = useLocalShareStore((s) => s.setActiveChatConvId);
  const globalChatRooms = useLocalShareStore((s) => s.globalChatRooms);
  const globalRoomMemberCounts = useLocalShareStore((s) => s.globalRoomMemberCounts);
  const pushToast = useLocalShareStore((s) => s.pushToast);

  const [mobileShowThread, setMobileShowThread] = React.useState(false);
  const [searchQuery, setSearchQuery] = React.useState('');
  const [joinCodeInput, setJoinCodeInput] = React.useState('');
  const [showJoinRoom, setShowJoinRoom] = React.useState(false);
  const [draft, setDraft] = React.useState('');
  const [replyTo, setReplyTo] = React.useState<ChatReplyRef | null>(null);
  const [showEmojiPicker, setShowEmojiPicker] = React.useState(false);

  const messagesEndRef = React.useRef<HTMLDivElement | null>(null);
  const fileInputRef = React.useRef<HTMLInputElement | null>(null);
  const typingTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  const otherDevices = React.useMemo(
    () => devices.filter((d) => !d.isSelf && d.status !== 'offline'),
    [devices]
  );

  // Determine scope / target from activeChatConvId
  const activeContext = React.useMemo<{
    scope: ChatScope;
    roomCode: string | null;
    recipientId: string | null;
    title: string;
    subtitle: string;
  }>(() => {
    if (activeChatConvId === 'room:local') {
      return {
        scope: 'local-room',
        roomCode: null,
        recipientId: null,
        title: 'Everyone Nearby',
        subtitle:
          serverMode === 'vercel-cloud'
            ? `Same-network room · ${otherDevices.length + 1} online`
            : `Local LAN & Wi-Fi · ${otherDevices.length + 1} online`,
      };
    }

    if (activeChatConvId.startsWith('room:global:')) {
      const code = activeChatConvId.slice('room:global:'.length) || 'GLOBAL';
      const count = globalRoomMemberCounts[code];
      return {
        scope: 'global-room',
        roomCode: code,
        recipientId: null,
        title: `Global · ${code}`,
        subtitle:
          serverMode === 'vercel-cloud'
            ? `Global Internet Room${count ? ` · ${count} active` : ''}`
            : 'Global Room (LAN-local until Cloud Online mode is active)',
      };
    }

    const peerId = activeChatConvId.replace(/^dm:/, '');
    const peer = devices.find((d) => d.id === peerId);
    const msgs = chatMessagesByConv[activeChatConvId] ?? [];
    const fallbackName =
      msgs.find((m) => m.senderId === peerId)?.senderName ?? 'Direct Device';

    return {
      scope: 'direct',
      roomCode: null,
      recipientId: peerId,
      title: peer?.name || fallbackName,
      subtitle: peer
        ? `${peer.os} · ${peer.status === 'online' ? 'Online' : 'Offline'}`
        : 'Offline · Messages queued in history',
    };
  }, [
    activeChatConvId,
    serverMode,
    otherDevices.length,
    globalRoomMemberCounts,
    devices,
    chatMessagesByConv,
  ]);

  const activeMessages = React.useMemo(
    () => chatMessagesByConv[activeChatConvId] ?? [],
    [chatMessagesByConv, activeChatConvId]
  );

  const activeTyping = React.useMemo(() => {
    const now = Date.now();
    return (chatTypingByConv[activeChatConvId] ?? []).filter((t) => t.expiresAt > now);
  }, [chatTypingByConv, activeChatConvId]);

  // Clear unread and send read receipts when viewing active conversation
  React.useEffect(() => {
    setActiveChatConvId(activeChatConvId);
    const unreadIncoming = activeMessages.filter(
      (m) => m.senderId !== settings.deviceId && m.status !== 'read'
    );
    if (unreadIncoming.length > 0 && activeContext.scope === 'direct' && activeContext.recipientId) {
      sendChatReadReceipt({
        conversationId: `dm:${settings.deviceId}`,
        messageIds: unreadIncoming.map((m) => m.id),
        senderId: activeContext.recipientId,
      });
    }
  }, [activeChatConvId, activeMessages, settings.deviceId, activeContext, setActiveChatConvId]);

  // Select DM thread if ?dm=<deviceId> is provided in URL
  React.useEffect(() => {
    if (typeof window === 'undefined') return;
    const dm = new URLSearchParams(window.location.search).get('dm');
    if (dm) {
      setActiveChatConvId(`dm:${dm}`);
      setMobileShowThread(true);
    }
  }, [setActiveChatConvId]);

  // Auto-scroll to newest message
  React.useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [activeMessages.length, activeChatConvId]);

  // Poll active global room every 3s when in Cloud mode
  React.useEffect(() => {
    if (serverMode !== 'vercel-cloud' || activeContext.scope !== 'global-room' || !activeContext.roomCode) {
      return;
    }
    const code = activeContext.roomCode;
    void fetchGlobalChatRoomMessages(code);
    const timer = setInterval(() => {
      void fetchGlobalChatRoomMessages(code);
    }, 3000);
    return () => clearInterval(timer);
  }, [serverMode, activeContext.scope, activeContext.roomCode]);

  const handleSelectConversation = (convId: string) => {
    setActiveChatConvId(convId);
    setReplyTo(null);
    setMobileShowThread(true);
  };

  const handleSend = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const text = draft.trim();
    if (!text) return;

    setDraft('');
    setShowEmojiPicker(false);
    const currentReply = replyTo;
    setReplyTo(null);

    if (typingTimerRef.current) {
      clearTimeout(typingTimerRef.current);
      typingTimerRef.current = null;
    }
    sendChatTyping({
      scope: activeContext.scope,
      roomCode: activeContext.roomCode,
      recipientId: activeContext.recipientId,
      isTyping: false,
    });

    const res = await sendChatMessage({
      scope: activeContext.scope,
      roomCode: activeContext.roomCode,
      recipientId: activeContext.recipientId,
      text,
      replyTo: currentReply,
    });

    if (!res.ok && res.error) {
      pushToast({
        title: 'Message failed',
        description: res.error,
        variant: 'warning',
      });
    }
  };

  const handleDraftChange = (val: string) => {
    setDraft(val);
    sendChatTyping({
      scope: activeContext.scope,
      roomCode: activeContext.roomCode,
      recipientId: activeContext.recipientId,
      isTyping: val.trim().length > 0,
    });

    if (typingTimerRef.current) clearTimeout(typingTimerRef.current);
    typingTimerRef.current = setTimeout(() => {
      sendChatTyping({
        scope: activeContext.scope,
        roomCode: activeContext.roomCode,
        recipientId: activeContext.recipientId,
        isTyping: false,
      });
    }, 2200);
  };

  const handleJoinGlobalRoom = async (e: React.FormEvent) => {
    e.preventDefault();
    const norm = joinCodeInput
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9_-]/g, '')
      .slice(0, 32);
    if (norm.length < 2) {
      pushToast({
        title: 'Enter a valid room code',
        description: 'Use at least 2 letters or numbers (e.g. FAMILY or TEAM1).',
        variant: 'warning',
      });
      return;
    }
    await joinGlobalChatRoomAndSync(norm);
    setJoinCodeInput('');
    setShowJoinRoom(false);
    handleSelectConversation(`room:global:${norm}`);
    pushToast({
      title: `Joined Global Room ${norm}`,
      description: 'Share this room code with anyone worldwide to chat.',
      variant: 'success',
    });
  };

  const handleAttachFile = async (files: FileList | null) => {
    if (!files || files.length === 0 || !activeContext.recipientId) return;
    const selected = Array.from(files).map((file) => {
      const sanitizedName = sanitizeFilename(file.name);
      return {
        fileId: generateId(),
        file,
        sanitizedName,
        isExecutableWarning: isPotentiallyDangerousFile(sanitizedName),
      };
    });

    const res = await sendFilesToDevices({
      files: selected,
      targetDeviceIds: [activeContext.recipientId],
      transportMode: settings.defaultTransportMode,
    });

    if (res.ok) {
      for (const item of selected) {
        await sendChatMessage({
          scope: 'direct',
          recipientId: activeContext.recipientId,
          text: `Shared file: ${item.sanitizedName} (${formatBytes(item.file.size)})`,
          attachment: {
            fileName: item.sanitizedName,
            fileSize: item.file.size,
            mimeType: item.file.type || 'application/octet-stream',
          },
        });
      }
      pushToast({
        title: 'File transfer started',
        description: `Sending ${selected.length} file(s) to ${activeContext.title}.`,
        variant: 'success',
      });
    } else {
      pushToast({
        title: 'File send failed',
        description: res.error || 'Could not send file.',
        variant: 'warning',
      });
    }
  };

  const copyRoomCode = async () => {
    if (!activeContext.roomCode) return;
    try {
      await navigator.clipboard.writeText(activeContext.roomCode);
      pushToast({
        title: `Copied Room Code: ${activeContext.roomCode}`,
        description: 'Send this code to friends to join the same global chat.',
        variant: 'success',
      });
    } catch {
      // ignore
    }
  };

  const q = searchQuery.trim().toLowerCase();

  // Merge online peers + past DM conversations
  const dmContacts = React.useMemo(() => {
    const map = new Map<
      string,
      { id: string; name: string; online: boolean; deviceType: ChatMessage['senderType'] }
    >();
    for (const d of otherDevices) {
      map.set(d.id, {
        id: d.id,
        name: d.name,
        online: true,
        deviceType: d.type,
      });
    }
    for (const [cid, msgs] of Object.entries(chatMessagesByConv)) {
      if (!cid.startsWith('dm:')) continue;
      const peerId = cid.slice(3);
      if (!peerId || map.has(peerId)) continue;
      const sample = msgs.find((m) => m.senderId === peerId);
      map.set(peerId, {
        id: peerId,
        name: sample?.senderName || 'Offline Device',
        online: false,
        deviceType: sample?.senderType || 'desktop',
      });
    }
    return Array.from(map.values()).filter(
      (c) => !q || c.name.toLowerCase().includes(q)
    );
  }, [otherDevices, chatMessagesByConv, q]);

  const filteredGlobalRooms = React.useMemo(
    () => globalChatRooms.filter((r) => !q || r.toLowerCase().includes(q)),
    [globalChatRooms, q]
  );

  return (
    <div className="flex h-[calc(100vh-8.5rem)] md:h-[calc(100vh-6.5rem)] overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm dark:border-zinc-800 dark:bg-zinc-950">
      {/* LEFT PANE: ROOMS & CONTACTS */}
      <aside
        className={`w-full md:w-80 md:shrink-0 border-r border-slate-200 dark:border-zinc-800 flex flex-col bg-white dark:bg-zinc-950 ${
          mobileShowThread ? 'hidden md:flex' : 'flex'
        }`}
      >
        <div className="p-4 border-b border-slate-200/80 dark:border-zinc-800/80 space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <MessageCircle className="h-5 w-5 text-emerald-500" />
              <h1 className="text-lg font-bold tracking-tight">Chats</h1>
            </div>
            <Button
              size="sm"
              variant="outline"
              onClick={() => setShowJoinRoom((v) => !v)}
              className="h-8 px-2.5 text-xs"
            >
              <Plus className="h-3.5 w-3.5" />
              Global Room
            </Button>
          </div>

          {showJoinRoom ? (
            <form onSubmit={handleJoinGlobalRoom} className="flex gap-1.5">
              <Input
                value={joinCodeInput}
                onChange={(e) => setJoinCodeInput(e.target.value)}
                placeholder="Room code (e.g. FAMILY)"
                className="h-8 text-xs uppercase"
              />
              <Button type="submit" size="sm" className="h-8 px-3 text-xs">
                Join
              </Button>
            </form>
          ) : null}

          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-slate-400" />
            <Input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search chats or rooms…"
              className="h-8 pl-8 text-xs"
            />
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-2 space-y-4">
          {/* ROOMS */}
          <div>
            <p className="px-2.5 pb-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              Rooms (Local + Global)
            </p>

            {/* Local Nearby Room */}
            {(!q || 'everyone nearby local'.includes(q)) && (
              <ConvRow
                active={activeChatConvId === 'room:local'}
                title="Everyone Nearby"
                subtitle={
                  (chatMessagesByConv['room:local']?.at(-1)?.text) ||
                  'Same Wi-Fi / LAN group chat'
                }
                time={chatMessagesByConv['room:local']?.at(-1)?.createdAt}
                unread={chatUnreadByConv['room:local'] ?? 0}
                icon={
                  <div className="flex h-10 w-10 items-center justify-center rounded-full bg-emerald-500/15 text-emerald-500">
                    <Wifi className="h-5 w-5" />
                  </div>
                }
                onClick={() => handleSelectConversation('room:local')}
              />
            )}

            {/* Global Rooms */}
            {filteredGlobalRooms.map((code) => {
              const cid = `room:global:${code}`;
              const lastMsg = chatMessagesByConv[cid]?.at(-1);
              return (
                <ConvRow
                  key={cid}
                  active={activeChatConvId === cid}
                  title={`Global · ${code}`}
                  subtitle={
                    lastMsg
                      ? `${lastMsg.senderName}: ${lastMsg.text}`
                      : 'Worldwide internet chat room'
                  }
                  time={lastMsg?.createdAt}
                  unread={chatUnreadByConv[cid] ?? 0}
                  icon={
                    <div className="flex h-10 w-10 items-center justify-center rounded-full bg-blue-500/15 text-blue-500">
                      <Globe className="h-5 w-5" />
                    </div>
                  }
                  onClick={() => handleSelectConversation(cid)}
                />
              );
            })}
          </div>

          {/* DIRECT DEVICES */}
          <div>
            <p className="px-2.5 pb-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              Direct Devices ({dmContacts.length})
            </p>

            {dmContacts.length === 0 ? (
              <p className="px-3 py-4 text-xs text-slate-400 text-center">
                No other devices online yet. Open LocalShare on another phone or PC to DM directly.
              </p>
            ) : (
              dmContacts.map((c) => {
                const cid = `dm:${c.id}`;
                const lastMsg = chatMessagesByConv[cid]?.at(-1);
                return (
                  <ConvRow
                    key={cid}
                    active={activeChatConvId === cid}
                    title={c.name}
                    subtitle={
                      lastMsg?.text || (c.online ? 'Tap to start chatting' : 'Offline')
                    }
                    time={lastMsg?.createdAt}
                    unread={chatUnreadByConv[cid] ?? 0}
                    icon={
                      <div className="relative flex h-10 w-10 items-center justify-center rounded-full bg-slate-100 text-slate-700 dark:bg-zinc-800 dark:text-zinc-200">
                        <DeviceIcon type={c.deviceType} className="h-5 w-5" />
                        <span
                          className={`absolute bottom-0 right-0 h-2.5 w-2.5 rounded-full border-2 border-white dark:border-zinc-950 ${
                            c.online ? 'bg-emerald-500' : 'bg-zinc-400'
                          }`}
                        />
                      </div>
                    }
                    onClick={() => handleSelectConversation(cid)}
                  />
                );
              })
            )}
          </div>
        </div>
      </aside>

      {/* RIGHT PANE: ACTIVE CONVERSATION */}
      <section
        className={`flex-1 flex flex-col bg-slate-50/70 dark:bg-zinc-900/40 ${
          mobileShowThread ? 'flex' : 'hidden md:flex'
        }`}
      >
        {/* Chat Header */}
        <header className="flex h-16 shrink-0 items-center justify-between border-b border-slate-200/80 bg-white px-4 dark:border-zinc-800/80 dark:bg-zinc-950">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileShowThread(false)}
              className="md:hidden rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-zinc-800"
              aria-label="Back to chats"
            >
              <ArrowLeft className="h-5 w-5" />
            </button>

            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-emerald-500 to-teal-600 text-white font-semibold text-sm">
              {activeContext.scope === 'global-room' ? (
                <Globe className="h-5 w-5" />
              ) : activeContext.scope === 'local-room' ? (
                <Users className="h-5 w-5" />
              ) : (
                activeContext.title.slice(0, 2).toUpperCase()
              )}
            </div>

            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2 className="truncate text-sm font-semibold text-slate-900 dark:text-zinc-100">
                  {activeContext.title}
                </h2>
                {connectionState === 'connected' ? (
                  <Badge variant="success" className="hidden sm:inline-flex text-[10px] px-1.5 py-0">
                    Live
                  </Badge>
                ) : null}
              </div>
              <p className="truncate text-xs text-emerald-600 dark:text-emerald-400">
                {activeTyping.length > 0
                  ? `${activeTyping.map((t) => t.deviceName).join(', ')} typing…`
                  : activeContext.subtitle}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            {activeContext.roomCode ? (
              <Button size="sm" variant="outline" onClick={copyRoomCode} className="h-8 text-xs">
                <Copy className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Code</span>
              </Button>
            ) : null}

            <Link href="/walkie">
              <Button size="sm" variant="ghost" className="h-8 px-2.5 text-xs">
                <Radio className="h-3.5 w-3.5 text-blue-500" />
                <span className="hidden sm:inline">Walkie</span>
              </Button>
            </Link>

            <Button
              size="sm"
              variant="ghost"
              onClick={() => clearChatHistory(activeChatConvId)}
              aria-label="Clear chat"
              className="h-8 px-2 text-slate-400 hover:text-red-500"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </Button>
          </div>
        </header>

        {/* Messages Feed */}
        <div className="chat-canvas-bg flex-1 overflow-y-auto p-4 space-y-2.5">
          {activeContext.scope === 'global-room' && serverMode !== 'vercel-cloud' ? (
            <div className="mx-auto max-w-md rounded-xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-2 text-center text-xs text-amber-700 dark:text-amber-300">
              You are currently in <strong>Local LAN</strong> mode. Switch to{' '}
              <strong>Cloud Online</strong> to chat globally across different networks.
            </div>
          ) : null}

          {activeMessages.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center text-center py-12">
              <div className="flex h-14 w-14 items-center justify-center rounded-full bg-emerald-500/10 text-emerald-500 mb-3">
                <Hash className="h-7 w-7" />
              </div>
              <p className="text-sm font-medium text-slate-700 dark:text-zinc-200">
                No messages yet in {activeContext.title}
              </p>
              <p className="mt-1 max-w-xs text-xs text-slate-400">
                Say hello! Messages appear in real time with delivery ticks and reply quotes.
              </p>
              <div className="mt-4 flex flex-wrap items-center justify-center gap-2 max-w-md">
                {[
                  '👋 Hello everyone!',
                  '📁 Ready to share files',
                  "🎙️ Let's hop on Walkie CH 1",
                ].map((starter) => (
                  <button
                    key={starter}
                    type="button"
                    onClick={() => setDraft(starter)}
                    className="rounded-full border border-slate-200 bg-white/90 px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:border-emerald-400 hover:text-emerald-700 dark:border-zinc-800 dark:bg-zinc-900/90 dark:text-zinc-300 dark:hover:border-emerald-500/50 dark:hover:text-emerald-300 cursor-pointer"
                  >
                    {starter}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            activeMessages.map((msg, idx) => {
              const prev = activeMessages[idx - 1];
              const showDay =
                !prev ||
                new Date(prev.createdAt).toDateString() !==
                  new Date(msg.createdAt).toDateString();
              const isMine = msg.senderId === settings.deviceId;

              return (
                <React.Fragment key={msg.id}>
                  {showDay ? (
                    <div className="flex justify-center py-2">
                      <span className="rounded-full bg-slate-200/80 px-3 py-0.5 text-[11px] font-medium text-slate-600 dark:bg-zinc-800 dark:text-zinc-300">
                        {formatDayLabel(msg.createdAt)}
                      </span>
                    </div>
                  ) : null}

                  <div className={`group flex ${isMine ? 'justify-end' : 'justify-start'}`}>
                    <div
                      className={`relative max-w-[82%] sm:max-w-[68%] rounded-2xl px-3.5 py-2 text-sm shadow-xs ${
                        isMine
                          ? 'rounded-br-sm bg-emerald-600 text-white'
                          : 'rounded-bl-sm border border-slate-200/80 bg-white text-slate-900 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100'
                      }`}
                    >
                      {!isMine && activeContext.scope !== 'direct' ? (
                        <p className="mb-0.5 text-[11px] font-semibold text-blue-600 dark:text-sky-400">
                          {msg.senderName}
                        </p>
                      ) : null}

                      {msg.replyTo ? (
                        <div
                          className={`mb-1.5 rounded-lg border-l-2 px-2.5 py-1 text-xs ${
                            isMine
                              ? 'border-white/70 bg-black/15 text-white/90'
                              : 'border-emerald-500 bg-slate-100 text-slate-600 dark:bg-zinc-800 dark:text-zinc-300'
                          }`}
                        >
                          <p className="font-semibold">{msg.replyTo.senderName}</p>
                          <p className="truncate">{msg.replyTo.text}</p>
                        </div>
                      ) : null}

                      {msg.attachment ? (
                        <div
                          className={`mb-1.5 flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs ${
                            isMine
                              ? 'bg-black/15 text-white'
                              : 'bg-slate-100 text-slate-700 dark:bg-zinc-800 dark:text-zinc-200'
                          }`}
                        >
                          <Paperclip className="h-3.5 w-3.5 shrink-0" />
                          <span className="truncate font-medium">
                            {msg.attachment.fileName}
                          </span>
                          <span className="shrink-0 opacity-75">
                            ({formatBytes(msg.attachment.fileSize)})
                          </span>
                        </div>
                      ) : null}

                      <p className="whitespace-pre-wrap break-words leading-relaxed">
                        {msg.text}
                      </p>

                      <div
                        className={`mt-1 flex items-center justify-end gap-1 text-[10px] ${
                          isMine ? 'text-emerald-100' : 'text-slate-400'
                        }`}
                      >
                        <span>{formatMsgTime(msg.createdAt)}</span>
                        {isMine ? (
                          msg.status === 'read' ? (
                            <CheckCheck className="h-3.5 w-3.5 text-sky-200" />
                          ) : msg.status === 'delivered' || msg.status === 'sent' ? (
                            <CheckCheck className="h-3.5 w-3.5 opacity-80" />
                          ) : (
                            <Check className="h-3.5 w-3.5 opacity-70" />
                          )
                        ) : null}
                      </div>

                      <button
                        type="button"
                        onClick={() =>
                          setReplyTo({
                            id: msg.id,
                            senderName: isMine ? 'You' : msg.senderName,
                            text: msg.text.slice(0, 120),
                          })
                        }
                        aria-label="Reply to message"
                        className={`absolute top-1.5 ${
                          isMine ? '-left-8' : '-right-8'
                        } hidden group-hover:flex h-6 w-6 items-center justify-center rounded-full bg-white text-slate-500 shadow border border-slate-200 hover:text-slate-900 dark:bg-zinc-800 dark:border-zinc-700 dark:text-zinc-300`}
                      >
                        <Reply className="h-3 w-3" />
                      </button>
                    </div>
                  </div>
                </React.Fragment>
              );
            })
          )}
          <div ref={messagesEndRef} />
        </div>

        {/* Composer */}
        <footer className="border-t border-slate-200/80 bg-white p-3 dark:border-zinc-800/80 dark:bg-zinc-950">
          {replyTo ? (
            <div className="mb-2 flex items-center justify-between rounded-xl border-l-4 border-emerald-500 bg-slate-100 px-3 py-1.5 text-xs dark:bg-zinc-900">
              <div className="min-w-0">
                <p className="font-semibold text-emerald-600 dark:text-emerald-400">
                  Replying to {replyTo.senderName}
                </p>
                <p className="truncate text-slate-600 dark:text-zinc-300">{replyTo.text}</p>
              </div>
              <button
                type="button"
                onClick={() => setReplyTo(null)}
                className="ml-2 rounded p-1 text-slate-400 hover:text-slate-700"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          ) : null}

          {showEmojiPicker ? (
            <div className="mb-2 flex flex-wrap gap-1.5 rounded-xl border border-slate-200 bg-slate-50 p-2 dark:border-zinc-800 dark:bg-zinc-900">
              {QUICK_EMOJIS.map((em) => (
                <button
                  key={em}
                  type="button"
                  onClick={() => setDraft((d) => `${d}${em}`)}
                  className="rounded-lg px-2 py-1 text-base hover:bg-white dark:hover:bg-zinc-800 cursor-pointer"
                >
                  {em}
                </button>
              ))}
            </div>
          ) : null}

          <form onSubmit={handleSend} className="flex items-center gap-2">
            <Button
              type="button"
              size="icon"
              variant="ghost"
              onClick={() => setShowEmojiPicker((v) => !v)}
              aria-label="Emoji picker"
            >
              <Smile className="h-5 w-5 text-slate-500" />
            </Button>

            {activeContext.scope === 'direct' && activeContext.recipientId ? (
              <>
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  className="hidden"
                  onChange={(e) => {
                    void handleAttachFile(e.target.files);
                    e.target.value = '';
                  }}
                />
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  onClick={() => fileInputRef.current?.click()}
                  aria-label="Send file"
                >
                  <Paperclip className="h-5 w-5 text-slate-500" />
                </Button>
              </>
            ) : null}

            <Input
              value={draft}
              onChange={(e) => handleDraftChange(e.target.value)}
              placeholder={`Message ${activeContext.title}…`}
              className="flex-1 rounded-full"
            />

            <Button
              type="submit"
              size="icon"
              disabled={!draft.trim()}
              className="rounded-full bg-emerald-600 hover:bg-emerald-700 text-white shrink-0"
              aria-label="Send message"
            >
              <Send className="h-4 w-4" />
            </Button>
          </form>
        </footer>
      </section>
    </div>
  );
}

function ConvRow({
  active,
  title,
  subtitle,
  time,
  unread,
  icon,
  onClick,
}: {
  active: boolean;
  title: string;
  subtitle: string;
  time?: number;
  unread: number;
  icon: React.ReactNode;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`w-full flex items-center gap-3 rounded-xl border px-2.5 py-2.5 text-left transition-colors cursor-pointer ${
        active
          ? 'border-emerald-500/25 bg-emerald-50 dark:bg-emerald-500/15'
          : 'border-transparent hover:bg-slate-100 dark:hover:bg-zinc-900'
      }`}
    >
      {icon}
      <div className="min-w-0 flex-1">
        <div className="flex items-center justify-between gap-2">
          <span className="truncate text-sm font-semibold text-slate-900 dark:text-zinc-100">
            {title}
          </span>
          {time ? (
            <span className="shrink-0 text-[10px] text-slate-400">
              {formatMsgTime(time)}
            </span>
          ) : null}
        </div>
        <div className="mt-0.5 flex items-center justify-between gap-2">
          <span className="truncate text-xs text-slate-500 dark:text-zinc-400">
            {subtitle}
          </span>
          {unread > 0 ? (
            <span className="flex h-4 min-w-4 items-center justify-center rounded-full bg-emerald-600 px-1 text-[10px] font-bold text-white">
              {unread}
            </span>
          ) : null}
        </div>
      </div>
    </button>
  );
}
