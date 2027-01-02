<p align="center">
  <img src="docs/images/hero-banner.png" alt="LocalShare — Private LAN & Global File Sharing" width="100%" />
</p>

<p align="center">
  <a href="https://local-share-ten.vercel.app">
    <img src="https://img.shields.io/badge/Live_Web_App-local--share--ten.vercel.app-2563EB?style=for-the-badge&logo=vercel&logoColor=white" alt="Live Web App" />
  </a>
  <a href="https://github.com/cnvrt/Local-Share/releases/latest">
    <img src="https://img.shields.io/badge/Download-All_OS_Installers-10B981?style=for-the-badge&logo=github&logoColor=white" alt="Download All OS" />
  </a>
  <a href="https://github.com/cnvrt/Local-Share/actions">
    <img src="https://img.shields.io/github/actions/workflow/status/cnvrt/Local-Share/build-all-platforms.yml?branch=main&style=for-the-badge&label=Multi-OS_Build" alt="Build Status" />
  </a>
</p>

<p align="center">
  <strong>Private AirDrop-style file sharing, WhatsApp-style Local + Global Chat, and real-time Walkie-Talkie — across Android, Windows, Linux, macOS, iOS, and Web.</strong>
</p>

---

## Highlights

- **Fast Direct File Sharing** — Stream images, videos, APKs, ZIPs, and multi-gigabyte files directly over Wi-Fi/Ethernet (HTTP streaming) or browser-to-browser (WebRTC P2P) with zero cloud storage.
- **Smart Auto-Switching (Online + Offline)** — Desktop & Android apps automatically connect to **Cloud Online** when internet is available, and seamlessly fall back to **Offline Direct Mesh / Local LAN Host** when offline.
- **WhatsApp-Style Chat (Local + Global)** — Chat with everyone on your Wi-Fi, join worldwide **Global Rooms** using any room code, or message devices 1-on-1 with read receipts (`✓✓`), reply quotes, and inline file attachments.
- **Push-to-Talk Walkie-Talkie** — Live 16 kHz voice channels (`CH 1`–`CH 8`) with hardware **Volume Down** PTT support on Android and zero-internet UDP audio on LAN.
- **Simple Mode by Default** — No mandatory pairing codes or logins; enable **Security Mode** anytime in Settings for 6-character / QR pairing protection.

---

## App Showcase

| Home Dashboard | WhatsApp-Style Chat |
| :---: | :---: |
| <img src="docs/images/screenshot-home.png" alt="LocalShare Home Dashboard" /> | <img src="docs/images/screenshot-chat.png" alt="LocalShare Chat" /> |

| File Transfer Studio | Push-to-Talk Walkie-Talkie |
| :---: | :---: |
| <img src="docs/images/screenshot-transfers.png" alt="LocalShare Transfers" /> | <img src="docs/images/screenshot-walkie.png" alt="LocalShare Walkie-Talkie" /> |

---

## Download Apps (All Platforms)

All builds are published automatically on [**GitHub Releases (`latest`)**](https://github.com/cnvrt/Local-Share/releases/latest):

| Platform | File | Notes |
| :--- | :--- | :--- |
| **Android** | [`LocalShare.apk`](https://github.com/cnvrt/Local-Share/releases/download/latest/LocalShare.apk) | Native Kotlin (~1.6 MB) · Offline Direct Mesh + Cloud P2P + Walkie-Talkie |
| **Windows** | [`LocalShare-Windows-Setup.exe`](https://github.com/cnvrt/Local-Share/releases/download/latest/LocalShare-Windows-Setup.exe) / [`Portable`](https://github.com/cnvrt/Local-Share/releases/download/latest/LocalShare-Windows.exe) | Native C++17 + WebView2 (~0.6 MB) · Installer & Portable |
| **Linux** | [`LocalShare-Linux.AppImage`](https://github.com/cnvrt/Local-Share/releases/download/latest/LocalShare-Linux.AppImage) / [`.deb`](https://github.com/cnvrt/Local-Share/releases/download/latest/LocalShare-Linux.deb) | Native C++17 + WebKitGTK (~1 MB) · Universal AppImage & `.deb` |
| **macOS** | [`LocalShare-macOS.dmg`](https://github.com/cnvrt/Local-Share/releases/download/latest/LocalShare-macOS.dmg) | Native Swift + WKWebView (~1 MB) · Universal macOS app |
| **iOS** | [`LocalShare-iOS-Source.zip`](https://github.com/cnvrt/Local-Share/releases/download/latest/LocalShare-iOS-Source.zip) | Native SwiftUI Xcode project (or use Safari **Add to Home Screen**) |
| **Web** | [`local-share-ten.vercel.app`](https://local-share-ten.vercel.app) | Instant browser access with zero install |

---

## Quick Start (Self-Host / Development)

Requires **Node.js 22+** and **npm 10+**:

```bash
npm install
npm run dev
```

Open `http://localhost:3000` (or the printed LAN URL such as `http://192.168.1.x:3000` on other devices connected to the same router).

### Production & Verification

```bash
npm run typecheck
npm run build
npm run start
```
