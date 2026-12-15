package dialogofficial

import (
	"bytes"
	"encoding/json"
	"image"
	"image/png"
	"net/http"
	"testing"
)

func TestToolRunDescribesConsentedSyntheticImagesThroughPinnedOfficialModel(t *testing.T) {
	var raw bytes.Buffer
	if err := png.Encode(&raw, image.NewRGBA(image.Rect(0, 0, 2, 3))); err != nil {
		t.Fatal(err)
	}
	gateway := newTestGateway(t, func(w http.ResponseWriter, _ *http.Request) {
		writeJSONResponse(w, http.StatusOK, `{"models":[{"id":"dialog-default","enabled":true,"default":true,"capabilities":["chat","tools","image_understanding"]}]}`)
	}, func(w http.ResponseWriter, _ *http.Request) {
		writeJSONResponse(w, http.StatusOK, `{"model":"dialog-default","choices":[{"finish_reason":"stop","message":{"role":"assistant","content":"可见报错：测试错误"}}]}`)
	})
	client, err := New(gateway.URL, testToken, "")
	if err != nil {
		t.Fatal(err)
	}
	run, err := client.ForToolRun(t.Context(), testOrganization, testOwner, testRun)
	if err != nil || run.DescribeReferenceImages == nil {
		t.Fatalf("missing vision on verified model: %+v, %v", run, err)
	}
	description, err := run.DescribeReferenceImages(t.Context(), []ImageReference{{
		Name: "synthetic.png", MimeType: "image/png", Data: raw.Bytes(),
	}})
	if err != nil || description != "可见报错：测试错误" {
		t.Fatalf("description=%q err=%v", description, err)
	}
	request := gateway.only(t, invokeHTTPPath)
	var body struct {
		Model, Capability string
		Input             imageDescriptionInput
	}
	if err := json.Unmarshal(request.body, &body); err != nil ||
		body.Model != defaultDialogID || body.Capability != imageDescriptionCapability ||
		len(body.Input.Attachments) != 1 ||
		!bytes.Equal(body.Input.Attachments[0].Data, raw.Bytes()) ||
		body.Input.Attachments[0].MimeType != "image/png" ||
		request.header.Get("Idempotency-Key") != idempotencyKey(testOrganization, testOwner, testRun, 0) {
		t.Fatalf("unexpected pinned vision protocol: %+v, %v", body, err)
	}
}

func TestDialogRunWithoutVerifiedVisionHasNoImageInvocation(t *testing.T) {
	gateway := newTestGateway(t, func(w http.ResponseWriter, _ *http.Request) {
		writeJSONResponse(w, http.StatusOK, toolCatalog)
	}, func(w http.ResponseWriter, _ *http.Request) {
		t.Error("model lacking verified vision was invoked")
		w.WriteHeader(http.StatusInternalServerError)
	})
	client, err := New(gateway.URL, testToken, "")
	if err != nil {
		t.Fatal(err)
	}
	run, err := client.ForDialogRun(t.Context(), testOrganization, testOwner, testRun)
	if err != nil || run.DescribeReferenceImages != nil {
		t.Fatalf("unverified model exposed vision: %+v, %v", run, err)
	}
}
