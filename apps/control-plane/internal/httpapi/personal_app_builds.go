package httpapi

import (
	"net/http"
	"os"
	"strconv"
	"strings"

	"github.com/deos/control-plane/internal/cloudagent/dialogstore"
)

// personalAppBuilds requires an explicit opt-in paired with the app build worker.
// Ordinary dialog stores alone do not enable personal app builds.
func personalAppBuildsEnabled() bool {
	enabled, _ := strconv.ParseBool(strings.TrimSpace(os.Getenv("DEOS_PERSONAL_APP_BUILD_ENABLED")))
	return enabled
}

func (m *appHandlers) personalAppBuilds(enabled bool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		claims := m.cloudAgentDialogAccess(w, r)
		if claims == nil {
			return
		}
		if !enabled {
			m.writeAgentDialogError(w, r, dialogstore.ErrPersonalAppBuildUnavailable)
			return
		}
		if !m.requirePaidModelAdmission(w, r, claims.OrgID, claims.Subject) {
			return
		}
		key, ok := agentDialogIdempotencyKey(w, r)
		if !ok {
			return
		}
		var input agentDialogMessageInput
		if err := decodeJSON(w, r, &input); err != nil {
			writeError(w, http.StatusBadRequest, "BAD_REQUEST",
				"个人应用构建消息格式无效", traceIDFrom(r.Context()))
			return
		}
		turn, err := m.cloudAgentDialog.EnqueuePersonalAppTurn(
			r.Context(), claims.OrgID, r.PathValue("workspaceId"), claims.Subject, claims.Subject,
			traceIDFrom(r.Context()), key,
			dialogstore.PersonalAppTurnInput{Mode: dialogstore.PersonalAppCreate, Message: input.Message, Images: input.Images},
		)
		if err != nil {
			m.writeAgentDialogError(w, r, err)
			return
		}
		writeJSON(w, http.StatusAccepted, map[string]string{
			"conversationId": turn.ConversationID,
			"runId":          turn.RunID,
			"appId":          turn.AppID,
		})
	}
}
