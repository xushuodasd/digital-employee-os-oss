package domain

import (
	"bytes"
	"encoding/hex"
	"encoding/json"
	"io"
	"strings"
	"unicode/utf8"
)

const PersonalAppKindLinuxWebProgram = "linux-web-program"

// PersonalProgramDefinition describes a sealed program candidate. Workspace,
// artifact paths and runtime configuration are derived by the platform.
type PersonalProgramDefinition struct {
	Version int    `json:"version"`
	Kind    string `json:"kind"`
	Title   string `json:"title"`
	Summary string `json:"summary"`
	Digest  string `json:"digest"`
}

func DecodePersonalProgramDefinition(raw []byte) (PersonalProgramDefinition, error) {
	var definition PersonalProgramDefinition
	if len(raw) == 0 || len(raw) > MaxPersonalAppDefinitionBytes || !utf8.Valid(raw) {
		return definition, invalidPersonalAppDefinition("invalid program definition bytes")
	}
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&definition); err != nil {
		return PersonalProgramDefinition{}, invalidPersonalAppDefinition("invalid program definition object")
	}
	if err := decoder.Decode(new(any)); err != io.EOF {
		return PersonalProgramDefinition{}, invalidPersonalAppDefinition("definition must contain exactly one JSON value")
	}
	if err := ValidatePersonalProgramDefinition(definition); err != nil {
		return PersonalProgramDefinition{}, err
	}
	return definition, nil
}

func ValidatePersonalProgramDefinition(definition PersonalProgramDefinition) error {
	if definition.Version != PersonalAppDefinitionVersion || definition.Kind != PersonalAppKindLinuxWebProgram {
		return invalidPersonalAppDefinition("unsupported program definition")
	}
	if err := validatePersonalAppText("title", definition.Title, 1, MaxPersonalAppTitleRunes); err != nil {
		return err
	}
	if err := validatePersonalAppText("summary", definition.Summary, 1, MaxPersonalAppSummaryRunes); err != nil {
		return err
	}
	digest := definition.Digest
	if len(digest) != 64 || strings.ToLower(digest) != digest {
		return invalidPersonalAppDefinition("digest must be lowercase SHA-256 hex")
	}
	if _, err := hex.DecodeString(digest); err != nil {
		return invalidPersonalAppDefinition("digest must be lowercase SHA-256 hex")
	}
	return nil
}
