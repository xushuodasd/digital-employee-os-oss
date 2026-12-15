package domain

import (
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"testing"
)

const minimalPersonalAppDefinitionJSON = `{"version":1,"kind":"personal-records","title":"读书清单","summary":"记录想读和读过的书","fields":[{"key":"title","label":"书名","type":"text"}]}`

type personalAppInvalidCase struct {
	name   string
	mutate func(*PersonalAppDefinition)
	want   string
}

func personalAppStringPtr(value string) *string {
	return &value
}

func validPersonalAppDefinition() PersonalAppDefinition {
	return PersonalAppDefinition{
		Version: PersonalAppDefinitionVersion,
		Kind:    PersonalAppKindPersonalRecords,
		Title:   "个人记录",
		Summary: "记录个人事项和进度",
		Fields: []PersonalAppField{
			{Key: "note", Label: "备注", Type: PersonalAppFieldTypeText},
		},
	}
}

func personalAppFields(count int) []PersonalAppField {
	fields := make([]PersonalAppField, count)
	for index := range fields {
		fields[index] = PersonalAppField{Key: fmt.Sprintf("field_%02d", index), Label: "字段", Type: PersonalAppFieldTypeText}
	}
	return fields
}

func personalAppOptionList(count int) []PersonalAppFieldOption {
	options := make([]PersonalAppFieldOption, count)
	for index := range options {
		options[index] = PersonalAppFieldOption{Value: fmt.Sprintf("value_%02d", index), Label: "选项"}
	}
	return options
}

func personalAppSelectField(options ...PersonalAppFieldOption) PersonalAppField {
	return PersonalAppField{Key: "status", Label: "状态", Type: PersonalAppFieldTypeSelect, Options: options}
}

func personalAppSelectFieldWithPlaceholder(placeholder string, options ...PersonalAppFieldOption) PersonalAppField {
	field := personalAppSelectField(options...)
	field.Placeholder = personalAppStringPtr(placeholder)
	return field
}

func encodePersonalAppDefinition(t *testing.T, definition PersonalAppDefinition) []byte {
	t.Helper()
	raw, err := json.Marshal(definition)
	if err != nil {
		t.Fatalf("marshal definition: %v", err)
	}
	return raw
}

func TestDecodePersonalAppDefinitionMinimal(t *testing.T) {
	definition, err := DecodePersonalAppDefinition([]byte(minimalPersonalAppDefinitionJSON))
	if err != nil {
		t.Fatalf("DecodePersonalAppDefinition() error = %v", err)
	}
	if definition.EmptyText != nil {
		t.Fatalf("EmptyText = %v, want nil", definition.EmptyText)
	}
	if len(definition.Fields) != 1 {
		t.Fatalf("len(Fields) = %d, want 1", len(definition.Fields))
	}
	field := definition.Fields[0]
	if field.Required {
		t.Fatalf("Required = true, want false by default")
	}
	if field.Placeholder != nil {
		t.Fatalf("Placeholder = %v, want nil", field.Placeholder)
	}
	if len(field.Options) != 0 {
		t.Fatalf("len(Options) = %d, want 0", len(field.Options))
	}
}

func TestDecodePersonalAppDefinitionFull(t *testing.T) {
	emptyText := "还没有记录"
	placeholder := "写点什么"
	raw := encodePersonalAppDefinition(t, PersonalAppDefinition{
		Version:   1,
		Kind:      PersonalAppKindPersonalRecords,
		Title:     "个人记录",
		Summary:   "记录个人事项和进度",
		EmptyText: &emptyText,
		Fields: []PersonalAppField{
			{Key: "note", Label: "备注", Type: PersonalAppFieldTypeMultiline, Required: true, Placeholder: &placeholder},
			{Key: "count", Label: "数量", Type: PersonalAppFieldTypeInteger, Placeholder: personalAppStringPtr("0")},
			{Key: "due", Label: "日期", Type: PersonalAppFieldTypeDate},
			{Key: "done", Label: "完成", Type: PersonalAppFieldTypeCheckbox},
			{Key: "status", Label: "状态", Type: PersonalAppFieldTypeSelect, Options: []PersonalAppFieldOption{{Value: "todo", Label: "待办"}, {Value: "done", Label: "完成"}}},
		},
	})

	definition, err := DecodePersonalAppDefinition(raw)
	if err != nil {
		t.Fatalf("DecodePersonalAppDefinition() error = %v", err)
	}
	if definition.EmptyText == nil || *definition.EmptyText != emptyText {
		t.Fatalf("EmptyText = %v, want %q", definition.EmptyText, emptyText)
	}
	if len(definition.Fields) != 5 {
		t.Fatalf("len(Fields) = %d, want 5", len(definition.Fields))
	}
	if !definition.Fields[0].Required {
		t.Fatalf("Fields[0].Required = false, want true")
	}
	if definition.Fields[0].Placeholder == nil || *definition.Fields[0].Placeholder != placeholder {
		t.Fatalf("Fields[0].Placeholder = %v, want %q", definition.Fields[0].Placeholder, placeholder)
	}
	if definition.Fields[2].Required {
		t.Fatalf("Fields[2].Required = true, want false")
	}
	options := definition.Fields[4].Options
	if len(options) != 2 || options[0].Value != "todo" || options[1].Label != "完成" {
		t.Fatalf("Options = %#v, want todo/done", options)
	}
}

func TestDecodePersonalAppDefinitionRejectsInvalid(t *testing.T) {
	cases := []personalAppInvalidCase{
		{name: "version zero", mutate: func(definition *PersonalAppDefinition) { definition.Version = 0 }, want: "version"},
		{name: "version unsupported", mutate: func(definition *PersonalAppDefinition) { definition.Version = 2 }, want: "version"},
		{name: "kind empty", mutate: func(definition *PersonalAppDefinition) { definition.Kind = "" }, want: "kind"},
		{name: "kind unsupported", mutate: func(definition *PersonalAppDefinition) { definition.Kind = "team-records" }, want: "kind"},
		{name: "title empty", mutate: func(definition *PersonalAppDefinition) { definition.Title = "" }, want: "title"},
		{name: "title blank", mutate: func(definition *PersonalAppDefinition) { definition.Title = "   " }, want: "blank"},
		{name: "title too long", mutate: func(definition *PersonalAppDefinition) {
			definition.Title = strings.Repeat("好", MaxPersonalAppTitleRunes+1)
		}, want: "title"},
		{name: "title control character", mutate: func(definition *PersonalAppDefinition) { definition.Title = "bad\nname" }, want: "control"},
		{name: "summary empty", mutate: func(definition *PersonalAppDefinition) { definition.Summary = "" }, want: "summary"},
		{name: "summary too long", mutate: func(definition *PersonalAppDefinition) {
			definition.Summary = strings.Repeat("好", MaxPersonalAppSummaryRunes+1)
		}, want: "summary"},
		{name: "empty text empty", mutate: func(definition *PersonalAppDefinition) { definition.EmptyText = personalAppStringPtr("") }, want: "emptyText"},
		{name: "empty text blank", mutate: func(definition *PersonalAppDefinition) { definition.EmptyText = personalAppStringPtr(" ") }, want: "blank"},
		{name: "empty text too long", mutate: func(definition *PersonalAppDefinition) {
			definition.EmptyText = personalAppStringPtr(strings.Repeat("好", MaxPersonalAppEmptyTextRunes+1))
		}, want: "emptyText"},
		{name: "no fields", mutate: func(definition *PersonalAppDefinition) { definition.Fields = nil }, want: "fields"},
		{name: "too many fields", mutate: func(definition *PersonalAppDefinition) {
			definition.Fields = personalAppFields(MaxPersonalAppFields + 1)
		}, want: "fields"},
		{name: "key empty", mutate: func(definition *PersonalAppDefinition) { definition.Fields[0].Key = "" }, want: "key"},
		{name: "key uppercase", mutate: func(definition *PersonalAppDefinition) { definition.Fields[0].Key = "Title" }, want: "key"},
		{name: "key leading digit", mutate: func(definition *PersonalAppDefinition) { definition.Fields[0].Key = "1title" }, want: "key"},
		{name: "key leading underscore", mutate: func(definition *PersonalAppDefinition) { definition.Fields[0].Key = "_title" }, want: "key"},
		{name: "key with hyphen", mutate: func(definition *PersonalAppDefinition) { definition.Fields[0].Key = "ti-tle" }, want: "key"},
		{name: "key too long", mutate: func(definition *PersonalAppDefinition) { definition.Fields[0].Key = strings.Repeat("a", 33) }, want: "key"},
		{name: "duplicate key", mutate: func(definition *PersonalAppDefinition) {
			definition.Fields = append(definition.Fields, PersonalAppField{Key: "note", Label: "另一个", Type: PersonalAppFieldTypeText})
		}, want: "duplicated"},
		{name: "reserved constructor", mutate: func(definition *PersonalAppDefinition) { definition.Fields[0].Key = "constructor" }, want: "reserved"},
		{name: "reserved prototype", mutate: func(definition *PersonalAppDefinition) { definition.Fields[0].Key = "prototype" }, want: "reserved"},
		{name: "reserved proto", mutate: func(definition *PersonalAppDefinition) { definition.Fields[0].Key = "__proto__" }, want: "reserved"},
		{name: "label empty", mutate: func(definition *PersonalAppDefinition) { definition.Fields[0].Label = "" }, want: "label"},
		{name: "label blank", mutate: func(definition *PersonalAppDefinition) { definition.Fields[0].Label = " " }, want: "blank"},
		{name: "label too long", mutate: func(definition *PersonalAppDefinition) {
			definition.Fields[0].Label = strings.Repeat("好", MaxPersonalAppFieldLabelRunes+1)
		}, want: "label"},
		{name: "label control character", mutate: func(definition *PersonalAppDefinition) { definition.Fields[0].Label = "bad\tlabel" }, want: "control"},
		{name: "type empty", mutate: func(definition *PersonalAppDefinition) { definition.Fields[0].Type = "" }, want: "type"},
		{name: "type unsupported", mutate: func(definition *PersonalAppDefinition) { definition.Fields[0].Type = "number" }, want: "type"},
		{name: "placeholder on date", mutate: func(definition *PersonalAppDefinition) {
			definition.Fields[0] = PersonalAppField{Key: "due", Label: "日期", Type: PersonalAppFieldTypeDate, Placeholder: personalAppStringPtr("日期")}
		}, want: "placeholder"},
		{name: "placeholder on checkbox", mutate: func(definition *PersonalAppDefinition) {
			definition.Fields[0] = PersonalAppField{Key: "done", Label: "完成", Type: PersonalAppFieldTypeCheckbox, Placeholder: personalAppStringPtr("完成")}
		}, want: "placeholder"},
		{name: "placeholder on select", mutate: func(definition *PersonalAppDefinition) {
			definition.Fields[0] = personalAppSelectFieldWithPlaceholder("选择", PersonalAppFieldOption{Value: "todo", Label: "待办"})
		}, want: "placeholder"},
		{name: "placeholder empty", mutate: func(definition *PersonalAppDefinition) { definition.Fields[0].Placeholder = personalAppStringPtr("") }, want: "placeholder"},
		{name: "placeholder too long", mutate: func(definition *PersonalAppDefinition) {
			definition.Fields[0].Placeholder = personalAppStringPtr(strings.Repeat("好", MaxPersonalAppPlaceholderRunes+1))
		}, want: "placeholder"},
		{name: "select without options", mutate: func(definition *PersonalAppDefinition) {
			definition.Fields[0] = PersonalAppField{Key: "status", Label: "状态", Type: PersonalAppFieldTypeSelect}
		}, want: "options"},
		{name: "select empty options", mutate: func(definition *PersonalAppDefinition) { definition.Fields[0] = personalAppSelectField() }, want: "options"},
		{name: "select too many options", mutate: func(definition *PersonalAppDefinition) {
			definition.Fields[0] = personalAppSelectField(personalAppOptionList(MaxPersonalAppOptions + 1)...)
		}, want: "options"},
		{name: "duplicate option value", mutate: func(definition *PersonalAppDefinition) {
			definition.Fields[0] = personalAppSelectField(PersonalAppFieldOption{Value: "todo", Label: "待办"}, PersonalAppFieldOption{Value: "todo", Label: "另一项"})
		}, want: "duplicated"},
		{name: "option value empty", mutate: func(definition *PersonalAppDefinition) {
			definition.Fields[0] = personalAppSelectField(PersonalAppFieldOption{Value: "", Label: "待办"})
		}, want: "value"},
		{name: "option value blank", mutate: func(definition *PersonalAppDefinition) {
			definition.Fields[0] = personalAppSelectField(PersonalAppFieldOption{Value: " ", Label: "待办"})
		}, want: "blank"},
		{name: "option value too long", mutate: func(definition *PersonalAppDefinition) {
			definition.Fields[0] = personalAppSelectField(PersonalAppFieldOption{Value: strings.Repeat("v", MaxPersonalAppOptionValueRunes+1), Label: "待办"})
		}, want: "value"},
		{name: "option value control character", mutate: func(definition *PersonalAppDefinition) {
			definition.Fields[0] = personalAppSelectField(PersonalAppFieldOption{Value: "a\nb", Label: "待办"})
		}, want: "control"},
		{name: "option label empty", mutate: func(definition *PersonalAppDefinition) {
			definition.Fields[0] = personalAppSelectField(PersonalAppFieldOption{Value: "todo", Label: ""})
		}, want: "label"},
		{name: "option label too long", mutate: func(definition *PersonalAppDefinition) {
			definition.Fields[0] = personalAppSelectField(PersonalAppFieldOption{Value: "todo", Label: strings.Repeat("好", MaxPersonalAppOptionLabelRunes+1)})
		}, want: "label"},
		{name: "options on text field", mutate: func(definition *PersonalAppDefinition) {
			definition.Fields[0].Options = []PersonalAppFieldOption{{Value: "todo", Label: "待办"}}
		}, want: "options"},
	}

	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			definition := validPersonalAppDefinition()
			testCase.mutate(&definition)
			raw := encodePersonalAppDefinition(t, definition)
			_, err := DecodePersonalAppDefinition(raw)
			if !errors.Is(err, ErrInvalidPersonalAppDefinition) {
				t.Fatalf("DecodePersonalAppDefinition() error = %v, want ErrInvalidPersonalAppDefinition", err)
			}
			if !strings.Contains(err.Error(), testCase.want) {
				t.Fatalf("DecodePersonalAppDefinition() error = %q, want it to contain %q", err, testCase.want)
			}
		})
	}
}

func TestDecodePersonalAppDefinitionBoundaries(t *testing.T) {
	emptyText := strings.Repeat("好", MaxPersonalAppEmptyTextRunes)
	placeholder := strings.Repeat("好", MaxPersonalAppPlaceholderRunes)
	options := personalAppOptionList(MaxPersonalAppOptions)
	for index := range options {
		options[index] = PersonalAppFieldOption{
			Value: strings.Repeat("v", MaxPersonalAppOptionValueRunes-2) + fmt.Sprintf("%02d", index),
			Label: strings.Repeat("标", MaxPersonalAppOptionLabelRunes),
		}
	}
	fields := personalAppFields(MaxPersonalAppFields)
	fields[0] = PersonalAppField{
		Key:         strings.Repeat("a", 32),
		Label:       strings.Repeat("标", MaxPersonalAppFieldLabelRunes),
		Type:        PersonalAppFieldTypeText,
		Placeholder: &placeholder,
	}
	fields[1] = PersonalAppField{Key: "status", Label: "状态", Type: PersonalAppFieldTypeSelect, Options: options}
	definition := PersonalAppDefinition{
		Version:   PersonalAppDefinitionVersion,
		Kind:      PersonalAppKindPersonalRecords,
		Title:     strings.Repeat("好", MaxPersonalAppTitleRunes),
		Summary:   strings.Repeat("好", MaxPersonalAppSummaryRunes),
		EmptyText: &emptyText,
		Fields:    fields,
	}

	decoded, err := DecodePersonalAppDefinition(encodePersonalAppDefinition(t, definition))
	if err != nil {
		t.Fatalf("DecodePersonalAppDefinition() error = %v", err)
	}
	if len(decoded.Fields) != MaxPersonalAppFields || len(decoded.Fields[1].Options) != MaxPersonalAppOptions {
		t.Fatalf("decoded boundary definition has unexpected field or option count")
	}
	if len(decoded.Fields[1].Options[0].Value) != MaxPersonalAppOptionValueRunes {
		t.Fatalf("option value length = %d, want %d", len(decoded.Fields[1].Options[0].Value), MaxPersonalAppOptionValueRunes)
	}
}

func TestDecodePersonalAppDefinitionRejectsMalformedJSON(t *testing.T) {
	cases := []struct {
		name string
		raw  string
	}{
		{name: "empty", raw: ""},
		{name: "top level array", raw: "[]"},
		{name: "top level string", raw: `"personal-records"`},
		{name: "top level null", raw: "null"},
		{name: "top level number", raw: "42"},
		{name: "not json", raw: "<html></html>"},
		{name: "trailing object", raw: minimalPersonalAppDefinitionJSON + ` {}`},
		{name: "trailing token", raw: minimalPersonalAppDefinitionJSON + ` true`},
		{name: "unknown top level field", raw: `{"version":1,"kind":"personal-records","title":"标题","summary":"摘要","fields":[{"key":"note","label":"备注","type":"text"}],"extra":true}`},
		{name: "unknown field property", raw: `{"version":1,"kind":"personal-records","title":"标题","summary":"摘要","fields":[{"key":"note","label":"备注","type":"text","extra":true}]}`},
		{name: "unknown option property", raw: `{"version":1,"kind":"personal-records","title":"标题","summary":"摘要","fields":[{"key":"status","label":"状态","type":"select","options":[{"value":"todo","label":"待办","extra":true}]}]}`},
	}

	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			_, err := DecodePersonalAppDefinition([]byte(testCase.raw))
			if !errors.Is(err, ErrInvalidPersonalAppDefinition) {
				t.Fatalf("DecodePersonalAppDefinition() error = %v, want ErrInvalidPersonalAppDefinition", err)
			}
		})
	}
}

func TestDecodePersonalAppDefinitionRejectsInvalidUTF8(t *testing.T) {
	raw := []byte(`{"version":1,"kind":"personal-records","title":"` + string([]byte{0xff}) + `","summary":"摘要","fields":[{"key":"note","label":"备注","type":"text"}]}`)
	_, err := DecodePersonalAppDefinition(raw)
	if !errors.Is(err, ErrInvalidPersonalAppDefinition) {
		t.Fatalf("DecodePersonalAppDefinition() error = %v, want ErrInvalidPersonalAppDefinition", err)
	}
}

func TestDecodePersonalAppDefinitionRejectsOversizedInput(t *testing.T) {
	raw := []byte(strings.Repeat(" ", MaxPersonalAppDefinitionBytes+1))
	_, err := DecodePersonalAppDefinition(raw)
	if !errors.Is(err, ErrInvalidPersonalAppDefinition) {
		t.Fatalf("DecodePersonalAppDefinition() error = %v, want ErrInvalidPersonalAppDefinition", err)
	}
}

func TestValidatePersonalAppDefinition(t *testing.T) {
	definition := validPersonalAppDefinition()
	if err := ValidatePersonalAppDefinition(definition); err != nil {
		t.Fatalf("ValidatePersonalAppDefinition() error = %v", err)
	}
	definition.Title = string([]byte{0xff})
	if err := ValidatePersonalAppDefinition(definition); !errors.Is(err, ErrInvalidPersonalAppDefinition) {
		t.Fatalf("ValidatePersonalAppDefinition() error = %v, want ErrInvalidPersonalAppDefinition", err)
	}
}
