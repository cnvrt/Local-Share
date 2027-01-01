import QuickLook
import SwiftUI
import UIKit
import UniformTypeIdentifiers

@MainActor
final class OfflineMeshCoordinator: ObservableObject {
    @Published var deviceName: String
    @Published var peers: [OfflinePeer] = []
    @Published var receivedFiles: [ReceivedFileItem] = []
    @Published var walkieChannel: String = "ch-1"
    @Published var activeSpeaker: String? = nil
    @Published var isTalking: Bool = false
    @Published var isMuted: Bool = false
    @Published var statusMessage: String? = nil

    let deviceId: String
    private var beacon: UdpDiscoveryBeacon!
    private var server: OfflinePeerServer!
    private var walkie: UdpWalkieEngine!

    init() {
        let defaults = UserDefaults.standard
        let id = defaults.string(forKey: "ls_device_id") ?? UUID().uuidString
        defaults.set(id, forKey: "ls_device_id")
        self.deviceId = id

        let defaultName = "\(UIDevice.current.name) - iPhone"
        let name = defaults.string(forKey: "ls_device_name") ?? defaultName
        self.deviceName = name

        self.beacon = UdpDiscoveryBeacon(deviceId: id, deviceName: name) { [weak self] peers in
            self?.peers = peers
        }
        self.server = OfflinePeerServer(deviceId: id, deviceName: name) { [weak self] item in
            self?.receivedFiles.insert(item, at: 0)
            self?.statusMessage = "Received \(item.savedName)"
        }
        self.walkie = UdpWalkieEngine(deviceName: name) { [weak self] ch, speaker in
            if ch == self?.walkieChannel {
                self?.activeSpeaker = speaker
            }
        }

        beacon.start()
        server.start()
        walkie.start()
    }

    func updateName(_ name: String) {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        deviceName = trimmed
        UserDefaults.standard.set(trimmed, forKey: "ls_device_name")
        beacon.updateDeviceName(trimmed)
        server.updateDeviceName(trimmed)
        walkie.updateDeviceName(trimmed)
    }

    func setChannel(_ ch: String) {
        walkieChannel = ch
        walkie.setChannel(ch)
    }

    func toggleMute() {
        isMuted.toggle()
        walkie.setMuted(isMuted)
    }

    func startTalk() {
        isTalking = true
        walkie.startPtt(peers: peers)
    }

    func stopTalk() {
        isTalking = false
        walkie.stopPtt(peers: peers)
    }

    func sendFiles(_ urls: [URL], to peer: OfflinePeer) {
        for url in urls {
            OfflinePeerServer.sendFile(
                fileURL: url,
                to: peer,
                senderId: deviceId,
                senderName: deviceName
            ) { [weak self] res in
                switch res {
                case .success(let name):
                    self?.statusMessage = "Sent \(name) to \(peer.name)"
                case .failure(let err):
                    self?.statusMessage = "Send failed: \(err.localizedDescription)"
                }
            }
        }
    }
}

struct ContentView: View {
    @EnvironmentObject var coordinator: OfflineMeshCoordinator
    @State private var selectedPeer: OfflinePeer? = nil
    @State private var showFileImporter = false
    @State private var previewURL: URL? = nil

    var body: some View {
        TabView {
            // Nearby Tab
            NavigationStack {
                List {
                    Section("This Device") {
                        Text(coordinator.deviceName).font(.headline)
                        Text("Offline Mesh Active (Zero Internet)").font(.caption).foregroundColor(.green)
                    }
                    Section("Nearby Devices (\(coordinator.peers.count))") {
                        if coordinator.peers.isEmpty {
                            Text("Waiting for phones or PCs on the same Wi-Fi or Hotspot…")
                                .foregroundColor(.secondary)
                        }
                        ForEach(coordinator.peers) { peer in
                            HStack {
                                VStack(alignment: .leading) {
                                    Text(peer.name).font(.headline)
                                    Text("\(peer.os) · \(peer.ip)").font(.caption).foregroundColor(.secondary)
                                }
                                Spacer()
                                Button("Send") {
                                    selectedPeer = peer
                                    showFileImporter = true
                                }
                                .buttonStyle(.borderedProminent)
                            }
                        }
                    }
                }
                .navigationTitle("LocalShare")
            }
            .tabItem { Label("Nearby", systemImage: "wifi") }

            // Received Tab
            NavigationStack {
                List(coordinator.receivedFiles) { item in
                    HStack {
                        VStack(alignment: .leading) {
                            Text(item.savedName).font(.headline)
                            Text("From \(item.senderName)").font(.caption).foregroundColor(.secondary)
                        }
                        Spacer()
                        Button("Open") {
                            previewURL = item.fileURL
                        }
                        .buttonStyle(.borderedProminent)
                        .tint(.green)
                    }
                }
                .navigationTitle("Received")
            }
            .tabItem { Label("Received", systemImage: "arrow.down.circle") }

            // Walkie Tab
            NavigationStack {
                VStack(spacing: 24) {
                    LazyVGrid(columns: Array(repeating: GridItem(.flexible()), count: 4), spacing: 8) {
                        ForEach(1...8, id: \.self) { idx in
                            let ch = "ch-\(idx)"
                            Button("CH \(idx)") {
                                coordinator.setChannel(ch)
                            }
                            .buttonStyle(.borderedProminent)
                            .tint(coordinator.walkieChannel == ch ? .blue : .gray.opacity(0.3))
                        }
                    }
                    .padding(.horizontal)

                    Spacer()
                    Text(coordinator.isTalking ? "ON AIR" : (coordinator.activeSpeaker.map { "\($0) is speaking…" } ?? "Channel Idle · Ready"))
                        .font(.headline)

                    Circle()
                        .fill(coordinator.isTalking ? Color.red : Color.blue)
                        .frame(width: 170, height: 170)
                        .overlay(Text(coordinator.isTalking ? "TRANSMITTING" : "HOLD TO TALK").bold().foregroundColor(.white))
                        .gesture(
                            DragGesture(minimumDistance: 0)
                                .onChanged { _ in if !coordinator.isTalking { coordinator.startTalk() } }
                                .onEnded { _ in coordinator.stopTalk() }
                        )

                    Button(coordinator.isMuted ? "Muted" : "Speaker On") {
                        coordinator.toggleMute()
                    }
                    .buttonStyle(.bordered)
                    Spacer()
                }
                .navigationTitle("Walkie-Talkie")
            }
            .tabItem { Label("Walkie", systemImage: "mic.fill") }

            // Settings Tab
            NavigationStack {
                Form {
                    Section("Device Name") {
                        TextField("Device Name", text: Binding(
                            get: { coordinator.deviceName },
                            set: { coordinator.updateName($0) }
                        ))
                    }
                }
                .navigationTitle("Settings")
            }
            .tabItem { Label("Settings", systemImage: "gear") }
        }
        .fileImporter(
            isPresented: $showFileImporter,
            allowedContentTypes: [.item],
            allowsMultipleSelection: true
        ) { result in
            if case .success(let urls) = result, let peer = selectedPeer {
                coordinator.sendFiles(urls, to: peer)
            }
        }
        .quickLookPreview($previewURL)
    }
}
