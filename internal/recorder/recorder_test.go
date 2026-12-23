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

package recorder

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func TestMissingRecorderReturnsActionableInstallError(t *testing.T) {
	t.Setenv("PATH", t.TempDir())

	m := NewManager()
	st := m.BasicStatus()
	if st.Available || st.Backend != "none" {
		t.Fatalf("BasicStatus() = %+v, want Available=false Backend=none", st)
	}
	if !strings.Contains(st.Detail, "ffmpeg") {
		t.Fatalf("Detail = %q, want actionable ffmpeg install guidance", st.Detail)
	}
	if runtime.GOOS == "darwin" && !strings.Contains(st.Detail, "brew install ffmpeg") {
		t.Fatalf("darwin Detail = %q, want brew install ffmpeg hint", st.Detail)
	}

	err := m.Start(t.TempDir(), "")
	if err == nil || !strings.Contains(err.Error(), "ffmpeg") {
		t.Fatalf("Start() error = %v, want actionable ffmpeg error", err)
	}
}

func TestParseFFmpegAVFoundationDevices(t *testing.T) {
	sample := `
[AVFoundation indev @ 0x1] AVFoundation video devices:
[AVFoundation indev @ 0x1] [0] FaceTime HD Camera
[AVFoundation indev @ 0x1] AVFoundation audio devices:
[AVFoundation indev @ 0x1] [0] MacBook Pro Microphone
[AVFoundation indev @ 0x1] [1] USB Studio Mic
`
	devices := parseFFmpegAVFoundationDevices(sample)
	if len(devices) != 2 {
		t.Fatalf("len(devices) = %d, want 2 (%+v)", len(devices), devices)
	}
	if devices[0].ID != "0" || devices[0].Name != "MacBook Pro Microphone" || !devices[0].IsDefault {
		t.Fatalf("devices[0] = %+v, want default MacBook Pro Microphone", devices[0])
	}
	if devices[1].ID != "1" || devices[1].Name != "USB Studio Mic" || devices[1].IsDefault {
		t.Fatalf("devices[1] = %+v, want non-default USB Studio Mic", devices[1])
	}
}

func TestFFmpegStartStopLifecycle(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("POSIX shell stub test runs on Unix")
	}

	binDir := t.TempDir()
	fakeFFmpeg := filepath.Join(binDir, "ffmpeg")
	script := `#!/bin/sh
if [ "$3" = "-list_devices" ]; then
  echo "[AVFoundation indev @ 0x1] AVFoundation audio devices:" >&2
  echo "[AVFoundation indev @ 0x1] [0] Test Studio Mic" >&2
  exit 1
fi
for last; do :; done
trap 'printf "fake-m4a-audio" > "$last"; exit 0' INT TERM
while true; do sleep 1; done
`
	if err := os.WriteFile(fakeFFmpeg, []byte(script), 0o755); err != nil {
		t.Fatalf("write fake ffmpeg: %v", err)
	}
	t.Setenv("PATH", binDir+":/usr/bin:/bin")

	m := NewManager()
	st := m.Status()
	if !st.Available || st.Backend != "ffmpeg" {
		t.Fatalf("Status() = %+v, want Available=true Backend=ffmpeg", st)
	}
	if runtime.GOOS == "darwin" && (len(st.Devices) != 1 || st.Devices[0].Name != "Test Studio Mic") {
		t.Fatalf("Status().Devices = %+v, want [Test Studio Mic]", st.Devices)
	}

	storyDir := t.TempDir()
	if err := m.Start(storyDir, "0"); err != nil {
		t.Fatalf("Start() error = %v", err)
	}
	res, err := m.Stop()
	if err != nil {
		t.Fatalf("Stop() error = %v", err)
	}
	if res.SizeBytes == 0 || !strings.HasSuffix(res.RelPath, ".m4a") || res.MimeType != "audio/mp4" {
		t.Fatalf("Stop() result = %+v, want non-empty .m4a audio/mp4", res)
	}
}
