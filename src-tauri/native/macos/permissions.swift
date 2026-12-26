import AppKit
import ApplicationServices
import AVFoundation
import CoreGraphics
import Foundation

internal func glintRunOnMain<T>(_ block: () -> T) -> T {
    if Thread.isMainThread {
        return block()
    }
    return DispatchQueue.main.sync(execute: block)
}

internal func glintMakeCString(_ value: String) -> UnsafeMutablePointer<CChar> {
    return strdup(value)
}

internal func glintJsonString<T: Encodable>(_ value: T) -> UnsafeMutablePointer<CChar> {
    let encoder = JSONEncoder()
    guard let data = try? encoder.encode(value),
          let str = String(data: data, encoding: .utf8) else {
        return glintMakeCString("ERROR:failed to encode native JSON response")
    }
    return glintMakeCString(str)
}

@_cdecl("glint_free_string")
public func glint_free_string(_ ptr: UnsafeMutablePointer<CChar>?) {
    guard let ptr = ptr else { return }
    free(ptr)
}

@_cdecl("glint_free_bytes")
public func glint_free_bytes(_ ptr: UnsafeMutablePointer<UInt8>?, _ len: Int) {
    guard let ptr = ptr else { return }
    _ = len
    free(ptr)
}

private struct GlintPermissionsPayload: Encodable {
    let screenRecording: Bool
    let accessibility: Bool
    let microphone: Bool
}

@_cdecl("glint_check_permissions")
public func glint_check_permissions() -> UnsafeMutablePointer<CChar> {
    let screenOk = CGPreflightScreenCaptureAccess()
    let axOk = AXIsProcessTrusted()
    let micStatus = AVCaptureDevice.authorizationStatus(for: .audio)
    let micOk = (micStatus == .authorized)

    let payload = GlintPermissionsPayload(
        screenRecording: screenOk,
        accessibility: axOk,
        microphone: micOk
    )
    return glintJsonString(payload)
}

@_cdecl("glint_request_permission")
public func glint_request_permission(_ permissionPtr: UnsafePointer<CChar>?) -> UnsafeMutablePointer<CChar> {
    let permission = permissionPtr.map { String(cString: $0) } ?? "screen_recording"
    switch permission {
    case "screen_recording":
        let granted = CGRequestScreenCaptureAccess()
        return granted ? glintMakeCString("OK") : glintMakeCString("PERMISSION_DENIED:screen_recording")
    case "accessibility":
        let opts = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary
        let granted = AXIsProcessTrustedWithOptions(opts)
        return granted ? glintMakeCString("OK") : glintMakeCString("PERMISSION_DENIED:accessibility")
    case "microphone":
        let status = AVCaptureDevice.authorizationStatus(for: .audio)
        if status == .authorized {
            return glintMakeCString("OK")
        }
        if status == .notDetermined {
            let sem = DispatchSemaphore(value: 0)
            var granted = false
            AVCaptureDevice.requestAccess(for: .audio) { ok in
                granted = ok
                sem.signal()
            }
            _ = sem.wait(timeout: .now() + .seconds(15))
            return granted ? glintMakeCString("OK") : glintMakeCString("PERMISSION_DENIED:microphone")
        }
        return glintMakeCString("PERMISSION_DENIED:microphone")
    default:
        return glintMakeCString("ERROR:unknown permission \(permission)")
    }
}

@_cdecl("glint_open_permission_settings")
public func glint_open_permission_settings(_ permissionPtr: UnsafePointer<CChar>?) -> UnsafeMutablePointer<CChar> {
    let permission = permissionPtr.map { String(cString: $0) } ?? "screen_recording"
    // Ensure macOS registers the app in Privacy settings before opening System Settings.
    switch permission {
    case "screen_recording":
        if !CGPreflightScreenCaptureAccess() {
            _ = CGRequestScreenCaptureAccess()
        }
    case "accessibility":
        if !AXIsProcessTrusted() {
            let opts = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary
            _ = AXIsProcessTrustedWithOptions(opts)
        }
    case "microphone":
        if AVCaptureDevice.authorizationStatus(for: .audio) == .notDetermined {
            AVCaptureDevice.requestAccess(for: .audio) { _ in }
        }
    default:
        break
    }

    let urlString = permissionSettingsUrlString(permission)
    guard let url = URL(string: urlString) else {
        return glintMakeCString("ERROR:invalid settings URL")
    }

    let opened = glintRunOnMain { NSWorkspace.shared.open(url) }
    return opened ? glintMakeCString("OK") : glintMakeCString("ERROR:failed to open System Settings")
}

@_cdecl("glint_elevate_overlay_window")
public func glint_elevate_overlay_window(_ nsWindowPtr: UnsafeMutableRawPointer?) {
    guard let ptr = nsWindowPtr else { return }
    glintRunOnMain {
        let window = Unmanaged<NSWindow>.fromOpaque(ptr).takeUnretainedValue()
        // Sit just above the Dock (20) and Menu/Status Bar (24/25) so the overlay
        // covers the full display while remaining below popUpMenu (101)+ where
        // macOS and third-party Chinese IME candidate windows render.
        window.level = NSWindow.Level(rawValue: Int(CGWindowLevelForKey(.statusWindow)) + 1)
        window.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary]
        window.hasShadow = false
        window.hidesOnDeactivate = false
        window.acceptsMouseMovedEvents = true
        NSApp.activate(ignoringOtherApps: true)
        window.orderFrontRegardless()
    }
}

@_cdecl("glint_play_shutter_sound")
public func glint_play_shutter_sound() {
    glintRunOnMain {
        _ = NSSound(named: NSSound.Name("Tink"))?.play()
    }
}

private final class GlintToastPanelController: NSObject {
    static let shared = GlintToastPanelController()

    private var panel: NSPanel?
    private var dismissWorkItem: DispatchWorkItem?
    private var activeRevealPath: String?

    func show(title: String, message: String, revealPath: String?) {
        dismissWorkItem?.cancel()
        panel?.orderOut(nil)
        panel = nil
        activeRevealPath = revealPath

        let width: CGFloat = 340
        let hasReveal = revealPath != nil && !(revealPath ?? "").isEmpty
        let height: CGFloat = hasReveal ? 86 : 66

        let screen = NSScreen.main ?? NSScreen.screens.first
        let visibleFrame = screen?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
        let originX = visibleFrame.maxX - width - 16
        let originY = visibleFrame.maxY - height - 12

        let toastPanel = NSPanel(
            contentRect: NSRect(x: originX, y: originY, width: width, height: height),
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        toastPanel.isFloatingPanel = true
        toastPanel.level = .floating
        toastPanel.backgroundColor = .clear
        toastPanel.isOpaque = false
        toastPanel.hasShadow = true
        toastPanel.hidesOnDeactivate = false
        toastPanel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .transient]

        let visualEffect = NSVisualEffectView(frame: NSRect(x: 0, y: 0, width: width, height: height))
        visualEffect.material = .hudWindow
        visualEffect.blendingMode = .behindWindow
        visualEffect.state = .active
        visualEffect.wantsLayer = true
        visualEffect.layer?.cornerRadius = 14
        visualEffect.layer?.masksToBounds = true
        visualEffect.layer?.borderWidth = 0.5
        visualEffect.layer?.borderColor = NSColor.separatorColor.cgColor

        let titleField = NSTextField(labelWithString: title)
        titleField.font = NSFont.systemFont(ofSize: 13, weight: .semibold)
        titleField.textColor = NSColor.labelColor
        titleField.lineBreakMode = .byTruncatingTail
        titleField.frame = NSRect(x: 16, y: height - 28, width: width - 32, height: 18)
        visualEffect.addSubview(titleField)

        let msgField = NSTextField(labelWithString: message)
        msgField.font = NSFont.systemFont(ofSize: 11.5, weight: .regular)
        msgField.textColor = NSColor.secondaryLabelColor
        msgField.lineBreakMode = .byTruncatingMiddle
        msgField.frame = NSRect(x: 16, y: height - 50, width: width - 32, height: 18)
        visualEffect.addSubview(msgField)

        if hasReveal {
            let revealBtn = NSButton(title: "在访达中显示", target: self, action: #selector(handleRevealClicked))
            revealBtn.bezelStyle = .rounded
            revealBtn.controlSize = .small
            revealBtn.font = NSFont.systemFont(ofSize: 11, weight: .medium)
            revealBtn.frame = NSRect(x: 16, y: 8, width: 96, height: 22)
            visualEffect.addSubview(revealBtn)
        }

        toastPanel.contentView = visualEffect
        toastPanel.alphaValue = 0
        toastPanel.orderFrontRegardless()
        NSAnimationContext.runAnimationGroup { ctx in
            ctx.duration = 0.18
            toastPanel.animator().alphaValue = 1
        }
        self.panel = toastPanel

        let work = DispatchWorkItem { [weak self] in
            self?.dismiss()
        }
        dismissWorkItem = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 4.5, execute: work)
    }

    @objc private func handleRevealClicked() {
        if let path = activeRevealPath {
            let url = URL(fileURLWithPath: path)
            var isDir: ObjCBool = false
            if FileManager.default.fileExists(atPath: path, isDirectory: &isDir) {
                if isDir.boolValue {
                    NSWorkspace.shared.open(url)
                } else {
                    NSWorkspace.shared.activateFileViewerSelecting([url])
                }
            }
        }
        dismiss()
    }

    private func dismiss() {
        dismissWorkItem?.cancel()
        dismissWorkItem = nil
        guard let toastPanel = panel else { return }
        panel = nil
        NSAnimationContext.runAnimationGroup({ ctx in
            ctx.duration = 0.22
            toastPanel.animator().alphaValue = 0
        }, completionHandler: {
            toastPanel.orderOut(nil)
        })
    }
}

private func permissionSettingsUrlString(_ permission: String) -> String {
    switch permission {
    case "screen_recording":
        return "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture"
    case "accessibility":
        return "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"
    case "microphone":
        return "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone"
    default:
        return "x-apple.systempreferences:com.apple.preference.security"
    }
}

@_cdecl("glint_show_user_feedback")
public func glint_show_user_feedback(
    _ titlePtr: UnsafePointer<CChar>?,
    _ messagePtr: UnsafePointer<CChar>?,
    _ isError: Bool,
    _ permissionPtr: UnsafePointer<CChar>?,
    _ revealPathPtr: UnsafePointer<CChar>?
) {
    let title = titlePtr.map { String(cString: $0) } ?? "Glint"
    let message = messagePtr.map { String(cString: $0) } ?? ""
    let permission = permissionPtr.map { String(cString: $0) }.flatMap { $0.isEmpty ? nil : $0 }
    let revealPath = revealPathPtr.map { String(cString: $0) }.flatMap { $0.isEmpty ? nil : $0 }

    DispatchQueue.main.async {
        if let perm = permission {
            NSApp.activate(ignoringOtherApps: true)
            let alert = NSAlert()
            alert.alertStyle = .warning
            alert.messageText = title
            alert.informativeText = message
            alert.addButton(withTitle: "前往系统设置")
            alert.addButton(withTitle: "取消")
            let response = alert.runModal()
            if response == .alertFirstButtonReturn,
               let url = URL(string: permissionSettingsUrlString(perm)) {
                NSWorkspace.shared.open(url)
            }
            return
        }

        if isError {
            NSApp.activate(ignoringOtherApps: true)
            let alert = NSAlert()
            alert.alertStyle = .warning
            alert.messageText = title
            alert.informativeText = message
            alert.addButton(withTitle: "好")
            _ = alert.runModal()
            return
        }

        GlintToastPanelController.shared.show(title: title, message: message, revealPath: revealPath)
    }
}

@_cdecl("glint_open_external_url")
public func glint_open_external_url(_ urlPtr: UnsafePointer<CChar>?) -> UnsafeMutablePointer<CChar> {
    guard let urlPtr = urlPtr else {
        return glintMakeCString("ERROR:null URL pointer")
    }
    let raw = String(cString: urlPtr).trimmingCharacters(in: .whitespacesAndNewlines)
    guard let components = URLComponents(string: raw),
          let scheme = components.scheme?.lowercased(),
          (scheme == "http" || scheme == "https"),
          let host = components.host, !host.isEmpty,
          let url = components.url else {
        return glintMakeCString("ERROR:only valid http:// or https:// URLs can be opened")
    }

    let opened = glintRunOnMain { NSWorkspace.shared.open(url) }
    return opened ? glintMakeCString("OK") : glintMakeCString("ERROR:failed to open external URL")
}

private struct GlintPasteboardPayload: Encodable {
    let changeCount: Int64
    let types: [String]
    let sourceBundle: String?
    let text: String?
    let imagePngBase64: String?
}

private let blockedBundleTokens: [String] = [
    "lockora",
    "com.lockora",
    "com.agilebits.onepassword",
    "com.1password",
    "com.bitwarden",
    "com.apple.keychainaccess",
    "com.apple.passwords",
    "org.keepassxc.keepassxc",
    "com.dashlane",
    "com.lastpass",
    "in.sinew.enpass-desktop",
    "com.glint.app"
]

private let sensitiveMarkerTokens: [String] = [
    "org.nspasteboard.concealedtype",
    "org.nspasteboard.autogeneratedtype",
    "org.nspasteboard.transienttype",
    "com.agilebits.onepassword",
    "de.petermaurer.transientpasteboardtype",
    "concealed"
]

@_cdecl("glint_read_pasteboard_json")
public func glint_read_pasteboard_json() -> UnsafeMutablePointer<CChar> {
    let payload: GlintPasteboardPayload = glintRunOnMain {
        let pb = NSPasteboard.general
        let changeCount = Int64(pb.changeCount)
        let rawTypes = (pb.types ?? []).map { $0.rawValue }
        let frontBundle = NSWorkspace.shared.frontmostApplication?.bundleIdentifier

        let hasSensitiveMarker = rawTypes.contains { raw in
            let lower = raw.lowercased()
            return sensitiveMarkerTokens.contains { lower == $0 || lower.contains($0) }
        }

        let isBlockedBundle: Bool = {
            guard let b = frontBundle?.lowercased(), !b.isEmpty else { return false }
            return blockedBundleTokens.contains { b == $0 || b.contains($0) }
        }()

        var text: String? = nil
        var imageBase64: String? = nil

        // Never read or decode payload bytes if pasteboard markers or source bundle indicate a password manager.
        if !hasSensitiveMarker && !isBlockedBundle {
            if let pngData = pb.data(forType: .png) {
                imageBase64 = pngData.base64EncodedString()
            } else if let tiffData = pb.data(forType: .tiff),
                      let rep = NSBitmapImageRep(data: tiffData),
                      let pngData = rep.representation(using: .png, properties: [:]) {
                imageBase64 = pngData.base64EncodedString()
            } else if let str = pb.string(forType: .string) {
                text = str
            }
        }

        return GlintPasteboardPayload(
            changeCount: changeCount,
            types: rawTypes,
            sourceBundle: frontBundle,
            text: text,
            imagePngBase64: imageBase64
        )
    }
    return glintJsonString(payload)
}

@_cdecl("glint_write_clipboard_png")
public func glint_write_clipboard_png(
    _ bytes: UnsafePointer<UInt8>?,
    _ len: Int
) -> UnsafeMutablePointer<CChar> {
    guard let bytes = bytes, len > 0 else {
        return glintMakeCString("ERROR:empty png buffer")
    }
    let data = Data(bytes: bytes, count: len)
    let ok = glintRunOnMain { () -> Bool in
        let pb = NSPasteboard.general
        pb.clearContents()
        return pb.setData(data, forType: .png)
    }
    return ok ? glintMakeCString("OK") : glintMakeCString("ERROR:failed to write PNG to pasteboard")
}

@_cdecl("glint_write_clipboard_text")
public func glint_write_clipboard_text(_ textPtr: UnsafePointer<CChar>?) -> UnsafeMutablePointer<CChar> {
    guard let textPtr = textPtr else {
        return glintMakeCString("ERROR:null text pointer")
    }
    let text = String(cString: textPtr)
    let ok = glintRunOnMain { () -> Bool in
        let pb = NSPasteboard.general
        pb.clearContents()
        return pb.setString(text, forType: .string)
    }
    return ok ? glintMakeCString("OK") : glintMakeCString("ERROR:failed to write text to pasteboard")
}

@_cdecl("glint_reveal_in_finder")
public func glint_reveal_in_finder(_ pathPtr: UnsafePointer<CChar>?) -> UnsafeMutablePointer<CChar> {
    guard let pathPtr = pathPtr else {
        return glintMakeCString("ERROR:null path pointer")
    }
    let path = String(cString: pathPtr)
    let url = URL(fileURLWithPath: path)
    var isDir: ObjCBool = false
    if FileManager.default.fileExists(atPath: path, isDirectory: &isDir) {
        glintRunOnMain {
            if isDir.boolValue {
                NSWorkspace.shared.open(url)
            } else {
                NSWorkspace.shared.activateFileViewerSelecting([url])
            }
        }
        return glintMakeCString("OK")
    }
    return glintMakeCString("ERROR:path does not exist: \(path)")
}
