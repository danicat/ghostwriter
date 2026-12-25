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

package main

import (
	"context"
	"fmt"
	"os"

	"github.com/danicat/ghostwriter/internal/mcpserver"
	"github.com/danicat/ghostwriter/internal/recorder"
	"github.com/danicat/ghostwriter/internal/story"
	"github.com/danicat/mcp-app-kit/stdio"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

var version = "0.3.2"

func main() {
	rt, err := stdio.Parse(stdio.Config{
		Name:    "ghostwriter",
		Version: version,
	})
	if err != nil {
		fmt.Fprintf(os.Stderr, "ghostwriter: %v\n", err)
		os.Exit(1)
	}
	if rt.VersionOnly {
		os.Exit(0)
	}

	st, err := story.NewStore(rt.DataDir)
	if err != nil {
		rt.Logger.Error("failed to initialize story store", "error", err)
		os.Exit(1)
	}

	rec := recorder.NewManager()
	srv := mcpserver.New(st, rec)

	ctx, stop := stdio.SignalContext(context.Background())
	defer stop()

	if err := srv.MCP().Run(ctx, &mcp.StdioTransport{}); err != nil {
		rt.Logger.Error("mcp server stopped with error", "error", err)
		os.Exit(1)
	}
}
