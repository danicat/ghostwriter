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
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"sync"
	"syscall"
	"time"
)

// AudioDevice describes a selectable local microphone input device.
type AudioDevice struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	IsDefault bool   `json:"isDefault,omitempty"`
}

// Status describes the microphone recorder capability and active session.
type Status struct {
	Available   bool          `json:"available"`
	Backend     string        `json:"backend"`
	Detail      string        `json:"detail"`
	Recording   bool          `json:"recording"`
	ElapsedSec  float64       `json:"elapsedSec,omitempty"`
	OutputPath  string        `json:"outputPath,omitempty"`
	StoryDir    string        `json:"storyDir,omitempty"`
	Devices     []AudioDevice `json:"devices,omitempty"`
}

// Result is returned when a recording stops cleanly.
type Result struct {
	RelPath     string  `json:"relPath"`
	AbsPath     string  `json:"absPath"`
	MimeType    string  `json:"mimeType"`
	SizeBytes   int64   `json:"sizeBytes"`
	DurationSec float64 `json:"durationSec"`
}

// Manager coordinates a single active server-side microphone recording.
type Manager struct {
	mu          sync.Mutex
	cmd         *exec.Cmd
	doneCh      chan error
	stderr      *bytes.Buffer
	startedAt   time.Time
	outputPath  string
	relPath     string
	storyDir    string
	mimeType    string
	helperPath  string
	backendName string
}

// NewManager detects the best local recording backend (native macOS helper, ffmpeg, or sox).
func NewManager() *Manager {
	m := &Manager{}
	m.detectBackend()
	return m
}

func (m *Manager) detectBackend() {
	if runtime.GOOS == "darwin" {
		// 1. Check MCP_APP_KIT_COMPANIONS JSON map (set by @danicat/mcp-app-kit launcher).
		if raw := strings.TrimSpace(os.Getenv("MCP_APP_KIT_COMPANIONS")); raw != "" {
			var companions map[string]string
			if err := json.Unmarshal([]byte(raw), &companions); err == nil {
				if p := strings.TrimSpace(companions["ghostwriter-rec"]); p != "" {
					if info, err := os.Stat(p); err == nil && !info.IsDir() {
						m.helperPath = p
						m.backendName = "avfoundation"
						return
					}
				}
			}
		}
		// 2. Check sibling ghostwriter-rec native helper (local dev builds in PLUGIN_ROOT/bin).
		if exe, err := os.Executable(); err == nil {
			candidate := filepath.Join(filepath.Dir(exe), "ghostwriter-rec")
			if info, err := os.Stat(candidate); err == nil && !info.IsDir() {
				m.helperPath = candidate
				m.backendName = "avfoundation"
				return
			}
		}
		if p, err := exec.LookPath("ghostwriter-rec"); err == nil {
			m.helperPath = p
			m.backendName = "avfoundation"
			return
		}
	}
	// Check ffmpeg.
	if p, err := exec.LookPath("ffmpeg"); err == nil {
		m.helperPath = p
		m.backendName = "ffmpeg"
		return
	}
	// Check sox/rec.
	if p, err := exec.LookPath("rec"); err == nil {
		m.helperPath = p
		m.backendName = "sox"
		return
	}
}

func (m *Manager) statusSnapshot() (st Status, backend, helper string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.backendName == "" {
		m.detectBackend()
	}

	st = Status{
		Available: m.backendName != "",
		Backend:   m.backendName,
		Recording: m.cmd != nil,
	}
	helper = m.helperPath
	backend = m.backendName
	switch m.backendName {
	case "avfoundation":
		st.Detail = "Native macOS AVFoundation microphone recorder ready."
	case "ffmpeg":
		st.Detail = "Local ffmpeg microphone recorder ready."
	case "sox":
		st.Detail = "Local SoX microphone recorder ready."
	default:
		st.Backend = "none"
		st.Detail = "No local audio recorder found. Run scripts/install.sh on macOS to compile ghostwriter-rec, or install ffmpeg."
	}
	if m.cmd != nil {
		st.ElapsedSec = time.Since(m.startedAt).Seconds()
		st.OutputPath = m.outputPath
		st.StoryDir = m.storyDir
	}
	return st, backend, helper
}

// BasicStatus reports backend availability and active recording state without
// spawning a subprocess to enumerate microphone devices.
func (m *Manager) BasicStatus() Status {
	st, _, _ := m.statusSnapshot()
	return st
}

// Status reports backend availability, active recording state, and selectable
// microphone input devices.
func (m *Manager) Status() Status {
	st, backend, helper := m.statusSnapshot()
	st.Devices = listBackendDevices(backend, helper)
	return st
}

var ffmpegAVFLine = regexp.MustCompile(`\[(\d+)\]\s+(.+)$`)

func listBackendDevices(backend, helper string) []AudioDevice {
	if helper == "" {
		return nil
	}
	switch backend {
	case "avfoundation":
		out, err := exec.Command(helper, "--list-devices").Output()
		if err != nil {
			return nil
		}
		var devices []AudioDevice
		if err := json.Unmarshal(bytes.TrimSpace(out), &devices); err != nil {
			return nil
		}
		return devices
	case "ffmpeg":
		if runtime.GOOS != "darwin" {
			return nil
		}
		// ffmpeg prints avfoundation device listings to stderr and exits non-zero.
		out, _ := exec.Command(helper, "-f", "avfoundation", "-list_devices", "true", "-i", "").CombinedOutput()
		var devices []AudioDevice
		inAudio := false
		for _, line := range strings.Split(string(out), "\n") {
			if strings.Contains(line, "AVFoundation audio devices:") {
				inAudio = true
				continue
			}
			if inAudio && strings.Contains(line, "AVFoundation") && strings.Contains(line, "devices:") {
				break
			}
			if !inAudio {
				continue
			}
			if m := ffmpegAVFLine.FindStringSubmatch(strings.TrimSpace(line)); len(m) == 3 {
				devices = append(devices, AudioDevice{
					ID:        m[1],
					Name:      strings.TrimSpace(m[2]),
					IsDefault: len(devices) == 0,
				})
			}
		}
		return devices
	default:
		return nil
	}
}

// Start begins recording microphone audio into <storyDir>/assets/.
// If deviceID is empty, the system default microphone is used.
func (m *Manager) Start(storyDir, deviceID string) error {
	m.mu.Lock()
	defer m.mu.Unlock()

	if m.cmd != nil {
		return errors.New("a voice recording is already in progress")
	}
	if m.backendName == "" {
		m.detectBackend()
	}
	if m.backendName == "" {
		return errors.New("no local microphone recorder found (compile ghostwriter-rec or install ffmpeg)")
	}

	assetsDir := filepath.Join(storyDir, "assets")
	if err := os.MkdirAll(assetsDir, 0o755); err != nil {
		return fmt.Errorf("create assets directory: %w", err)
	}

	ts := time.Now().Format("20060102-150405")
	deviceID = strings.TrimSpace(deviceID)
	var ext, mimeType string
	var cmd *exec.Cmd

	switch m.backendName {
	case "avfoundation":
		ext = ".m4a"
		mimeType = "audio/mp4"
		rel := filepath.Join("assets", "voice-"+ts+ext)
		abs := filepath.Join(storyDir, rel)
		if deviceID != "" {
			cmd = exec.Command(m.helperPath, "--device", deviceID, abs)
		} else {
			cmd = exec.Command(m.helperPath, abs)
		}
		m.relPath = rel
		m.outputPath = abs
	case "ffmpeg":
		ext = ".m4a"
		mimeType = "audio/mp4"
		rel := filepath.Join("assets", "voice-"+ts+ext)
		abs := filepath.Join(storyDir, rel)
		if runtime.GOOS == "darwin" {
			inputIdx := ":0"
			if deviceID != "" {
				inputIdx = ":" + deviceID
			}
			cmd = exec.Command(m.helperPath, "-y", "-f", "avfoundation", "-i", inputIdx, "-c:a", "aac", "-b:a", "128k", abs)
		} else {
			inputName := "default"
			if deviceID != "" {
				inputName = deviceID
			}
			cmd = exec.Command(m.helperPath, "-y", "-f", "pulse", "-i", inputName, "-c:a", "aac", "-b:a", "128k", abs)
		}
		m.relPath = rel
		m.outputPath = abs
	case "sox":
		ext = ".wav"
		mimeType = "audio/wav"
		rel := filepath.Join("assets", "voice-"+ts+ext)
		abs := filepath.Join(storyDir, rel)
		cmd = exec.Command(m.helperPath, "-q", "-c", "1", "-r", "44100", abs)
		m.relPath = rel
		m.outputPath = abs
	}

	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	if err := cmd.Start(); err != nil {
		return fmt.Errorf("start %s recorder: %w", m.backendName, err)
	}

	// Give the process a brief moment to fail fast if mic permission is denied.
	doneCh := make(chan error, 1)
	go func() { doneCh <- cmd.Wait() }()

	select {
	case err := <-doneCh:
		msg := stderr.String()
		if msg == "" && err != nil {
			msg = err.Error()
		}
		return fmt.Errorf("microphone recorder exited immediately: %s", msg)
	case <-time.After(250 * time.Millisecond):
		// Still running: recording is live.
	}

	m.cmd = cmd
	m.doneCh = doneCh
	m.stderr = &stderr
	m.startedAt = time.Now()
	m.storyDir = storyDir
	m.mimeType = mimeType

	return nil
}

// Stop signals the active recorder to finish and flush the audio file.
func (m *Manager) Stop() (*Result, error) {
	m.mu.Lock()
	if m.cmd == nil {
		m.mu.Unlock()
		return nil, errors.New("no voice recording is currently active")
	}
	cmd := m.cmd
	doneCh := m.doneCh
	startedAt := m.startedAt
	relPath := m.relPath
	absPath := m.outputPath
	mimeType := m.mimeType
	stderrBuf := m.stderr

	m.cmd = nil
	m.doneCh = nil
	m.stderr = nil
	m.outputPath = ""
	m.relPath = ""
	m.storyDir = ""
	m.mu.Unlock()

	if cmd.Process != nil {
		_ = cmd.Process.Signal(syscall.SIGINT)
	}

	// Wait up to 4 seconds for the recorder process to flush and exit cleanly.
	select {
	case <-doneCh:
	case <-time.After(4 * time.Second):
		if cmd.Process != nil {
			_ = cmd.Process.Kill()
		}
		<-doneCh
	}

	info, statErr := os.Stat(absPath)
	if statErr != nil || info.Size() == 0 {
		errMsg := ""
		if stderrBuf != nil {
			errMsg = stderrBuf.String()
		}
		return nil, fmt.Errorf("recording did not produce an audio file (%s): %v %s", absPath, statErr, errMsg)
	}

	return &Result{
		RelPath:     relPath,
		AbsPath:     absPath,
		MimeType:    mimeType,
		SizeBytes:   info.Size(),
		DurationSec: time.Since(startedAt).Seconds(),
	}, nil
}
