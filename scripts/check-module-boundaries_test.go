package boundaries

import (
	"errors"
	"fmt"
	"go/parser"
	"go/token"
	"io/fs"
	"os"
	"path"
	"slices"
	"strconv"
	"strings"
	"testing"
	"testing/fstest"
)

type importBoundary struct {
	directory string
	forbidden []string
	allowed   []string
	reason    string
	optional  bool
}

func TestGoModuleBoundaries(t *testing.T) {
	const (
		repo          = "github.com/deos"
		controlPlane  = repo + "/control-plane/internal/"
		nodeAgent     = repo + "/node-agent/internal/"
		cloudAgentDir = "apps/control-plane/internal/cloudagent/"
		nodeAgentDir  = "apps/node-agent/internal/"
	)
	nodeHost := []string{nodeAgent + "httpapi", repo + "/control-plane", repo + "/ai-gateway"}
	boundaries := []importBoundary{
		{
			directory: cloudAgentDir + "qiyaoengine",
			forbidden: []string{repo},
			allowed:   []string{controlPlane + "cloudagent/qiyaoengine"},
			reason:    "the portable Qiyao engine takes model and tool calls from its host",
		},
		{
			directory: cloudAgentDir + "dialogofficial",
			forbidden: []string{repo},
			allowed:   []string{controlPlane + "cloudagent/dialogofficial"},
			reason:    "the official model client depends on the gateway's HTTP contract",
		},
		{
			directory: "apps/control-plane/internal/programapp",
			forbidden: []string{controlPlane + "cloudagent", controlPlane + "httpapi", repo + "/ai-gateway"},
			reason:    "program application runtime is independent of dialog, model providers and HTTP routing",
			optional:  true,
		},
	}
	for _, directory := range []string{"runtime", "containerruntime", "cgroup", "volume"} {
		boundaries = append(boundaries, importBoundary{
			directory: nodeAgentDir + directory,
			forbidden: nodeHost,
			reason:    "node host HTTP and publishing can use node runtime and storage packages",
		})
	}

	files := os.DirFS("..")
	for _, boundary := range boundaries {
		t.Run(path.Base(boundary.directory), func(t *testing.T) {
			if boundary.optional {
				if _, err := fs.Stat(files, boundary.directory); errors.Is(err, fs.ErrNotExist) {
					t.Skip("package not present")
				}
			}
			violations, err := checkGoImports(files, boundary)
			if err != nil {
				t.Fatal(err)
			}
			for _, violation := range violations {
				t.Errorf("%s. %s", violation, boundary.reason)
			}
		})
	}
}

func TestGoBoundaryFindsImportsInPlatformSpecificFiles(t *testing.T) {
	files := fstest.MapFS{
		"engine/internal/traces_linux.go": {Data: []byte(`//go:build linux

package engine

import (
	_ "github.com/deos/example/engine/events"
	alias "github.com/deos/example/transport"
)`)},
	}
	boundary := importBoundary{
		directory: "engine",
		forbidden: []string{"github.com/deos"},
		allowed:   []string{"github.com/deos/example/engine"},
	}
	violations, err := checkGoImports(files, boundary)
	if err != nil {
		t.Fatal(err)
	}
	if len(violations) != 1 || !strings.Contains(violations[0], "engine/internal/traces_linux.go:7:") ||
		!strings.Contains(violations[0], "github.com/deos/example/transport") {
		t.Fatalf("expected one transport import violation with file and line, got %v", violations)
	}
}

func checkGoImports(fsys fs.FS, boundary importBoundary) ([]string, error) {
	var violations []string
	positions := token.NewFileSet()
	err := fs.WalkDir(fsys, boundary.directory, func(filename string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if entry.IsDir() || path.Ext(filename) != ".go" {
			return nil
		}
		content, err := fs.ReadFile(fsys, filename)
		if err != nil {
			return err
		}
		file, err := parser.ParseFile(positions, filename, content, parser.ImportsOnly)
		if err != nil {
			return err
		}
		for _, spec := range file.Imports {
			importPath, err := strconv.Unquote(spec.Path.Value)
			if err != nil {
				return fmt.Errorf("%s: %w", positions.Position(spec.Pos()), err)
			}
			if matchesImport(importPath, boundary.forbidden) && !matchesImport(importPath, boundary.allowed) {
				violations = append(violations, fmt.Sprintf("%s: disallowed import %q", positions.Position(spec.Pos()), importPath))
			}
		}
		return nil
	})
	return violations, err
}

func matchesImport(importPath string, prefixes []string) bool {
	return slices.ContainsFunc(prefixes, func(prefix string) bool {
		return importPath == prefix || strings.HasPrefix(importPath, prefix+"/")
	})
}
