package programapp

import (
	"bytes"
	"errors"
	"image"
	"image/png"
	"slices"
	"testing"
)

func TestImportedImageIncludedInCheckedAndSeededProgramSource(t *testing.T) {
	service, node := newProgramNode(t)
	ctx := t.Context()
	var raw bytes.Buffer
	if err := png.Encode(&raw, image.NewRGBA(image.Rect(0, 0, 2, 3))); err != nil {
		t.Fatal(err)
	}
	info, err := service.ImportImage(ctx, testProject, raw.Bytes())
	if err != nil || info.MimeType != "image/png" || info.Width != 2 || info.Height != 3 {
		t.Fatalf("imported image = %+v, %v", info, err)
	}
	if err := service.Write(ctx, testProject, info.Name, []byte("replacement")); !errors.Is(err, ErrInvalid) {
		t.Fatalf("text model tool rewrote an imported asset: %v", err)
	}
	if _, err := service.Read(ctx, testProject, info.Name); !errors.Is(err, ErrInvalid) {
		t.Fatalf("text model tool exposed raw image bytes: %v", err)
	}
	if err := service.Write(ctx, testProject, "main.py", []byte("print('checked image')")); err != nil {
		t.Fatal(err)
	}
	digest, err := service.Check(ctx, testProject)
	if err != nil {
		t.Fatal(err)
	}
	next := testProject
	next.VersionID = "00000000-0000-0000-0000-000000000006"
	names, err := service.SeedDraft(ctx, next, testProject.VersionID, digest)
	if err != nil || !slices.Contains(names, info.Name) {
		t.Fatalf("seeded files = %v, %v", names, err)
	}
	node.mu.Lock()
	defer node.mu.Unlock()
	for _, volume := range []string{testProject.source(digest), next.draft()} {
		if node.files[volume][info.Name] != raw.String() {
			t.Fatalf("volume %s does not contain the unchanged image asset", volume)
		}
	}
}
