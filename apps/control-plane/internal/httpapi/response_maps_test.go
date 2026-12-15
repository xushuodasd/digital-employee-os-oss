package httpapi

import (
	"go/ast"
	"go/parser"
	"go/token"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"testing"
)

// responseMapAllowlist freezes every anonymous response map. Adding one more
// drifts further from the OpenAPI contract, so the author must either define a
// typed response or deliberately extend the list in review.
const responseMapAllowlist = "testdata/response_map_allowlist.txt"

func TestWriteJSONResponseMapsStayFrozen(t *testing.T) {
	counts := collectAnonymousResponseMaps(t)
	if os.Getenv("UPDATE_RESPONSE_MAP_ALLOWLIST") == "1" {
		if err := os.WriteFile(responseMapAllowlist, []byte(formatResponseMaps(counts)), 0o644); err != nil {
			t.Fatal(err)
		}
		t.Logf("updated %s with %d entries", responseMapAllowlist, len(counts))
		return
	}
	raw, err := os.ReadFile(responseMapAllowlist)
	if err != nil {
		t.Fatalf("read allowlist (run with UPDATE_RESPONSE_MAP_ALLOWLIST=1): %v", err)
	}
	if want, got := string(raw), formatResponseMaps(counts); want != got {
		t.Fatalf("anonymous writeJSON maps changed.\nPrefer a typed response struct; otherwise review and regenerate:\n"+
			"  UPDATE_RESPONSE_MAP_ALLOWLIST=1 go test -run TestWriteJSONResponseMapsStayFrozen ./internal/httpapi\n\n--- want ---\n%s\n--- got ---\n%s",
			want, got)
	}
}

func collectAnonymousResponseMaps(t *testing.T) map[string]int {
	t.Helper()
	files, err := filepath.Glob("*.go")
	if err != nil {
		t.Fatal(err)
	}
	counts := make(map[string]int)
	fset := token.NewFileSet()
	for _, name := range files {
		if strings.HasSuffix(name, "_test.go") {
			continue
		}
		file, err := parser.ParseFile(fset, name, nil, 0)
		if err != nil {
			t.Fatalf("parse %s: %v", name, err)
		}
		for _, decl := range file.Decls {
			fn, ok := decl.(*ast.FuncDecl)
			if !ok || fn.Body == nil {
				continue
			}
			ast.Inspect(fn.Body, func(node ast.Node) bool {
				call, ok := node.(*ast.CallExpr)
				if !ok || len(call.Args) != 3 {
					return true
				}
				if ident, ok := call.Fun.(*ast.Ident); !ok || ident.Name != "writeJSON" {
					return true
				}
				lit, ok := call.Args[2].(*ast.CompositeLit)
				if !ok || !isStringAnyMap(lit.Type) {
					return true
				}
				counts[name+":"+fn.Name.Name]++
				return true
			})
		}
	}
	return counts
}

func isStringAnyMap(expr ast.Expr) bool {
	mapType, ok := expr.(*ast.MapType)
	if !ok {
		return false
	}
	key, ok := mapType.Key.(*ast.Ident)
	if !ok || key.Name != "string" {
		return false
	}
	switch value := mapType.Value.(type) {
	case *ast.Ident:
		return value.Name == "any"
	case *ast.InterfaceType:
		return value.Methods == nil || len(value.Methods.List) == 0
	default:
		return false
	}
}

func formatResponseMaps(counts map[string]int) string {
	keys := make([]string, 0, len(counts))
	for key := range counts {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	var builder strings.Builder
	for _, key := range keys {
		builder.WriteString(key)
		builder.WriteString(" ")
		builder.WriteString(strconv.Itoa(counts[key]))
		builder.WriteString("\n")
	}
	return builder.String()
}
