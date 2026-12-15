package programapp

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"image"
	_ "image/jpeg"
	_ "image/png"
	"regexp"
)

const MaxImageBytes = 512 << 10

var importedImageName = regexp.MustCompile(`^user-image-[0-9a-f]{32}\.(png|jpg)$`)

type ImageInfo struct {
	Name     string
	MimeType string
	Width    int
	Height   int
}

// InspectImage bounds dimensions and verifies format using the image decoder.
// Only raster image data can enter the private source as an imported asset.
func InspectImage(data []byte) (ImageInfo, error) {
	if len(data) == 0 || len(data) > MaxImageBytes {
		return ImageInfo{}, fmt.Errorf("%w: image size exceeds its limit", ErrInvalid)
	}
	cfg, format, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil || cfg.Width < 1 || cfg.Height < 1 || cfg.Width > 4096 || cfg.Height > 4096 {
		return ImageInfo{}, fmt.Errorf("%w: image format or dimensions are invalid", ErrInvalid)
	}
	digest := sha256.Sum256(data)
	info := ImageInfo{Width: cfg.Width, Height: cfg.Height, Name: "user-image-" + hex.EncodeToString(digest[:16])}
	switch format {
	case "png":
		info.MimeType, info.Name = "image/png", info.Name+".png"
	case "jpeg":
		info.MimeType, info.Name = "image/jpeg", info.Name+".jpg"
	default:
		return ImageInfo{}, fmt.Errorf("%w: only PNG and JPEG images are supported", ErrInvalid)
	}
	return info, nil
}

// ImportImage copies a user-selected asset into the private project draft.
// Normal model write tools cannot create or overwrite these reserved files.
func (s *Service) ImportImage(ctx context.Context, p Project, data []byte) (ImageInfo, error) {
	if err := p.validate(); err != nil {
		return ImageInfo{}, err
	}
	info, err := InspectImage(data)
	if err != nil {
		return ImageInfo{}, err
	}
	if err := s.checkDraftCapacity(ctx, p, info.Name); err != nil {
		return ImageInfo{}, err
	}
	if err := s.writeImmutable(ctx, p, p.draft(), info.Name, data); err != nil {
		return ImageInfo{}, err
	}
	return info, nil
}
