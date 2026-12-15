package domain

import "testing"

func TestValidateApprovalPolicy(t *testing.T) {
	cases := []struct {
		name      string
		kind      string
		mode      string
		approvers []string
		requester string
		wantErr   bool
	}{
		{
			name: "general is not high risk", kind: "general", mode: "any",
			approvers: []string{"user-2"}, requester: "user-1",
		},
		{
			name: "contract requires all", kind: "contract", mode: "any",
			approvers: []string{"user-2", "user-3"}, requester: "user-1", wantErr: true,
		},
		{
			name: "contract requires two non-requesters", kind: "contract", mode: "all",
			approvers: []string{"user-1", "user-2"}, requester: "user-1", wantErr: true,
		},
		{
			name: "contract with two distinct approvers", kind: "contract", mode: "all",
			approvers: []string{"user-2", "user-3"}, requester: "user-1",
		},
		{
			name: "duplicate approver is one approver", kind: "payment", mode: "all",
			approvers: []string{"user-2", "user-2"}, requester: "user-1", wantErr: true,
		},
		{
			name: "data export with three approvers", kind: "data_export", mode: "all",
			approvers: []string{"user-2", "user-3", "user-4"}, requester: "user-1",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			err := ValidateApprovalPolicy(tc.kind, tc.mode, tc.approvers, tc.requester)
			if (err != nil) != tc.wantErr {
				t.Fatalf("err = %v, wantErr %v", err, tc.wantErr)
			}
		})
	}
}

func TestApprovalPolicyTenantOverride(t *testing.T) {
	// 租户把普通审批提升为高风险，要求 3 名非申请人审批人。
	policy := ApprovalPolicy{Kind: "general", HighRisk: true, MinApprovers: 3, Configured: true}
	if err := ValidateApprovalPolicyWith(
		"general", "all", []string{"user-2", "user-3"}, "user-1", policy,
	); err == nil {
		t.Fatal("two approvers should not satisfy minApprovers=3")
	}
	if err := ValidateApprovalPolicyWith(
		"general", "all", []string{"user-2", "user-3", "user-4"}, "user-1", policy,
	); err != nil {
		t.Fatalf("three approvers should satisfy policy: %v", err)
	}

	// 租户关闭默认高风险类型后，单审批人、或签即可。
	disabled := ApprovalPolicy{Kind: "payment", HighRisk: false, Configured: true}
	if err := ValidateApprovalPolicyWith(
		"payment", "any", []string{"user-2"}, "user-1", disabled,
	); err != nil {
		t.Fatalf("disabled high-risk should allow single approver: %v", err)
	}
}

func TestValidateApprovalPolicyInput(t *testing.T) {
	cases := []struct {
		name     string
		kind     string
		highRisk bool
		min      int
		wantErr  bool
	}{
		{name: "default off", kind: "general", highRisk: false, min: 0},
		{name: "enabled dual", kind: "general", highRisk: true, min: 2},
		{name: "enabled three", kind: "contract", highRisk: true, min: 3},
		{name: "off with min", kind: "general", highRisk: false, min: 2, wantErr: true},
		{name: "enabled single", kind: "general", highRisk: true, min: 1, wantErr: true},
		{name: "too many", kind: "general", highRisk: true, min: 11, wantErr: true},
		{name: "empty kind", kind: "", highRisk: true, min: 2, wantErr: true},
		{name: "invalid chars", kind: "合同", highRisk: true, min: 2, wantErr: true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			err := ValidateApprovalPolicyInput(tc.kind, tc.highRisk, tc.min)
			if (err != nil) != tc.wantErr {
				t.Fatalf("err = %v, wantErr %v", err, tc.wantErr)
			}
		})
	}
}

func TestMergeApprovalPolicies(t *testing.T) {
	merged := MergeApprovalPolicies([]ApprovalPolicy{
		{Kind: "payment", HighRisk: false},
		{Kind: "general", HighRisk: true, MinApprovers: 3},
	})
	byKind := make(map[string]ApprovalPolicy, len(merged))
	for _, policy := range merged {
		byKind[policy.Kind] = policy
	}
	if !byKind["contract"].HighRisk || byKind["contract"].MinApprovers != 2 || byKind["contract"].Configured {
		t.Fatalf("contract default = %+v", byKind["contract"])
	}
	if byKind["payment"].HighRisk || !byKind["payment"].Configured {
		t.Fatalf("payment override = %+v", byKind["payment"])
	}
	if !byKind["general"].HighRisk || byKind["general"].MinApprovers != 3 {
		t.Fatalf("general override = %+v", byKind["general"])
	}
}
