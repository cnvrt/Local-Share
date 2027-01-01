import Foundation
import Network

final class UdpDiscoveryBeacon {
    static let discoveryPort: UInt16 = 53317
    static let multicastHost = "224.0.0.167"

    private let deviceId: String
    private var deviceName: String
    private let httpPort: Int
    private let walkiePort: Int
    private let onPeersChanged: ([OfflinePeer]) -> Void

    private var listener: NWListener?
    private var timer: Timer?
    private var peers: [String: OfflinePeer] = [:]
    private let queue = DispatchQueue(label: "com.localshare.udpdiscovery")

    init(
        deviceId: String,
        deviceName: String,
        httpPort: Int = 53318,
        walkiePort: Int = 53319,
        onPeersChanged: @escaping ([OfflinePeer]) -> Void
    ) {
        self.deviceId = deviceId
        self.deviceName = deviceName
        self.httpPort = httpPort
        self.walkiePort = walkiePort
        self.onPeersChanged = onPeersChanged
    }

    func updateDeviceName(_ name: String) {
        queue.async {
            if !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                self.deviceName = name
            }
        }
    }

    func start() {
        let params = NWParameters.udp
        params.allowLocalEndpointReuse = true
        guard let port = NWEndpoint.Port(rawValue: Self.discoveryPort),
              let listener = try? NWListener(using: params, on: port) else {
            return
        }
        self.listener = listener
        listener.newConnectionHandler = { [weak self] conn in
            conn.start(queue: self?.queue ?? .global())
            self?.receiveLoop(on: conn)
        }
        listener.start(queue: queue)

        DispatchQueue.main.async {
            self.timer = Timer.scheduledTimer(withTimeInterval: 2.0, repeats: true) { [weak self] _ in
                self?.sendBeacon(kind: "hello")
                self?.pruneExpired()
            }
        }
        sendBeacon(kind: "hello")
    }

    private func receiveLoop(on conn: NWConnection) {
        conn.receiveMessage { [weak self] data, _, _, error in
            if let data = data, !data.isEmpty,
               case let .hostPort(host, _) = conn.endpoint {
                self?.handlePacket(data, sourceIp: "\(host)")
            }
            if error == nil {
                self?.receiveLoop(on: conn)
            }
        }
    }

    private func sendBeacon(kind: String) {
        let payload = MeshBeaconPayload(
            app: "localshare",
            v: 2,
            kind: kind,
            deviceId: deviceId,
            name: deviceName,
            type: "mobile",
            os: "iOS",
            httpPort: httpPort,
            walkiePort: walkiePort,
            walkieChannel: "ch-1"
        )
        guard let data = try? JSONEncoder().encode(payload),
              let port = NWEndpoint.Port(rawValue: Self.discoveryPort) else { return }

        for target in [Self.multicastHost, "255.255.255.255"] {
            let conn = NWConnection(host: NWEndpoint.Host(target), port: port, using: .udp)
            conn.start(queue: queue)
            conn.send(content: data, completion: .contentProcessed { _ in
                conn.cancel()
            })
        }
    }

    private func handlePacket(_ data: Data, sourceIp: String) {
        guard let beacon = try? JSONDecoder().decode(MeshBeaconPayload.self, from: data),
              beacon.app == "localshare",
              beacon.v == 2,
              beacon.deviceId != deviceId else { return }

        if beacon.kind == "bye" {
            if peers.removeValue(forKey: beacon.deviceId) != nil {
                notifyPeers()
            }
            return
        }

        let cleanIp = sourceIp.components(separatedBy: "%").first ?? sourceIp
        let peer = OfflinePeer(
            id: beacon.deviceId,
            name: String(beacon.name.prefix(64)),
            type: beacon.type,
            os: beacon.os,
            ip: cleanIp,
            httpPort: beacon.httpPort,
            walkiePort: beacon.walkiePort,
            lastSeen: Date()
        )
        peers[peer.id] = peer
        notifyPeers()
    }

    private func pruneExpired() {
        queue.async {
            let now = Date()
            let before = self.peers.count
            self.peers = self.peers.filter { now.timeIntervalSince($0.value.lastSeen) <= 8.5 }
            if self.peers.count != before {
                self.notifyPeers()
            }
        }
    }

    private func notifyPeers() {
        let sorted = peers.values.sorted { $0.name.lowercased() < $1.name.lowercased() }
        DispatchQueue.main.async {
            self.onPeersChanged(sorted)
        }
    }

    func stop() {
        timer?.invalidate()
        timer = nil
        sendBeacon(kind: "bye")
        listener?.cancel()
        listener = nil
    }
}
