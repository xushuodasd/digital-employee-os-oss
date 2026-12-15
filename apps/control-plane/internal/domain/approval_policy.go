package domain

import (
	"fmt"
	"sort"
	"strings"
	"time"
)

const (
	// DefaultHighRiskMinApprovers is the baseline dual-control requirement.
	DefaultHighRiskMinApprovers = 2
	// MaxApprovalApprovers bounds tenant policy configuration.
	MaxApprovalApprovers = 10
)

// DefaultHighRiskApprovalKinds is the built-in list. Tenants can override any
// kind, including disabling a default, through approval_policies.
var DefaultHighRiskApprovalKinds = []string{"contract", "payment", "data_export"}

// ApprovalPolicy is the effective policy for one approval kind.
type ApprovalPolicy struct {
	Kind         string     `json:"kind"`
	HighRisk     bool       `json:"highRisk"`
	MinApprovers int        `json:"minApprovers"`
	Configured   bool       `json:"configured"`
	UpdatedAt    *time.Time `json:"updatedAt,omitempty"`
}

func IsHighRiskApprovalKind(kind string) bool {
	for _, candidate := range DefaultHighRiskApprovalKinds {
		if kind == candidate {
			return true
		}
	}
	return false
}

// DefaultApprovalPolicy returns the built-in policy for a kind.
func DefaultApprovalPolicy(kind string) ApprovalPolicy {
	if IsHighRiskApprovalKind(kind) {
		return ApprovalPolicy{
			Kind:         kind,
			HighRisk:     true,
			MinApprovers: DefaultHighRiskMinApprovers,
		}
	}
	return ApprovalPolicy{Kind: kind}
}

// MergeApprovalPolicies overlays tenant overrides on the built-in defaults.
func MergeApprovalPolicies(overrides []ApprovalPolicy) []ApprovalPolicy {
	merged := make(map[string]ApprovalPolicy, len(DefaultHighRiskApprovalKinds)+len(overrides))
	for _, kind := range DefaultHighRiskApprovalKinds {
		merged[kind] = DefaultApprovalPolicy(kind)
	}
	for _, policy := range overrides {
		policy.Configured = true
		merged[policy.Kind] = policy
	}
	result := make([]ApprovalPolicy, 0, len(merged))
	for _, policy := range merged {
		result = append(result, policy)
	}
	sort.Slice(result, func(i, j int) bool { return result[i].Kind < result[j].Kind })
	return result
}

// NormalizeApprovalKind lowercases and trims a kind for stable storage keys.
func NormalizeApprovalKind(kind string) string {
	return strings.ToLower(strings.TrimSpace(kind))
}

// ValidateApprovalPolicyInput checks a tenant policy override.
func ValidateApprovalPolicyInput(kind string, highRisk bool, minApprovers int) error {
	kind = NormalizeApprovalKind(kind)
	if kind == "" || len(kind) > 64 {
		return fmt.Errorf("approval kind must be 1-64 characters")
	}
	for _, char := range kind {
		if (char >= 'a' && char <= 'z') || (char >= '0' && char <= '9') || char == '_' || char == '-' {
			continue
		}
		return fmt.Errorf("approval kind may only contain a-z, 0-9, _ and -")
	}
	if highRisk {
		if minApprovers < 2 || minApprovers > MaxApprovalApprovers {
			return fmt.Errorf("high-risk minApprovers must be between 2 and %d", MaxApprovalApprovers)
		}
		return nil
	}
	if minApprovers != 0 {
		return fmt.Errorf("minApprovers must be 0 when high-risk is disabled")
	}
	return nil
}

// ValidateApprovalPolicyWith enforces a concrete tenant policy.
func ValidateApprovalPolicyWith(
	kind, mode string,
	approvers []string,
	requesterID string,
	policy ApprovalPolicy,
) error {
	if !policy.HighRisk {
		return nil
	}
	if mode != "all" {
		return fmt.Errorf("high-risk approval kind %q requires mode all", kind)
	}
	required := policy.MinApprovers
	if required < 2 {
		required = 2
	}
	if countEligibleApprovers(approvers, requesterID) < required {
		return fmt.Errorf(
			"high-risk approval kind %q requires at least %d approvers other than the requester",
			kind, required,
		)
	}
	return nil
}

// ValidateApprovalPolicy enforces the built-in policy. Kept for callers that
// do not have tenant configuration available.
func ValidateApprovalPolicy(kind, mode string, approvers []string, requesterID string) error {
	return ValidateApprovalPolicyWith(kind, mode, approvers, requesterID, DefaultApprovalPolicy(kind))
}

func countEligibleApprovers(approvers []string, requesterID string) int {
	distinct := make(map[string]struct{}, len(approvers))
	for _, id := range approvers {
		if id == "" || id == requesterID {
			continue
		}
		distinct[id] = struct{}{}
	}
	return len(distinct)
}
