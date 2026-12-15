package domain

import "time"

const (
	PilotTrial    = "trial"
	PilotPersonal = "personal"
	PilotTeam     = "team"

	QiyaoMicrosPerPoint = 10_000
	MaxQiyaoGrantPoints = ((1 << 53) - 1) / QiyaoMicrosPerPoint
)

type PilotPolicy struct {
	Seats         int
	Duration      time.Duration
	InitialMicros int64
	RequestMicros int64
	ExtraMicros   int64
}

func PilotTierPolicy(tier string) (PilotPolicy, bool) {
	const unit = 1_000_000
	switch tier {
	case PilotTrial:
		return PilotPolicy{Seats: 1, Duration: 7 * 24 * time.Hour, InitialMicros: 2 * unit, RequestMicros: 2 * unit, ExtraMicros: 2 * unit}, true
	case PilotPersonal:
		return PilotPolicy{Seats: 1, Duration: 30 * 24 * time.Hour, InitialMicros: 20 * unit, RequestMicros: 10 * unit, ExtraMicros: 20 * unit}, true
	case PilotTeam:
		return PilotPolicy{Seats: 5, Duration: 30 * 24 * time.Hour, InitialMicros: 80 * unit, RequestMicros: 40 * unit, ExtraMicros: 80 * unit}, true
	default:
		return PilotPolicy{}, false
	}
}

type PilotStatus struct {
	Status                string     `json:"status"`
	Tier                  string     `json:"tier,omitempty"`
	ExpiresAt             *time.Time `json:"expiresAt,omitempty"`
	SeatLimit             int        `json:"seatLimit,omitempty"`
	Wallet                *Wallet    `json:"wallet,omitempty"`
	Managed               bool       `json:"managed"`
	Enforced              bool       `json:"enforced"`
	CanRequestCredit      bool       `json:"canRequestCredit"`
	CanViewCreditRequests bool       `json:"canViewCreditRequests"`
	CanOperate            bool       `json:"canOperate"`
	RequestLimitMicros    *int64     `json:"requestLimitMicros,omitempty"`
	RemainingCreditMicros *int64     `json:"remainingCreditMicros,omitempty"`
}

type PilotInvite struct {
	ID          string    `json:"id"`
	UserID      string    `json:"userId"`
	Tier        string    `json:"tier"`
	Code        string    `json:"code,omitempty"`
	Status      string    `json:"status"`
	ExpiresAt   time.Time `json:"expiresAt"`
	GrantPoints int64     `json:"grantPoints"`
	IssuedBy    string    `json:"issuedBy,omitempty"`
}

type PilotCreditRequest struct {
	ID              string             `json:"id"`
	ApplicantID     string             `json:"applicantId"`
	RequestedMicros int64              `json:"requestedMicros"`
	ApprovedMicros  *int64             `json:"approvedMicros,omitempty"`
	Reason          string             `json:"reason"`
	DecisionReason  string             `json:"decisionReason,omitempty"`
	Status          string             `json:"status"`
	CreatedAt       time.Time          `json:"createdAt"`
	DecidedAt       *time.Time         `json:"decidedAt,omitempty"`
	Review          *PilotCreditReview `json:"review,omitempty"`
}

type PilotCreditReview struct {
	Wallet               Wallet    `json:"wallet"`
	SpentLast7DaysMicros int64     `json:"spentLast7DaysMicros"`
	GrantedMicros        int64     `json:"grantedMicros"`
	ExpiresAt            time.Time `json:"expiresAt"`
}

type PilotCreditDecision struct {
	Decision     string `json:"decision"`
	AmountMicros *int64 `json:"amountMicros,omitempty"`
	Reason       string `json:"reason,omitempty"`
}
