package store

import (
	"context"
	"errors"
	"fmt"

	"github.com/deos/control-plane/internal/db"
	"github.com/deos/control-plane/internal/domain"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
)

func (p *Postgres) ListBidNotices(ctx context.Context, limit int) ([]domain.BidNotice, error) {
	rows, err := p.pool.Query(ctx, `
		SELECT id, source, external_id, notice_type, title, buyer, region,
		       budget_yuan, deadline_at, published_at, url, summary, raw_hash, fetched_at
		FROM bid_notices
		ORDER BY published_at DESC
		LIMIT $1
	`, limit)
	if err != nil {
		return nil, fmt.Errorf("list bids: %w", err)
	}
	defer rows.Close()

	notices := make([]domain.BidNotice, 0)
	for rows.Next() {
		notice, err := scanBidNotice(rows, false)
		if err != nil {
			return nil, err
		}
		notices = append(notices, notice)
	}
	return notices, rows.Err()
}

func (p *Postgres) GetBidNotice(ctx context.Context, id string) (domain.BidNotice, error) {
	row := p.pool.QueryRow(ctx, `
		SELECT id, source, external_id, notice_type, title, buyer, region,
		       budget_yuan, deadline_at, published_at, url, summary, content, raw_hash, fetched_at
		FROM bid_notices
		WHERE id = $1
	`, id)
	notice, err := scanBidNotice(row, true)
	if errors.Is(err, pgx.ErrNoRows) {
		return domain.BidNotice{}, ErrNotFound
	}
	if err != nil {
		return domain.BidNotice{}, fmt.Errorf("get bid: %w", err)
	}
	return notice, nil
}

func (p *Postgres) UpsertBidNotices(ctx context.Context, notices []domain.BidNotice) (int, error) {
	if len(notices) == 0 {
		return 0, nil
	}

	batch := &pgx.Batch{}
	for _, notice := range notices {
		id := notice.ID
		if id == "" {
			id = notice.Source + ":" + notice.ExternalID
		}
		batch.Queue(`
			INSERT INTO bid_notices (
				id, source, external_id, notice_type, title, buyer, region,
				budget_yuan, deadline_at, published_at, url, summary, content, raw_hash
			)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
			ON CONFLICT (source, external_id) DO UPDATE SET
				notice_type = EXCLUDED.notice_type,
				title = EXCLUDED.title,
				buyer = EXCLUDED.buyer,
				region = EXCLUDED.region,
				budget_yuan = COALESCE(EXCLUDED.budget_yuan, bid_notices.budget_yuan),
				deadline_at = COALESCE(EXCLUDED.deadline_at, bid_notices.deadline_at),
				published_at = EXCLUDED.published_at,
				url = COALESCE(NULLIF(EXCLUDED.url, ''), bid_notices.url),
				summary = COALESCE(NULLIF(EXCLUDED.summary, ''), bid_notices.summary),
				content = COALESCE(NULLIF(EXCLUDED.content, ''), bid_notices.content),
				raw_hash = EXCLUDED.raw_hash,
				fetched_at = now()
		`,
			id, notice.Source, notice.ExternalID, notice.NoticeType, notice.Title,
			notice.Buyer, notice.Region, notice.BudgetYuan, notice.DeadlineAt,
			notice.PublishedAt, notice.URL, notice.Summary, notice.Content, notice.RawHash,
		)
	}

	results := p.pool.SendBatch(ctx, batch)
	defer results.Close()

	for index := range notices {
		if _, err := results.Exec(); err != nil {
			return index, fmt.Errorf("upsert bid: %w", err)
		}
	}
	return len(notices), nil
}

func (p *Postgres) GetBidProfile(ctx context.Context, orgID string) (domain.BidProfile, error) {
	var profile domain.BidProfile
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		return tx.QueryRow(ctx, `
			SELECT org_id, keywords, regions, budget_min_yuan, budget_max_yuan
			FROM bid_profiles
			WHERE org_id = $1
		`, orgID).Scan(
			&profile.OrgID,
			&profile.Keywords,
			&profile.Regions,
			&profile.BudgetMinYuan,
			&profile.BudgetMaxYuan,
		)
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return domain.BidProfile{}, ErrNotFound
	}
	if err != nil {
		return domain.BidProfile{}, fmt.Errorf("get bid profile: %w", err)
	}
	return profile, nil
}

func (p *Postgres) GetBidFollows(
	ctx context.Context,
	orgID string,
) (map[string]domain.BidFollow, error) {
	follows := make(map[string]domain.BidFollow)
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `
			SELECT notice_id, status, note, updated_at
			FROM bid_follows
			WHERE org_id = $1
		`, orgID)
		if err != nil {
			return err
		}
		defer rows.Close()

		for rows.Next() {
			var follow domain.BidFollow
			if err := rows.Scan(&follow.NoticeID, &follow.Status, &follow.Note, &follow.UpdatedAt); err != nil {
				return err
			}
			follows[follow.NoticeID] = follow
		}
		return rows.Err()
	})
	if err != nil {
		return nil, fmt.Errorf("list bid follows: %w", err)
	}
	return follows, nil
}

func (p *Postgres) UpsertBidFollow(
	ctx context.Context,
	orgID, noticeID, status, note string,
) (domain.BidFollow, error) {
	var follow domain.BidFollow
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		var exists int
		err := tx.QueryRow(ctx, `SELECT 1 FROM bid_notices WHERE id = $1`, noticeID).Scan(&exists)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return err
		}
		return tx.QueryRow(ctx, `
			INSERT INTO bid_follows (org_id, notice_id, status, note)
			VALUES ($1, $2, $3, $4)
			ON CONFLICT (org_id, notice_id) DO UPDATE SET
				status = EXCLUDED.status,
				note = EXCLUDED.note,
				updated_at = now()
			RETURNING notice_id, status, note, updated_at
		`, orgID, noticeID, status, note).Scan(
			&follow.NoticeID,
			&follow.Status,
			&follow.Note,
			&follow.UpdatedAt,
		)
	})
	if err != nil {
		return domain.BidFollow{}, fmt.Errorf("upsert bid follow: %w", err)
	}
	return follow, nil
}

func (p *Postgres) DeleteBidFollow(ctx context.Context, orgID, noticeID string) error {
	return db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		tag, err := tx.Exec(ctx, `
			DELETE FROM bid_follows WHERE org_id = $1 AND notice_id = $2
		`, orgID, noticeID)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return ErrNotFound
		}
		return nil
	})
}

type bidScanner interface {
	Scan(dest ...any) error
}

func scanBidNotice(row bidScanner, withContent bool) (domain.BidNotice, error) {
	var notice domain.BidNotice
	var budget pgtype.Int8
	var deadline pgtype.Timestamptz
	var content string

	dest := []any{
		&notice.ID,
		&notice.Source,
		&notice.ExternalID,
		&notice.NoticeType,
		&notice.Title,
		&notice.Buyer,
		&notice.Region,
		&budget,
		&deadline,
		&notice.PublishedAt,
		&notice.URL,
		&notice.Summary,
	}
	if withContent {
		dest = append(dest, &content)
	}
	dest = append(dest, &notice.RawHash, &notice.FetchedAt)

	if err := row.Scan(dest...); err != nil {
		return domain.BidNotice{}, err
	}
	if budget.Valid {
		value := budget.Int64
		notice.BudgetYuan = &value
	}
	if deadline.Valid {
		value := deadline.Time
		notice.DeadlineAt = &value
	}
	if withContent {
		notice.Content = content
	}
	return notice, nil
}
