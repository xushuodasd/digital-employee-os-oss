package dialogstore

import (
	"context"
	"errors"
	"regexp"

	"github.com/deos/control-plane/internal/store"
	"github.com/jackc/pgx/v5"
)

// Explicit temporary delivery takes precedence over the default private release.
// Match requests about delivery without treating a feature such as a preview
// button or a draft editor as an instruction to withhold the app.
var draftOnlyRequest = regexp.MustCompile(
	`(?i)(?:先|只|仅|暂时|暂且)\s*(?:要|做(?:个|一个|成)?|出(?:个|一个)?|生成|给我|让我|想要?|需要|提供)?\s*(?:一个|个|一下)?\s*` +
		`(?:预览|草稿|试(?:试|一下)|看(?:看)?(?:效果|页面|样子|一下)?)` +
		`|(?:不要|别|不必|不用|先不|暂不|无需|不想)(?:把它|把这个应用)?(?:自动|直接|先)?(?:发布|上架|保存|添加|放|装|上桌面|生成图标)` +
		`|(?:做|做成|给我|出|生成|保存为)(?:一个|个|一份|份)?(?:草稿|预览)(?:$|[，,。.!！、\s]|给我|看看|就好|即可)` +
		`|(?:只|仅)(?:供|作|用于)预览|(?:预览|草稿)(?:版(?:本)?|即可|就好|就行)` +
		`|\b(?:preview\s+only|draft\s+only|as\s+a\s+draft|(?:just|only)\s+(?:a\s+)?(?:draft|preview)|(?:do\s+not|don't|never)\s+(?:publish|install|pin))\b`)

// Finish already holds the claimed run lock. Only the first sealed version
// created by an ordinary chat may acquire an empty release pointer here. A
// revision, failed build, or concurrent user publication keeps its own state.
func publishFirstDialogApp(ctx context.Context, tx pgx.Tx, job Job) (bool, error) {
	if _, err := tx.Exec(ctx, `SELECT set_config('app.org_id',$1,true), set_config('app.personal_app_owner_id',$2,true)`, job.OrgID, job.OwnerID); err != nil {
		return false, err
	}
	var request, appID string
	err := tx.QueryRow(ctx, `
        SELECT m.content, v.app_id FROM agent_conversation_runs child
        JOIN agent_conversation_runs parent ON parent.id=child.client_key::uuid AND parent.purpose='conversation'
          AND parent.org_id=child.org_id AND parent.owner_user_id=child.owner_user_id AND parent.workspace_id=child.workspace_id
        JOIN agent_conversation_messages m ON m.run_id=parent.id AND m.org_id=parent.org_id
          AND m.workspace_id=parent.workspace_id AND m.conversation_id=parent.conversation_id AND m.role='user'
        JOIN personal_app_versions v ON v.id=child.id AND v.app_id=child.app_id
          AND v.org_id=child.org_id AND v.owner_user_id=child.owner_user_id AND v.version_number=1
        WHERE child.id=$1 AND child.org_id=$2 AND child.workspace_id=$3 AND child.owner_user_id=$4
    `, job.RunID, job.OrgID, job.WorkspaceID, job.OwnerID).Scan(&request, &appID)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if draftOnlyRequest.MatchString(request) {
		return false, nil
	}
	_, err = store.PublishPersonalAppVersionTx(ctx, tx, job.OrgID, job.OwnerID, appID, job.RunID, "", job.RunID)
	if errors.Is(err, store.ErrVersionConflict) || errors.Is(err, store.ErrNotFound) {
		return false, nil
	}
	return err == nil, err
}
