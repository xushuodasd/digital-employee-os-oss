package domain

import "encoding/json"

const OfficialAppStateMaxBytes = 256 * 1024

type OfficialAppUserState struct {
	Revision int64           `json:"revision"`
	Data     json.RawMessage `json:"data"`
}
