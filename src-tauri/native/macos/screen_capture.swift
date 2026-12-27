import AppKit
import CoreGraphics
import CoreMedia
import CoreVideo
import Foundation
import ImageIO
import ScreenCaptureKit
import UniformTypeIdentifiers

@_cdecl("glint_list_displays_json")
public func glint_list_displays_json() -> UnsafeMutablePointer<CChar> {
    struct DisplayPayload: Encodable {
        let id: UInt32
        let x: Double
        let y: Double
        let width: Double
        let height: Double
        let scaleFactor: Double
        let isPrimary: Bool
    }

    var displayCount: UInt32 = 0
    CGGetActiveDisplayList(0, nil, &displayCount)
    if displayCount == 0 {
        return glintMakeCString("[]")
    }

    var displayIDs = [CGDirectDisplayID](repeating: 0, count: Int(displayCount))
    CGGetActiveDisplayList(displayCount, &displayIDs, &displayCount)
    let mainID = CGMainDisplayID()

    var results: [DisplayPayload] = []
    for id in displayIDs.prefix(Int(displayCount)) {
        let bounds = CGDisplayBounds(id)
        var scale = 1.0
        if let mode = CGDisplayCopyDisplayMode(id) {
            if bounds.width > 0 {
                scale = Double(mode.pixelWidth) / Double(bounds.width)
            }
        }
        if scale <= 0 { scale = 1.0 }
        results.append(DisplayPayload(
            id: id,
            x: Double(bounds.origin.x),
            y: Double(bounds.origin.y),
            width: Double(bounds.size.width),
            height: Double(bounds.size.height),
            scaleFactor: scale,
            isPrimary: id == mainID
        ))
    }

    return glintJsonString(results)
}

@_cdecl("glint_list_windows_json")
public func glint_list_windows_json() -> UnsafeMutablePointer<CChar> {
    struct WindowPayload: Encodable {
        let id: UInt32
        let title: String
        let appName: String
        let x: Double
        let y: Double
        let width: Double
        let height: Double
        let zIndex: Int32
    }

    let options: CGWindowListOption = [.optionOnScreenOnly, .excludeDesktopElements]
    guard let list = CGWindowListCopyWindowInfo(options, kCGNullWindowID) as? [[String: Any]] else {
        return glintMakeCString("[]")
    }

    var results: [WindowPayload] = []
    let total = list.count
    for (idx, item) in list.enumerated() {
        let layer = item[kCGWindowLayer as String] as? Int ?? 0
        if layer != 0 { continue }

        guard let boundsDict = item[kCGWindowBounds as String] as? [String: Any],
              let rect = CGRect(dictionaryRepresentation: boundsDict as CFDictionary) else {
            continue
        }
        if rect.width < 24 || rect.height < 24 { continue }

        let alpha = item[kCGWindowAlpha as String] as? Double ?? 1.0
        if alpha <= 0.01 { continue }

        let ownerName = item[kCGWindowOwnerName as String] as? String ?? ""
        if ownerName == "Glint" || ownerName == "Window Server" { continue }

        let winId = item[kCGWindowNumber as String] as? UInt32 ?? 0
        let title = item[kCGWindowName as String] as? String ?? ""
        // CGWindowListCopyWindowInfo returns front-to-back order; assign higher zIndex to frontmost.
        let zIndex = Int32(total - idx)

        results.append(WindowPayload(
            id: winId,
            title: title,
            appName: ownerName,
            x: Double(rect.origin.x),
            y: Double(rect.origin.y),
            width: Double(rect.size.width),
            height: Double(rect.size.height),
            zIndex: zIndex
        ))
    }

    return glintJsonString(results)
}

private func cgImageToPngData(_ image: CGImage) -> Data? {
    let mutableData = NSMutableData()
    guard let dest = CGImageDestinationCreateWithData(
        mutableData as CFMutableData,
        UTType.png.identifier as CFString,
        1,
        nil
    ) else {
        return nil
    }
    CGImageDestinationAddImage(dest, image, nil)
    guard CGImageDestinationFinalize(dest) else {
        return nil
    }
    return mutableData as Data
}

private final class SingleFrameCaptureOutput: NSObject, SCStreamOutput {
    private let semaphore: DispatchSemaphore
    private var captured = false
    var cgImage: CGImage?
    private let ciContext = CIContext()

    init(semaphore: DispatchSemaphore) {
        self.semaphore = semaphore
    }

    func stream(
        _ stream: SCStream,
        didOutputSampleBuffer sampleBuffer: CMSampleBuffer,
        of type: SCStreamOutputType
    ) {
        guard type == .screen, !captured else { return }
        guard let pixelBuffer = CMSampleBufferGetImageBuffer(sampleBuffer) else { return }
        let ciImage = CIImage(cvPixelBuffer: pixelBuffer)
        let rect = CGRect(
            x: 0,
            y: 0,
            width: CVPixelBufferGetWidth(pixelBuffer),
            height: CVPixelBufferGetHeight(pixelBuffer)
        )
        if let img = ciContext.createCGImage(ciImage, from: rect) {
            captured = true
            cgImage = img
            semaphore.signal()
        }
    }
}

@_cdecl("glint_capture_display_png")
public func glint_capture_display_png(
    _ displayId: UInt32,
    _ outDataPtr: UnsafeMutablePointer<UnsafeMutablePointer<UInt8>?>?,
    _ outLenPtr: UnsafeMutablePointer<Int>?
) -> UnsafeMutablePointer<CChar>? {
    outDataPtr?.pointee = nil
    outLenPtr?.pointee = 0

    guard let outDataPtr = outDataPtr, let outLenPtr = outLenPtr else {
        return glintMakeCString("ERROR:null output pointer")
    }

    if !CGPreflightScreenCaptureAccess() {
        _ = CGRequestScreenCaptureAccess()
        return glintMakeCString("PERMISSION_DENIED:screen_recording")
    }

    let targetDisplayId = displayId == 0 ? CGMainDisplayID() : displayId
    let sem = DispatchSemaphore(value: 0)
    var outData: Data? = nil
    var outError: String? = nil

    SCShareableContent.getExcludingDesktopWindows(false, onScreenWindowsOnly: true) { content, err in
        if let err = err {
            outError = "ERROR:SCShareableContent failed: \(err.localizedDescription)"
            sem.signal()
            return
        }
        guard let content = content else {
            outError = "ERROR:SCShareableContent returned nil"
            sem.signal()
            return
        }
        guard let scDisplay = content.displays.first(where: { $0.displayID == targetDisplayId })
                ?? content.displays.first else {
            outError = "ERROR:No matching display found"
            sem.signal()
            return
        }

        let ownPid = ProcessInfo.processInfo.processIdentifier
        let excludedApps = content.applications.filter { $0.processID == ownPid }
        let filter = SCContentFilter(
            display: scDisplay,
            excludingApplications: excludedApps,
            exceptingWindows: []
        )

        let bounds = CGDisplayBounds(scDisplay.displayID)
        var scale = 1.0
        if let mode = CGDisplayCopyDisplayMode(scDisplay.displayID), bounds.width > 0 {
            scale = Double(mode.pixelWidth) / Double(bounds.width)
        }
        let cfg = SCStreamConfiguration()
        cfg.width = max(1, Int((Double(scDisplay.width) * scale).rounded()))
        cfg.height = max(1, Int((Double(scDisplay.height) * scale).rounded()))
        cfg.showsCursor = false
        cfg.capturesAudio = false

        if #available(macOS 14.0, *) {
            SCScreenshotManager.captureImage(contentFilter: filter, configuration: cfg) { image, capErr in
                if let capErr = capErr {
                    outError = "ERROR:SCScreenshotManager failed: \(capErr.localizedDescription)"
                } else if let image = image, let png = cgImageToPngData(image) {
                    outData = png
                } else {
                    outError = "ERROR:Failed to encode captured frame to PNG"
                }
                sem.signal()
            }
        } else {
            let frameSem = DispatchSemaphore(value: 0)
            let output = SingleFrameCaptureOutput(semaphore: frameSem)
            let stream = SCStream(filter: filter, configuration: cfg, delegate: nil)
            let queue = DispatchQueue(label: "com.glint.singleframe")
            do {
                try stream.addStreamOutput(output, type: .screen, sampleHandlerQueue: queue)
                stream.startCapture { startErr in
                    if let startErr = startErr {
                        outError = "ERROR:SCStream start failed: \(startErr.localizedDescription)"
                        sem.signal()
                        return
                    }
                    _ = frameSem.wait(timeout: .now() + .seconds(3))
                    stream.stopCapture { _ in
                        if let img = output.cgImage, let png = cgImageToPngData(img) {
                            outData = png
                        } else {
                            outError = "ERROR:SCStream timed out waiting for frame"
                        }
                        sem.signal()
                    }
                }
            } catch {
                outError = "ERROR:SCStream setup failed: \(error.localizedDescription)"
                sem.signal()
            }
        }
    }

    let waitResult = sem.wait(timeout: .now() + .seconds(8))
    if waitResult == .timedOut {
        return glintMakeCString("ERROR:Screen capture timed out")
    }

    if let err = outError {
        return glintMakeCString(err)
    }

    guard let png = outData, !png.isEmpty else {
        return glintMakeCString("ERROR:Empty screenshot buffer")
    }

    guard let rawBuf = malloc(png.count)?.assumingMemoryBound(to: UInt8.self) else {
        return glintMakeCString("ERROR:Out of memory allocating screenshot buffer")
    }
    png.copyBytes(to: rawBuf, count: png.count)
    outDataPtr.pointee = rawBuf
    outLenPtr.pointee = png.count
    return nil
}

// Capture only the window silhouette. Pixels in the export must still come from
// the frozen display, even if the window contents changed during annotation.
@_cdecl("glint_window_mask")
public func glint_window_mask(
    _ displayId: UInt32, _ windowId: UInt32,
    _ x: Double, _ y: Double, _ w: Double, _ h: Double, _ shadow: Bool
) -> UnsafeMutablePointer<CChar>? {
    guard #available(macOS 14.0, *), CGPreflightScreenCaptureAccess(),
          let mode = CGDisplayCopyDisplayMode(displayId) else { return nil }
    let bounds = CGDisplayBounds(displayId)
    let scale = CGFloat(mode.pixelWidth) / bounds.width
    let frame = CGRect(x: x, y: y, width: w, height: h)
    let pad: CGFloat = shadow ? 48 : 0
    let region = frame.insetBy(dx: -pad, dy: -pad)
    guard bounds.contains(frame) else { return nil }

    let sem = DispatchSemaphore(value: 0)
    var result: Data?
    SCShareableContent.getExcludingDesktopWindows(true, onScreenWindowsOnly: true) { content, _ in
        guard let window = content?.windows.first(where: { $0.windowID == windowId }),
              window.frame == frame else {
            sem.signal()
            return
        }
        let filter = SCContentFilter(desktopIndependentWindow: window)
        let cfg = SCStreamConfiguration()
        cfg.scalesToFit = false
        cfg.width = Int((region.width * scale).rounded())
        cfg.height = Int((region.height * scale).rounded())
        cfg.showsCursor = false
        cfg.ignoreShadowsSingleWindow = !shadow
        cfg.shouldBeOpaque = false
        cfg.backgroundColor = CGColor.clear
        SCScreenshotManager.captureImage(contentFilter: filter, configuration: cfg) { image, _ in
            defer { sem.signal() }
            guard let image, let ctx = CGContext(
                data: nil, width: image.width, height: image.height, bitsPerComponent: 8,
                bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(),
                bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
            ) else { return }
            let rect = CGRect(x: 0, y: 0, width: image.width, height: image.height)
            ctx.draw(image, in: rect)
            guard let pixels = ctx.data?.assumingMemoryBound(to: UInt8.self),
                  pixels[(image.height / 2) * ctx.bytesPerRow + (image.width / 2) * 4 + 3] > 0 else { return }
            if shadow {
                // ScreenCaptureKit places the window asymmetrically inside its shadow.
                // Locate the solid edges and center the mask without scaling the content.
                func offset(_ length: Int, expected: CGFloat, alpha: (Int) -> UInt8) -> Int? {
                    guard let first = (0..<length).first(where: { alpha($0) > 180 }),
                          let last = (0..<length).last(where: { alpha($0) > 180 }),
                          abs(last - first + 1 - Int(expected.rounded())) <= 4 else { return nil }
                    return (length - first - last - 1) / 2
                }
                let midRow = image.height / 2 * ctx.bytesPerRow
                let midCol = image.width / 2 * 4
                guard let dx = offset(image.width, expected: w * scale, alpha: { pixels[midRow + $0 * 4 + 3] }),
                      let dy = offset(image.height, expected: h * scale, alpha: { pixels[$0 * ctx.bytesPerRow + midCol + 3] })
                else { return }
                ctx.clear(rect)
                ctx.draw(image, in: rect.offsetBy(dx: CGFloat(dx), dy: CGFloat(-dy)))
            }
            ctx.setBlendMode(.sourceIn)
            ctx.setFillColor(CGColor(gray: 0, alpha: 1))
            ctx.fill(rect)
            guard let mask = ctx.makeImage() else { return }
            result = cgImageToPngData(mask)
        }
    }
    guard sem.wait(timeout: .now() + .seconds(1)) == .success, let result else { return nil }
    return glintMakeCString(result.base64EncodedString())
}
