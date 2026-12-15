package engine

import (
	"encoding/csv"
	"errors"
	"fmt"
	"io"
	"strings"
)

// summarizeCSV produces a deterministic, bounded Markdown summary without a
// model. It reports at least rows and columns and per-column non-empty counts.
func summarizeCSV(content string) (string, error) {
	if len(content) > maxSourceBytes {
		return "", NewError(CodeInvalidRequest, "CSV input exceeds limit")
	}
	reader := csv.NewReader(strings.NewReader(content))
	reader.ReuseRecord = false
	reader.FieldsPerRecord = 0

	header, err := reader.Read()
	if errors.Is(err, io.EOF) {
		return "# CSV Summary\n\n- Rows: 0\n- Columns: 0\n", nil
	}
	if err != nil {
		return "", NewError(CodeInvalidRequest, "invalid CSV input: "+safeMessage(err.Error()))
	}
	if len(header) > maxCSVColumns {
		return "", NewError(CodeInvalidRequest, "CSV has too many columns")
	}

	rows := 0
	nonEmpty := make([]int, len(header))
	for {
		record, err := reader.Read()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return "", NewError(CodeInvalidRequest, "invalid CSV input: "+safeMessage(err.Error()))
		}
		if len(record) != len(header) {
			return "", NewError(CodeInvalidRequest, "CSV rows have inconsistent columns")
		}
		rows++
		if rows > maxCSVRows {
			return "", NewError(CodeInvalidRequest, "CSV has too many rows")
		}
		for i, field := range record {
			if strings.TrimSpace(field) != "" {
				nonEmpty[i]++
			}
		}
	}

	var summary strings.Builder
	fmt.Fprintf(&summary, "# CSV Summary\n\n- Rows: %d\n- Columns: %d\n", rows, len(header))
	if len(header) > 0 {
		summary.WriteString("\n| Column | Non-empty |\n| --- | ---: |\n")
		for i, column := range header {
			fmt.Fprintf(&summary, "| %s | %d |\n", csvCell(column), nonEmpty[i])
		}
	}
	if summary.Len() > maxMarkdownBytes {
		return "", NewError(CodeInvalidRequest, "CSV summary exceeds limit")
	}
	return summary.String(), nil
}

func csvCell(value string) string {
	value = strings.TrimSpace(value)
	if value == "" {
		return "(empty)"
	}
	value = strings.Map(func(r rune) rune {
		switch r {
		case '\r', '\n', '\t':
			return ' '
		default:
			return r
		}
	}, value)
	value = strings.ReplaceAll(value, "|", `\|`)
	runes := []rune(value)
	if len(runes) > maxCSVHeaderRune {
		value = string(runes[:maxCSVHeaderRune]) + "…"
	}
	return value
}
