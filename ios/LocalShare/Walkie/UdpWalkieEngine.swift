import AVFoundation
import Foundation
import Network

final class UdpWalkieEngine {
    static let walkiePort: UInt16 = 53319
    private static let magic = Data("LSWK".utf8)

    private var deviceName: String
    private var currentChannel = "ch-1"
    private var isMuted = false
    private var isTransmitting = false
    private var seq: UInt16 = 0

    private let engine = AVAudioEngine()
    private let playerNode = AVAudioPlayerNode()
    private var listener: NWListener?
    private let queue = DispatchQueue(label: "com.localshare.walkie")
    private let pcmFormat = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16000, channels: 1, interleaved: true)!
    private let onSpeakerChanged: (String, String?) -> Void

    init(deviceName: String, onSpeakerChanged: @escaping (String, String?) -> Void) {
        self.deviceName = deviceName
        self.onSpeakerChanged = onSpeakerChanged
    }

    func updateDeviceName(_ name: String) {
        deviceName = name
    }

    func setChannel(_ channel: String) {
        currentChannel = channel
    }

    func setMuted(_ muted: Bool) {
        isMuted = muted
    }

    func start() {
        let session = AVAudioSession.sharedInstance()
        try? session.setCategory(.playAndRecord, mode: .voiceChat, options: [.defaultToSpeaker, .allowBluetooth])
        try? session.setActive(true)

        engine.attach(playerNode)
        engine.connect(playerNode, to: engine.mainMixerNode, format: pcmFormat)
        try? engine.start()
        playerNode.play()

        let params = NWParameters.udp
        params.allowLocalEndpointReuse = true
        guard let port = NWEndpoint.Port(rawValue: Self.walkiePort),
              let listener = try? NWListener(using: params, on: port) else { return }
        self.listener = listener
        listener.newConnectionHandler = { [weak self] conn in
            conn.start(queue: self?.queue ?? .global())
            self?.receiveLoop(conn)
        }
        listener.start(queue: queue)
    }

    private func receiveLoop(_ conn: NWConnection) {
        conn.receiveMessage { [weak self] data, _, _, error in
            if let data = data {
                self?.handlePacket(data)
            }
            if error == nil {
                self?.receiveLoop(conn)
            }
        }
    }

    private func channelByte(_ ch: String) -> UInt8 {
        let num = UInt8(ch.replacingOccurrences(of: "ch-", with: "")) ?? 1
        return min(8, max(1, num))
    }

    private func buildPacket(type: UInt8, channel: String, pcm: Data? = nil) -> Data {
        let nameData = Data(deviceName.prefix(64).utf8)
        var data = Data()
        data.append(Self.magic)
        data.append(type)
        data.append(channelByte(channel))
        seq &+= 1
        var beSeq = seq.bigEndian
        data.append(Data(bytes: &beSeq, count: 2))
        data.append(UInt8(nameData.count))
        data.append(nameData)
        if let pcm = pcm {
            data.append(pcm)
        }
        return data
    }

    private func broadcast(_ packet: Data, peers: [OfflinePeer]) {
        guard let port = NWEndpoint.Port(rawValue: Self.walkiePort) else { return }
        var targets = Set([UdpDiscoveryBeacon.multicastHost])
        peers.forEach { targets.insert($0.ip) }
        for ip in targets {
            let conn = NWConnection(host: NWEndpoint.Host(ip), port: port, using: .udp)
            conn.start(queue: queue)
            conn.send(content: packet, completion: .contentProcessed { _ in conn.cancel() })
        }
    }

    func startPtt(peers: [OfflinePeer]) {
        guard !isTransmitting else { return }
        isTransmitting = true
        broadcast(buildPacket(type: 1, channel: currentChannel), peers: peers)

        let input = engine.inputNode
        let hwFormat = input.outputFormat(forBus: 0)
        guard let converter = AVAudioConverter(from: hwFormat, to: pcmFormat) else { return }

        input.installTap(onBus: 0, bufferSize: 1024, format: hwFormat) { [weak self] buffer, _ in
            guard let self = self, self.isTransmitting else { return }
            let frameCap = AVAudioFrameCount(Double(buffer.frameLength) * (16000.0 / hwFormat.sampleRate)) + 16
            guard let outBuf = AVAudioPCMBuffer(pcmFormat: self.pcmFormat, frameCapacity: frameCap) else { return }
            var error: NSError?
            converter.convert(to: outBuf, error: &error) { _, outStatus in
                outStatus.pointee = .haveData
                return buffer
            }
            if let int16Ptr = outBuf.int16ChannelData?[0] {
                let bytes = Data(bytes: int16Ptr, count: Int(outBuf.frameLength) * 2)
                self.broadcast(self.buildPacket(type: 2, channel: self.currentChannel, pcm: bytes), peers: peers)
            }
        }
    }

    func stopPtt(peers: [OfflinePeer]) {
        guard isTransmitting else { return }
        isTransmitting = false
        engine.inputNode.removeTap(onBus: 0)
        broadcast(buildPacket(type: 3, channel: currentChannel), peers: peers)
    }

    private func handlePacket(_ data: Data) {
        guard data.count >= 9, data.subdata(in: 0..<4) == Self.magic else { return }
        let type = data[4]
        let ch = "ch-\(min(8, max(1, Int(data[5]))))"
        guard ch == currentChannel else { return }
        let nameLen = Int(data[8])
        guard 9 + nameLen <= data.count else { return }
        let senderName = String(data: data.subdata(in: 9..<(9 + nameLen)), encoding: .utf8) ?? "Peer"
        guard senderName != deviceName else { return }

        if type == 1 {
            DispatchQueue.main.async { self.onSpeakerChanged(ch, senderName) }
        } else if type == 3 {
            DispatchQueue.main.async { self.onSpeakerChanged(ch, nil) }
        } else if type == 2 && !isMuted {
            let pcm = data.subdata(in: (9 + nameLen)..<data.count)
            let frames = AVAudioFrameCount(pcm.count / 2)
            guard frames > 0,
                  let buf = AVAudioPCMBuffer(pcmFormat: pcmFormat, frameCapacity: frames),
                  let dst = buf.int16ChannelData?[0] else { return }
            buf.frameLength = frames
            pcm.copyBytes(to: UnsafeMutableRawBufferPointer(start: dst, count: pcm.count))
            playerNode.scheduleBuffer(buf, completionHandler: nil)
        }
    }

    func stop() {
        listener?.cancel()
        engine.stop()
    }
}
