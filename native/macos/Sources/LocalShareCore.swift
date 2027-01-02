import Cocoa
import Darwin
import Foundation

struct NativePeer: Codable {
    let id: String
    let name: String
    let os: String
    let ip: String
    let httpPort: Int
    var lastSeenMs: Int64
}

struct NativeReceivedFile: Codable {
    let savedName: String
    let savedPath: String
    let senderName: String
    let fileSize: Int64
}

struct NativeChatMsg: Codable {
    let id: String
    let senderName: String
    let text: String
    let mine: Bool
}

final class LocalShareCore {
    let deviceId: String
    var deviceName: String
    private(set) var httpPort: Int = 53318
    private var running = false
    private var httpSock: Int32 = -1
    private var udpSock: Int32 = -1
    private let lock = NSLock()
    private var peers: [String: NativePeer] = [:]
    private var receivedFiles: [NativeReceivedFile] = []
    private var chatMessages: [NativeChatMsg] = []
    private let offlineHtml: String

    init() {
        let defaults = UserDefaults.standard
        if let savedId = defaults.string(forKey: "ls_device_id"), !savedId.isEmpty {
            deviceId = savedId
        } else {
            let id = UUID().uuidString
            defaults.set(id, forKey: "ls_device_id")
            deviceId = id
        }

        let host = Host.current().localizedName ?? ProcessInfo.processInfo.hostName
        let cleanHost = host.trimmingCharacters(in: .whitespacesAndNewlines)
        let defaultName = "\(cleanHost.isEmpty ? "Mac" : cleanHost) - macOS"
        deviceName = defaults.string(forKey: "ls_device_name") ?? defaultName

        if let htmlURL = Bundle.main.url(forResource: "offline-ui", withExtension: "html"),
           let html = try? String(contentsOf: htmlURL, encoding: .utf8) {
            offlineHtml = html
        } else {
            offlineHtml = "<html><body style='background:#09090b;color:#fff;font-family:sans-serif'><h2>LocalShare Offline</h2></body></html>"
        }
    }

    func start() {
        guard !running else { return }
        running = true
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in self?.runHttpServer() }
        DispatchQueue.global(qos: .utility).async { [weak self] in self?.runUdpBeacon() }
    }

    func stop() {
        running = false
        if httpSock >= 0 { Darwin.close(httpSock); httpSock = -1 }
        if udpSock >= 0 { Darwin.close(udpSock); udpSock = -1 }
    }

    func getLocalUrl() -> String { "http://127.0.0.1:\(httpPort)" }

    func getLanUrl() -> String { "http://\(detectActiveLanIp()):\(httpPort)" }

    static func checkCloudOnline(timeoutSec: TimeInterval = 2.8) -> Bool {
        guard let url = URL(string: "https://local-share-ten.vercel.app/api/health") else { return false }
        let sem = DispatchSemaphore(value: 0)
        var ok = false
        let cfg = URLSessionConfiguration.ephemeral
        cfg.timeoutIntervalForRequest = timeoutSec
        cfg.timeoutIntervalForResource = timeoutSec
        URLSession(configuration: cfg).dataTask(with: url) { _, resp, _ in
            if let http = resp as? HTTPURLResponse, http.statusCode == 200 { ok = true }
            sem.signal()
        }.resume()
        _ = sem.wait(timeout: .now() + timeoutSec + 0.3)
        return ok
    }

    private func detectActiveLanIp() -> String {
        var ifaddr: UnsafeMutablePointer<ifaddrs>?
        guard getifaddrs(&ifaddr) == 0, let first = ifaddr else { return "127.0.0.1" }
        defer { freeifaddrs(first) }
        var best = "127.0.0.1"
        var bestScore = -999
        var ptr: UnsafeMutablePointer<ifaddrs>? = first
        while let ifa = ptr {
            ptr = ifa.pointee.ifa_next
            guard let addr = ifa.pointee.ifa_addr, addr.pointee.sa_family == UInt8(AF_INET) else { continue }
            let flags = Int32(ifa.pointee.ifa_flags)
            if (flags & IFF_UP) == 0 || (flags & IFF_LOOPBACK) != 0 { continue }
            var hostBuf = [CChar](repeating: 0, count: Int(NI_MAXHOST))
            getnameinfo(addr, socklen_t(addr.pointee.sa_len), &hostBuf, socklen_t(hostBuf.count), nil, 0, NI_NUMERICHOST)
            let ip = String(cString: hostBuf)
            let score = ip.hasPrefix("192.168.") ? 120 : 100
            if score > bestScore { bestScore = score; best = ip }
        }
        return best
    }

    private func downloadsDir() -> URL {
        let base = FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask).first!
            .appendingPathComponent("LocalShare", isDirectory: true)
        try? FileManager.default.createDirectory(at: base, withIntermediateDirectories: true)
        return base
    }

    private func uniqueDestURL(dir: URL, rawName: String) -> URL {
        let clean = (rawName as NSString).lastPathComponent.replacingOccurrences(of: "/", with: "_")
        let safe = clean.isEmpty ? "received-file" : clean
        let ext = (safe as NSString).pathExtension
        let base = (safe as NSString).deletingPathExtension
        var candidate = dir.appendingPathComponent(safe)
        var n = 1
        while FileManager.default.fileExists(atPath: candidate.path) && n < 1000 {
            let nextName = ext.isEmpty ? "\(base) (\(n))" : "\(base) (\(n)).\(ext)"
            candidate = dir.appendingPathComponent(nextName)
            n += 1
        }
        return candidate
    }

    private func sendHttp(_ sock: Int32, code: Int, status: String, type: String, data: Data) {
        let hdr = "HTTP/1.1 \(code) \(status)\r\nContent-Type: \(type)\r\nContent-Length: \(data.count)\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n"
        _ = hdr.withCString { Darwin.send(sock, $0, strlen($0), 0) }
        if !data.isEmpty {
            data.withUnsafeBytes { raw in
                if let base = raw.baseAddress { _ = Darwin.send(sock, base, data.count, 0) }
            }
        }
    }

    private func handleClient(_ client: Int32) {
        defer { Darwin.close(client) }
        var hdrData = Data()
        var buf = [UInt8](repeating: 0, count: 8192)
        let sep = Data([13, 10, 13, 10])
        while hdrData.range(of: sep) == nil && hdrData.count < 32768 {
            let n = Darwin.recv(client, &buf, buf.count, 0)
            if n <= 0 { return }
            hdrData.append(buf, count: n)
        }
        guard let sepRange = hdrData.range(of: sep),
              let hdrStr = String(data: hdrData.subdata(in: 0..<sepRange.lowerBound), encoding: .utf8) else { return }
        let leftover = hdrData.subdata(in: sepRange.upperBound..<hdrData.count)
        let lines = hdrStr.components(separatedBy: "\r\n")
        guard let reqParts = lines.first?.split(separator: " "), reqParts.count >= 2 else { return }
        let method = String(reqParts[0]).uppercased()
        let fullTarget = String(reqParts[1])
        let comps = URLComponents(string: fullTarget)
        let path = comps?.path ?? fullTarget
        var query: [String: String] = [:]
        for item in comps?.queryItems ?? [] { query[item.name] = item.value ?? "" }

        var contentLength: Int64 = -1
        for line in lines.dropFirst() {
            if let idx = line.firstIndex(of: ":") {
                let k = line[..<idx].trimmingCharacters(in: .whitespaces).lowercased()
                if k == "content-length" {
                    contentLength = Int64(line[line.index(after: idx)...].trimmingCharacters(in: .whitespaces)) ?? -1
                }
            }
        }

        func readBody(maxLen: Int) -> Data {
            var body = leftover
            let target = contentLength >= 0 ? min(Int(contentLength), maxLen) : 0
            while body.count < target {
                let n = Darwin.recv(client, &buf, buf.count, 0)
                if n <= 0 { break }
                body.append(buf, count: n)
            }
            if body.count > target { body = body.subdata(in: 0..<target) }
            return body
        }

        if method == "GET" && (path == "/" || path == "/index.html") {
            sendHttp(client, code: 200, status: "OK", type: "text/html; charset=utf-8", data: Data(offlineHtml.utf8))
            return
        }
        if method == "GET" && path == "/api/health" {
            sendHttp(client, code: 200, status: "OK", type: "application/json", data: Data("{\"ok\":true,\"app\":\"localshare\",\"mode\":\"native-offline\",\"version\":\"1.0.0\"}".utf8))
            return
        }
        if method == "GET" && path == "/api/peer/info" {
            lock.lock(); let name = deviceName; lock.unlock()
            let obj: [String: Any] = ["app": "localshare", "v": 2, "deviceId": deviceId, "name": name, "port": httpPort]
            let data = (try? JSONSerialization.data(withJSONObject: obj)) ?? Data()
            sendHttp(client, code: 200, status: "OK", type: "application/json", data: data)
            return
        }
        if (method == "POST" || method == "PUT") && path == "/api/peer/upload" {
            guard contentLength >= 0 else {
                sendHttp(client, code: 411, status: "Length Required", type: "application/json", data: Data("{\"error\":\"Content-Length required\"}".utf8))
                return
            }
            let rawName = query["name"] ?? "received-file"
            let senderName = query["senderName"] ?? "Nearby Device"
            let dest = uniqueDestURL(dir: downloadsDir(), rawName: rawName)
            FileManager.default.createFile(atPath: dest.path, contents: nil)
            guard let fh = try? FileHandle(forWritingTo: dest) else {
                sendHttp(client, code: 500, status: "Error", type: "application/json", data: Data("{\"error\":\"Cannot write\"}".utf8))
                return
            }
            var rem = contentLength
            var written: Int64 = 0
            if !leftover.isEmpty {
                let take = Int(min(rem, Int64(leftover.count)))
                fh.write(leftover.subdata(in: 0..<take))
                rem -= Int64(take); written += Int64(take)
            }
            while rem > 0 {
                let n = Darwin.recv(client, &buf, min(buf.count, Int(rem)), 0)
                if n <= 0 { break }
                fh.write(Data(bytes: buf, count: n))
                rem -= Int64(n); written += Int64(n)
            }
            try? fh.close()
            let rec = NativeReceivedFile(savedName: dest.lastPathComponent, savedPath: dest.path, senderName: senderName, fileSize: written)
            lock.lock()
            receivedFiles.insert(rec, at: 0)
            if receivedFiles.count > 60 { receivedFiles.removeLast() }
            lock.unlock()
            let resp = (try? JSONSerialization.data(withJSONObject: ["ok": true, "savedName": rec.savedName, "savedPath": rec.savedPath, "bytes": written])) ?? Data()
            sendHttp(client, code: 200, status: "OK", type: "application/json", data: resp)
            return
        }
        if method == "POST" && path == "/api/peer/chat" {
            let body = readBody(maxLen: 32768)
            if let obj = try? JSONSerialization.jsonObject(with: body) as? [String: Any],
               let text = obj["text"] as? String, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                let id = (obj["id"] as? String) ?? UUID().uuidString
                let sender = (obj["senderName"] as? String) ?? "Nearby Device"
                lock.lock()
                chatMessages.append(NativeChatMsg(id: id, senderName: sender, text: text, mine: false))
                if chatMessages.count > 150 { chatMessages.removeFirst() }
                lock.unlock()
            }
            sendHttp(client, code: 200, status: "OK", type: "application/json", data: Data("{\"ok\":true}".utf8))
            return
        }
        if method == "GET" && path == "/api/local/state" {
            let now = Int64(Date().timeIntervalSince1970 * 1000)
            lock.lock()
            peers = peers.filter { now - $0.value.lastSeenMs <= 12000 }
            let peerArr = peers.values.map { ["id": $0.id, "name": $0.name, "os": $0.os, "ip": $0.ip, "httpPort": $0.httpPort] as [String: Any] }
            let rxArr = receivedFiles.map { ["savedName": $0.savedName, "savedPath": $0.savedPath, "senderName": $0.senderName, "fileSize": $0.fileSize] as [String: Any] }
            let chatArr = chatMessages.map { ["id": $0.id, "senderName": $0.senderName, "text": $0.text, "mine": $0.mine] as [String: Any] }
            let curName = deviceName
            lock.unlock()
            let stateObj: [String: Any] = [
                "deviceId": deviceId, "deviceName": curName, "os": "macOS",
                "lanIp": detectActiveLanIp(), "port": httpPort, "lanUrl": getLanUrl(),
                "peers": peerArr, "receivedFiles": rxArr, "chatMessages": chatArr,
            ]
            let data = (try? JSONSerialization.data(withJSONObject: stateObj)) ?? Data("{}".utf8)
            sendHttp(client, code: 200, status: "OK", type: "application/json", data: data)
            return
        }
        if method == "POST" && path == "/api/local/send" {
            let ip = query["ip"] ?? ""
            let port = Int(query["port"] ?? "53318") ?? 53318
            let name = query["name"] ?? "file"
            let size = Int64(query["size"] ?? "") ?? contentLength
            guard !ip.isEmpty, size >= 0,
                  let peerUrl = URL(string: "http://\(ip):\(port)/api/peer/upload?name=\(name.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? "file")&size=\(size)&senderId=\(deviceId)&senderName=\(deviceName.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? "Mac")") else {
                sendHttp(client, code: 400, status: "Bad Request", type: "application/json", data: Data("{\"error\":\"Bad request\"}".utf8))
                return
            }
            var body = leftover
            var rem = size - Int64(leftover.count)
            while rem > 0 {
                let n = Darwin.recv(client, &buf, min(buf.count, Int(rem)), 0)
                if n <= 0 { break }
                body.append(buf, count: n)
                rem -= Int64(n)
            }
            var req = URLRequest(url: peerUrl)
            req.httpMethod = "POST"
            req.httpBody = body
            let sem = DispatchSemaphore(value: 0)
            var ok = false
            URLSession.shared.dataTask(with: req) { _, resp, _ in
                if let h = resp as? HTTPURLResponse, (200..<300).contains(h.statusCode) { ok = true }
                sem.signal()
            }.resume()
            _ = sem.wait(timeout: .now() + 60)
            sendHttp(client, code: ok ? 200 : 502, status: ok ? "OK" : "Bad Gateway", type: "application/json", data: Data("{\"ok\":\(ok)}".utf8))
            return
        }
        if method == "POST" && path == "/api/local/chat" {
            let body = readBody(maxLen: 16384)
            if let obj = try? JSONSerialization.jsonObject(with: body) as? [String: Any],
               let text = obj["text"] as? String, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                let id = UUID().uuidString
                lock.lock()
                let curName = deviceName
                let targets = Array(peers.values)
                chatMessages.append(NativeChatMsg(id: id, senderName: "You", text: text, mine: true))
                lock.unlock()
                let payload = (try? JSONSerialization.data(withJSONObject: ["id": id, "senderId": deviceId, "senderName": curName, "text": text, "createdAt": Int64(Date().timeIntervalSince1970 * 1000)])) ?? Data()
                for p in targets {
                    if let url = URL(string: "http://\(p.ip):\(p.httpPort)/api/peer/chat") {
                        var req = URLRequest(url: url); req.httpMethod = "POST"; req.httpBody = payload
                        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
                        URLSession.shared.dataTask(with: req).resume()
                    }
                }
            }
            sendHttp(client, code: 200, status: "OK", type: "application/json", data: Data("{\"ok\":true}".utf8))
            return
        }
        if method == "POST" && path == "/api/local/rename" {
            let body = readBody(maxLen: 4096)
            if let obj = try? JSONSerialization.jsonObject(with: body) as? [String: Any],
               let next = obj["name"] as? String, !next.trimmingCharacters(in: .whitespaces).isEmpty {
                lock.lock(); deviceName = String(next.trimmingCharacters(in: .whitespaces).prefix(64)); lock.unlock()
                UserDefaults.standard.set(deviceName, forKey: "ls_device_name")
            }
            sendHttp(client, code: 200, status: "OK", type: "application/json", data: Data("{\"ok\":true}".utf8))
            return
        }
        if method == "POST" && (path == "/api/local/open" || path == "/api/local/reveal") {
            let body = readBody(maxLen: 4096)
            if let obj = try? JSONSerialization.jsonObject(with: body) as? [String: Any], let p = obj["path"] as? String {
                DispatchQueue.main.async {
                    let url = URL(fileURLWithPath: p)
                    if path == "/api/local/reveal" { NSWorkspace.shared.activateFileViewerSelecting([url]) }
                    else { NSWorkspace.shared.open(url) }
                }
            }
            sendHttp(client, code: 200, status: "OK", type: "application/json", data: Data("{\"ok\":true}".utf8))
            return
        }
        sendHttp(client, code: 404, status: "Not Found", type: "application/json", data: Data("{\"error\":\"Not found\"}".utf8))
    }

    private func runHttpServer() {
        let s = Darwin.socket(AF_INET, SOCK_STREAM, 0)
        guard s >= 0 else { return }
        var opt: Int32 = 1
        setsockopt(s, SOL_SOCKET, SO_REUSEADDR, &opt, socklen_t(MemoryLayout<Int32>.size))
        var bound = false
        for p in 53318..<53330 {
            var addr = sockaddr_in()
            addr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
            addr.sin_family = sa_family_t(AF_INET)
            addr.sin_port = in_port_t(p).bigEndian
            addr.sin_addr.s_addr = INADDR_ANY
            let res = withUnsafePointer(to: &addr) {
                $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                    Darwin.bind(s, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
                }
            }
            if res == 0 { httpPort = p; bound = true; break }
        }
        guard bound, Darwin.listen(s, 32) == 0 else { Darwin.close(s); return }
        httpSock = s
        while running {
            var cAddr = sockaddr_in()
            var len = socklen_t(MemoryLayout<sockaddr_in>.size)
            let c = withUnsafeMutablePointer(to: &cAddr) {
                $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                    Darwin.accept(s, $0, &len)
                }
            }
            if c < 0 { break }
            DispatchQueue.global(qos: .userInitiated).async { [weak self] in self?.handleClient(c) }
        }
    }

    private func runUdpBeacon() {
        let s = Darwin.socket(AF_INET, SOCK_DGRAM, 0)
        guard s >= 0 else { return }
        var opt: Int32 = 1
        setsockopt(s, SOL_SOCKET, SO_REUSEADDR, &opt, socklen_t(MemoryLayout<Int32>.size))
        setsockopt(s, SOL_SOCKET, SO_BROADCAST, &opt, socklen_t(MemoryLayout<Int32>.size))
        var addr = sockaddr_in()
        addr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        addr.sin_family = sa_family_t(AF_INET)
        addr.sin_port = in_port_t(45889).bigEndian
        addr.sin_addr.s_addr = INADDR_ANY
        let res = withUnsafePointer(to: &addr) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                Darwin.bind(s, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
            }
        }
        guard res == 0 else { Darwin.close(s); return }
        udpSock = s

        DispatchQueue.global(qos: .utility).async { [weak self] in
            var buf = [CChar](repeating: 0, count: 4096)
            while self?.running == true {
                var from = sockaddr_in()
                var flen = socklen_t(MemoryLayout<sockaddr_in>.size)
                let n = withUnsafeMutablePointer(to: &from) {
                    $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                        Darwin.recvfrom(s, &buf, buf.count - 1, 0, $0, &flen)
                    }
                }
                if n <= 0 { break }
                let data = Data(bytes: buf, count: n)
                guard let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                      (obj["app"] as? String) == "localshare",
                      let pid = obj["id"] as? String, pid != self?.deviceId else { continue }
                var ipBuf = [CChar](repeating: 0, count: Int(INET_ADDRSTRLEN))
                inet_ntop(AF_INET, &from.sin_addr, &ipBuf, socklen_t(INET_ADDRSTRLEN))
                let peer = NativePeer(
                    id: pid,
                    name: (obj["name"] as? String) ?? "Nearby Device",
                    os: (obj["os"] as? String) ?? "Unknown",
                    ip: String(cString: ipBuf),
                    httpPort: (obj["httpPort"] as? Int) ?? 53318,
                    lastSeenMs: Int64(Date().timeIntervalSince1970 * 1000)
                )
                self?.lock.lock(); self?.peers[pid] = peer; self?.lock.unlock()
            }
        }

        while running {
            lock.lock(); let curName = deviceName; lock.unlock()
            let pkt: [String: Any] = [
                "app": "localshare", "v": 2, "id": deviceId, "name": curName,
                "type": "desktop", "os": "macOS", "httpPort": httpPort, "walkiePort": 45890,
            ]
            if let data = try? JSONSerialization.data(withJSONObject: pkt) {
                var bcast = sockaddr_in()
                bcast.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
                bcast.sin_family = sa_family_t(AF_INET)
                bcast.sin_port = in_port_t(45889).bigEndian
                bcast.sin_addr.s_addr = INADDR_BROADCAST
                data.withUnsafeBytes { raw in
                    if let base = raw.baseAddress {
                        _ = withUnsafePointer(to: &bcast) {
                            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                                Darwin.sendto(s, base, data.count, 0, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
                            }
                        }
                    }
                }
            }
            Thread.sleep(forTimeInterval: 2.0)
        }
    }
}
