import SafariServices
import SwiftUI

@main
struct LocalAria2App: App {
    var body: some Scene {
        Window("本机 aria2", id: "setup") {
            SetupView()
        }
        .windowResizability(.contentSize)
    }
}

private struct SetupView: View {
    private static let extensionID = "com.kleinmoretti.LocalAria2.Extension"

    @Environment(\.appearsActive) private var appearsActive
    @State private var isEnabled: Bool?
    @State private var settingsError = false

    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            HStack(spacing: 14) {
                Image(systemName: "tray.and.arrow.down.fill")
                    .font(.system(size: 25, weight: .medium))
                    .foregroundStyle(.white)
                    .frame(width: 50, height: 50)
                    .background(.blue.gradient, in: RoundedRectangle(cornerRadius: 12))
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 4) {
                    Text("本机 aria2").font(.title2.weight(.semibold))
                    Text("127.0.0.1:6800").font(.callout.monospaced()).foregroundStyle(.secondary)
                }
            }

            Divider()

            VStack(alignment: .leading, spacing: 8) {
                Text(isEnabled == true ? "Safari 扩展已启用" : "在 Safari 中启用扩展")
                    .font(.headline)
                Text("在 Safari 扩展面板中打开「自动接管直链」，可调整 aria2 接管下载的大小阈值（默认 50 MiB）。也可右键点击链接，选「用本机 aria2 下载」。")
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }

            if settingsError {
                Text("请在 Safari → 设置 → 扩展中查找「本机 aria2」。")
                    .font(.callout)
                    .foregroundStyle(.secondary)
            }
            Button("打开 Safari 扩展设置") {
                Task {
                    do {
                        try await SFSafariApplication.showPreferencesForExtension(withIdentifier: Self.extensionID)
                        settingsError = false
                    } catch {
                        settingsError = true
                    }
                }
            }
            .buttonStyle(.borderedProminent)
            .controlSize(.large)
        }
        .padding(24)
        .frame(width: 400)
        .task(id: appearsActive) {
            let state = try? await SFSafariExtensionManager.stateOfSafariExtension(withIdentifier: Self.extensionID)
            isEnabled = state?.isEnabled
        }
    }
}
