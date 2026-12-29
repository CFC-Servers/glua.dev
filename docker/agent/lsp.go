package main

import (
	"bufio"
	"context"
	"fmt"
	"io"
	"log"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"time"

	"github.com/gorilla/websocket"
)

const (
	lspWorkspace   = "/home/steam/gmodserver/glua-dev-workspace"
	lspMaxMessage  = 1 << 20
	lspPingEvery   = 25 * time.Second
	lspReadTimeout = 75 * time.Second
)

func runLspBridge(ctx context.Context) {
	bin := os.Getenv("LSP_BIN")
	if bin == "" {
		log.Println("LSP_BIN unset, editor language features disabled")
		return
	}

	logs := &failureThrottle{}

	for ctx.Err() == nil {
		if err := runLspConnection(ctx, bin); err != nil {
			logs.failure(err)
		} else {
			logs.succeeded()
		}

		select {
		case <-ctx.Done():
		case <-time.After(5 * time.Second):
		}
	}
}

type failureThrottle struct {
	failures int
	lastLog  time.Time
}

func (t *failureThrottle) failure(err error) {
	t.failures++

	if t.failures == 1 || time.Since(t.lastLog) >= time.Minute {
		log.Printf("LSP connection failed (%d attempts): %v", t.failures, err)
		t.lastLog = time.Now()
	}
}

func (t *failureThrottle) succeeded() {
	t.failures = 0
}

func runLspConnection(ctx context.Context, bin string) error {
	if err := os.MkdirAll(lspWorkspace, 0o755); err != nil {
		return err
	}

	conn, err := dialWorkerSocket(ctx, "/ws/lsp-agent")
	if err != nil {
		return err
	}
	defer conn.Close()

	// pongs reset this deadline
	conn.SetReadDeadline(time.Now().Add(lspReadTimeout))
	conn.SetPongHandler(func(string) error {
		return conn.SetReadDeadline(time.Now().Add(lspReadTimeout))
	})

	pingCtx, stopPings := context.WithCancel(ctx)
	defer stopPings()
	go sendPings(pingCtx, conn)

	// only browsers send messages, so sessions without an editor never start the language server
	_, firstMessage, err := conn.ReadMessage()
	if err != nil {
		return err
	}

	cmd := exec.CommandContext(ctx, bin, strings.Fields(os.Getenv("LSP_ARGS"))...)
	cmd.Dir = lspWorkspace
	cmd.Stderr = os.Stderr

	stdin, err := cmd.StdinPipe()
	if err != nil {
		return err
	}

	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}

	if err := cmd.Start(); err != nil {
		return err
	}

	pumpDone := make(chan error, 2)
	go func() { pumpDone <- wsToLsp(conn, stdin, firstMessage) }()
	go func() { pumpDone <- lspToWs(stdout, conn) }()

	pumpErr := <-pumpDone
	cmd.Process.Kill()
	conn.Close()

	<-pumpDone
	cmd.Wait()

	if ctx.Err() != nil {
		return nil
	}

	if pumpErr != nil {
		log.Printf("LSP connection ended: %v", pumpErr)
	}

	return pumpErr
}

func sendPings(ctx context.Context, conn *websocket.Conn) {
	ticker := time.NewTicker(lspPingEvery)
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			conn.WriteControl(websocket.PingMessage, nil, time.Now().Add(5*time.Second))
		}
	}
}

func wsToLsp(conn *websocket.Conn, stdin io.Writer, firstMessage []byte) error {
	message := firstMessage

	for {
		if _, err := fmt.Fprintf(stdin, "Content-Length: %d\r\n\r\n%s", len(message), message); err != nil {
			return err
		}

		var err error
		if _, message, err = conn.ReadMessage(); err != nil {
			return err
		}
	}
}

func lspToWs(stdout io.Reader, conn *websocket.Conn) error {
	reader := bufio.NewReader(stdout)

	for {
		body, err := readLspMessage(reader)
		if err != nil {
			return err
		}

		conn.SetWriteDeadline(time.Now().Add(10 * time.Second))
		if err := conn.WriteMessage(websocket.TextMessage, body); err != nil {
			return err
		}
	}
}

func readLspMessage(reader *bufio.Reader) ([]byte, error) {
	contentLength := -1

	for {
		line, err := reader.ReadString('\n')
		if err != nil {
			return nil, err
		}

		line = strings.TrimSpace(line)
		if line == "" {
			break
		}

		if name, value, found := strings.Cut(line, ":"); found && strings.EqualFold(strings.TrimSpace(name), "Content-Length") {
			length, err := strconv.Atoi(strings.TrimSpace(value))
			if err != nil {
				return nil, fmt.Errorf("bad Content-Length %q: %w", value, err)
			}
			contentLength = length
		}
	}

	if contentLength < 0 || contentLength > lspMaxMessage {
		return nil, fmt.Errorf("LSP message with unacceptable Content-Length %d", contentLength)
	}

	body := make([]byte, contentLength)
	if _, err := io.ReadFull(reader, body); err != nil {
		return nil, err
	}

	return body, nil
}
