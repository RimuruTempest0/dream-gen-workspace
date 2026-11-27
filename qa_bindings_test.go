package main

import (
	"go/ast"
	"go/parser"
	"go/token"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

type appMethodSig struct {
	params   int
	variadic bool
}

func collectAppMethods(t *testing.T, files []string) map[string]appMethodSig {
	t.Helper()
	fset := token.NewFileSet()
	out := map[string]appMethodSig{}
	for _, path := range files {
		f, e := parser.ParseFile(fset, path, nil, 0)
		if e != nil {
			t.Fatalf("parse %s: %v", path, e)
		}
		for _, decl := range f.Decls {
			fn, ok := decl.(*ast.FuncDecl)
			if !ok || fn.Recv == nil || len(fn.Recv.List) == 0 || !fn.Name.IsExported() {
				continue
			}
			recv := fn.Recv.List[0].Type
			if star, ok := recv.(*ast.StarExpr); ok {
				recv = star.X
			}
			ident, ok := recv.(*ast.Ident)
			if !ok || ident.Name != "App" {
				continue
			}
			params, variadic := 0, false
			if fn.Type.Params != nil {
				for _, field := range fn.Type.Params.List {
					n := len(field.Names)
					if n == 0 {
						n = 1
					}
					params += n
					if _, ok := field.Type.(*ast.Ellipsis); ok {
						variadic = true
					}
				}
			}
			out[fn.Name.Name] = appMethodSig{params: params, variadic: variadic}
		}
	}
	return out
}

type tsBindingCall struct {
	line   int
	method string
	args   int
}

// scanTSBindingCalls finds calls like `fn("Method", ...)` or `fn<T>("Method", ...)`
// in Playwright specs, skipping helper declarations and non-literal method names.
func scanTSBindingCalls(src string, fnName string) []tsBindingCall {
	var calls []tsBindingCall
	n := len(src)
	line := 1

	skipSpaces := func(i int) int {
		for i < n && (src[i] == ' ' || src[i] == '\t' || src[i] == '\r' || src[i] == '\n') {
			if src[i] == '\n' {
				line++
			}
			i++
		}
		return i
	}

	skipString := func(i int, quote byte) int {
		i++ // opening quote
		for i < n {
			c := src[i]
			if c == '\n' {
				line++
			}
			if c == '\\' {
				i += 2
				continue
			}
			if c == quote {
				return i + 1
			}
			i++
		}
		return n
	}

	skipTemplate := func(i int) int {
		i++ // opening `
		for i < n {
			c := src[i]
			if c == '\n' {
				line++
			}
			if c == '\\' {
				i += 2
				continue
			}
			if c == '`' {
				return i + 1
			}
			i++
		}
		return n
	}

	skipLineComment := func(i int) int {
		for i < n && src[i] != '\n' {
			i++
		}
		return i
	}

	skipBlockComment := func(i int) int {
		i += 2
		for i+1 < n {
			if src[i] == '\n' {
				line++
			}
			if src[i] == '*' && src[i+1] == '/' {
				return i + 2
			}
			i++
		}
		return n
	}

	isIdentChar := func(b byte) bool {
		return (b >= 'a' && b <= 'z') || (b >= 'A' && b <= 'Z') || (b >= '0' && b <= '9') || b == '_' || b == '$'
	}

	// Skip balanced `<...>` generic type args if immediately followed by `(`.
	skipGenerics := func(i int) int {
		if i >= n || src[i] != '<' {
			return i
		}
		saveLine := line
		depth := 0
		j := i
		for j < n {
			c := src[j]
			switch {
			case c == '\n':
				line++
				j++
			case c == '"' || c == '\'' || c == '`':
				if c == '`' {
					j = skipTemplate(j)
				} else {
					j = skipString(j, c)
				}
			case c == '<':
				depth++
				j++
			case c == '>':
				depth--
				j++
				if depth == 0 {
					j = skipSpaces(j)
					if j < n && src[j] == '(' {
						return j
					}
					line = saveLine
					return i
				}
			default:
				j++
			}
		}
		line = saveLine
		return i
	}

	for i := 0; i < n; {
		c := src[i]
		switch {
		case c == '\n':
			line++
			i++
		case c == '/' && i+1 < n && src[i+1] == '/':
			i = skipLineComment(i)
		case c == '/' && i+1 < n && src[i+1] == '*':
			i = skipBlockComment(i)
		case c == '"' || c == '\'':
			i = skipString(i, c)
		case c == '`':
			i = skipTemplate(i)
		case i+len(fnName) <= n && src[i:i+len(fnName)] == fnName:
			if i > 0 && (isIdentChar(src[i-1]) || src[i-1] == '.') {
				i++
				continue
			}
			j := i + len(fnName)
			if j < n && isIdentChar(src[j]) {
				i++
				continue
			}
			// Skip `function go(...)` declaration.
			prev := strings.TrimSpace(src[max(0, i-16):i])
			if strings.HasSuffix(prev, "function") {
				i = j
				continue
			}
			callLine := line
			j = skipSpaces(j)
			j = skipGenerics(j)
			j = skipSpaces(j)
			if j >= n || src[j] != '(' {
				i++
				continue
			}
			j++ // inside `(`
			j = skipSpaces(j)
			if j >= n || (src[j] != '"' && src[j] != '\'') {
				i = j
				continue
			}
			quote := src[j]
			start := j + 1
			end := skipString(j, quote)
			method := src[start : end-1]
			j = skipSpaces(end)
			argCount := 0
			depthParen, depthBrace, depthBracket := 1, 0, 0
			if j < n && src[j] == ',' {
				j++
				argCount = 1
				hasToken := false
				for j < n && depthParen > 0 {
					ch := src[j]
					switch {
					case ch == '\n':
						line++
						j++
					case ch == '/' && j+1 < n && src[j+1] == '/':
						j = skipLineComment(j)
					case ch == '/' && j+1 < n && src[j+1] == '*':
						j = skipBlockComment(j)
					case ch == '"' || ch == '\'':
						hasToken = true
						j = skipString(j, ch)
					case ch == '`':
						hasToken = true
						j = skipTemplate(j)
					case ch == '(':
						hasToken = true
						depthParen++
						j++
					case ch == ')':
						depthParen--
						j++
					case ch == '{':
						hasToken = true
						depthBrace++
						j++
					case ch == '}':
						depthBrace--
						j++
					case ch == '[':
						hasToken = true
						depthBracket++
						j++
					case ch == ']':
						depthBracket--
						j++
					case ch == ',' && depthParen == 1 && depthBrace == 0 && depthBracket == 0:
						argCount++
						hasToken = false
						j++
					case ch == ' ' || ch == '\t' || ch == '\r':
						j++
					default:
						hasToken = true
						j++
					}
				}
				if !hasToken {
					// Trailing comma before `)`.
					argCount--
				}
			} else if j < n && src[j] == ')' {
				j++
			}
			calls = append(calls, tsBindingCall{line: callLine, method: method, args: argCount})
			i = j
		default:
			i++
		}
	}
	return calls
}

func checkSpecsAgainstMethods(t *testing.T, specsGlob, helperName string, methods map[string]appMethodSig) {
	t.Helper()
	files, e := filepath.Glob(specsGlob)
	if e != nil {
		t.Fatal(e)
	}
	if len(files) == 0 {
		t.Fatalf("no spec files matched %s", specsGlob)
	}
	for _, f := range files {
		raw, e := os.ReadFile(f)
		if e != nil {
			t.Fatal(e)
		}
		for _, c := range scanTSBindingCalls(string(raw), helperName) {
			sig, ok := methods[c.method]
			if !ok {
				t.Errorf("%s:%d calls unknown App method %q", filepath.ToSlash(f), c.line, c.method)
				continue
			}
			if sig.variadic {
				if c.args < sig.params-1 {
					t.Errorf("%s:%d calls %s with %d args, want at least %d", filepath.ToSlash(f), c.line, c.method, c.args, sig.params-1)
				}
			} else if c.args != sig.params {
				t.Errorf("%s:%d calls %s with %d args, want %d", filepath.ToSlash(f), c.line, c.method, c.args, sig.params)
			}
		}
	}
}

func TestPlaywrightQACallsMatchAppBindings(t *testing.T) {
	appFiles, e := filepath.Glob("app*.go")
	if e != nil {
		t.Fatal(e)
	}
	mainMethods := collectAppMethods(t, appFiles)
	checkSpecsAgainstMethods(t, filepath.Join("frontend", "tests", "*.spec.ts"), "go", mainMethods)

	adminMethods := collectAppMethods(t, []string{filepath.Join("cmd", "admin", "main.go")})
	checkSpecsAgainstMethods(t, filepath.Join("frontend", "tests-admin", "*.spec.ts"), "app", adminMethods)
}
