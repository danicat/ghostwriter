// Copyright 2026 Daniela Petruzalek
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import AVFoundation
import Foundation

// Native macOS AVFoundation microphone recorder for Ghostwriter.
// Usage:
//   ghostwriter-rec --list-devices
//   ghostwriter-rec [--device <uniqueID>] <output-path.m4a>
// Stops cleanly on SIGINT or SIGTERM and flushes the recorded file.

struct DeviceEntry: Encodable {
    let id: String
    let name: String
    let isDefault: Bool
}

func discoverAudioDevices() -> [AVCaptureDevice] {
    let deviceTypes: [AVCaptureDevice.DeviceType]
    if #available(macOS 14.0, *) {
        deviceTypes = [.microphone, .external]
    } else {
        deviceTypes = [.builtInMicrophone, .externalUnknown]
    }
    let discovery = AVCaptureDevice.DiscoverySession(
        deviceTypes: deviceTypes,
        mediaType: .audio,
        position: .unspecified
    )
    return discovery.devices
}

let args = Array(CommandLine.arguments.dropFirst())
if args.contains("--list-devices") {
    let defaultID = AVCaptureDevice.default(for: .audio)?.uniqueID
    let entries = discoverAudioDevices().map { dev in
        DeviceEntry(
            id: dev.uniqueID,
            name: dev.localizedName,
            isDefault: dev.uniqueID == defaultID
        )
    }
    let encoder = JSONEncoder()
    if let data = try? encoder.encode(entries), let text = String(data: data, encoding: .utf8) {
        print(text)
    } else {
        print("[]")
    }
    exit(0)
}

var requestedDeviceID: String? = nil
var outputPath: String? = nil

var i = 0
while i < args.count {
    if args[i] == "--device" {
        guard i + 1 < args.count else {
            fputs("Missing value for --device\n", stderr)
            exit(2)
        }
        requestedDeviceID = args[i + 1]
        i += 2
    } else if outputPath == nil {
        outputPath = args[i]
        i += 1
    } else {
        i += 1
    }
}

guard let resolvedOutputPath = outputPath, !resolvedOutputPath.isEmpty else {
    fputs("Usage: ghostwriter-rec [--device <uniqueID>] <output-path.m4a>\n", stderr)
    exit(2)
}

let outputURL = URL(fileURLWithPath: resolvedOutputPath)

let authStatus = AVCaptureDevice.authorizationStatus(for: .audio)
if authStatus == .denied || authStatus == .restricted {
    fputs("Microphone access denied by macOS. Enable microphone permission for Antigravity or Terminal in System Settings > Privacy & Security > Microphone.\n", stderr)
    exit(3)
}

if authStatus == .notDetermined {
    let sem = DispatchSemaphore(value: 0)
    var granted = false
    AVCaptureDevice.requestAccess(for: .audio) { ok in
        granted = ok
        sem.signal()
    }
    sem.wait()
    if !granted {
        fputs("Microphone access was not granted by the user.\n", stderr)
        exit(3)
    }
}

let selectedDevice: AVCaptureDevice
if let wantedID = requestedDeviceID, !wantedID.isEmpty {
    guard let matched = AVCaptureDevice(uniqueID: wantedID) else {
        fputs("Selected microphone device not found (id: \(wantedID)). Open Ghostwriter Settings to pick an available microphone.\n", stderr)
        exit(4)
    }
    selectedDevice = matched
} else {
    guard let def = AVCaptureDevice.default(for: .audio) else {
        fputs("No default audio input device found.\n", stderr)
        exit(4)
    }
    selectedDevice = def
}

let session = AVCaptureSession()
let input: AVCaptureDeviceInput
do {
    input = try AVCaptureDeviceInput(device: selectedDevice)
} catch {
    fputs("Failed to open microphone '\(selectedDevice.localizedName)': \(error.localizedDescription)\n", stderr)
    exit(4)
}

guard session.canAddInput(input) else {
    fputs("Cannot attach microphone '\(selectedDevice.localizedName)' to capture session.\n", stderr)
    exit(4)
}
session.addInput(input)

let audioOutput = AVCaptureAudioFileOutput()
guard session.canAddOutput(audioOutput) else {
    fputs("Cannot initialize audio file output.\n", stderr)
    exit(5)
}
session.addOutput(audioOutput)

class RecordingDelegate: NSObject, AVCaptureFileOutputRecordingDelegate {
    let session: AVCaptureSession
    let path: String

    init(session: AVCaptureSession, path: String) {
        self.session = session
        self.path = path
    }

    func fileOutput(
        _ output: AVCaptureFileOutput,
        didFinishRecordingTo outputFileURL: URL,
        from connections: [AVCaptureConnection],
        error: Error?
    ) {
        session.stopRunning()
        if let err = error as NSError?, err.code != noErr {
            // Check whether the file was still finalized cleanly (AVCapture returns an error code on normal stop in some OS builds only if interrupted).
            if !FileManager.default.fileExists(atPath: path) {
                fputs("Recording failed: \(err.localizedDescription)\n", stderr)
                exit(6)
            }
        }
        fputs("SAVED \(path)\n", stdout)
        fflush(stdout)
        exit(0)
    }
}

let delegate = RecordingDelegate(session: session, path: resolvedOutputPath)

// Remove any pre-existing file at the target path so AVCaptureAudioFileOutput never fails with file-exists.
try? FileManager.default.removeItem(at: outputURL)

session.startRunning()
audioOutput.startRecording(to: outputURL, outputFileType: .m4a, recordingDelegate: delegate)

fputs("RECORDING \(resolvedOutputPath) (\(selectedDevice.localizedName))\n", stdout)
fflush(stdout)

signal(SIGINT, SIG_IGN)
signal(SIGTERM, SIG_IGN)

let stopQueue = DispatchQueue(label: "ghostwriter.rec.stop")
let sigIntSrc = DispatchSource.makeSignalSource(signal: SIGINT, queue: stopQueue)
let sigTermSrc = DispatchSource.makeSignalSource(signal: SIGTERM, queue: stopQueue)

var stopping = false
func finishRecording() {
    if stopping { return }
    stopping = true
    audioOutput.stopRecording()
}

sigIntSrc.setEventHandler { finishRecording() }
sigTermSrc.setEventHandler { finishRecording() }
sigIntSrc.resume()
sigTermSrc.resume()

dispatchMain()
