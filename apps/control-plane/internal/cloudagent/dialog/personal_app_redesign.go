package dialog

import (
	"context"
	"errors"
	"strings"
)

var (
	errPersonalAppWebRuntimeRequired = errors.New("the personal app needs the Linux web program runtime")
	errWebCandidateSelected          = errors.New("the personal app build selected a Linux web candidate")
)

// requestsWebOutput diagnoses an explicit unavailable format before any model
// call. Capable deployments let the bound model choose using normal tools.
func requestsWebOutput(job Job, history []Message) bool {
	for i := len(history) - 1; i >= 0; i-- {
		message := history[i]
		if message.RunID != job.RunID || message.Role != "user" || message.Tool != "" {
			continue
		}
		for _, clause := range strings.FieldsFunc(strings.ToLower(message.Content), func(r rune) bool {
			return strings.ContainsRune("，。；！？\n,.!?;", r)
		}) {
			if strings.Contains(clause, "字段") || strings.Contains(clause, "不要") || strings.Contains(clause, "不需要") || strings.Contains(clause, "别改") {
				continue
			}
			if strings.Contains(clause, "网页") && (strings.Contains(clause, "我要") || strings.Contains(clause, "想要") || strings.Contains(clause, "改成") || strings.Contains(clause, "做成")) {
				return true
			}
		}
		return false
	}
	return false
}

func (w *Worker) hasRedesignRecords(ctx context.Context, job Job) (bool, error) {
	records, ok := w.directory.(interface {
		HasPersonalAppRecords(context.Context, string, string, string) (bool, error)
	})
	if !ok {
		return false, nil
	}
	ctx, cancel := context.WithTimeout(ctx, storeCallTimeout)
	defer cancel()
	found, err := records.HasPersonalAppRecords(ctx, job.OrgID, job.OwnerID, job.AppID)
	if err != nil {
		return false, personalAppBaselineError(ctx, err)
	}
	return found, nil
}
