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
	"flag"
	"fmt"
	"os"
	"os/signal"
	"syscall"

	"github.com/danicat/ghostwriter/internal/mcpserver"
	"github.com/danicat/ghostwriter/internal/recorder"
	"github.com/danicat/ghostwriter/internal/story"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

func main() {
	dataDir := flag.String("data_dir", "", "Persistent plugin data directory (defaults to ~/.gemini/config/plugins/ghostwriter/data)")
	flag.Parse()

	st, err := story.NewStore(*dataDir)
	if err != nil {
		fmt.Fprintf(os.Stderr, "ghostwriter: failed to initialize story store: %v\n", err)
		os.Exit(1)
	}

	rec := recorder.NewManager()
	srv := mcpserver.New(st, rec)

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	if err := srv.MCP().Run(ctx, &mcp.StdioTransport{}); err != nil {
		fmt.Fprintf(os.Stderr, "ghostwriter: mcp server stopped with error: %v\n", err)
		os.Exit(1)
	}
}
