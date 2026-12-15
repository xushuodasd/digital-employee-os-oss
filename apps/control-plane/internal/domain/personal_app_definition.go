package domain

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"strings"
	"unicode"
	"unicode/utf8"
)

// 个人应用定义是巡星构建器与 WebOS 渲染器之间的版本化声明式契约。
// 平台只接受 JSON 数据，不执行生成的 HTML 或 JavaScript。
const PersonalAppDefinitionVersion = 1
const PersonalAppKindPersonalRecords = "personal-records"

const MaxPersonalAppDefinitionBytes = 512 << 10
const MaxPersonalAppFields = 12
const MaxPersonalAppTitleRunes = 80
const MaxPersonalAppSummaryRunes = 280
const MaxPersonalAppEmptyTextRunes = 200
const MaxPersonalAppFieldLabelRunes = 60
const MaxPersonalAppPlaceholderRunes = 120
const MaxPersonalAppOptions = 50
const MaxPersonalAppOptionValueRunes = 64
const MaxPersonalAppOptionLabelRunes = 80

const PersonalAppFieldTypeText = "text"
const PersonalAppFieldTypeMultiline = "multiline"
const PersonalAppFieldTypeInteger = "integer"
const PersonalAppFieldTypeDate = "date"
const PersonalAppFieldTypeCheckbox = "checkbox"
const PersonalAppFieldTypeSelect = "select"

// ErrInvalidPersonalAppDefinition 表示定义不是受支持的 v1 数据格式。
// 调用方应把它当作客户端输入错误（HTTP 400）处理，而不是服务端故障。
var ErrInvalidPersonalAppDefinition = errors.New("invalid personal app definition")

// PersonalAppDefinition 是一个应用版本的完整声明式定义。
// 版本记录不可变：修改页面必须创建新的版本。
type PersonalAppDefinition struct {
	Version   int                `json:"version"`
	Kind      string             `json:"kind"`
	Title     string             `json:"title"`
	Summary   string             `json:"summary"`
	EmptyText *string            `json:"emptyText,omitempty"`
	Fields    []PersonalAppField `json:"fields"`
}

// PersonalAppField 是一个可渲染字段。Required 缺省为 false。
type PersonalAppField struct {
	Key         string                   `json:"key"`
	Label       string                   `json:"label"`
	Type        string                   `json:"type"`
	Required    bool                     `json:"required,omitempty"`
	Placeholder *string                  `json:"placeholder,omitempty"`
	Options     []PersonalAppFieldOption `json:"options,omitempty"`
}

// PersonalAppFieldOption 是 select 字段的一个选项；value 在字段内唯一。
type PersonalAppFieldOption struct {
	Value string `json:"value"`
	Label string `json:"label"`
}

var personalAppReservedFieldKeys = map[string]struct{}{
	"constructor": {},
	"prototype":   {},
	"__proto__":   {},
}

const personalAppFieldTypes = "text, multiline, integer, date, checkbox and select"

// DecodePersonalAppDefinition 严格解码并校验一个 v1 个人应用定义。
// 未知字段、尾随数据、非法 UTF-8、控制字符、超限和重复键都会被拒绝。
func DecodePersonalAppDefinition(raw []byte) (PersonalAppDefinition, error) {
	var definition PersonalAppDefinition
	if len(raw) == 0 {
		return definition, invalidPersonalAppDefinition("definition is empty")
	}
	if len(raw) > MaxPersonalAppDefinitionBytes {
		return definition, invalidPersonalAppDefinition("definition exceeds %d bytes", MaxPersonalAppDefinitionBytes)
	}
	if !utf8.Valid(raw) {
		return definition, invalidPersonalAppDefinition("definition is not valid UTF-8")
	}

	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&definition); err != nil {
		return PersonalAppDefinition{}, invalidPersonalAppDefinition("definition must be a JSON object: %v", err)
	}
	if err := decoder.Decode(new(any)); err != io.EOF {
		return PersonalAppDefinition{}, invalidPersonalAppDefinition("definition must contain exactly one JSON value")
	}
	if err := ValidatePersonalAppDefinition(definition); err != nil {
		return PersonalAppDefinition{}, err
	}
	return definition, nil
}

// ValidatePersonalAppDefinition 校验已经解码的定义，供程序化构造的输入复用。
func ValidatePersonalAppDefinition(definition PersonalAppDefinition) error {
	if definition.Version != PersonalAppDefinitionVersion {
		return invalidPersonalAppDefinition("version must be %d", PersonalAppDefinitionVersion)
	}
	if definition.Kind != PersonalAppKindPersonalRecords {
		return invalidPersonalAppDefinition("kind must be %q", PersonalAppKindPersonalRecords)
	}
	if err := validatePersonalAppText("title", definition.Title, 1, MaxPersonalAppTitleRunes); err != nil {
		return err
	}
	if err := validatePersonalAppText("summary", definition.Summary, 1, MaxPersonalAppSummaryRunes); err != nil {
		return err
	}
	if definition.EmptyText != nil {
		if err := validatePersonalAppText("emptyText", *definition.EmptyText, 1, MaxPersonalAppEmptyTextRunes); err != nil {
			return err
		}
	}
	if len(definition.Fields) < 1 || len(definition.Fields) > MaxPersonalAppFields {
		return invalidPersonalAppDefinition("fields must contain 1 to %d entries", MaxPersonalAppFields)
	}

	seenKeys := make(map[string]struct{}, len(definition.Fields))
	for index, field := range definition.Fields {
		path := fmt.Sprintf("fields[%d]", index)
		if _, reserved := personalAppReservedFieldKeys[field.Key]; reserved {
			return invalidPersonalAppDefinition("%s.key %q is reserved", path, field.Key)
		}
		if !validPersonalAppFieldKey(field.Key) {
			return invalidPersonalAppDefinition("%s.key must match [a-z][a-z0-9_]{0,31}", path)
		}
		if _, duplicate := seenKeys[field.Key]; duplicate {
			return invalidPersonalAppDefinition("%s.key %q is duplicated", path, field.Key)
		}
		seenKeys[field.Key] = struct{}{}
		if err := validatePersonalAppText(path+".label", field.Label, 1, MaxPersonalAppFieldLabelRunes); err != nil {
			return err
		}

		switch field.Type {
		case PersonalAppFieldTypeText, PersonalAppFieldTypeMultiline, PersonalAppFieldTypeInteger:
			// 文本类字段允许占位提示。
		case PersonalAppFieldTypeDate, PersonalAppFieldTypeCheckbox:
			if field.Placeholder != nil {
				return invalidPersonalAppDefinition("%s.placeholder is only supported for text, multiline and integer fields", path)
			}
		case PersonalAppFieldTypeSelect:
			if field.Placeholder != nil {
				return invalidPersonalAppDefinition("%s.placeholder is only supported for text, multiline and integer fields", path)
			}
		default:
			return invalidPersonalAppDefinition("%s.type must be one of %s", path, personalAppFieldTypes)
		}
		if field.Placeholder != nil {
			if err := validatePersonalAppText(path+".placeholder", *field.Placeholder, 1, MaxPersonalAppPlaceholderRunes); err != nil {
				return err
			}
		}

		if field.Type == PersonalAppFieldTypeSelect {
			if len(field.Options) < 1 || len(field.Options) > MaxPersonalAppOptions {
				return invalidPersonalAppDefinition("%s.options must contain 1 to %d entries", path, MaxPersonalAppOptions)
			}
		} else if len(field.Options) != 0 {
			return invalidPersonalAppDefinition("%s.options is only allowed for select fields", path)
		}
		seenValues := make(map[string]struct{}, len(field.Options))
		for optionIndex, option := range field.Options {
			optionPath := fmt.Sprintf("%s.options[%d]", path, optionIndex)
			if err := validatePersonalAppText(optionPath+".value", option.Value, 1, MaxPersonalAppOptionValueRunes); err != nil {
				return err
			}
			if _, duplicate := seenValues[option.Value]; duplicate {
				return invalidPersonalAppDefinition("%s.value %q is duplicated", optionPath, option.Value)
			}
			seenValues[option.Value] = struct{}{}
			if err := validatePersonalAppText(optionPath+".label", option.Label, 1, MaxPersonalAppOptionLabelRunes); err != nil {
				return err
			}
		}
	}
	return nil
}

func validPersonalAppFieldKey(key string) bool {
	if len(key) < 1 || len(key) > 32 {
		return false
	}
	if key[0] < 'a' || key[0] > 'z' {
		return false
	}
	for index := 1; index < len(key); index++ {
		char := key[index]
		if (char >= 'a' && char <= 'z') || (char >= '0' && char <= '9') || char == '_' {
			continue
		}
		return false
	}
	return true
}

func validatePersonalAppText(path, value string, minRunes, maxRunes int) error {
	if !utf8.ValidString(value) {
		return invalidPersonalAppDefinition("%s is not valid UTF-8", path)
	}
	count := utf8.RuneCountInString(value)
	if count < minRunes || count > maxRunes {
		return invalidPersonalAppDefinition("%s must be %d-%d characters", path, minRunes, maxRunes)
	}
	if strings.TrimSpace(value) == "" {
		return invalidPersonalAppDefinition("%s must not be blank", path)
	}
	if strings.IndexFunc(value, unicode.IsControl) >= 0 {
		return invalidPersonalAppDefinition("%s must not contain control characters", path)
	}
	return nil
}

func invalidPersonalAppDefinition(format string, args ...any) error {
	return fmt.Errorf("%w: %s", ErrInvalidPersonalAppDefinition, fmt.Sprintf(format, args...))
}
