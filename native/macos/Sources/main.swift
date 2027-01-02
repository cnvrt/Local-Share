import Cocoa
import WebKit

final class AppDelegate: NSObject, NSApplicationDelegate, WKScriptMessageHandler, WKNavigationDelegate, WKUIDelegate {
    private let cloudUrl = "https://local-share-ten.vercel.app"
    private let core = LocalShareCore()
    private var window: NSWindow!
    private var webView: WKWebView!
    private var activeMode = "cloud"
    private var currentUrl = "https://local-share-ten.vercel.app"

    func applicationDidFinishLaunching(_ notification: Notification) {
        core.start()

        let cfg = WKWebViewConfiguration()
        let bridgeJS = """
        (function() {
          if (window.LocalShareDesktop) return;
          const pending = new Map();
          let seq = 1;
          window.__lsNativeResolve = function(id, value) {
            const fn = pending.get(id);
            if (fn) { pending.delete(id); fn(value); }
          };
          function callNative(action, extra) {
            return new Promise((resolve) => {
              const reqId = String(seq++);
              pending.set(reqId, resolve);
              window.webkit.messageHandlers.localshare.postMessage(JSON.stringify(Object.assign({ reqId, action }, extra || {})));
            });
          }
          window.LocalShareDesktop = {
            isDesktopApp: () => true,
            getPlatform: () => 'darwin',
            getServerState: () => callNative('getServerState'),
            switchServer: (opts) => callNative('switchServer', opts),
            openFile: (filePath) => callNative('openFile', { path: filePath }),
            showInFolder: (filePath) => callNative('showInFolder', { path: filePath }),
          };
        })();
        """
        cfg.userContentController.addUserScript(
            WKUserScript(source: bridgeJS, injectionTime: .atDocumentStart, forMainFrameOnly: false)
        )
        cfg.userContentController.add(self, name: "localshare")

        window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 1200, height: 820),
            styleMask: [.titled, .closable, .miniaturizable, .resizable],
            backing: .buffered,
            defer: false
        )
        window.minSize = NSSize(width: 420, height: 620)
        window.center()
        window.title = "LocalShare — Private Local Network File Sharing"
        window.backgroundColor = NSColor(calibratedRed: 0.035, green: 0.035, blue: 0.043, alpha: 1.0)

        webView = WKWebView(frame: window.contentView!.bounds, configuration: cfg)
        webView.autoresizingMask = [.width, .height]
        webView.navigationDelegate = self
        webView.uiDelegate = self
        window.contentView?.addSubview(webView)
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)

        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            guard let self = self else { return }
            let target: String
            if LocalShareCore.checkCloudOnline(timeoutSec: 2.8) {
                self.activeMode = "cloud"
                target = self.cloudUrl
            } else {
                self.activeMode = "local"
                target = self.core.getLocalUrl()
            }
            self.currentUrl = target
            DispatchQueue.main.async {
                if let url = URL(string: target) {
                    self.webView.load(URLRequest(url: url))
                }
            }
        }
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
    func applicationWillTerminate(_ notification: Notification) { core.stop() }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let raw = message.body as? String,
              let data = raw.data(using: .utf8),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let action = obj["action"] as? String else { return }
        let reqId = (obj["reqId"] as? String) ?? ""

        func reply(_ payload: Any) {
            guard !reqId.isEmpty,
                  let pData = try? JSONSerialization.data(withJSONObject: payload),
                  let pStr = String(data: pData, encoding: .utf8) else { return }
            DispatchQueue.main.async {
                self.webView.evaluateJavaScript("window.__lsNativeResolve && window.__lsNativeResolve(\"\(reqId)\", \(pStr));")
            }
        }

        if action == "getServerState" {
            DispatchQueue.global(qos: .userInitiated).async {
                let online = LocalShareCore.checkCloudOnline(timeoutSec: 2.2)
                reply([
                    "activeMode": self.activeMode,
                    "currentUrl": self.currentUrl,
                    "cloudUrl": self.cloudUrl,
                    "localUrl": self.core.getLocalUrl(),
                    "lanUrl": self.core.getLanUrl(),
                    "online": online,
                ])
            }
        } else if action == "switchServer" {
            let mode = (obj["mode"] as? String) ?? ""
            let customUrl = (obj["customUrl"] as? String) ?? ""
            DispatchQueue.global(qos: .userInitiated).async {
                if mode == "cloud" {
                    guard LocalShareCore.checkCloudOnline(timeoutSec: 3.0) else {
                        reply(["ok": false, "error": "No internet connection. Staying in Local LAN mode."])
                        return
                    }
                    self.activeMode = "cloud"; self.currentUrl = self.cloudUrl
                    DispatchQueue.main.async { self.webView.load(URLRequest(url: URL(string: self.cloudUrl)!)) }
                    reply(["ok": true, "mode": "cloud", "url": self.cloudUrl])
                } else if mode == "local" {
                    let lu = self.core.getLocalUrl()
                    self.activeMode = "local"; self.currentUrl = lu
                    DispatchQueue.main.async { self.webView.load(URLRequest(url: URL(string: lu)!)) }
                    reply(["ok": true, "mode": "local", "url": lu])
                } else if mode == "custom" {
                    var u = customUrl.trimmingCharacters(in: .whitespacesAndNewlines)
                    if !u.hasPrefix("http://") && !u.hasPrefix("https://") { u = "http://" + u }
                    if let url = URL(string: u) {
                        self.activeMode = "custom"; self.currentUrl = u
                        DispatchQueue.main.async { self.webView.load(URLRequest(url: url)) }
                        reply(["ok": true, "mode": "custom", "url": u])
                    } else {
                        reply(["ok": false, "error": "Invalid URL"])
                    }
                }
            }
        } else if action == "openFile" || action == "showInFolder" {
            if let p = obj["path"] as? String {
                let u = URL(fileURLWithPath: p)
                if action == "showInFolder" { NSWorkspace.shared.activateFileViewerSelecting([u]) }
                else { NSWorkspace.shared.open(u) }
            }
            reply(true)
        }
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        if activeMode == "cloud" {
            let lu = core.getLocalUrl()
            activeMode = "local"; currentUrl = lu
            if let url = URL(string: lu) { webView.load(URLRequest(url: url)) }
        }
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = navigationAction.request.url {
            NSWorkspace.shared.open(url)
        }
        return nil
    }
}

let app = NSApplication.shared
app.setActivationPolicy(.regular)
let delegate = AppDelegate()
app.delegate = delegate
app.run()
