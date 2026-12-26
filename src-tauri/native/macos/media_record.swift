import AppKit
import AVFoundation
import CoreGraphics
import CoreMedia
import CoreVideo
import Foundation
import ImageIO
import ScreenCaptureKit
import UniformTypeIdentifiers

private struct ScreenRecordPayload: Decodable {
    let displayId: UInt32
    let cropX: UInt32?
    let cropY: UInt32?
    let cropWidth: UInt32?
    let cropHeight: UInt32?
    let fps: UInt32
    let captureSystemAudio: Bool
    let captureMicrophone: Bool
    let exportGif: Bool?
    let outputPath: String
}

private struct AudioRecordPayload: Decodable {
    let captureSystemAudio: Bool
    let captureMicrophone: Bool
    let outputPath: String
}

private func normalizeEvenDimension(_ value: Int) -> Int {
    let clamped = max(2, value)
    return clamped - (clamped % 2)
}

/// Ensures H.264 encoder dimensions are positive even integers within 4K UHD bounds
/// so hardware VideoToolbox encoding succeeds reliably even on 5K/6K Studio Displays.
private func computeH264SafeSize(rawWidth: Int, rawHeight: Int) -> (Int, Int) {
    let maxW = 3840.0
    let maxH = 2160.0
    var w = Double(max(2, rawWidth))
    var h = Double(max(2, rawHeight))
    if w > maxW || h > maxH {
        let ratio = min(maxW / w, maxH / h)
        w = (w * ratio).rounded()
        h = (h * ratio).rounded()
    }
    return (normalizeEvenDimension(Int(w)), normalizeEvenDimension(Int(h)))
}

private func isScreenCapturePermissionError(_ error: Error) -> Bool {
    let nsErr = error as NSError
    if nsErr.domain == SCStreamErrorDomain && nsErr.code == SCStreamError.userDeclined.rawValue {
        return true
    }
    let desc = nsErr.localizedDescription.lowercased()
    return desc.contains("declined") && desc.contains("tcc")
}

private final class ScreenRecorderSession: NSObject, SCStreamOutput, SCStreamDelegate {
    private let writer: AVAssetWriter
    private let videoInput: AVAssetWriterInput
    private let frameTime: CMTime
    private var audioInput: AVAssetWriterInput?
    private var micInput: AVAssetWriterInput?
    private let tempUrl: URL
    private let finalUrl: URL
    private let exportGif: Bool
    private let queue = DispatchQueue(label: "com.glint.screen.record", qos: .userInitiated)
    private var stream: SCStream?
    // Mutated and read strictly on `queue`
    private var startedSession = false
    private var isStopping = false
    private var lastVideoFrame: CMSampleBuffer?
    private var streamStopError: Error? = nil

    init(
        finalUrl: URL,
        width: Int,
        height: Int,
        fps: Int,
        captureAudio: Bool,
        captureMicrophone: Bool,
        exportGif: Bool
    ) throws {
        self.finalUrl = finalUrl
        self.exportGif = exportGif
        self.frameTime = CMTime(value: 1, timescale: CMTimeScale(fps))
        let evenW = normalizeEvenDimension(width)
        let evenH = normalizeEvenDimension(height)
        self.tempUrl = finalUrl.deletingLastPathComponent()
            .appendingPathComponent(".\(finalUrl.lastPathComponent).tmp.mp4")
        try? FileManager.default.removeItem(at: tempUrl)

        self.writer = try AVAssetWriter(outputURL: tempUrl, fileType: .mp4)
        let bitRate = min(20_000_000, max(4_000_000, evenW * evenH * 3))
        let videoSettings: [String: Any] = [
            AVVideoCodecKey: AVVideoCodecType.h264,
            AVVideoWidthKey: evenW,
            AVVideoHeightKey: evenH,
            AVVideoCompressionPropertiesKey: [
                AVVideoAverageBitRateKey: bitRate,
                AVVideoExpectedSourceFrameRateKey: fps,
                AVVideoProfileLevelKey: AVVideoProfileLevelH264HighAutoLevel,
            ],
        ]
        self.videoInput = AVAssetWriterInput(mediaType: .video, outputSettings: videoSettings)
        self.videoInput.expectsMediaDataInRealTime = true
        guard self.writer.canAdd(self.videoInput) else {
            throw NSError(domain: "GlintMedia", code: -3, userInfo: [
                NSLocalizedDescriptionKey: "AVAssetWriter 无法添加 H.264 视频轨"
            ])
        }
        self.writer.add(self.videoInput)

        let audioSettings: [String: Any] = [
            AVFormatIDKey: kAudioFormatMPEG4AAC,
            AVNumberOfChannelsKey: 2,
            AVSampleRateKey: 48000,
            AVEncoderBitRateKey: 128000,
        ]
        if captureAudio {
            let aInput = AVAssetWriterInput(mediaType: .audio, outputSettings: audioSettings)
            aInput.expectsMediaDataInRealTime = true
            if self.writer.canAdd(aInput) {
                self.writer.add(aInput)
                self.audioInput = aInput
            }
        }
        if #available(macOS 15.0, *), captureMicrophone {
            let mInput = AVAssetWriterInput(mediaType: .audio, outputSettings: audioSettings)
            mInput.expectsMediaDataInRealTime = true
            if self.writer.canAdd(mInput) {
                self.writer.add(mInput)
                self.micInput = mInput
            }
        }
        super.init()
    }

    func attachAndStart(filter: SCContentFilter, config: SCStreamConfiguration) throws {
        let s = SCStream(filter: filter, configuration: config, delegate: self)
        try s.addStreamOutput(self, type: .screen, sampleHandlerQueue: queue)
        if audioInput != nil {
            try s.addStreamOutput(self, type: .audio, sampleHandlerQueue: queue)
        }
        if #available(macOS 15.0, *), micInput != nil {
            try s.addStreamOutput(self, type: .microphone, sampleHandlerQueue: queue)
        }
        guard writer.startWriting() else {
            throw writer.error ?? NSError(domain: "GlintMedia", code: -1, userInfo: [
                NSLocalizedDescriptionKey: "AVAssetWriter 启动写入失败"
            ])
        }

        let sem = DispatchSemaphore(value: 0)
        let errLock = NSLock()
        var startError: Error? = nil
        s.startCapture { err in
            errLock.lock()
            startError = err
            errLock.unlock()
            sem.signal()
        }
        let waitRes = sem.wait(timeout: .now() + .seconds(8))
        if waitRes == .timedOut {
            queue.sync { isStopping = true }
            s.stopCapture { _ in }
            writer.cancelWriting()
            try? FileManager.default.removeItem(at: tempUrl)
            throw NSError(domain: "GlintMedia", code: -10, userInfo: [
                NSLocalizedDescriptionKey: "录屏流启动超时，请检查屏幕录制权限后重试"
            ])
        }
        errLock.lock()
        let capturedErr = startError
        errLock.unlock()
        if let err = capturedErr {
            queue.sync { isStopping = true }
            writer.cancelWriting()
            try? FileManager.default.removeItem(at: tempUrl)
            throw err
        }
        self.stream = s
    }

    func stream(_ stream: SCStream, didStopWithError error: Error) {
        NSLog("[Glint][ScreenRecord] SCStream didStopWithError: %@", error.localizedDescription)
        queue.async { [weak self] in
            self?.streamStopError = error
            self?.isStopping = true
        }
    }

    func stream(
        _ stream: SCStream,
        didOutputSampleBuffer sampleBuffer: CMSampleBuffer,
        of type: SCStreamOutputType
    ) {
        // Running serially on `queue`
        guard !isStopping, CMSampleBufferDataIsReady(sampleBuffer) else { return }
        guard writer.status == .writing else { return }

        let pts = CMSampleBufferGetPresentationTimeStamp(sampleBuffer)
        guard pts.isValid && !pts.isIndefinite else { return }

        if type == .screen {
            // ScreenCaptureKit emits idle/blank/status-only frames with no pixel buffer.
            // Appending those to AVAssetWriterInput immediately fails the writer.
            guard let attachmentsArray = CMSampleBufferGetSampleAttachmentsArray(
                sampleBuffer,
                createIfNecessary: false
            ) as? [[SCStreamFrameInfo: Any]],
                  let attachments = attachmentsArray.first,
                  let statusRawValue = attachments[SCStreamFrameInfo.status] as? Int,
                  let status = SCFrameStatus(rawValue: statusRawValue),
                  status == .complete else {
                return
            }
            guard CMSampleBufferGetImageBuffer(sampleBuffer) != nil else {
                return
            }

            if !startedSession {
                writer.startSession(atSourceTime: pts)
                startedSession = true
            }

            if videoInput.isReadyForMoreMediaData {
                if videoInput.append(sampleBuffer) {
                    lastVideoFrame = sampleBuffer
                } else if let err = writer.error {
                    NSLog("[Glint][ScreenRecord] video append failed: %@", err.localizedDescription)
                }
            }
            return
        }

        // Only write audio samples once the first valid video frame has started the writer session.
        guard startedSession else { return }

        if type == .audio, let aInput = audioInput, aInput.isReadyForMoreMediaData {
            if !aInput.append(sampleBuffer), let err = writer.error {
                NSLog("[Glint][ScreenRecord] audio append failed: %@", err.localizedDescription)
            }
        } else if #available(macOS 15.0, *), type == .microphone,
                  let mInput = micInput, mInput.isReadyForMoreMediaData {
            if !mInput.append(sampleBuffer), let err = writer.error {
                NSLog("[Glint][ScreenRecord] mic append failed: %@", err.localizedDescription)
            }
        }
    }

    func stopAndFinalize() throws -> String {
        let (stopTime, priorStreamErr) = queue.sync {
            isStopping = true
            return (CMClockGetTime(CMClockGetHostTimeClock()), streamStopError)
        }
        if let s = stream {
            if priorStreamErr == nil {
                let stopSem = DispatchSemaphore(value: 0)
                s.stopCapture { _ in stopSem.signal() }
                let stopWait = stopSem.wait(timeout: .now() + .seconds(5))
                if stopWait == .timedOut {
                    stream = nil
                    writer.cancelWriting()
                    try? FileManager.default.removeItem(at: tempUrl)
                    throw NSError(domain: "GlintMedia", code: -11, userInfo: [
                        NSLocalizedDescriptionKey: "停止录屏超时"
                    ])
                }
            }
            stream = nil
        }

        var hasVideo = false
        queue.sync {
            hasVideo = lastVideoFrame != nil
            if writer.status == .writing, let last = lastVideoFrame {
                // A static desktop produces no more frames. Extend the video track itself,
                // since some players ignore empty time at the end of the MP4 container.
                let pts = stopTime - frameTime
                if pts > last.presentationTimeStamp && videoInput.isReadyForMoreMediaData {
                    var timing = CMSampleTimingInfo(duration: frameTime, presentationTimeStamp: pts, decodeTimeStamp: .invalid)
                    var copy: CMSampleBuffer?
                    if CMSampleBufferCreateCopyWithNewTiming(
                        allocator: nil, sampleBuffer: last, sampleTimingEntryCount: 1,
                        sampleTimingArray: &timing, sampleBufferOut: &copy
                    ) == noErr, let copy = copy {
                        videoInput.append(copy)
                    }
                }
                guard writer.status == .writing else { return }
                writer.endSession(atSourceTime: stopTime)
                videoInput.markAsFinished()
                audioInput?.markAsFinished()
                micInput?.markAsFinished()
            }
        }

        if !hasVideo {
            writer.cancelWriting()
            try? FileManager.default.removeItem(at: tempUrl)
            if let streamErr = priorStreamErr {
                throw streamErr
            }
            throw NSError(domain: "GlintMedia", code: -12, userInfo: [
                NSLocalizedDescriptionKey: "未捕获到有效视频帧，请录制片刻后再停止"
            ])
        }

        if writer.status == .failed {
            let err = writer.error ?? NSError(domain: "GlintMedia", code: -2, userInfo: [
                NSLocalizedDescriptionKey: "视频编码写入失败"
            ])
            writer.cancelWriting()
            try? FileManager.default.removeItem(at: tempUrl)
            throw err
        }

        let finishSem = DispatchSemaphore(value: 0)
        writer.finishWriting {
            finishSem.signal()
        }
        let finishWait = finishSem.wait(timeout: .now() + .seconds(15))
        if finishWait == .timedOut || writer.status != .completed {
            let err = writer.error ?? NSError(domain: "GlintMedia", code: -2, userInfo: [
                NSLocalizedDescriptionKey: "视频封装失败 (status: \(writer.status.rawValue))"
            ])
            writer.cancelWriting()
            try? FileManager.default.removeItem(at: tempUrl)
            throw err
        }

        let attrs = try? FileManager.default.attributesOfItem(atPath: tempUrl.path)
        let fileSize = (attrs?[.size] as? NSNumber)?.int64Value ?? 0
        guard FileManager.default.fileExists(atPath: tempUrl.path), fileSize > 0 else {
            try? FileManager.default.removeItem(at: tempUrl)
            throw NSError(domain: "GlintMedia", code: -13, userInfo: [
                NSLocalizedDescriptionKey: "生成的视频文件为空"
            ])
        }

        try FileManager.default.moveItem(at: tempUrl, to: finalUrl)
        if exportGif {
            let gifUrl = finalUrl.deletingPathExtension().appendingPathExtension("gif")
            _ = exportVideoToGif(videoUrl: finalUrl, gifUrl: gifUrl)
        }
        return finalUrl.path
    }
}

private func exportVideoToGif(videoUrl: URL, gifUrl: URL) -> Bool {
    let asset = AVURLAsset(url: videoUrl)
    let durationSec = CMTimeGetSeconds(asset.duration)
    guard durationSec.isFinite && durationSec > 0.1 else { return false }
    let gifFps = 10.0
    let maxFrames = min(150, max(1, Int(durationSec * gifFps)))
    let generator = AVAssetImageGenerator(asset: asset)
    generator.appliesPreferredTrackTransform = true
    generator.maximumSize = CGSize(width: 960, height: 960)
    generator.requestedTimeToleranceBefore = .positiveInfinity
    generator.requestedTimeToleranceAfter = CMTime(seconds: 0.05, preferredTimescale: 600)

    guard let dest = CGImageDestinationCreateWithURL(
        gifUrl as CFURL,
        UTType.gif.identifier as CFString,
        maxFrames,
        nil
    ) else { return false }

    let gifProps = [
        kCGImagePropertyGIFDictionary as String: [
            kCGImagePropertyGIFLoopCount as String: 0
        ]
    ] as CFDictionary
    CGImageDestinationSetProperties(dest, gifProps)

    let frameDelay = 1.0 / gifFps
    let frameProps = [
        kCGImagePropertyGIFDictionary as String: [
            kCGImagePropertyGIFDelayTime as String: frameDelay
        ]
    ] as CFDictionary

    for i in 0..<maxFrames {
        let t = CMTime(seconds: Double(i) * frameDelay, preferredTimescale: 600)
        if let cgImg = try? generator.copyCGImage(at: t, actualTime: nil) {
            CGImageDestinationAddImage(dest, cgImg, frameProps)
        }
    }
    return CGImageDestinationFinalize(dest)
}

private final class AudioRecorderSession: NSObject, AVAudioRecorderDelegate {
    private let recorder: AVAudioRecorder
    private let tempUrl: URL
    private let finalUrl: URL
    private let errorLock = NSLock()
    private var encodeError: Error? = nil

    init(finalUrl: URL) throws {
        self.finalUrl = finalUrl
        self.tempUrl = finalUrl.deletingLastPathComponent()
            .appendingPathComponent(".\(finalUrl.lastPathComponent).tmp.m4a")
        try? FileManager.default.removeItem(at: tempUrl)

        // Try mono AAC first (universally compatible with built-in Mac mics, AirPods, USB/BT headsets),
        // then fallback profiles if the hardware audio route prefers another rate or channel count.
        let profiles: [[String: Any]] = [
            [
                AVFormatIDKey: Int(kAudioFormatMPEG4AAC),
                AVSampleRateKey: 44100.0,
                AVNumberOfChannelsKey: 1,
                AVEncoderBitRateKey: 128000,
                AVEncoderAudioQualityKey: AVAudioQuality.high.rawValue,
            ],
            [
                AVFormatIDKey: Int(kAudioFormatMPEG4AAC),
                AVSampleRateKey: 48000.0,
                AVNumberOfChannelsKey: 1,
                AVEncoderBitRateKey: 128000,
                AVEncoderAudioQualityKey: AVAudioQuality.high.rawValue,
            ],
            [
                AVFormatIDKey: Int(kAudioFormatMPEG4AAC),
                AVSampleRateKey: 44100.0,
                AVNumberOfChannelsKey: 2,
                AVEncoderBitRateKey: 128000,
                AVEncoderAudioQualityKey: AVAudioQuality.high.rawValue,
            ],
        ]

        var startedRecorder: AVAudioRecorder? = nil
        var lastErr: Error? = nil

        for settings in profiles {
            try? FileManager.default.removeItem(at: tempUrl)
            do {
                let candidate = try AVAudioRecorder(url: tempUrl, settings: settings)
                guard candidate.prepareToRecord() else {
                    lastErr = NSError(domain: "GlintAudio", code: -3, userInfo: [
                        NSLocalizedDescriptionKey: "AVAudioRecorder 准备录音失败"
                    ])
                    continue
                }
                guard candidate.record(), candidate.isRecording else {
                    candidate.stop()
                    lastErr = NSError(domain: "GlintAudio", code: -1, userInfo: [
                        NSLocalizedDescriptionKey: "AVAudioRecorder 启动录音失败"
                    ])
                    continue
                }
                startedRecorder = candidate
                break
            } catch {
                lastErr = error
            }
        }

        guard let activeRecorder = startedRecorder else {
            try? FileManager.default.removeItem(at: tempUrl)
            throw lastErr ?? NSError(domain: "GlintAudio", code: -1, userInfo: [
                NSLocalizedDescriptionKey: "无法启动麦克风录音，请检查系统音频输入设备"
            ])
        }

        self.recorder = activeRecorder
        super.init()
        self.recorder.delegate = self
    }

    func audioRecorderEncodeErrorDidOccur(_ recorder: AVAudioRecorder, error: Error?) {
        errorLock.lock()
        encodeError = error
        errorLock.unlock()
    }

    func stopAndFinalize() throws -> String {
        recorder.stop()
        errorLock.lock()
        let err = encodeError
        errorLock.unlock()
        if let err = err {
            try? FileManager.default.removeItem(at: tempUrl)
            throw err
        }

        let attrs = try? FileManager.default.attributesOfItem(atPath: tempUrl.path)
        let fileSize = (attrs?[.size] as? NSNumber)?.int64Value ?? 0
        guard FileManager.default.fileExists(atPath: tempUrl.path), fileSize > 0 else {
            try? FileManager.default.removeItem(at: tempUrl)
            throw NSError(domain: "GlintAudio", code: -2, userInfo: [
                NSLocalizedDescriptionKey: "录音输出为空文件，请检查麦克风输入是否被静音或占用"
            ])
        }
        try FileManager.default.moveItem(at: tempUrl, to: finalUrl)
        return finalUrl.path
    }
}

private let mediaLock = NSLock()
private var activeScreenSession: ScreenRecorderSession? = nil
private var activeAudioSession: AudioRecorderSession? = nil

private func makeStreamConfig(
    cfg: ScreenRecordPayload,
    sourceRect: CGRect,
    width: Int,
    height: Int,
    captureSystemAudio: Bool,
    captureMicrophone: Bool
) -> SCStreamConfiguration {
    let streamCfg = SCStreamConfiguration()
    streamCfg.width = normalizeEvenDimension(width)
    streamCfg.height = normalizeEvenDimension(height)
    streamCfg.pixelFormat = kCVPixelFormatType_32BGRA
    streamCfg.queueDepth = 6
    streamCfg.scalesToFit = true
    streamCfg.minimumFrameInterval = CMTime(
        value: 1,
        timescale: CMTimeScale(max(15, min(60, cfg.fps)))
    )
    streamCfg.showsCursor = true
    streamCfg.capturesAudio = captureSystemAudio
    if captureSystemAudio {
        streamCfg.sampleRate = 48000
        streamCfg.channelCount = 2
        streamCfg.excludesCurrentProcessAudio = true
    }
    if #available(macOS 15.0, *) {
        streamCfg.captureMicrophone = captureMicrophone
    }
    streamCfg.sourceRect = sourceRect
    return streamCfg
}

@_cdecl("glint_start_screen_record")
public func glint_start_screen_record(_ configJsonPtr: UnsafePointer<CChar>?) -> UnsafeMutablePointer<CChar> {
    guard let configJsonPtr = configJsonPtr else {
        return glintMakeCString("ERROR:null screen record config")
    }
    if !CGPreflightScreenCaptureAccess() && !CGRequestScreenCaptureAccess() {
        return glintMakeCString("PERMISSION_DENIED:screen_recording")
    }

    let rawJson = String(cString: configJsonPtr)
    guard let jsonData = rawJson.data(using: .utf8),
          let cfg = try? JSONDecoder().decode(ScreenRecordPayload.self, from: jsonData) else {
        return glintMakeCString("ERROR:invalid screen record config JSON")
    }

    // Decouple microphone permission from screen recording:
    // If microphone is not authorized (or macOS < 15), gracefully continue with screen + system audio.
    var effectiveCaptureMic = false
    if cfg.captureMicrophone {
        if #available(macOS 15.0, *) {
            let micStatus = AVCaptureDevice.authorizationStatus(for: .audio)
            if micStatus == .authorized {
                effectiveCaptureMic = true
            } else {
                NSLog("[Glint][ScreenRecord] Microphone permission not granted (status=%ld); recording without microphone.", micStatus.rawValue)
            }
        }
    }

    mediaLock.lock()
    if activeScreenSession != nil {
        mediaLock.unlock()
        return glintMakeCString("ERROR:录屏已在运行中")
    }
    mediaLock.unlock()

    let finalUrl = URL(fileURLWithPath: cfg.outputPath)
    do {
        try FileManager.default.createDirectory(
            at: finalUrl.deletingLastPathComponent(),
            withIntermediateDirectories: true
        )
    } catch {
        return glintMakeCString("ERROR:无法创建保存目录：\(error.localizedDescription)")
    }

    let sem = DispatchSemaphore(value: 0)
    // Only retrieve content in the callback. After a timeout it must never start a stream.
    var shareableContent: SCShareableContent?
    var contentError: Error?
    SCShareableContent.getExcludingDesktopWindows(false, onScreenWindowsOnly: true) { content, error in
        shareableContent = content
        contentError = error
        sem.signal()
    }
    guard sem.wait(timeout: .now() + .seconds(10)) == .success else {
        return glintMakeCString("ERROR:获取屏幕内容超时，请确认已授予屏幕录制权限")
    }
    if let error = contentError {
        if isScreenCapturePermissionError(error) {
            return glintMakeCString("PERMISSION_DENIED:screen_recording")
        }
        return glintMakeCString("ERROR:获取屏幕内容失败：\(error.localizedDescription)")
    }
    guard let content = shareableContent else {
        return glintMakeCString("ERROR:未能获取可录制屏幕内容")
    }
    let targetId = cfg.displayId == 0 ? CGMainDisplayID() : cfg.displayId
    guard let scDisplay = content.displays.first(where: { $0.displayID == targetId }) else {
        return glintMakeCString("ERROR:未找到可用显示器")
    }

    guard let x = cfg.cropX, let y = cfg.cropY, let w = cfg.cropWidth, let h = cfg.cropHeight,
          w >= 2, h >= 2 else {
        return glintMakeCString("ERROR:请先框选录屏区域")
    }
    let bounds = CGDisplayBounds(scDisplay.displayID)
    guard let mode = CGDisplayCopyDisplayMode(scDisplay.displayID), bounds.width > 0 else {
        return glintMakeCString("ERROR:无法获取显示器缩放比例")
    }
    // Rust provides display-local pixels. ScreenCaptureKit samples in points.
    let scale = CGFloat(mode.pixelWidth) / bounds.width
    let sourceRect = CGRect(x: CGFloat(x) / scale, y: CGFloat(y) / scale,
                            width: CGFloat(w) / scale, height: CGFloat(h) / scale)
    guard CGRect(origin: .zero, size: bounds.size).contains(sourceRect) else {
        return glintMakeCString("ERROR:显示器尺寸已改变，请重新框选录屏区域")
    }
    let filter = SCContentFilter(display: scDisplay, excludingWindows: [])
    let (safeW, safeH) = computeH264SafeSize(rawWidth: Int(w), rawHeight: Int(h))
    let fps = Int(max(15, min(60, cfg.fps)))

    func startSessionAttempt(captureSysAudio: Bool, captureMic: Bool) throws -> ScreenRecorderSession {
        let streamCfg = makeStreamConfig(
            cfg: cfg,
            sourceRect: sourceRect,
            width: safeW,
            height: safeH,
            captureSystemAudio: captureSysAudio,
            captureMicrophone: captureMic
        )
        let session = try ScreenRecorderSession(
            finalUrl: finalUrl,
            width: safeW,
            height: safeH,
            fps: fps,
            captureAudio: captureSysAudio,
            captureMicrophone: captureMic,
            exportGif: cfg.exportGif ?? false
        )
        try session.attachAndStart(filter: filter, config: streamCfg)
        return session
    }

    do {
        let session: ScreenRecorderSession
        do {
            session = try startSessionAttempt(
                captureSysAudio: cfg.captureSystemAudio,
                captureMic: effectiveCaptureMic
            )
        } catch {
            guard !isScreenCapturePermissionError(error),
                  cfg.captureSystemAudio || effectiveCaptureMic else { throw error }
            NSLog("[Glint][ScreenRecord] Audio-enabled capture failed (%@); retrying video-only.", error.localizedDescription)
            session = try startSessionAttempt(captureSysAudio: false, captureMic: false)
        }
        mediaLock.lock()
        activeScreenSession = session
        mediaLock.unlock()
    } catch {
        if isScreenCapturePermissionError(error) {
            return glintMakeCString("PERMISSION_DENIED:screen_recording")
        }
        return glintMakeCString("ERROR:启动录屏失败：\(error.localizedDescription)")
    }
    return glintMakeCString("OK")
}

@_cdecl("glint_stop_screen_record")
public func glint_stop_screen_record() -> UnsafeMutablePointer<CChar> {
    mediaLock.lock()
    let session = activeScreenSession
    activeScreenSession = nil
    mediaLock.unlock()

    guard let session = session else {
        return glintMakeCString("ERROR:当前没有正在进行的录屏")
    }
    do {
        let finalPath = try session.stopAndFinalize()
        return glintMakeCString(finalPath)
    } catch {
        return glintMakeCString("ERROR:保存录屏失败：\(error.localizedDescription)")
    }
}

@_cdecl("glint_start_audio_record")
public func glint_start_audio_record(_ configJsonPtr: UnsafePointer<CChar>?) -> UnsafeMutablePointer<CChar> {
    guard let configJsonPtr = configJsonPtr else {
        return glintMakeCString("ERROR:null audio record config")
    }

    var micStatus = AVCaptureDevice.authorizationStatus(for: .audio)
    if micStatus == .notDetermined {
        // Bring accessory app forward briefly so macOS TCC microphone authorization dialog is visible.
        glintRunOnMain {
            NSApp.activate(ignoringOtherApps: true)
        }
        let permSem = DispatchSemaphore(value: 0)
        var granted = false
        AVCaptureDevice.requestAccess(for: .audio) { ok in
            granted = ok
            permSem.signal()
        }
        let waitRes = permSem.wait(timeout: .now() + .seconds(60))
        if waitRes == .timedOut {
            return glintMakeCString("PERMISSION_DENIED:microphone")
        }
        micStatus = granted ? .authorized : .denied
    }
    if micStatus != .authorized {
        return glintMakeCString("PERMISSION_DENIED:microphone")
    }

    guard AVCaptureDevice.default(for: .audio) != nil else {
        return glintMakeCString("ERROR:未检测到可用的麦克风输入设备")
    }

    let rawJson = String(cString: configJsonPtr)
    guard let jsonData = rawJson.data(using: .utf8),
          let cfg = try? JSONDecoder().decode(AudioRecordPayload.self, from: jsonData) else {
        return glintMakeCString("ERROR:invalid audio record config JSON")
    }

    mediaLock.lock()
    if activeAudioSession != nil {
        mediaLock.unlock()
        return glintMakeCString("ERROR:录音已在运行中")
    }
    mediaLock.unlock()

    let finalUrl = URL(fileURLWithPath: cfg.outputPath)
    do {
        try FileManager.default.createDirectory(
            at: finalUrl.deletingLastPathComponent(),
            withIntermediateDirectories: true
        )
    } catch {
        return glintMakeCString("ERROR:无法创建保存目录：\(error.localizedDescription)")
    }

    do {
        let session = try AudioRecorderSession(finalUrl: finalUrl)
        mediaLock.lock()
        activeAudioSession = session
        mediaLock.unlock()
        return glintMakeCString("OK")
    } catch {
        return glintMakeCString("ERROR:启动录音失败：\(error.localizedDescription)")
    }
}

@_cdecl("glint_stop_audio_record")
public func glint_stop_audio_record() -> UnsafeMutablePointer<CChar> {
    mediaLock.lock()
    let session = activeAudioSession
    activeAudioSession = nil
    mediaLock.unlock()

    guard let session = session else {
        return glintMakeCString("ERROR:当前没有正在进行的录音")
    }
    do {
        let finalPath = try session.stopAndFinalize()
        return glintMakeCString(finalPath)
    } catch {
        return glintMakeCString("ERROR:保存录音失败：\(error.localizedDescription)")
    }
}
