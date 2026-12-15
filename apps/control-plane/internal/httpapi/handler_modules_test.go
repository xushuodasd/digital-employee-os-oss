package httpapi

import (
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"reflect"
	"strings"
	"testing"
)

// 处理器按模块拆分后的冻结清单。根类型只保留跨模块的中间件与公共辅助方法，
// 业务接口必须声明在对应模块类型上；新增接口时同步更新这里，避免方法重新堆回
// Handlers。Ping 之外的总量应保持在 361（359 个业务方法 + initModules + workspaceRuntimeConfigured）。
func TestHandlerMethodsStayInModules(t *testing.T) {
	want := map[string]int{
		"Handlers":           16,
		"authHandlers":       29,
		"appHandlers":        57,
		"workspaceHandlers":  67,
		"desktopHandlers":    116,
		"governanceHandlers": 44,
		"employeeHandlers":   18,
		"billingHandlers":    14,
	}

	fset := token.NewFileSet()
	pkgs, err := parser.ParseDir(fset, ".", func(info fs.FileInfo) bool {
		return !strings.HasSuffix(info.Name(), "_test.go")
	}, 0)
	if err != nil {
		t.Fatalf("parse httpapi package: %v", err)
	}
	got := map[string]int{}
	for _, pkg := range pkgs {
		for _, file := range pkg.Files {
			for _, decl := range file.Decls {
				fn, ok := decl.(*ast.FuncDecl)
				if !ok || fn.Recv == nil || len(fn.Recv.List) != 1 {
					continue
				}
				star, ok := fn.Recv.List[0].Type.(*ast.StarExpr)
				if !ok {
					continue
				}
				ident, ok := star.X.(*ast.Ident)
				if !ok {
					continue
				}
				name := ident.Name
				if name == "Handlers" || strings.HasSuffix(name, "Handlers") {
					got[name]++
				}
			}
		}
	}
	for name, count := range want {
		if got[name] != count {
			t.Errorf("%s declares %d handler methods, want %d", name, got[name], count)
		}
	}
	for name, count := range got {
		if _, ok := want[name]; !ok {
			t.Errorf("unknown handler module %s declares %d methods; add it to modules.go and this list", name, count)
		}
	}

	// 每个模块类型都必须作为匿名字段嵌入根类型，才能保持 h.method 调用点不变。
	root := reflect.TypeOf(Handlers{})
	embedded := map[string]bool{}
	for i := 0; i < root.NumField(); i++ {
		field := root.Field(i)
		if field.Anonymous && field.Type.Kind() == reflect.Pointer {
			embedded[field.Type.Elem().Name()] = true
		}
	}
	for name := range want {
		if name != "Handlers" && !embedded[name] {
			t.Errorf("%s is not embedded in Handlers", name)
		}
	}
}
