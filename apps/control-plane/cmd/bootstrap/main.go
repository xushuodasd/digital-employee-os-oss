package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"os"
	"time"

	"github.com/deos/control-plane/internal/bootstrap"
	"github.com/deos/control-plane/internal/db"
)

func main() {
	var opts bootstrap.Options
	flag.StringVar(&opts.OrgName, "org-name", os.Getenv("BOOTSTRAP_ORG_NAME"), "organization name")
	flag.StringVar(&opts.OrgSlug, "org-slug", os.Getenv("BOOTSTRAP_ORG_SLUG"), "organization slug")
	flag.StringVar(&opts.Email, "email", os.Getenv("BOOTSTRAP_EMAIL"), "owner email")
	flag.StringVar(&opts.Password, "password", os.Getenv("BOOTSTRAP_PASSWORD"), "owner password (or use BOOTSTRAP_PASSWORD)")
	flag.StringVar(&opts.DisplayName, "display-name", os.Getenv("BOOTSTRAP_DISPLAY_NAME"), "display name")
	flag.StringVar(&opts.Role, "role", envOr("BOOTSTRAP_ROLE", "owner"), "role: owner/admin/manager/member/viewer/auditor/sysadmin/secadmin/auditadmin")
	flag.Parse()

	databaseURL := firstNonEmpty(
		os.Getenv("BOOTSTRAP_DATABASE_URL"),
		os.Getenv("MIGRATION_DATABASE_URL"),
		os.Getenv("DATABASE_URL"),
	)
	if databaseURL == "" {
		fatal("set BOOTSTRAP_DATABASE_URL, MIGRATION_DATABASE_URL or DATABASE_URL")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	pool, err := db.Open(ctx, databaseURL)
	if err != nil {
		fatal("connect database: %v", err)
	}
	defer pool.Close()

	result, err := bootstrap.Run(ctx, pool, opts)
	if err != nil {
		switch {
		case errors.Is(err, bootstrap.ErrValidation):
			fatal("validation: %v", err)
		case errors.Is(err, bootstrap.ErrConflict):
			fatal("conflict: %v", err)
		default:
			fatal("bootstrap failed: %v", err)
		}
	}

	status := "created"
	if !result.UserCreated {
		status = "existing"
	}
	fmt.Printf("org=%s user=%s status=%s role=%s\n", result.OrgID, result.UserID, status, opts.Role)
}

func firstNonEmpty(values ...string) string {
	for _, value := range values {
		if value != "" {
			return value
		}
	}
	return ""
}

func envOr(key, fallback string) string {
	if value := os.Getenv(key); value != "" {
		return value
	}
	return fallback
}

func fatal(format string, args ...any) {
	fmt.Fprintf(os.Stderr, format+"\n", args...)
	os.Exit(1)
}
