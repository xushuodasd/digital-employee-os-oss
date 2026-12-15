package engine

import (
	"bufio"
	"context"
	"encoding/json"
	"io"
)

// Serve executes one isolated runner attempt. It reads exactly one start
// message, performs the bounded skill sequence, requests tools and checkpoints
// from the host, and emits one terminal result or error. It never opens a
// network connection and never reads credentials.
func Serve(ctx context.Context, in io.Reader, out io.Writer) error {
	conn := &runnerConn{ctx: ctx, scanner: newScanner(in), out: out}
	message, err := conn.readHost()
	if err != nil {
		sendTerminalError(out, err)
		return err
	}
	if message.Type != startMessageType {
		err := NewError(CodeProtocol, "first message must be start")
		sendTerminalError(out, err)
		return err
	}
	start, steps, err := prepareStart(*message.Start)
	if err != nil {
		sendTerminalError(out, err)
		return err
	}
	result, err := conn.run(start, steps)
	if err != nil {
		sendTerminalError(out, err)
		return err
	}
	return conn.send(runnerMessage{Type: resultMessageType, Result: result})
}

type runnerConn struct {
	ctx     context.Context
	scanner *bufio.Scanner
	out     io.Writer
}

func (conn *runnerConn) send(message runnerMessage) error {
	return writeMessage(conn.out, message)
}

func (conn *runnerConn) readHost() (hostMessage, error) {
	if !conn.scanner.Scan() {
		if err := conn.scanner.Err(); err != nil {
			return hostMessage{}, scanError(err)
		}
		if err := conn.ctx.Err(); err != nil {
			return hostMessage{}, contextError(err)
		}
		return hostMessage{}, NewError(CodeProtocol, "host closed the protocol channel")
	}
	var message hostMessage
	if err := decodeStrict(conn.scanner.Bytes(), &message); err != nil {
		return hostMessage{}, NewError(CodeProtocol, "invalid host message: "+safeMessage(err.Error()))
	}
	if err := message.validate(); err != nil {
		return hostMessage{}, err
	}
	return message, nil
}

func (conn *runnerConn) run(start Start, steps []step) (json.RawMessage, error) {
	state, err := parseCheckpoint(start.Checkpoint, start.Skill, steps)
	if err != nil {
		return nil, err
	}
	current := &runState{
		Source:         state.Source,
		Markdown:       state.Markdown,
		Path:           state.Path,
		DeliveryStatus: state.DeliveryStatus,
	}
	completed := len(state.Completed)
	for _, next := range steps[completed:] {
		if err := conn.ctx.Err(); err != nil {
			return nil, contextError(err)
		}
		if err := next.run(conn, &start.Spec, current); err != nil {
			return nil, err
		}
		completed++
		checkpoint := checkpointFor(start.Skill, steps, completed, current)
		if err := conn.checkpoint(next.key, checkpoint); err != nil {
			return nil, err
		}
	}
	if !validPath(current.Path) {
		return nil, NewError(CodeRunnerFailed, "run completed without a valid output path")
	}
	status := current.DeliveryStatus
	if status == "" {
		status = "skipped"
	}
	if !validStatus(status) {
		return nil, NewError(CodeRunnerFailed, "run completed with an invalid delivery status")
	}
	result, err := json.Marshal(Result{Path: current.Path, DeliveryStatus: status})
	if err != nil {
		return nil, NewError(CodeRunnerFailed, "encode run result")
	}
	return result, nil
}

func (conn *runnerConn) tool(key, name string, args any) (json.RawMessage, error) {
	raw, err := json.Marshal(args)
	if err != nil {
		return nil, NewError(CodeRunnerFailed, "encode tool arguments")
	}
	if !isJSONObject(raw) || len(raw) > maxArgsBytes {
		return nil, NewError(CodeRunnerFailed, "tool arguments exceed limit")
	}
	if err := conn.send(runnerMessage{Type: toolMessageType, Key: key, Name: name, Args: raw}); err != nil {
		return nil, err
	}
	message, err := conn.readHost()
	if err != nil {
		return nil, err
	}
	if message.Type != toolResultType || message.Key != key {
		return nil, NewError(CodeProtocol, "host returned an unexpected tool response for "+key)
	}
	if message.Error != nil {
		return nil, &Error{Code: message.Error.Code, Message: message.Error.Message}
	}
	return append(json.RawMessage(nil), message.Result...), nil
}

func (conn *runnerConn) checkpoint(key string, state checkpointState) error {
	raw, err := json.Marshal(state)
	if err != nil {
		return NewError(CodeRunnerFailed, "encode checkpoint")
	}
	if len(raw) > maxCheckpointBytes {
		return NewError(CodeRunnerFailed, "checkpoint exceeds limit")
	}
	if err := conn.send(runnerMessage{Type: checkpointType, Key: key, State: raw}); err != nil {
		return err
	}
	message, err := conn.readHost()
	if err != nil {
		return err
	}
	if message.Type != checkpointAckType || message.Key != key {
		return NewError(CodeProtocol, "host did not acknowledge checkpoint "+key)
	}
	return nil
}
