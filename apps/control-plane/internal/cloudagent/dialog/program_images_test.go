package dialog

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"image"
	"image/png"
	"strings"
	"testing"

	"github.com/deos/control-plane/internal/cloudagent/dialogofficial"
	"github.com/deos/control-plane/internal/cloudagent/dialogstore"
	"github.com/deos/control-plane/internal/programapp"
	"github.com/deos/control-plane/internal/workspace"
)

type imageDialogFixture struct {
	*fakeModel
	describe dialogofficial.ImageDescription
}

func (fixture imageDialogFixture) ForDialogRun(ctx context.Context, orgID, ownerID, runID string) (dialogofficial.DialogRun, error) {
	run, err := fixture.fakeModel.ForDialogRun(ctx, orgID, ownerID, runID)
	run.DescribeReferenceImages = fixture.describe
	return run, err
}

func TestOrdinaryDialogReadsOnlyTheCurrentConsentedImage(t *testing.T) {
	var raw bytes.Buffer
	if err := png.Encode(&raw, image.NewRGBA(image.Rect(0, 0, 2, 3))); err != nil {
		t.Fatal(err)
	}
	job := *testJob()
	sum := sha256.Sum256(raw.Bytes())
	image := dialogstore.ProgramImage{
		Path: "xunxing-attachments/01234567-89ab-4def-8123-456789abcdef.png",
		Name: "合成错误.png", Purpose: dialogstore.ProgramImageReference, SHA256: hex.EncodeToString(sum[:]),
	}
	store := &fakeStore{history: []Message{{
		Role: "user", RunID: job.RunID, Content: "图中报错是什么？", Images: []dialogstore.ProgramImage{image},
	}}}
	model := &fakeModel{content: `{"action":"final","content":"图中可见测试错误。"}`}
	worker := testWorker(t, store, activeDirectory(), model)
	reads := 0
	worker.model = imageDialogFixture{fakeModel: model, describe: func(_ context.Context, images []dialogofficial.ImageReference) (string, error) {
		reads++
		if len(images) != 1 || !bytes.Equal(images[0].Data, raw.Bytes()) || images[0].MimeType != "image/png" {
			t.Fatalf("unexpected data reached mock vision: %v", images)
		}
		return "可见报错：测试错误", nil
	}}
	ctx := t.Context()
	volume, err := workspace.EnsureVolume(ctx, worker.volumes, activeDirectory().ws)
	if err != nil {
		t.Fatal(err)
	}
	if err := worker.volumes.Upload(ctx, volume.ID, job.OrgID, image.Path, bytes.NewReader(raw.Bytes()), int64(raw.Len())); err != nil {
		t.Fatal(err)
	}
	if _, err := worker.execute(ctx, job); !errors.Is(err, errImageReadConsent) || reads != 0 || model.callCount() != 0 {
		t.Fatalf("missing consent: err=%v vision=%d model=%d", err, reads, model.callCount())
	}
	store.history[0].Images[0].ModelReadConsent = true
	answer, err := worker.execute(ctx, job)
	if err != nil || answer.Content != "图中可见测试错误。" || reads != 1 || model.callCount() != 1 ||
		!strings.Contains(model.snapshot()[0].messages[0].Content, "可见报错：测试错误") {
		t.Fatalf("consented reference: answer=%+v err=%v vision=%d", answer, err, reads)
	}
	store.history = append(store.history, Message{Role: "assistant", RunID: job.RunID, Content: answer.Content})
	job.RunID = "run-followup"
	store.history = append(store.history, Message{Role: "user", RunID: job.RunID, Content: "下一步呢？"})
	if _, err := worker.execute(ctx, job); err != nil || reads != 1 {
		t.Fatalf("the prior image was read again: vision=%d err=%v", reads, err)
	}
}

func TestReferencePayloadOmitsLocalAssetsAndUnconsentedImages(t *testing.T) {
	images := []verifiedProgramImage{
		{attachment: dialogstore.ProgramImage{Purpose: dialogstore.ProgramImageAsset}, data: []byte("local-only")},
		{attachment: dialogstore.ProgramImage{Purpose: dialogstore.ProgramImageReference}, data: []byte("no-consent")},
		{
			attachment: dialogstore.ProgramImage{Purpose: dialogstore.ProgramImageReference, ModelReadConsent: true},
			info:       programapp.ImageInfo{Name: "user-image-00000000000000000000000000000000.png", MimeType: "image/png"},
			data:       []byte("synthetic-consented"),
		},
	}
	published := referenceImageInputs(images)
	if len(published) != 1 || string(published[0].Data) != "synthetic-consented" || published[0].Name != "reference-1.png" {
		t.Fatalf("unexpected reference-image payload: %+v", published)
	}
}
