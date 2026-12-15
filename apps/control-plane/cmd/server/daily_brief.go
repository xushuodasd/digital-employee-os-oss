package main

import (
	"errors"
	"os"
	"strconv"

	"github.com/deos/control-plane/internal/dailybrief"
)

type briefConfig struct {
	runner      *dailybrief.Runner
	mailer      *dailybrief.Mailer
	concurrency int
}

func loadBriefConfig(schedulerDB string) (briefConfig, error) {
	runner, err := dailybrief.NewRunner(os.Getenv("DEOS_BRIEF_RUNNER_URL"), os.Getenv("DEOS_BRIEF_RUNNER_TOKEN"))
	if err != nil || runner == nil {
		return briefConfig{}, err
	}
	if schedulerDB == "" {
		return briefConfig{}, errors.New("daily brief runner requires SCHEDULER_DATABASE_URL")
	}
	mailer, err := dailybrief.NewMailer(os.Getenv("DEOS_BRIEF_SMTP_ADDR"), os.Getenv("DEOS_BRIEF_SMTP_FROM"),
		os.Getenv("DEOS_BRIEF_SMTP_USERNAME"), os.Getenv("DEOS_BRIEF_SMTP_PASSWORD"),
		os.Getenv("DEOS_BRIEF_SMTP_ALLOW_INSECURE") == "1")
	if err != nil {
		return briefConfig{}, err
	}
	concurrency := 6
	if raw := os.Getenv("DEOS_BRIEF_CONCURRENCY"); raw != "" {
		concurrency, err = strconv.Atoi(raw)
		if err != nil || concurrency < 1 || concurrency > 32 {
			return briefConfig{}, errors.New("DEOS_BRIEF_CONCURRENCY must be between 1 and 32")
		}
	}
	return briefConfig{runner: runner, mailer: mailer, concurrency: concurrency}, nil
}
