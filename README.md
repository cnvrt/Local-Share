# LocalShare — Private Local Network File Sharing

LocalShare is a production-quality, private local-network (LAN) file sharing web application built with **Next.js (App Router)**, **TypeScript**, **Tailwind CSS**, **Socket.IO**, **Node.js HTTP Streaming**, **WebRTC DataChannels**, **mDNS/Bonjour**, and **SQLite (`node:sqlite`)**.

It behaves like a private local-network AirDrop: a Windows PC connected via Ethernet LAN cable, a laptop on 2.4GHz Wi-Fi, and an Android/iOS phone on 5GHz Wi-Fi connected to the same router can discover each other in real time and exchange files directly without internet access or external cloud storage.

---

## System Architecture

### Why Two Operating Modes? (Browser Limitations)
Standard web browsers cannot bind raw TCP/UDP listening sockets, broadcast mDNS packets, or scan the LAN subnet directly from client-side JavaScript. LocalShare solves this with a unified architecture supporting two modes:

#### Mode A: LAN Host Mode (Recommended)
One computer on the network runs the Node.js LAN companion server (`server/index.ts`) bound to `0.0.0.0:3000`, which hosts:
1. **Next.js App Router UI & API** (`src/app/**`)
2. **Real-Time Presence & Signaling** via Socket.IO (`/ws/socket.io`)
3. **mDNS/Bonjour Discovery** (`_localshare._tcp`) to advertise the host and discover other LocalShare hosts on the LAN
4. **Direct HTTP Binary Streaming** (`/api/transfer/stream/...`) intercepted at the raw Node HTTP layer before Next.js:
   - **1-to-1 Direct Live Pipe (`lan-direct`)**: Rendezvous `uploadReq -> MeteredHashTransform -> downloadRes` via `stream.pipeline()`. **Zero temp disk usage** and **constant memory** even for multi-gigabyte files.
   - **Multi-Device / Resumable Chunked Spool (`lan-spool`)**: Streams 8 MB chunks to `data/tmp/<uuid>.part`, supports HTTP `Range` downloads and offset-based resume on retry, and automatically deletes `.part` files when all receivers finish, reject, or cancel.

#### Mode B: Vercel Cloud P2P Mode (`vercel-cloud`)
When deployed on **Vercel** (or started via standard `next start`), LocalShare automatically switches to **Cloud P2P Signaling Mode**:
- **Same-Router Auto Discovery**: Devices behind the same router/public IP automatically share a hashed discovery room via Vercel WebSockets (`upgradeWebSocket` + Runtime Cache `getCache()` + automatic HTTP polling fallback).
- **Direct WebRTC DataChannel Transfers**: Files stream directly browser-to-browser (`RTCPeerConnection` with STUN/ICE), **never uploading files to Vercel** and bypassing serverless payload limits.
- **Cross-Network QR & 6-Char Room Pairing**: Scan a QR code or enter the 6-character code to pair devices even across different networks (e.g., Wi-Fi PC ↔ 5G Phone).
- **Browser-Local History & Pairings**: Transfer history and paired rooms are stored locally in the browser (`localStorage`).

---

## Browser & OS Limitations Handled

- **Plain HTTP LAN URLs (`http://192.168.x.x:3000`)**:
  - `window.crypto.subtle`, `crypto.randomUUID()`, `navigator.mediaDevices.getUserMedia()`, and `window.showDirectoryPicker()` are restricted by browsers to HTTPS or `localhost`.
  - LocalShare uses `crypto.getRandomValues()` for UUIDs, `@noble/hashes` incremental SHA-256 (4 MB slices) for integrity verification, `XMLHttpRequest` for HTTP/1.1 streaming uploads, and `<input type="file" capture="environment">` + `jsQR` photo decoding as a camera fallback for QR pairing.
- **Download Location**:
  - Where supported (Chromium desktop on `localhost` or HTTPS), you can pick a custom download folder via the File System Access API. On mobile browsers, Safari, Firefox, or plain-HTTP LAN origins, browsers sandbox file writes to the OS default **Downloads** folder (explained directly in **Settings**).
- **Network Isolation**:
  - Ethernet and 2.4GHz/5GHz Wi-Fi clients on the same router share the same subnet and discover each other automatically.
  - Guest Wi-Fi, Router AP/Client Isolation, VLAN separation, VPNs, or strict OS firewalls can block peer traffic; LocalShare’s **Diagnostics** modal detects virtual adapters (e.g. Hyper-V/WSL/Docker) and subnet mismatches and provides OS-specific firewall commands.

---

## Security & Privacy

- **LAN-Only Operation**: `server/middleware/lanGuard.ts` rejects non-private/non-loopback IPs (`403 Forbidden`) by default.
- **Zero Cloud / Zero External Uploads**: All assets, fonts, QR generation (`qrcode`), and SQLite storage stay 100% local.
- **Transfer Gating & Scoped Tokens**: Receivers must explicitly **Accept** offers before a single-session, 256-bit random download token (`crypto.timingSafeEqual`) is issued.
- **Path Traversal & Filename Safety**: `sanitizeFilename()` strips `..`, slashes, null bytes, control chars, and Windows reserved device names (`CON`, `PRN`, `NUL`, etc.), and flags executable extensions with a receiver warning.
- **Rate Limiting & Zod Validation**: All Socket.IO and API payloads are validated with Zod; pairing verification and offers are rate-limited per IP.
- **Automatic Cleanup**: Temp `.part` files are deleted immediately on completion/rejection/cancellation, swept after 15 minutes of inactivity, and purged on server startup.

---

## Project Structure

```text
server/
  index.ts                      # Unified HTTP + Next.js + Socket.IO + Stream server
  services.ts                   # Shared singleton service registry
  db/sqlite.ts                  # Native node:sqlite (WAL mode) persistence
  discovery/
    networkInterfaces.ts        # Physical vs virtual NIC scoring & subnet detection
    mdns.ts                     # Bonjour/mDNS _localshare._tcp publisher & browser
    deviceRegistry.ts           # Real-time online/busy/offline device registry
  middleware/
    lanGuard.ts                 # Private LAN IP enforcement & security headers
    rateLimit.ts                # Sliding-window rate limiter
  security/
    tokens.ts                   # 256-bit scoped upload/download tokens
    pairing.ts                  # 5-min QR & 6-char pairing session manager
  transfer/
    transferManager.ts          # Transfer state machine, cleanup & history recording
    httpStreamHandler.ts        # Zero-buffer live pipe & resumable chunked HTTP streams
  websocket/
    socketServer.ts             # Typed, Zod-validated Socket.IO signaling
src/
  app/                          # Next.js App Router pages & API routes
  components/                   # Modular UI (dashboard, devices, file-sharing, transfers, ui)
  hooks/                        # useLocalShareEngine, useTheme
  lib/                          # deviceDetect, fileSystemAccess, httpTransferClient, webrtcTransfer, sha256, sanitize, schemas
  store/                        # Zustand state store
  types/                        # Shared TypeScript interfaces
scripts/
  e2e-test.ts                   # End-to-end live integration & streaming test suite
```

---

## Installation & Running

### Prerequisites
- **Node.js 22+** (tested on Node.js `v26.13.0` with built-in `node:sqlite`)
- **npm 10+**

### 1. Install Dependencies
```bash
npm install
```

### 2. Development Mode
```bash
npm run dev
```
The terminal prints both your Local URL (`http://localhost:3000`) and your active LAN URL (e.g. `http://192.168.1.6:3000`).

### 3. Production Build & Start
```bash
npm run build
npm run start
```

### 4. Connecting Devices Across Your Router (LAN Deployment)
1. Start LocalShare on one PC/laptop (`npm run start`).
2. Ensure your OS firewall allows incoming TCP on port `3000` (and UDP `5353` for mDNS):
   - **Windows (Admin PowerShell/CMD):**
     ```powershell
     netsh advfirewall firewall add rule name="LocalShare Port 3000" dir=in action=allow protocol=TCP localport=3000
     ```
   - **Linux (UFW):**
     ```bash
     sudo ufw allow 3000/tcp && sudo ufw allow 5353/udp
     ```
   - **macOS:** *System Settings → Network → Firewall → Options → Allow incoming connections for Node*
3. On your phone, tablet, or other laptop (connected to 2.4GHz/5GHz Wi-Fi or Ethernet on the same router), scan the **QR Code** or open the printed **LAN URL**.

---

## Testing

### Typecheck & Production Build
```bash
npm run typecheck
npm run build
```

### End-to-End Integration Suite
With the server running (`npm run start` or `npm run dev`), run:
```bash
npm run test:e2e
```
This tests live LAN IP reachability, multi-device Socket.IO discovery, QR pairing & revocation, security/authorization guards, 15 MB direct zero-temp-disk live streaming, 12 MB multi-device chunked fan-out, and interrupted upload resume + cancellation cleanup.
