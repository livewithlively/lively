import SwiftUI
import Capacitor

public struct CapacitorView: UIViewControllerRepresentable {
    public func makeUIViewController(context: Context) -> CAPBridgeViewController {
        //  셸 주입 · 밀어서 뒤로 가기를 더한 화면(LivelyBridgeViewController.swift 머리말).
        LivelyBridgeViewController()
    }

    public func updateUIViewController(_ vc: CAPBridgeViewController, context: Context) {}
}
