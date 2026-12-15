package testdb

import (
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"os"
	"slices"
	"strconv"
	"strings"
	"testing"
	"testing/fstest"
)

func TestPostgresFixturesUseVerifiedPools(t *testing.T) {
	if err := checkFixtureConnections(os.DirFS("../..")); err != nil {
		t.Fatal(err)
	}
}

func TestFixtureCheckRejectsUnguardedPool(t *testing.T) {
	files := fstest.MapFS{
		"internal/example/fixture_test.go": {Data: []byte(`
package example

import database "github.com/deos/control-plane/internal/db"

var pool, _ = database.Open(ctx, raw)
`)},
	}
	if err := checkFixtureConnections(files); err == nil {
		t.Fatal("fixture can bypass the database proof")
	}
}

func TestFixtureCheckRejectsManualTestDSN(t *testing.T) {
	files := fstest.MapFS{
		"internal/example/fixture_test.go": {Data: []byte(`
package example

var dsn = os.Getenv("TEST_DATABASE_URL")
`)},
	}
	if err := checkFixtureConnections(files); err == nil {
		t.Fatal("fixture can read the test database configuration outside testdb")
	}
}

func checkFixtureConnections(files fs.FS) error {
	constructors := map[string]struct {
		name    string
		methods []string
	}{
		"github.com/deos/control-plane/internal/db": {"db", []string{"Open"}},
		"github.com/jackc/pgx/v5":                   {"pgx", []string{"Connect", "ConnectConfig"}},
		"github.com/jackc/pgx/v5/pgxpool":           {"pgxpool", []string{"New", "NewWithConfig"}},
	}
	positions := token.NewFileSet()
	return fs.WalkDir(files, ".", func(filename string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if entry.IsDir() || !strings.HasSuffix(filename, "_test.go") {
			return nil
		}
		src, err := fs.ReadFile(files, filename)
		if err != nil {
			return err
		}
		file, err := parser.ParseFile(positions, filename, src, 0)
		if err != nil {
			return err
		}
		imports := make(map[string][]string)
		for _, imp := range file.Imports {
			path, _ := strconv.Unquote(imp.Path.Value)
			constructor, ok := constructors[path]
			if !ok {
				continue
			}
			if imp.Name != nil {
				constructor.name = imp.Name.Name
			}
			if constructor.name == "." {
				return fmt.Errorf("%s: use testdb.Open or testdb.Owner for PostgreSQL fixtures", positions.Position(imp.Pos()))
			}
			imports[constructor.name] = constructor.methods
		}

		var unguarded token.Pos
		ast.Inspect(file, func(node ast.Node) bool {
			if unguarded.IsValid() {
				return false
			}
			switch node := node.(type) {
			case *ast.BasicLit:
				if node.Kind == token.STRING {
					value, _ := strconv.Unquote(node.Value)
					if value == OwnerURLEnv || value == AppURLEnv || value == ProofEnv {
						unguarded = node.Pos()
					}
				}
			case *ast.SelectorExpr:
				if pkg, ok := node.X.(*ast.Ident); ok && slices.Contains(imports[pkg.Name], node.Sel.Name) {
					unguarded = node.Pos()
				}
			}
			return true
		})
		if unguarded.IsValid() {
			return fmt.Errorf("%s: use testdb.Open or testdb.Owner for PostgreSQL fixtures", positions.Position(unguarded))
		}
		return nil
	})
}
