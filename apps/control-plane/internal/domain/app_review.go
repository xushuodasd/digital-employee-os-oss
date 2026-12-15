package domain

import (
	"fmt"
	"strings"
	"unicode/utf8"
)

// ValidateAppReview 校验应用评价输入：1–5 星，评论可为空但不超过 500 字。
func ValidateAppReview(rating int, comment string) error {
	if rating < 1 || rating > 5 {
		return fmt.Errorf("rating must be between 1 and 5")
	}
	if utf8.RuneCountInString(strings.TrimSpace(comment)) > 500 {
		return fmt.Errorf("comment must be at most 500 characters")
	}
	return nil
}
