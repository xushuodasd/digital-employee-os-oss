package store

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"
)

func TestPersonalAppRecordJSONStorageBoundary(t *testing.T) {
	for _, tc := range []struct {
		name string
		raw  json.RawMessage
		want error
	}{
		{name: "zero byte in a string", raw: json.RawMessage(`{"name":"\u0000"}`), want: ErrValidation},
		{name: "zero byte in an object key", raw: json.RawMessage(`{"\u0000":true}`), want: ErrValidation},
		{name: "missing low surrogate", raw: json.RawMessage(`"\uD83D"`), want: ErrValidation},
		{name: "unexpected low surrogate", raw: json.RawMessage(`"\uDE80"`), want: ErrValidation},
		{name: "invalid UTF-8", raw: json.RawMessage{'"', 0xff, '"'}, want: ErrValidation},
		{name: "out of range integer", raw: json.RawMessage(`1e131072`), want: ErrValidation},
		{name: "out of range fractional scale", raw: json.RawMessage(`1e-16384`), want: ErrValidation},
		{name: "out of range exponent in duplicate field", raw: json.RawMessage(`{"count":1e1000000,"count":0}`), want: ErrValidation},
		{name: "too deeply nested", raw: json.RawMessage(strings.Repeat("[", 129) + "0" + strings.Repeat("]", 129)), want: ErrValidation},
		{name: "paired surrogate", raw: json.RawMessage(`"\uD83D\uDE80"`)},
		{name: "escaped backslash", raw: json.RawMessage(`"\\u0000"`)},
		{name: "nested null", raw: json.RawMessage(`{"records":[null,1,"name"]}`)},
		{name: "keeps exact non-floating-point decimal", raw: json.RawMessage(`9007199254740993.123`)},
		{name: "fractional scale boundary", raw: json.RawMessage(`1e-16383`)},
		{name: "positive exponent applied to leading zeroes", raw: json.RawMessage(`0.0001e30003`)},
		{name: "numeric expansion beyond record capacity", raw: json.RawMessage(`[1e40000,1e40000]`), want: ErrPayloadTooLarge},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if err := validatePersonalAppRecordData(tc.raw); !errors.Is(err, tc.want) {
				t.Errorf("validation error = %v, want %v", err, tc.want)
			}
		})
	}
}
