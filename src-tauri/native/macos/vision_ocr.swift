import AppKit
import CoreGraphics
import CoreImage
import Foundation
import ImageIO
import UniformTypeIdentifiers
import Vision

private struct GlintOcrLinePayload: Encodable {
    let text: String
    let confidence: Float
}

private struct GlintOcrPayload: Encodable {
    let text: String
    let lines: [GlintOcrLinePayload]
    let qrCodes: [String]
}

private func decodePngToCGImage(_ data: Data) -> CGImage? {
    guard let source = CGImageSourceCreateWithData(data as CFData, nil) else {
        return nil
    }
    return CGImageSourceCreateImageAtIndex(source, 0, nil)
}

/// Normalizes a CGImage into standard 8-bit sRGB RGBA on an opaque white backdrop,
/// ensuring minimum dimensions (>= 32px) so Vision never fails with Code 13 ("image too small")
/// or exotic colorspace / alpha quirks.
private func normalizeForVision(_ image: CGImage, padding: Int = 0) -> CGImage? {
    let srcW = image.width
    let srcH = image.height
    guard srcW > 0, srcH > 0 else { return nil }

    let minDim = 32
    let extraPadX = max(padding, srcW < minDim ? (minDim - srcW + 1) / 2 : 0)
    let extraPadY = max(padding, srcH < minDim ? (minDim - srcH + 1) / 2 : 0)

    let dstW = srcW + extraPadX * 2
    let dstH = srcH + extraPadY * 2

    guard let colorSpace = CGColorSpace(name: CGColorSpace.sRGB),
          let ctx = CGContext(
              data: nil,
              width: dstW,
              height: dstH,
              bitsPerComponent: 8,
              bytesPerRow: 0,
              space: colorSpace,
              bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
          ) else {
        return image
    }

    ctx.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1))
    ctx.fill(CGRect(x: 0, y: 0, width: dstW, height: dstH))
    ctx.interpolationQuality = .high
    ctx.draw(image, in: CGRect(x: extraPadX, y: extraPadY, width: srcW, height: srcH))
    return ctx.makeImage() ?? image
}

private func buildTextRequest(useCpuOnly: Bool, recognitionLevel: VNRequestTextRecognitionLevel) -> VNRecognizeTextRequest {
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = recognitionLevel
    request.usesLanguageCorrection = (recognitionLevel == .accurate)
    request.usesCPUOnly = useCpuOnly

    if #available(macOS 13.0, *) {
        request.automaticallyDetectsLanguage = true
    }

    let preferred = ["zh-Hans", "zh-Hant", "en-US", "ja-JP"]
    if let supported = try? request.supportedRecognitionLanguages() {
        let supportedSet = Set(supported)
        let filtered = preferred.filter { supportedSet.contains($0) }
        if !filtered.isEmpty {
            request.recognitionLanguages = filtered
        }
    }
    return request
}

private func runTextRecognition(on cgImage: CGImage) -> (lines: [GlintOcrLinePayload], text: String, error: Error?) {
    // Try default hardware-accelerated accurate OCR first; if Metal/ANE/Espresso fails,
    // fall back to CPU-only accurate OCR, and finally CPU-only fast OCR.
    let attempts: [(Bool, VNRequestTextRecognitionLevel)] = [
        (false, .accurate),
        (true, .accurate),
        (true, .fast)
    ]

    var lastError: Error? = nil
    for (cpuOnly, level) in attempts {
        let handler = VNImageRequestHandler(cgImage: cgImage, options: [:])
        let request = buildTextRequest(useCpuOnly: cpuOnly, recognitionLevel: level)
        do {
            try handler.perform([request])
            let observations = request.results ?? []
            var lines: [GlintOcrLinePayload] = []
            var joined: [String] = []
            for obs in observations {
                if let candidate = obs.topCandidates(1).first {
                    let trimmed = candidate.string.trimmingCharacters(in: .whitespacesAndNewlines)
                    if !trimmed.isEmpty {
                        lines.append(GlintOcrLinePayload(text: trimmed, confidence: candidate.confidence))
                        joined.append(trimmed)
                    }
                }
            }
            return (lines, joined.joined(separator: "\n"), nil)
        } catch {
            lastError = error
        }
    }

    return ([], "", lastError)
}

private func detectBarcodesOnce(on cgImage: CGImage) -> (codes: [String], error: Error?) {
    let handler = VNImageRequestHandler(cgImage: cgImage, options: [:])
    let request = VNDetectBarcodesRequest()

    let desired: [VNBarcodeSymbology] = [
        .qr,
        .ean13,
        .ean8,
        .code128,
        .code39,
        .upce,
        .pdf417,
        .aztec,
        .dataMatrix
    ]
    if let supported = try? request.supportedSymbologies() {
        let supportedSet = Set(supported)
        let filtered = desired.filter { supportedSet.contains($0) }
        if !filtered.isEmpty {
            request.symbologies = filtered
        }
    }

    do {
        try handler.perform([request])
    } catch {
        // Fallback to CPU-only if default execution failed
        let cpuRequest = VNDetectBarcodesRequest()
        cpuRequest.usesCPUOnly = true
        cpuRequest.symbologies = request.symbologies
        let cpuHandler = VNImageRequestHandler(cgImage: cgImage, options: [:])
        do {
            try cpuHandler.perform([cpuRequest])
            return (extractBarcodePayloads(cpuRequest.results ?? []), nil)
        } catch {
            return ([], error)
        }
    }

    return (extractBarcodePayloads(request.results ?? []), nil)
}

private func extractBarcodePayloads(_ observations: [VNBarcodeObservation]) -> [String] {
    var seen = Set<String>()
    var results: [String] = []
    for obs in observations {
        guard let raw = obs.payloadStringValue else { continue }
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmed.isEmpty && !seen.contains(trimmed) {
            seen.insert(trimmed)
            results.append(trimmed)
        }
    }
    return results
}

private func formatVisionError(_ prefix: String, _ error: Error) -> String {
    let nsErr = error as NSError
    return "ERROR:\(prefix) (\(nsErr.domain) code=\(nsErr.code)): \(nsErr.localizedDescription)"
}

@_cdecl("glint_vision_ocr_png")
public func glint_vision_ocr_png(
    _ bytes: UnsafePointer<UInt8>?,
    _ len: Int
) -> UnsafeMutablePointer<CChar> {
    guard let bytes = bytes, len > 0 else {
        return glintMakeCString("ERROR:empty image buffer for OCR")
    }

    return autoreleasepool {
        let data = Data(bytes: bytes, count: len)
        guard let rawImage = decodePngToCGImage(data),
              let normalizedImage = normalizeForVision(rawImage, padding: 0) else {
            return glintMakeCString("ERROR:failed to decode image buffer (\(len) bytes) for Apple Vision")
        }

        let textOutcome = runTextRecognition(on: normalizedImage)
        var barcodeOutcome = detectBarcodesOnce(on: normalizedImage)

        // If user tightly cropped a QR code with no white quiet zone, retry barcode detection
        // with a clean white margin around the image.
        if barcodeOutcome.codes.isEmpty,
           let paddedImage = normalizeForVision(rawImage, padding: 36) {
            let retryOutcome = detectBarcodesOnce(on: paddedImage)
            if !retryOutcome.codes.isEmpty {
                barcodeOutcome = retryOutcome
            }
        }

        // Only report an error if text OCR failed AND no QR/barcode content was recovered.
        if let textErr = textOutcome.error, barcodeOutcome.codes.isEmpty {
            return glintMakeCString(formatVisionError("Apple Vision OCR failed", textErr))
        }

        let payload = GlintOcrPayload(
            text: textOutcome.text,
            lines: textOutcome.lines,
            qrCodes: barcodeOutcome.codes
        )
        return glintJsonString(payload)
    }
}

private func encodeCgImageToPng(_ image: CGImage) -> Data? {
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

private func writePngToOutBuffer(
    _ png: Data,
    _ outDataPtr: UnsafeMutablePointer<UnsafeMutablePointer<UInt8>?>?,
    _ outLenPtr: UnsafeMutablePointer<Int>?
) -> UnsafeMutablePointer<CChar>? {
    guard let outDataPtr = outDataPtr, let outLenPtr = outLenPtr else {
        return glintMakeCString("ERROR:null output pointer")
    }
    guard let rawBuf = malloc(png.count)?.assumingMemoryBound(to: UInt8.self) else {
        return glintMakeCString("ERROR:out of memory allocating PNG buffer")
    }
    png.copyBytes(to: rawBuf, count: png.count)
    outDataPtr.pointee = rawBuf
    outLenPtr.pointee = png.count
    return nil
}

/// Generates a real PNG image containing rendered text via macOS CoreGraphics/AppKit
/// for end-to-end Apple Vision OCR verification tests.
@_cdecl("glint_generate_test_text_png")
public func glint_generate_test_text_png(
    _ textPtr: UnsafePointer<CChar>?,
    _ outDataPtr: UnsafeMutablePointer<UnsafeMutablePointer<UInt8>?>?,
    _ outLenPtr: UnsafeMutablePointer<Int>?
) -> UnsafeMutablePointer<CChar>? {
    outDataPtr?.pointee = nil
    outLenPtr?.pointee = 0
    guard let textPtr = textPtr else {
        return glintMakeCString("ERROR:null text pointer")
    }
    let text = String(cString: textPtr)

    return autoreleasepool {
        let width = 760
        let height = 220
        guard let rep = NSBitmapImageRep(
            bitmapDataPlanes: nil,
            pixelsWide: width,
            pixelsHigh: height,
            bitsPerSample: 8,
            samplesPerPixel: 4,
            hasAlpha: true,
            isPlanar: false,
            colorSpaceName: .deviceRGB,
            bytesPerRow: 0,
            bitsPerPixel: 0
        ) else {
            return glintMakeCString("ERROR:failed to allocate NSBitmapImageRep")
        }

        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
        NSColor.white.setFill()
        NSRect(x: 0, y: 0, width: width, height: height).fill()
        let attrs: [NSAttributedString.Key: Any] = [
            .font: NSFont.systemFont(ofSize: 40, weight: .semibold),
            .foregroundColor: NSColor.black
        ]
        (text as NSString).draw(at: NSPoint(x: 36, y: 80), withAttributes: attrs)
        NSGraphicsContext.restoreGraphicsState()

        guard let png = rep.representation(using: .png, properties: [:]) else {
            return glintMakeCString("ERROR:failed to encode text test PNG")
        }
        return writePngToOutBuffer(png, outDataPtr, outLenPtr)
    }
}

/// Generates a real QR code PNG via macOS CoreImage `CIQRCodeGenerator`
/// for end-to-end Apple Vision QR code decoding tests.
@_cdecl("glint_generate_qr_png")
public func glint_generate_qr_png(
    _ payloadPtr: UnsafePointer<CChar>?,
    _ outDataPtr: UnsafeMutablePointer<UnsafeMutablePointer<UInt8>?>?,
    _ outLenPtr: UnsafeMutablePointer<Int>?
) -> UnsafeMutablePointer<CChar>? {
    outDataPtr?.pointee = nil
    outLenPtr?.pointee = 0
    guard let payloadPtr = payloadPtr else {
        return glintMakeCString("ERROR:null payload pointer")
    }
    let payload = String(cString: payloadPtr)

    return autoreleasepool {
        guard let filter = CIFilter(name: "CIQRCodeGenerator"),
              let messageData = payload.data(using: .utf8) else {
            return glintMakeCString("ERROR:CIQRCodeGenerator unavailable")
        }
        filter.setValue(messageData, forKey: "inputMessage")
        filter.setValue("M", forKey: "inputCorrectionLevel")

        guard let outputImage = filter.outputImage else {
            return glintMakeCString("ERROR:CIQRCodeGenerator returned nil image")
        }

        let scaled = outputImage.transformed(by: CGAffineTransform(scaleX: 10, y: 10))
        let extent = scaled.extent.integral
        let ciContext = CIContext()
        guard let qrCg = ciContext.createCGImage(scaled, from: extent) else {
            return glintMakeCString("ERROR:failed to rasterize QR CIImage")
        }

        let border = 40
        let totalW = Int(extent.width) + border * 2
        let totalH = Int(extent.height) + border * 2
        guard let colorSpace = CGColorSpace(name: CGColorSpace.sRGB),
              let ctx = CGContext(
                  data: nil,
                  width: totalW,
                  height: totalH,
                  bitsPerComponent: 8,
                  bytesPerRow: 0,
                  space: colorSpace,
                  bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
              ) else {
            return glintMakeCString("ERROR:failed to create CGContext for QR PNG")
        }

        ctx.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1))
        ctx.fill(CGRect(x: 0, y: 0, width: totalW, height: totalH))
        ctx.interpolationQuality = .none
        ctx.draw(qrCg, in: CGRect(x: border, y: border, width: Int(extent.width), height: Int(extent.height)))

        guard let finalCg = ctx.makeImage(),
              let png = encodeCgImageToPng(finalCg) else {
            return glintMakeCString("ERROR:failed to encode QR PNG")
        }
        return writePngToOutBuffer(png, outDataPtr, outLenPtr)
    }
}
