import Foundation

struct OfflinePeer: Identifiable, Hashable {
    let id: String
    var name: String
    var type: String
    var os: String
    var ip: String
    var httpPort: Int
    var walkiePort: Int
    var lastSeen: Date
}

struct ReceivedFileItem: Identifiable, Hashable {
    let id = UUID()
    let savedName: String
    let fileURL: URL
    let sizeBytes: Int64
    let senderName: String
    let receivedAt: Date
}

struct MeshBeaconPayload: Codable {
    let app: String
    let v: Int
    let kind: String
    let deviceId: String
    let name: String
    let type: String
    let os: String
    let httpPort: Int
    let walkiePort: Int
    let walkieChannel: String?
}
