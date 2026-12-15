package engine

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"strings"
	"unicode"
)

const (
	maxLineBytes        = 2 << 20
	maxToolResultBytes  = 1 << 20
	maxArgsBytes        = 1 << 20
	maxCheckpointBytes  = 1 << 20
	checkpointVersion   = 1
	startMessageType    = "start"
	toolMessageType     = "tool"
	toolResultType      = "tool_result"
	checkpointType      = "checkpoint"
	checkpointAckType   = "checkpoint_ack"
	resultMessageType   = "result"
	errorMessageType    = "error"
	maxWireMessageError = 512
)

var errLineTooLong = errors.New("protocol line exceeds limit")

type wireError struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

func (e *wireError) validate() error {
	if e == nil {
		return NewError(CodeProtocol, "missing error payload")
	}
	if !errorCode.MatchString(e.Code) {
		return NewError(CodeProtocol, "invalid error code")
	}
	if len(e.Message) > maxWireMessageError || strings.ContainsFunc(e.Message, unicode.IsControl) {
		return NewError(CodeProtocol, "invalid error message")
	}
	return nil
}

// hostMessage is host -> runner. Strict decoding rejects any field that the
// protocol does not define, and validate rejects fields that are not valid for
// the declared operation.
type hostMessage struct {
	Type   string          `json:"type"`
	Start  *Start          `json:"start,omitempty"`
	Key    string          `json:"key,omitempty"`
	Result json.RawMessage `json:"result,omitempty"`
	Error  *wireError      `json:"error,omitempty"`
}

func (m *hostMessage) validate() error {
	switch m.Type {
	case startMessageType:
		if m.Start == nil {
			return NewError(CodeProtocol, "start message is missing start")
		}
		if m.Key != "" || len(m.Result) != 0 || m.Error != nil {
			return NewError(CodeProtocol, "start message has unexpected fields")
		}
	case toolResultType:
		if !stepKeyPattern.MatchString(m.Key) {
			return NewError(CodeProtocol, "invalid tool result key")
		}
		if m.Start != nil {
			return NewError(CodeProtocol, "tool result has unexpected start")
		}
		hasResult := len(m.Result) != 0
		hasError := m.Error != nil
		if hasResult == hasError {
			return NewError(CodeProtocol, "tool result must carry exactly one of result or error")
		}
		if hasResult && (!isJSONObject(m.Result) || len(m.Result) > maxToolResultBytes) {
			return NewError(CodeProtocol, "invalid tool result")
		}
		if hasError {
			if err := m.Error.validate(); err != nil {
				return err
			}
		}
	case checkpointAckType:
		if !stepKeyPattern.MatchString(m.Key) {
			return NewError(CodeProtocol, "invalid checkpoint ack key")
		}
		if m.Start != nil || len(m.Result) != 0 || m.Error != nil {
			return NewError(CodeProtocol, "checkpoint ack has unexpected fields")
		}
	default:
		return NewError(CodeProtocol, "unknown host operation")
	}
	return nil
}

// runnerMessage is runner -> host. It uses the same strict rules as
// hostMessage.
type runnerMessage struct {
	Type   string          `json:"type"`
	Key    string          `json:"key,omitempty"`
	Name   string          `json:"name,omitempty"`
	Args   json.RawMessage `json:"args,omitempty"`
	State  json.RawMessage `json:"state,omitempty"`
	Result json.RawMessage `json:"result,omitempty"`
	Error  *wireError      `json:"error,omitempty"`
}

func (m *runnerMessage) validate() error {
	switch m.Type {
	case toolMessageType:
		if !stepKeyPattern.MatchString(m.Key) || !stepKeyPattern.MatchString(m.Name) {
			return NewError(CodeProtocol, "invalid tool request key or name")
		}
		if !isJSONObject(m.Args) || len(m.Args) > maxArgsBytes {
			return NewError(CodeProtocol, "invalid tool arguments")
		}
		if m.State != nil || m.Result != nil || m.Error != nil {
			return NewError(CodeProtocol, "tool request has unexpected fields")
		}
	case checkpointType:
		if !stepKeyPattern.MatchString(m.Key) {
			return NewError(CodeProtocol, "invalid checkpoint key")
		}
		if !isJSONObject(m.State) || len(m.State) > maxCheckpointBytes {
			return NewError(CodeProtocol, "invalid checkpoint state")
		}
		if m.Name != "" || m.Args != nil || m.Result != nil || m.Error != nil {
			return NewError(CodeProtocol, "checkpoint has unexpected fields")
		}
	case resultMessageType:
		if !isJSONObject(m.Result) || len(m.Result) > maxToolResultBytes {
			return NewError(CodeProtocol, "invalid terminal result")
		}
		if m.Key != "" || m.Name != "" || m.Args != nil || m.State != nil || m.Error != nil {
			return NewError(CodeProtocol, "terminal result has unexpected fields")
		}
	case errorMessageType:
		if err := m.Error.validate(); err != nil {
			return err
		}
		if m.Key != "" || m.Name != "" || m.Args != nil || m.State != nil || len(m.Result) != 0 {
			return NewError(CodeProtocol, "terminal error has unexpected fields")
		}
	default:
		return NewError(CodeProtocol, "unknown runner operation")
	}
	return nil
}

func encodeWireError(err error) *wireError {
	if err == nil {
		return nil
	}
	code := codeOf(err)
	message := err.Error()
	var typed *Error
	if errors.As(err, &typed) && typed.Message != "" {
		message = typed.Message
	}
	return &wireError{Code: code, Message: safeMessage(message)}
}

// encodeHostWireError builds the error sent to the isolated runner. Raw
// dependency error text stays on the host: an untyped failure is reported with
// a fixed message so provider or broker details never cross the boundary.
func encodeHostWireError(err error) *wireError {
	if err == nil {
		return nil
	}
	message := "tool execution failed"
	var typed *Error
	if errors.As(err, &typed) && typed.Code != "" && strings.TrimSpace(typed.Message) != "" {
		message = typed.Message
	}
	return &wireError{Code: codeOf(err), Message: safeMessage(message)}
}

func newScanner(reader io.Reader) *bufio.Scanner {
	scanner := bufio.NewScanner(reader)
	scanner.Buffer(make([]byte, 4096), maxLineBytes)
	return scanner
}

func scanError(err error) error {
	if errors.Is(err, bufio.ErrTooLong) {
		return NewError(CodeProtocol, errLineTooLong.Error())
	}
	return NewError(CodeProtocol, "read protocol message: "+err.Error())
}

// decodeStrict decodes one JSON value and rejects unknown fields and trailing
// data.
func decodeStrict(data []byte, value any) error {
	if len(bytes.TrimSpace(data)) == 0 {
		return errors.New("empty message")
	}
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(value); err != nil {
		return err
	}
	var trailing any
	if err := decoder.Decode(&trailing); err != io.EOF {
		if err == nil {
			return errors.New("trailing data")
		}
		return err
	}
	return nil
}

func isJSONObject(raw []byte) bool {
	trimmed := bytes.TrimSpace(raw)
	return len(trimmed) >= 2 && trimmed[0] == '{' && trimmed[len(trimmed)-1] == '}' && json.Valid(trimmed)
}

func writeMessage(writer io.Writer, value any) error {
	data, err := json.Marshal(value)
	if err != nil {
		return NewError(CodeProtocol, "encode protocol message: "+err.Error())
	}
	if len(data)+1 > maxLineBytes {
		return NewError(CodeProtocol, "protocol message exceeds limit")
	}
	data = append(data, '\n')
	if _, err := writer.Write(data); err != nil {
		return NewError(CodeRunnerFailed, "write protocol message: "+err.Error())
	}
	return nil
}

func sendTerminalError(writer io.Writer, err error) {
	wire := encodeWireError(err)
	if wire == nil {
		return
	}
	_ = writeMessage(writer, runnerMessage{Type: errorMessageType, Error: wire})
}
