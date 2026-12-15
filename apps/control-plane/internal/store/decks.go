package store

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"

	"github.com/deos/control-plane/internal/domain"
	"github.com/google/uuid"
)

func deckCreateHash(input domain.DeckInput) (string, error) {
	body, err := json.Marshal(input)
	if err != nil {
		return "", fmt.Errorf("encode deck input: %w", err)
	}
	hash := sha256.Sum256(body)
	return hex.EncodeToString(hash[:]), nil
}

func assignDeckSlideIDs(slides []domain.DeckSlide) []domain.DeckSlide {
	result := append([]domain.DeckSlide(nil), slides...)
	for index := range result {
		if result[index].ID == "" {
			result[index].ID = uuid.NewString()
		}
	}
	return result
}
