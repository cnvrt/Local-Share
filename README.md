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

### Desktop & Web Dashboard

| Home Dashboard | WhatsApp-Style Chat |
| :---: | :---: |
| <img src="docs/images/screenshot-home.png" alt="LocalShare Home Dashboard" /> | <img src="docs/images/screenshot-chat.png" alt="LocalShare Chat" /> |

| File Transfer Studio | Push-to-Talk Walkie-Talkie |
| :---: | :---: |
| <img src="docs/images/screenshot-transfers.png" alt="LocalShare Transfers" /> | <img src="docs/images/screenshot-walkie.png" alt="LocalShare Walkie-Talkie" /> |

### Mobile Apps (Android & iOS)

<p align="center">
  <img src="docs/images/screenshot-android.png" alt="LocalShare Android Native App" width="100%" />
</p>

<p align="center">
  <img src="docs/images/screenshot-ios.png" alt="LocalShare iOS App and Safari Web App" width="100%" />
</p>

---

## Download Apps (All Platforms)

All builds are compiled natively and published automatically on [**GitHub Releases (`latest`)**](https://github.com/cnvrt/Local-Share/releases/latest):

| Platform | File | Notes |
| :--- | :--- | :--- |
| **Android** | [`LocalShare.apk`](https://github.com/cnvrt/Local-Share/releases/download/latest/LocalShare.apk) | Native Kotlin (~1.6 MB) · Offline Direct Mesh + Cloud P2P + Walkie-Talkie |
| **Windows** | [`LocalShare-Windows-Setup.exe`](https://github.com/cnvrt/Local-Share/releases/download/latest/LocalShare-Windows-Setup.exe) / [`Portable`](https://github.com/cnvrt/Local-Share/releases/download/latest/LocalShare-Windows.exe) | Native C++17 + WebView2 (~0.3 MB Setup / ~0.5 MB Portable) |
| **Linux** | [`LocalShare-Linux.AppImage`](https://github.com/cnvrt/Local-Share/releases/download/latest/LocalShare-Linux.AppImage) / [`.deb`](https://github.com/cnvrt/Local-Share/releases/download/latest/LocalShare-Linux.deb) | Native C++17 + WebKitGTK (~1 MB AppImage / ~0.1 MB `.deb`) |
| **macOS** | [`LocalShare-macOS.dmg`](https://github.com/cnvrt/Local-Share/releases/download/latest/LocalShare-macOS.dmg) | Native Swift + WKWebView (~0.4 MB) · Apple Silicon & Intel |
| **iOS** | [`LocalShare-iOS.ipa`](https://github.com/cnvrt/Local-Share/releases/download/latest/LocalShare-iOS.ipa) / [`Xcode Source`](https://github.com/cnvrt/Local-Share/releases/download/latest/LocalShare-iOS-Source.zip) | Native SwiftUI `.ipa` (Sideloadly/AltStore), Xcode Source, or Safari Web App |
| **Web** | [`local-share-ten.vercel.app`](https://local-share-ten.vercel.app) | Instant browser access with zero install |

---

## iOS Installation Guide (iPhone & iPad)

Apple does not allow direct `.ipa` downloads from a web browser without signing. Choose whichever option fits your setup:

### Option 1: Instant Web App via Safari (Recommended — No Computer Required)

1. Open [**`https://local-share-ten.vercel.app`**](https://local-share-ten.vercel.app) in **Safari** on your iPhone or iPad.
2. Tap the **Share** button (the square with an upward arrow at the bottom bar).
3. Scroll down and tap **Add to Home Screen** → **Add**.
4. Launch **LocalShare** from your Home Screen — it opens full-screen like a native app with P2P file sharing, QR scanner, Chat, and Walkie-Talkie.

### Option 2: Sideload Native `.ipa` via Sideloadly or AltStore (Windows or Mac)

Use this option if you want the **zero-internet SwiftUI app** (`UDP Discovery + HTTP File Server + QuickLook + UDP Walkie`) without owning a Mac:

1. Download [**`LocalShare-iOS.ipa`**](https://github.com/cnvrt/Local-Share/releases/download/latest/LocalShare-iOS.ipa) on your Windows PC or Mac.
2. Install [**Sideloadly**](https://sideloadly.io/) (or [**AltStore**](https://altstore.io/)) and connect your iPhone/iPad via USB.
3. Drag `LocalShare-iOS.ipa` into Sideloadly, enter your **Apple ID** to sign it, and click **Start**.
4. On your iPhone, go to **Settings → General → VPN & Device Management**, tap your Apple ID under *Developer App*, and tap **Trust**.
5. *(iOS 16+)* If prompted, enable **Settings → Privacy & Security → Developer Mode** and restart your iPhone.

> **Note:** Free Apple ID certificates remain valid for **7 days** (AltStore refreshes them automatically over Wi-Fi; Sideloadly takes 10 seconds to re-sign).

### Option 3: Native SwiftUI App Install (If You Have a Mac + Xcode)

Build and install the native SwiftUI project directly onto your iPhone with Xcode:

1. Download and unzip [**`LocalShare-iOS-Source.zip`**](https://github.com/cnvrt/Local-Share/releases/download/latest/LocalShare-iOS-Source.zip) (or clone the repo and `cd ios`).
2. Install [XcodeGen](https://github.com/yonaskolb/XcodeGen) and generate the Xcode project:
   ```bash
   brew install xcodegen
   cd ios
   xcodegen generate
   open LocalShare.xcodeproj
   ```
3. In Xcode, select the **LocalShare** target → **Signing & Capabilities**:
   - Check **Automatically manage signing**
   - Select your **Apple ID Team**
   - Change **Bundle Identifier** to something unique (e.g. `com.yourname.localshare`)
4. Connect your iPhone via USB (or wireless debugging), select it as the build destination, and press **Run (`Cmd + R`)**.
5. On your iPhone, trust your developer profile under **Settings → General → VPN & Device Management**.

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
