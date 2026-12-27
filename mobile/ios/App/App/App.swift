import SwiftUI
import Capacitor

@main
struct CapacitorApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) var appDelegate

    // UIKit protects ordinary pages and allows only the terminal behind the status bar.
    private var webEdges: Edge.Set {
        if #available(iOS 26.0, *), UIDevice.current.userInterfaceIdiom == .phone { return .all }
        return .bottom
    }

    var body: some Scene {
        WindowGroup {
            ZStack {
                Color("LaunchBackground").ignoresSafeArea()
                CapacitorView()
                    .ignoresSafeArea(edges: webEdges)
                    .onOpenURL { url in
                        SceneDelegateProxy.shared.handle(openURL: url)
                    }
                    .onContinueUserActivity(NSUserActivityTypeBrowsingWeb) { activity in
                        SceneDelegateProxy.shared.handle(userActivity: activity)
                    }
                LivelyLaunchCover()
            }
        }
    }
}
