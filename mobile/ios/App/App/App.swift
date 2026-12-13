import SwiftUI
import Capacitor

@main
struct CapacitorApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) var appDelegate

    var body: some Scene {
        WindowGroup {
            ZStack {
                //  상태 막대 자리의 바탕 — 웹 화면은 그 **아래에서** 시작한다(모바일 사파리 · 안드로이드 앱과 같다).
                //   웹 화면을 상태 막대 밑까지 펴면(ignoresSafeArea 전부) 위에 붙박인 머리줄(세션 화면 등)이 시계 · 배터리 밑에 깔린다 —
                //   웹 UI 는 사파리 기준이라 위쪽 안전 영역을 모든 화면이 비키지는 않는다(#6197 시뮬레이터 실측: 머리줄 y7 · 상태 막대 54).
                Color(uiColor: .systemBackground).ignoresSafeArea()
                CapacitorView()
                    //  아래(홈 표시줄 · 키보드)는 종전대로 웹 화면이 맡는다 — 웹 UI 가 env(safe-area-inset-bottom) 으로 비킨다.
                    .ignoresSafeArea(edges: .bottom)
                    .onOpenURL { url in
                        SceneDelegateProxy.shared.handle(openURL: url)
                    }
                    .onContinueUserActivity(NSUserActivityTypeBrowsingWeb) { activity in
                        SceneDelegateProxy.shared.handle(userActivity: activity)
                    }
            }
        }
    }
}
