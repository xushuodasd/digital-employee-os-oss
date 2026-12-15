package dialogstore

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
)

const (
	ProgramImageMaxFiles       = 4
	ProgramImagesMaxTotalBytes = 1 << 20
	ProgramImageAsset          = "asset"
	ProgramImageReference      = "reference"
	programImagesTool          = "internal.personal_app_program_images"
)

var programImagePath = regexp.MustCompile(`^xunxing-attachments/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpg|jpeg)$`)

const joinProgramImages = `
	LEFT JOIN LATERAL (
		SELECT images.content
		FROM agent_conversation_messages images
		JOIN agent_conversation_runs build ON build.id=images.run_id AND build.org_id=images.org_id
		  AND build.workspace_id=images.workspace_id AND build.conversation_id=images.conversation_id
		  AND build.purpose IN ('conversation', 'personal_app_build')
		WHERE m.role='user' AND images.run_id=m.run_id AND images.org_id=$1
		  AND images.workspace_id=$2 AND images.conversation_id=$3 AND images.role='tool' AND images.tool=$5
		ORDER BY images.seq LIMIT 1
	) program_images ON true
`

// ProgramImage identifies an explicitly selected file in the current user's
// personal workspace. Image data is never persisted in the conversation DB.
type ProgramImage struct {
	Path    string `json:"path"`
	Name    string `json:"name"`
	Purpose string `json:"purpose"`
	SHA256  string `json:"sha256"`
	// ModelReadConsent is per-image, per-turn consent to transmit the
	// uploaded bytes to the configured official model for paid analysis.
	ModelReadConsent bool `json:"modelReadConsent,omitempty"`
}

func encodeProgramImages(images []ProgramImage) (string, error) {
	if len(images) == 0 {
		return "", nil
	}
	if len(images) > ProgramImageMaxFiles {
		return "", invalid("最多可附加 4 张图片")
	}
	seen := make(map[string]bool, len(images))
	for _, image := range images {
		digest, err := hex.DecodeString(image.SHA256)
		if !programImagePath.MatchString(image.Path) || seen[image.Path] ||
			strings.TrimSpace(image.Name) == "" || !utf8.ValidString(image.Name) || utf8.RuneCountInString(image.Name) > 120 ||
			strings.ContainsFunc(image.Name, unicode.IsControl) || strings.ContainsAny(image.Name, "/\\") ||
			err != nil || len(digest) != sha256.Size || hex.EncodeToString(digest) != image.SHA256 {
			return "", invalid("图片路径、名称、用途或校验值无效")
		}
		switch image.Purpose {
		case ProgramImageAsset:
			if image.ModelReadConsent {
				return "", invalid("网页素材不能同时授权模型读图")
			}
		case ProgramImageReference:
			if !image.ModelReadConsent {
				return "", invalid("模型读图需要明确同意向当前配置的七曜官方模型发送这张图片")
			}
		default:
			return "", invalid("图片用途无效")
		}
		seen[image.Path] = true
	}
	encoded, err := json.Marshal(images)
	return string(encoded), err
}

func hasProgramImageAssets(images []ProgramImage) bool {
	for _, image := range images {
		if image.Purpose == ProgramImageAsset {
			return true
		}
	}
	return false
}

func imageBoundHash(baseHash, encodedImages string) string {
	if encodedImages == "" {
		return baseHash
	}
	digest := sha256.Sum256([]byte(baseHash + "\x00" + encodedImages))
	return hex.EncodeToString(digest[:])
}

func recordProgramImages(ctx context.Context, tx pgx.Tx, orgID, workspaceID, conversationID, runID, encoded string) error {
	if encoded == "" {
		return nil
	}
	_, err := tx.Exec(ctx, `
		INSERT INTO agent_conversation_messages(org_id, workspace_id, conversation_id, run_id, role, content, tool)
		VALUES($1,$2,$3,$4,'tool',$5,$6)
	`, orgID, workspaceID, conversationID, runID, encoded, programImagesTool)
	return err
}

func decodeProgramImages(encoded string) ([]ProgramImage, error) {
	if encoded == "" {
		return nil, nil
	}
	var images []ProgramImage
	if err := json.Unmarshal([]byte(encoded), &images); err != nil {
		return nil, err
	}
	_, err := encodeProgramImages(images)
	return images, err
}
