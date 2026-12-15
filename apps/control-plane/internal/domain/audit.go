package domain

import (
	"crypto/sha256"
	"encoding/hex"
	"strconv"
	"time"
)

// AuditHash computes one link of the per-tenant audit hash chain. The payload
// is deliberately canonical and stable: previous hash, microsecond timestamp,
// tenant, actor, action, resource and trace fields joined by "|".
func AuditHash(
	prevHash, orgID, actorID, action, resourceType, resourceID, payloadHash, traceID string,
	createdAt time.Time,
) string {
	payload := prevHash + "|" +
		strconv.FormatInt(createdAt.UTC().UnixMicro(), 10) + "|" +
		orgID + "|" + actorID + "|" + action + "|" +
		resourceType + "|" + resourceID + "|" + payloadHash + "|" + traceID
	sum := sha256.Sum256([]byte(payload))
	return hex.EncodeToString(sum[:])
}
