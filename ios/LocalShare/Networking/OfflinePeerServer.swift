import Foundation
import Network

final class OfflinePeerServer {
    private let deviceId: String
    private var deviceName: String
    private let port: UInt16
    private let onFileReceived: (ReceivedFileItem) -> Void
    private var listener: NWListener?
    private let queue = DispatchQueue(label: "com.localshare.httpserver")

    init(
        deviceId: String,
        deviceName: String,
        port: UInt16 = 53318,
        onFileReceived: @escaping (ReceivedFileItem) -> Void
    ) {
        self.deviceId = deviceId
        self.deviceName = deviceName
        self.port = port
        self.onFileReceived = onFileReceived
    }

    func updateDeviceName(_ name: String) {
        deviceName = name
    }

    func start() {
        guard let nwPort = NWEndpoint.Port(rawValue: port),
              let listener = try? NWListener(using: .tcp, on: nwPort) else {
            return
        }
        self.listener = listener
        listener.newConnectionHandler = { [weak self] conn in
            conn.start(queue: self?.queue ?? .global())
            self?.handleConnection(conn)
        }
        listener.start(queue: queue)
    }

    private func handleConnection(_ conn: NWConnection) {
        var buffer = Data()
        func readHeader() {
            conn.receive(minimumIncompleteLength: 1, maximumLength: 65536) { [weak self] data, _, isComplete, error in
                guard let self = self else { return }
                if let data = data {
                    buffer.append(data)
                }
                if let range = buffer.range(of: Data("\r\n\r\n".utf8)) {
                    let headerData = buffer.subdata(in: 0..<range.lowerBound)
                    let remainder = buffer.subdata(in: range.upperBound..<buffer.count)
                    self.processRequest(conn: conn, headerData: headerData, initialBody: remainder)
                    return
                }
                if isComplete || error != nil || buffer.count > 32768 {
                    conn.cancel()
                    return
                }
                readHeader()
            }
        }
        readHeader()
    }

    private func processRequest(conn: NWConnection, headerData: Data, initialBody: Data) {
        guard let headerText = String(data: headerData, encoding: .utf8) else {
            conn.cancel()
            return
        }
        let lines = headerText.components(separatedBy: "\r\n")
        guard let requestLine = lines.first?.split(separator: " "), requestLine.count >= 2 else {
            conn.cancel()
            return
        }
        let method = String(requestLine[0]).uppercased()
        let pathWithQuery = String(requestLine[1])
        let components = URLComponents(string: pathWithQuery)
        let path = components?.path ?? pathWithQuery

        var headers: [String: String] = [:]
        for line in lines.dropFirst() {
            if let idx = line.firstIndex(of: ":") {
                let k = line[..<idx].trimmingCharacters(in: .whitespaces).lowercased()
                let v = line[line.index(after: idx)...].trimmingCharacters(in: .whitespaces)
                headers[k] = v
            }
        }

        if method == "GET" && path == "/api/peer/info" {
            let json = "{\"app\":\"localshare\",\"v\":2,\"deviceId\":\"\(deviceId)\",\"name\":\"\(deviceName)\",\"port\":\(port)}"
            sendJson(conn: conn, status: "200 OK", json: json)
            return
        }

        if (method == "POST" || method == "PUT") && path == "/api/peer/upload" {
            let queryItems = components?.queryItems ?? []
            let rawName = queryItems.first(where: { $0.name == "name" })?.value ?? "received-file"
            let senderName = queryItems.first(where: { $0.name == "senderName" })?.value ?? "Nearby Device"
            let contentLength = Int64(headers["content-length"] ?? "") ?? Int64(queryItems.first(where: { $0.name == "size" })?.value ?? "0") ?? 0

            let (savedName, destURL) = FileSaveHelper.resolveUniqueURL(for: rawName)
            FileManager.default.createFile(atPath: destURL.path, contents: nil)
            guard let handle = try? FileHandle(forWritingTo: destURL) else {
                sendJson(conn: conn, status: "500 Internal Server Error", json: "{\"error\":\"Write failed\"}")
                return
            }

            var written: Int64 = 0
            if !initialBody.isEmpty {
                handle.write(initialBody)
                written += Int64(initialBody.count)
            }

            func finishUpload() {
                try? handle.close()
                let item = ReceivedFileItem(
                    savedName: savedName,
                    fileURL: destURL,
                    sizeBytes: written,
                    senderName: senderName,
                    receivedAt: Date()
                )
                DispatchQueue.main.async {
                    self.onFileReceived(item)
                }
                sendJson(conn: conn, status: "200 OK", json: "{\"ok\":true,\"savedName\":\"\(savedName)\",\"bytes\":\(written)}")
            }

            if written >= contentLength {
                finishUpload()
                return
            }

            func readBody() {
                conn.receive(minimumIncompleteLength: 1, maximumLength: 65536) { data, _, isComplete, error in
                    if let data = data, !data.isEmpty {
                        handle.write(data)
                        written += Int64(data.count)
                    }
                    if written >= contentLength || isComplete || error != nil {
                        finishUpload()
                    } else {
                        readBody()
                    }
                }
            }
            readBody()
            return
        }

        sendJson(conn: conn, status: "404 Not Found", json: "{\"error\":\"Not found\"}")
    }

    private func sendJson(conn: NWConnection, status: String, json: String) {
        let body = Data(json.utf8)
        let resp = "HTTP/1.1 \(status)\r\nContent-Type: application/json\r\nContent-Length: \(body.count)\r\nConnection: close\r\n\r\n"
        var full = Data(resp.utf8)
        full.append(body)
        conn.send(content: full, completion: .contentProcessed { _ in
            conn.cancel()
        })
    }

    static func sendFile(
        fileURL: URL,
        to peer: OfflinePeer,
        senderId: String,
        senderName: String,
        completion: @escaping (Result<String, Error>) -> Void
    ) {
        let accessed = fileURL.startAccessingSecurityScopedResource()
        defer {
            if accessed { fileURL.stopAccessingSecurityScopedResource() }
        }

        let name = fileURL.lastPathComponent
        let attrs = try? FileManager.default.attributesOfItem(atPath: fileURL.path)
        let size = (attrs?[.size] as? NSNumber)?.int64Value ?? 0

        var comps = URLComponents()
        comps.scheme = "http"
        comps.host = peer.ip
        comps.port = peer.httpPort
        comps.path = "/api/peer/upload"
        comps.queryItems = [
            URLQueryItem(name: "name", value: name),
            URLQueryItem(name: "size", value: String(size)),
            URLQueryItem(name: "senderId", value: senderId),
            URLQueryItem(name: "senderName", value: senderName)
        ]

        guard let targetURL = comps.url else { return }
        var req = URLRequest(url: targetURL)
        req.httpMethod = "POST"
        req.setValue("application/octet-stream", forHTTPHeaderField: "Content-Type")

        URLSession.shared.uploadTask(with: req, fromFile: fileURL) { _, response, error in
            if let error = error {
                DispatchQueue.main.async { completion(.failure(error)) }
                return
            }
            let status = (response as? HTTPURLResponse)?.statusCode ?? 500
            DispatchQueue.main.async {
                if (200...299).contains(status) {
                    completion(.success(name))
                } else {
                    completion(.failure(NSError(domain: "LocalShare", code: status)))
                }
            }
        }.resume()
    }

    func stop() {
        listener?.cancel()
        listener = nil
    }
}
