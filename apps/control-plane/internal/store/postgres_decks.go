package store

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/deos/control-plane/internal/db"
	"github.com/deos/control-plane/internal/domain"
	"github.com/jackc/pgx/v5"
)

func (p *Postgres) ListDecks(ctx context.Context, orgID string, limit int) ([]domain.Deck, error) {
	decks := make([]domain.Deck, 0)
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `
			SELECT id, title, theme, jsonb_array_length(slides), version,
			       created_by, updated_by, created_at, updated_at
			FROM decks
			WHERE org_id = $1
			ORDER BY updated_at DESC
			LIMIT $2
		`, orgID, limit)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var deck domain.Deck
			deck.OrgID = orgID
			if err := rows.Scan(
				&deck.ID, &deck.Title, &deck.Theme, &deck.SlideCount, &deck.Version,
				&deck.CreatedBy, &deck.UpdatedBy, &deck.CreatedAt, &deck.UpdatedAt,
			); err != nil {
				return err
			}
			decks = append(decks, deck)
		}
		return rows.Err()
	})
	if err != nil {
		return nil, fmt.Errorf("list decks: %w", err)
	}
	return decks, nil
}

func (p *Postgres) GetDeck(ctx context.Context, orgID, deckID string) (domain.Deck, error) {
	var deck domain.Deck
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		var err error
		deck, err = loadDeckTx(ctx, tx, orgID, deckID)
		return err
	})
	if errors.Is(err, ErrNotFound) {
		return domain.Deck{}, ErrNotFound
	}
	if err != nil {
		return domain.Deck{}, fmt.Errorf("get deck: %w", err)
	}
	return deck, nil
}

func (p *Postgres) CreateDeck(
	ctx context.Context,
	orgID, actorID, traceID string,
	input domain.DeckInput,
) (domain.Deck, error) {
	var deck domain.Deck
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		var requestHash string
		if input.CreateKey != "" {
			var err error
			requestHash, err = deckCreateHash(input)
			if err != nil {
				return err
			}
			receipt, replayed, err := claimDeckCreate(ctx, tx, orgID, actorID, input.CreateKey, requestHash)
			if err != nil || replayed {
				deck = receipt
				return err
			}
		}
		slides, err := marshalDeckSlides(assignDeckSlideIDs(input.Slides))
		if err != nil {
			return err
		}
		var deckID string
		if err := tx.QueryRow(ctx, `
			INSERT INTO decks (org_id, title, theme, slides, created_by, updated_by)
			VALUES ($1, $2, $3, $4::jsonb, $5, $5)
			RETURNING id
		`, orgID, input.Title, input.Theme, string(slides), actorID).Scan(&deckID); err != nil {
			return fmt.Errorf("insert deck: %w", err)
		}
		if err := insertAudit(ctx, tx, orgID, actorID, "deck.create", "deck", deckID, requestHash, traceID); err != nil {
			return err
		}
		deck, err = loadDeckTx(ctx, tx, orgID, deckID)
		if err != nil || input.CreateKey == "" {
			return err
		}
		response, err := json.Marshal(deck)
		if err != nil {
			return fmt.Errorf("encode deck receipt: %w", err)
		}
		_, err = tx.Exec(ctx, `
			UPDATE deck_create_receipts SET deck_id = $4, response = $5::jsonb
			WHERE org_id = $1 AND actor_id = $2 AND client_key = $3
		`, orgID, actorID, input.CreateKey, deck.ID, response)
		return err
	})
	if err != nil {
		return domain.Deck{}, err
	}
	return deck, nil
}

func (p *Postgres) UpdateDeck(
	ctx context.Context,
	orgID, deckID, actorID, traceID string,
	input domain.DeckInput,
) (domain.Deck, error) {
	slides, err := marshalDeckSlides(assignDeckSlideIDs(input.Slides))
	if err != nil {
		return domain.Deck{}, err
	}

	var deck domain.Deck
	err = db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		tag, err := tx.Exec(ctx, `
			UPDATE decks
			SET title = $3, theme = $4, slides = $5::jsonb,
			    version = version + 1, updated_by = $6, updated_at = now()
			WHERE org_id = $1 AND id = $2 AND ($7::integer = 0 OR version = $7)
		`, orgID, deckID, input.Title, input.Theme, string(slides), actorID, input.ExpectedVersion)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			if input.ExpectedVersion != 0 {
				var exists bool
				err := tx.QueryRow(ctx, "SELECT EXISTS (SELECT 1 FROM decks WHERE org_id = $1 AND id = $2)",
					orgID, deckID).Scan(&exists)
				if err != nil {
					return err
				}
				if exists {
					return ErrVersionConflict
				}
			}
			return ErrNotFound
		}
		if err := insertAudit(ctx, tx, orgID, actorID, "deck.update", "deck", deckID, "", traceID); err != nil {
			return err
		}
		deck, err = loadDeckTx(ctx, tx, orgID, deckID)
		return err
	})
	if err != nil {
		return domain.Deck{}, err
	}
	return deck, nil
}

func claimDeckCreate(
	ctx context.Context, tx pgx.Tx, orgID, actorID, key, hash string,
) (domain.Deck, bool, error) {
	if _, err := tx.Exec(ctx, "SELECT set_config('app.deck_creator_id', $1, true)", actorID); err != nil {
		return domain.Deck{}, false, fmt.Errorf("set deck creator scope: %w", err)
	}
	// This insert waits for a competing transaction. The winner commits the
	// receipt together with the new deck and its audit entry.
	tag, err := tx.Exec(ctx, `
		INSERT INTO deck_create_receipts (org_id, actor_id, client_key, request_hash)
		VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING
	`, orgID, actorID, key, hash)
	if err != nil {
		return domain.Deck{}, false, fmt.Errorf("claim deck creation: %w", err)
	}
	if tag.RowsAffected() == 1 {
		return domain.Deck{}, false, nil
	}

	var existingHash string
	var response []byte
	err = tx.QueryRow(ctx, `
		SELECT request_hash, response FROM deck_create_receipts
		WHERE org_id = $1 AND actor_id = $2 AND client_key = $3
	`, orgID, actorID, key).Scan(&existingHash, &response)
	if err != nil {
		return domain.Deck{}, false, fmt.Errorf("read deck receipt: %w", err)
	}
	if existingHash != hash {
		return domain.Deck{}, false, ErrIdempotencyConflict
	}
	deck := domain.Deck{OrgID: orgID}
	if err := json.Unmarshal(response, &deck); err != nil {
		return domain.Deck{}, false, fmt.Errorf("decode deck receipt: %w", err)
	}
	return deck, true, nil
}

func loadDeckTx(
	ctx context.Context,
	tx pgx.Tx,
	orgID, deckID string,
) (domain.Deck, error) {
	var deck domain.Deck
	var slidesJSON []byte
	deck.OrgID = orgID
	err := tx.QueryRow(ctx, `
		SELECT id, title, theme, slides, version,
		       created_by, updated_by, created_at, updated_at
		FROM decks
		WHERE id = $1
	`, deckID).Scan(
		&deck.ID, &deck.Title, &deck.Theme, &slidesJSON, &deck.Version,
		&deck.CreatedBy, &deck.UpdatedBy, &deck.CreatedAt, &deck.UpdatedAt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return domain.Deck{}, ErrNotFound
	}
	if err != nil {
		return domain.Deck{}, fmt.Errorf("load deck: %w", err)
	}
	if len(slidesJSON) > 0 {
		if err := json.Unmarshal(slidesJSON, &deck.Slides); err != nil {
			return domain.Deck{}, fmt.Errorf("decode deck slides: %w", err)
		}
	}
	if deck.Slides == nil {
		deck.Slides = []domain.DeckSlide{}
	}
	deck.SlideCount = len(deck.Slides)
	return deck, nil
}

func marshalDeckSlides(slides []domain.DeckSlide) ([]byte, error) {
	if slides == nil {
		slides = []domain.DeckSlide{}
	}
	payload, err := json.Marshal(slides)
	if err != nil {
		return nil, fmt.Errorf("%w: invalid slides", ErrValidation)
	}
	return payload, nil
}
