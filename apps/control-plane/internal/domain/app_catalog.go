package domain

import "fmt"

// ValidateAppStatus 限制目录状态只允许 published 或 hidden。
func ValidateAppStatus(status string) error {
	if status != "published" && status != "hidden" {
		return fmt.Errorf("status must be published or hidden")
	}
	return nil
}
