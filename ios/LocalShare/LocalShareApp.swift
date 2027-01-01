import SwiftUI

@main
struct LocalShareApp: App {
    @StateObject private var coordinator = OfflineMeshCoordinator()

    var body: some Scene {
        WindowGroup {
            ContentView()
                .environmentObject(coordinator)
                .preferredColorScheme(.dark)
        }
    }
}
