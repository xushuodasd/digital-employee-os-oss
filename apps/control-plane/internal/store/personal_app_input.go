package store

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/deos/control-plane/internal/domain"
)

const (
	personalAppJSONMaxDepth       = 128
	postgresNumericIntegerDigits  = 131072
	postgresNumericFractionDigits = 16383
)

func validatePersonalAppRecordData(data json.RawMessage) error {
	if len(data) > domain.PersonalAppRecordMaxBytes {
		return ErrPayloadTooLarge
	}
	if !utf8.Valid(data) || !json.Valid(data) || bytes.Equal(bytes.TrimSpace(data), []byte("null")) ||
		!validPersonalAppJSONEscapes(data) {
		return ErrValidation
	}

	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.UseNumber()
	depth := 0
	expandedBytes := len(data)
	for {
		token, err := decoder.Token()
		if errors.Is(err, io.EOF) {
			return nil
		}
		if err != nil {
			return ErrValidation
		}
		switch value := token.(type) {
		case json.Delim:
			switch value {
			case '{', '[':
				depth++
				if depth > personalAppJSONMaxDepth {
					return ErrValidation
				}
			case '}', ']':
				depth--
			}
		case json.Number:
			width, valid := personalAppJSONNumberBytes(string(value))
			if !valid {
				return ErrValidation
			}
			// JSONB emits decimal notation, which can dwarf a compact exponent.
			expandedBytes += max(0, width-len(value))
			if expandedBytes > domain.PersonalAppRecordMaxBytes {
				return ErrPayloadTooLarge
			}
		}
	}
}

// Go accepts escaped NUL and substitutes broken surrogate pairs when decoding a
// string. Inspect escapes in the already validated JSON so both stores reject
// text PostgreSQL cannot represent, without changing valid text.
func validPersonalAppJSONEscapes(data []byte) bool {
	for index := 0; index < len(data); index++ {
		if data[index] != '\\' {
			continue
		}
		index++
		if data[index] != 'u' {
			continue
		}
		code, _ := strconv.ParseUint(string(data[index+1:index+5]), 16, 16)
		index += 4
		switch {
		case code == 0, code >= 0xdc00 && code <= 0xdfff:
			return false
		case code >= 0xd800 && code <= 0xdbff:
			if index+6 >= len(data) || data[index+1] != '\\' || data[index+2] != 'u' {
				return false
			}
			low, _ := strconv.ParseUint(string(data[index+3:index+7]), 16, 16)
			if low < 0xdc00 || low > 0xdfff {
				return false
			}
			index += 6
		}
	}
	return true
}

func personalAppJSONNumberBytes(number string) (int, bool) {
	mantissa := strings.TrimPrefix(number, "-")
	var exponent int64
	if index := strings.IndexAny(mantissa, "Ee"); index >= 0 {
		var err error
		exponent, err = strconv.ParseInt(mantissa[index+1:], 10, 32)
		if err != nil {
			return 0, false
		}
		mantissa = mantissa[:index]
	}
	whole, fraction, _ := strings.Cut(mantissa, ".")
	digits := whole + fraction
	leadingZeros := len(digits) - len(strings.TrimLeft(digits, "0"))
	fractionDigits := max(0, int64(len(fraction))-exponent)
	integerDigits := max(1, int64(len(whole)-leadingZeros)+exponent)
	if fractionDigits > postgresNumericFractionDigits || integerDigits > postgresNumericIntegerDigits {
		return 0, false
	}
	if leadingZeros == len(digits) {
		integerDigits = 1
	}
	width := int(integerDigits + fractionDigits)
	if fractionDigits > 0 {
		width++
	}
	if strings.HasPrefix(number, "-") {
		width++
	}
	return width, true
}
