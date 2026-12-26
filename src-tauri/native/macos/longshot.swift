import AppKit
import CoreMedia
import CoreVideo
import ScreenCaptureKit

// Keep only the newest frame. The user scrolls the underlying app normally.
private final class LongshotStream: NSObject, SCStreamOutput, SCStreamDelegate {
    let queue = DispatchQueue(label: "com.glint.longshot", qos: .userInitiated)
    let ready = DispatchSemaphore(value: 0)
    var stream: SCStream?
    var monitor: Any?
    private var outline: NSPanel?
    // Accessed on queue only.
    private var latest: CVPixelBuffer?
    private var first = true
    private var scrollUntil = DispatchTime(uptimeNanoseconds: 0)
    private var failed = false

    func watch(_ region: CGRect) -> Bool {
        monitor = glintRunOnMain {
            // Keep the scroll target visible without intercepting events in the app below.
            let frame = CGRect(x: region.minX, y: CGDisplayBounds(CGMainDisplayID()).height - region.maxY,
                               width: region.width, height: region.height)
            let panel = NSPanel(contentRect: frame.insetBy(dx: -2, dy: -2),
                                styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
            panel.isOpaque = false
            panel.backgroundColor = .clear
            panel.hasShadow = false
            panel.ignoresMouseEvents = true
            panel.hidesOnDeactivate = false
            panel.level = .statusBar
            panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary]
            panel.contentView?.wantsLayer = true
            panel.contentView?.layer?.borderColor = NSColor.controlAccentColor.cgColor
            panel.contentView?.layer?.borderWidth = 2
            panel.orderFrontRegardless()
            self.outline = panel
            return NSEvent.addGlobalMonitorForEvents(matching: .scrollWheel) { [weak self] event in
                guard event.scrollingDeltaY != 0, let point = event.cgEvent?.location,
                      region.contains(point) else { return }
                self?.queue.async { [weak self] in
                    // Include the last redraw after a wheel notch or a trackpad fling.
                    self?.scrollUntil = .now() + .milliseconds(400)
                }
            }
        }
        return monitor != nil
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer sample: CMSampleBuffer,
                of type: SCStreamOutputType) {
        guard type == .screen, sample.isValid,
              let attachments = CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false)
                  as? [[SCStreamFrameInfo: Any]],
              attachments.first?[.status] as? Int == SCFrameStatus.complete.rawValue,
              let buffer = sample.imageBuffer else { return }
        if first || DispatchTime.now() <= scrollUntil {
            latest = buffer
            if first {
                first = false
                ready.signal()
            }
        }
    }

    func stream(_ stream: SCStream, didStopWithError error: Error) {
        fail()
    }

    func fail() {
        queue.async {
            self.failed = true
            self.ready.signal()
        }
    }

    func read(_ dst: UnsafeMutablePointer<UInt8>, width: Int, height: Int) -> Int32 {
        queue.sync {
            if failed { return -1 }
            guard let buffer = latest else { return 0 }
            latest = nil
            guard CVPixelBufferGetWidth(buffer) == width, CVPixelBufferGetHeight(buffer) == height,
                  CVPixelBufferGetPixelFormatType(buffer) == kCVPixelFormatType_32BGRA,
                  CVPixelBufferLockBaseAddress(buffer, .readOnly) == kCVReturnSuccess else { return -1 }
            defer { CVPixelBufferUnlockBaseAddress(buffer, .readOnly) }
            guard let src = CVPixelBufferGetBaseAddress(buffer) else { return -1 }
            let stride = CVPixelBufferGetBytesPerRow(buffer)
            for y in 0..<height {
                memcpy(dst + y * width * 4, src + y * stride, width * 4)
            }
            return 1
        }
    }

    func stop() {
        DispatchQueue.main.async { [monitor, outline] in
            if let token = monitor { NSEvent.removeMonitor(token) }
            outline?.orderOut(nil)
        }
        monitor = nil
        outline = nil
        stream?.stopCapture { _ in }
        stream = nil
    }
}

@_cdecl("glint_open_longshot")
public func glint_open_longshot(
    _ displayId: UInt32, _ x: UInt32, _ y: UInt32, _ width: UInt32, _ height: UInt32,
    _ out: UnsafeMutablePointer<UnsafeMutableRawPointer?>
) -> UnsafeMutablePointer<CChar>? {
    let sem = DispatchSemaphore(value: 0)
    var shareable: SCShareableContent?
    SCShareableContent.getExcludingDesktopWindows(false, onScreenWindowsOnly: true) { content, _ in
        shareable = content
        sem.signal()
    }
    guard sem.wait(timeout: .now() + .seconds(5)) == .success, let content = shareable,
          let display = content.displays.first(where: { $0.displayID == displayId }),
          let mode = CGDisplayCopyDisplayMode(displayId) else {
        return glintMakeCString("ERROR:无法获取滚动截图区域，请检查屏幕录制权限")
    }

    let bounds = CGDisplayBounds(displayId)
    let scale = CGFloat(mode.pixelWidth) / bounds.width
    let rect = CGRect(x: CGFloat(x) / scale, y: CGFloat(y) / scale,
                      width: CGFloat(width) / scale, height: CGFloat(height) / scale)
    let excluded = content.applications.filter { $0.processID == ProcessInfo.processInfo.processIdentifier }
    let filter = SCContentFilter(display: display, excludingApplications: excluded, exceptingWindows: [])
    let config = SCStreamConfiguration()
    config.sourceRect = rect
    config.width = Int(width)
    config.height = Int(height)
    config.showsCursor = false
    config.pixelFormat = kCVPixelFormatType_32BGRA
    config.minimumFrameInterval = CMTime(value: 1, timescale: 20)
    let source = LongshotStream()
    let stream = SCStream(filter: filter, configuration: config, delegate: source)
    do {
        try stream.addStreamOutput(source, type: .screen, sampleHandlerQueue: source.queue)
    } catch {
        return glintMakeCString("ERROR:无法创建滚动截图流")
    }
    source.stream = stream
    stream.startCapture { error in
        if error != nil { source.fail() }
    }
    guard source.ready.wait(timeout: .now() + .seconds(5)) == .success else {
        source.stop()
        return glintMakeCString("ERROR:启动滚动截图超时")
    }
    guard source.watch(rect.offsetBy(dx: bounds.minX, dy: bounds.minY)) else {
        source.stop()
        return glintMakeCString("ERROR:无法监听滚轮，请检查系统权限")
    }
    out.pointee = Unmanaged.passRetained(source).toOpaque()
    return nil
}

@_cdecl("glint_read_longshot")
public func glint_read_longshot(_ handle: UnsafeMutableRawPointer, _ dst: UnsafeMutablePointer<UInt8>,
                                _ width: UInt32, _ height: UInt32) -> Int32 {
    let source = Unmanaged<LongshotStream>.fromOpaque(handle).takeUnretainedValue()
    return source.read(dst, width: Int(width), height: Int(height))
}

@_cdecl("glint_close_longshot")
public func glint_close_longshot(_ handle: UnsafeMutableRawPointer) {
    Unmanaged<LongshotStream>.fromOpaque(handle).takeRetainedValue().stop()
}
