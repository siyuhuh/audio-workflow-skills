// Reads the lines of text in pictures with macOS's own text recognition (Vision), for the song
// server's check of whether an MV carries its own lyrics. Built once by the server with swiftc.
//
// Usage: text_lines <picture> …
// Prints one JSON array per picture, in order: [{"text", "confidence", "x", "y", "w", "h"}, …],
// the box in fractions of the picture with y measured from the top, the text in Simplified
// characters. A picture that cannot be read prints [].
//
// Usage: text_lines --plain
// Reads lines on standard input and prints each in Simplified characters, so that the server can
// compare the MV's words with the song's lyrics whichever script either is in.

import Foundation
import Vision
import ImageIO

struct Found: Encodable {
    let text: String
    let confidence: Float
    let x: Double
    let y: Double
    let w: Double
    let h: Double
}

func lines(in path: String) -> [Found] {
    let url = URL(fileURLWithPath: path)
    guard let source = CGImageSourceCreateWithURL(url as CFURL, nil),
          let picture = CGImageSourceCreateImageAtIndex(source, 0, nil) else { return [] }
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.usesLanguageCorrection = false
    request.recognitionLanguages = ["zh-Hans", "zh-Hant", "en-US"]
    let handler = VNImageRequestHandler(cgImage: picture, options: [:])
    do { try handler.perform([request]) } catch { return [] }
    return (request.results ?? []).compactMap { observation in
        guard let best = observation.topCandidates(1).first else { return nil }
        let box = observation.boundingBox  // origin at the bottom left
        return Found(text: plain(best.string), confidence: best.confidence, x: box.minX, y: 1 - box.maxY,
                     w: box.width, h: box.height)
    }
}

func plain(_ text: String) -> String {
    text.applyingTransform(StringTransform("Hant-Hans"), reverse: false) ?? text
}

if CommandLine.arguments.dropFirst().first == "--plain" {
    while let line = readLine(strippingNewline: true) {
        print(plain(line))
    }
    exit(0)
}

let encoder = JSONEncoder()
for path in CommandLine.arguments.dropFirst() {
    let data = (try? encoder.encode(lines(in: path))) ?? Data("[]".utf8)
    FileHandle.standardOutput.write(data)
    FileHandle.standardOutput.write(Data("\n".utf8))
}
