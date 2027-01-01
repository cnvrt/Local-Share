import Foundation

enum FileSaveHelper {
    static func downloadsDirectory() -> URL {
        let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
        let dir = docs.appendingPathComponent("LocalShare", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }

    static func sanitize(_ raw: String) -> String {
        let invalid = CharacterSet(charactersIn: "/\\:*?\"<>|\0")
        let cleaned = raw.components(separatedBy: invalid).joined(separator: "_").trimmingCharacters(in: .whitespacesAndNewlines)
        return cleaned.isEmpty ? "file" : cleaned
    }

    static func resolveUniqueURL(for rawName: String) -> (name: String, url: URL) {
        let dir = downloadsDirectory()
        let clean = sanitize(rawName)
        let ns = clean as NSString
        let ext = ns.pathExtension
        let base = ext.isEmpty ? clean : ns.deletingPathExtension

        var candidate = clean
        var counter = 1
        while FileManager.default.fileExists(atPath: dir.appendingPathComponent(candidate).path) && counter < 1000 {
            candidate = ext.isEmpty ? "\(base) (\(counter))" : "\(base) (\(counter)).\(ext)"
            counter += 1
        }
        return (candidate, dir.appendingPathComponent(candidate))
    }
}
