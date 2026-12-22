import Vision
import CoreImage
import AppKit
// usage: liftmask in.jpg out.png  -- white = foreground instances (all), black = background
let args = CommandLine.arguments
let url = URL(fileURLWithPath: args[1])
let handler = VNImageRequestHandler(url: url)
let req = VNGenerateForegroundInstanceMaskRequest()
try handler.perform([req])
guard let obs = req.results?.first else { print("no subject"); exit(1) }
print("instances:", obs.allInstances.count)
let mask = try obs.generateScaledMaskForImage(forInstances: obs.allInstances, from: handler)
let ci = CIImage(cvPixelBuffer: mask)
let ctx = CIContext()
let cs = CGColorSpaceCreateDeviceGray()
try ctx.writePNGRepresentation(of: ci, to: URL(fileURLWithPath: args[2]), format: .L8, colorSpace: cs)
