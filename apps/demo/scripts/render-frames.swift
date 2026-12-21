import CoreGraphics
import CoreText
import Darwin
import Foundation

enum RenderError: Error, CustomStringConvertible {
  case message(String)

  var description: String {
    switch self {
    case .message(let text): return text
    }
  }
}

func fail(_ text: String) -> Never {
  FileHandle.standardError.write(Data((text + "\n").data(using: .utf8)!))
  exit(1)
}

final class FrameRenderer {
  let mode: String
  let width: Int
  let height: Int
  let fps: Double
  let frameCount: Int
  let duration: Double
  let context: CGContext
  let colorSpace: CGColorSpace
  let fontDescriptor: CTFontDescriptor
  var fonts: [CGFloat: CTFont] = [:]

  init(
    mode: String,
    fontDescriptor: CTFontDescriptor,
    width: Int,
    height: Int,
    fps: Double,
    frameCount: Int
  ) throws {
    guard mode == "loop" || mode == "edited" else {
      throw RenderError.message("unsupported render mode: \(mode)")
    }
    guard width > 0, height > 0, fps > 0, frameCount > 0 else {
      throw RenderError.message("invalid dimensions or frame count")
    }
    let space = CGColorSpaceCreateDeviceRGB()
    let bitmapInfo = CGBitmapInfo(
      rawValue: CGImageAlphaInfo.premultipliedFirst.rawValue
        | CGBitmapInfo.byteOrder32Little.rawValue
    )
    guard let bitmap = CGContext(
      data: nil,
      width: width,
      height: height,
      bitsPerComponent: 8,
      bytesPerRow: width * 4,
      space: space,
      bitmapInfo: bitmapInfo.rawValue
    ) else {
      throw RenderError.message("could not create bitmap context")
    }
    self.mode = mode
    self.width = width
    self.height = height
    self.fps = fps
    self.frameCount = frameCount
    self.duration = Double(frameCount) / fps
    self.context = bitmap
    self.colorSpace = space
    self.fontDescriptor = fontDescriptor
    context.setAllowsAntialiasing(true)
    context.setShouldAntialias(true)
    context.setShouldSmoothFonts(true)
    context.interpolationQuality = .high
  }

  var W: CGFloat { CGFloat(width) }
  var H: CGFloat { CGFloat(height) }

  func color(_ hex: UInt32, alpha: CGFloat = 1) -> CGColor {
    let red = CGFloat((hex >> 16) & 0xff) / 255
    let green = CGFloat((hex >> 8) & 0xff) / 255
    let blue = CGFloat(hex & 0xff) / 255
    return CGColor(colorSpace: colorSpace, components: [red, green, blue, alpha])!
  }

  func font(_ size: CGFloat) -> CTFont {
    if let cached = fonts[size] { return cached }
    let created = CTFontCreateWithFontDescriptor(fontDescriptor, size, nil)
    fonts[size] = created
    return created
  }

  func topRect(_ x: CGFloat, _ top: CGFloat, _ width: CGFloat, _ height: CGFloat) -> CGRect {
    CGRect(x: x, y: H - top - height, width: width, height: height)
  }

  func fillRounded(
    _ x: CGFloat,
    _ top: CGFloat,
    _ width: CGFloat,
    _ height: CGFloat,
    radius: CGFloat,
    color: CGColor
  ) {
    let rect = topRect(x, top, width, height)
    let path = CGPath(roundedRect: rect, cornerWidth: radius, cornerHeight: radius, transform: nil)
    context.addPath(path)
    context.setFillColor(color)
    context.fillPath()
  }

  func strokeRounded(
    _ x: CGFloat,
    _ top: CGFloat,
    _ width: CGFloat,
    _ height: CGFloat,
    radius: CGFloat,
    color: CGColor,
    lineWidth: CGFloat = 1
  ) {
    let rect = topRect(x, top, width, height)
    let path = CGPath(roundedRect: rect, cornerWidth: radius, cornerHeight: radius, transform: nil)
    context.addPath(path)
    context.setStrokeColor(color)
    context.setLineWidth(lineWidth)
    context.strokePath()
  }

  func fillCircle(cx: CGFloat, top: CGFloat, radius: CGFloat, color: CGColor) {
    let centerY = H - top - radius
    let rect = CGRect(
      x: cx - radius,
      y: centerY - radius,
      width: radius * 2,
      height: radius * 2
    )
    context.setFillColor(color)
    context.fillEllipse(in: rect)
  }

  @discardableResult
  func drawText(
    _ text: String,
    x: CGFloat,
    top: CGFloat,
    size: CGFloat,
    color: CGColor,
    tracking: CGFloat = 0,
    alignRight: Bool = false,
    alignCenter: Bool = false
  ) -> CGFloat {
    let chosenFont = font(size)
    let attributes: [NSAttributedString.Key: Any] = [
      NSAttributedString.Key(kCTFontAttributeName as String): chosenFont,
      NSAttributedString.Key(kCTForegroundColorAttributeName as String): color,
      NSAttributedString.Key(kCTKernAttributeName as String): tracking,
    ]
    let line = CTLineCreateWithAttributedString(
      NSAttributedString(string: text, attributes: attributes)
    )
    var ascent: CGFloat = 0
    var descent: CGFloat = 0
    var leading: CGFloat = 0
    let lineWidth = CGFloat(
      CTLineGetTypographicBounds(line, &ascent, &descent, &leading)
    )
    let drawX = alignCenter ? x - lineWidth / 2 : (alignRight ? x - lineWidth : x)
    let baseline = H - top - CTFontGetAscent(chosenFont)
    context.textMatrix = .identity
    context.textPosition = CGPoint(x: drawX, y: baseline)
    CTLineDraw(line, context)
    return lineWidth
  }

  func drawBackground(accent: UInt32) {
    let isLoop = mode == "loop"
    let topColor = color(isLoop ? 0x070d1a : 0x0c0d20)
    let midColor = color(isLoop ? 0x0e1b31 : 0x18162f)
    let bottomColor = color(isLoop ? 0x081321 : 0x0f1024)
    if let gradient = CGGradient(
      colorsSpace: colorSpace,
      colors: [topColor, midColor, bottomColor] as CFArray,
      locations: [0, 0.55, 1]
    ) {
      context.drawLinearGradient(
        gradient,
        start: CGPoint(x: 0, y: H),
        end: CGPoint(x: W, y: 0),
        options: []
      )
    }

    let glowClear = color(accent, alpha: 0)
    let glowSoft = color(accent, alpha: 0.16)
    if let glow = CGGradient(
      colorsSpace: colorSpace,
      colors: [glowSoft, glowClear] as CFArray,
      locations: [0, 1]
    ) {
      let center = CGPoint(x: W - 40, y: H - 30)
      context.drawRadialGradient(
        glow,
        startCenter: center,
        startRadius: 0,
        endCenter: center,
        endRadius: 250,
        options: []
      )
    }

    context.saveGState()
    context.setStrokeColor(color(0x2a3a57, alpha: 0.36))
    context.setLineWidth(1)
    let grid = CGMutablePath()
    for gx in stride(from: CGFloat(0), through: W, by: 40) {
      grid.move(to: CGPoint(x: gx, y: 0))
      grid.addLine(to: CGPoint(x: gx, y: H))
    }
    for gy in stride(from: CGFloat(0), through: H, by: 40) {
      grid.move(to: CGPoint(x: 0, y: gy))
      grid.addLine(to: CGPoint(x: W, y: gy))
    }
    context.addPath(grid)
    context.strokePath()
    context.restoreGState()
  }

  func renderFrame(_ index: Int) throws {
    let isLoop = mode == "loop"
    let accentHex: UInt32 = isLoop ? 0x5ad7ff : 0xb79cff
    let accent = color(accentHex)
    let text = color(0xf2f7ff)
    let muted = color(0x95a9c9)
    let faint = color(0xffffff, alpha: 0.07)

    let time = Double(index) / fps
    let progress = min(0.9999, max(0, time / duration))
    let label = isLoop ? "LOOP" : "EDITED"
    let timecode = label + " " + String(
      format: "%05.2f",
      locale: Locale(identifier: "en_US_POSIX"),
      time
    ) + "s"
    drawBackground(accent: accentHex)

    // Top status row
    let pillWidth: CGFloat = isLoop ? 262 : 240
    fillRounded(48, 28, pillWidth, 28, radius: 14, color: color(0xffffff, alpha: 0.06))
    strokeRounded(48, 28, pillWidth, 28, radius: 14, color: color(accentHex, alpha: 0.28))
    fillCircle(cx: 65, top: 42, radius: 4, color: accent)
    drawText(
      isLoop ? "COMPLETE · VISUAL FOLLOWER" : "EDITED · SINGLE MASTER",
      x: 78,
      top: 34,
      size: 12.5,
      color: muted,
      tracking: 0.55
    )
    drawText(
      isLoop ? "8.00s LOOP · 30 FPS" : "20.00s · 30 FPS",
      x: 592,
      top: 34,
      size: 12.5,
      color: muted,
      tracking: 0.7,
      alignRight: true
    )

    // Large burned timecode
    drawText(timecode, x: 46, top: 78, size: isLoop ? 52 : 47, color: text, tracking: -0.8)
    drawText(
      isLoop ? "muted visual track · compare against audio time" : "single video timeline · own audio",
      x: 48,
      top: 146,
      size: 13.5,
      color: muted,
      tracking: 0.25
    )

    // Frame card
    let cardX: CGFloat = 458
    let cardW: CGFloat = 134
    fillRounded(cardX, 70, cardW, 98, radius: 16, color: color(0xffffff, alpha: 0.055))
    strokeRounded(cardX, 70, cardW, 98, radius: 16, color: color(accentHex, alpha: 0.26))
    drawText("FRAME", x: cardX + 16, top: 82, size: 11, color: muted, tracking: 1.25)
    drawText(
      String(format: "%03d", index),
      x: cardX + 16,
      top: 101,
      size: 37,
      color: text,
      tracking: -0.5
    )
    drawText(
      "/ \(frameCount)",
      x: cardX + cardW - 16,
      top: 143,
      size: 13,
      color: muted,
      alignRight: true
    )

    // Moving cell strip: one highlighted cell per loop second / two edited seconds.
    let cellCount = isLoop ? 8 : 10
    let cellGap: CGFloat = 6
    let stripWidth: CGFloat = 544
    let cellWidth = (stripWidth - cellGap * CGFloat(cellCount - 1)) / CGFloat(cellCount)
    let activeCell = min(cellCount - 1, Int(time / (duration / Double(cellCount))))
    for cell in 0..<cellCount {
      let cellX = 48 + CGFloat(cell) * (cellWidth + cellGap)
      let active = cell == activeCell
      fillRounded(
        cellX,
        202,
        cellWidth,
        34,
        radius: 7,
        color: active ? color(accentHex, alpha: 0.92) : faint
      )
      if active {
        strokeRounded(
          cellX,
          202,
          cellWidth,
          34,
          radius: 7,
          color: color(0xffffff, alpha: 0.45),
          lineWidth: 1
        )
      }
    }

    // Progress track and sweep dot
    let trackX: CGFloat = 48
    let trackTop: CGFloat = 282
    let trackWidth: CGFloat = 544
    fillRounded(trackX, trackTop, trackWidth, 10, radius: 5, color: color(0xffffff, alpha: 0.11))
    let fillWidth = max(10, trackWidth * CGFloat(progress))
    fillRounded(trackX, trackTop, fillWidth, 10, radius: 5, color: accent)
    let dotX = trackX + trackWidth * CGFloat(progress)
    fillCircle(cx: dotX, top: trackTop + 5, radius: 12, color: color(accentHex, alpha: 0.24))
    fillCircle(cx: dotX, top: trackTop + 5, radius: 5, color: color(0xffffff, alpha: 0.95))

    // Footer scale labels
    drawText("00.00s", x: 48, top: 309, size: 12, color: muted, tracking: 0.4)
    drawText(
      isLoop ? "continuous 8s visual loop" : "single 20s timeline",
      x: W / 2,
      top: 309,
      size: 12,
      color: muted,
      tracking: 0.35,
      alignCenter: true
    )
    drawText(
      String(format: "%.2fs", locale: Locale(identifier: "en_US_POSIX"), duration),
      x: 592,
      top: 309,
      size: 12,
      color: muted,
      tracking: 0.4,
      alignRight: true
    )
  }

  func writeFrame() throws {
    guard let data = context.data else {
      throw RenderError.message("bitmap context has no backing store")
    }
    let byteCount = width * height * 4
    let written = fwrite(data, 1, byteCount, stdout)
    if written != byteCount {
      throw RenderError.message("short write while emitting frame")
    }
  }
}

let arguments = CommandLine.arguments
guard arguments.count == 7 else {
  fail(
    "usage: render-frames.swift <loop|edited> <font-file> <width> <height> <fps> <frames>"
  )
}

let mode = arguments[1]
let fontPath = arguments[2]
guard let width = Int(arguments[3]),
  let height = Int(arguments[4]),
  let fps = Double(arguments[5]),
  let frames = Int(arguments[6])
else {
  fail("width, height, fps, and frames must be numeric")
}

guard FileManager.default.fileExists(atPath: fontPath) else {
  fail("font file not found: \(fontPath)")
}

guard let descriptors = CTFontManagerCreateFontDescriptorsFromURL(
  URL(fileURLWithPath: fontPath) as CFURL
) as NSArray? as? [CTFontDescriptor], let fontDescriptor = descriptors.first
else {
  fail("could not load a font descriptor from: \(fontPath)")
}

do {
  let renderer = try FrameRenderer(
    mode: mode,
    fontDescriptor: fontDescriptor,
    width: width,
    height: height,
    fps: fps,
    frameCount: frames
  )
  for frame in 0..<frames {
    try renderer.renderFrame(frame)
    try renderer.writeFrame()
  }
  fflush(stdout)
} catch {
  fail("render failed: \(error)")
}
