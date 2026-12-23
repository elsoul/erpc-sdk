//go:build ignore

// Prints the public API surface of the Go module, one item per line.
// Run it from the repository root: go run scripts/public-api/go.go
package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"go/ast"
	"go/importer"
	"go/parser"
	"go/token"
	"go/types"
	"io"
	"maps"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
)

const moduleDirectory = "packages/go"

var (
	// A scheduled job rewrites the output of these generators, so what they list
	// is data. The types and functions in the same files are still surface.
	catalogHeader = regexp.MustCompile(`registry/generate-(token-catalog|dex-catalog|token-rankings)\.mjs`)
	// catalogEntry matches the constant of one entry, such as TokenBaseUSDC.
	catalogEntry = regexp.MustCompile(`^(Token|Dex|Pool)[A-Z][a-z]+[A-Z0-9_]+$`)
)

func main() {
	lines, err := moduleSurface()
	if err == nil {
		_, err = os.Stdout.WriteString(strings.Join(lines, "\n") + "\n")
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, "public-api/go:", err)
		os.Exit(1)
	}
}

type listedPackage struct {
	ImportPath, Name, Dir, Export string
	GoFiles                       []string
	DepOnly                       bool
}

// listPackages fixes the platform, so the machine does not decide which files count.
func listPackages() ([]listedPackage, error) {
	command := exec.Command("go", "list", "-deps", "-export",
		"-json=ImportPath,Name,Dir,Export,GoFiles,DepOnly", "./...")
	command.Dir = moduleDirectory
	command.Env = append(os.Environ(), "GOOS=linux", "GOARCH=amd64", "CGO_ENABLED=0", "GOWORK=off", "GOFLAGS=")
	command.Stderr = os.Stderr
	output, err := command.Output()
	if err != nil {
		return nil, fmt.Errorf("go list failed in %s: %w", moduleDirectory, err)
	}
	var listed []listedPackage
	for decoder := json.NewDecoder(bytes.NewReader(output)); decoder.More(); {
		var p listedPackage
		if err := decoder.Decode(&p); err != nil {
			return nil, fmt.Errorf("go list printed unreadable JSON: %w", err)
		}
		listed = append(listed, p)
	}
	return listed, nil
}

type surface struct {
	fset    *token.FileSet
	info    types.Info
	lines   map[string]bool
	own     map[string]bool // import paths of this module
	catalog map[string]bool // files that list catalog data
	// public maps a type without a public name of its own to its exported alias.
	public map[string]string
	// unnamed holds the types of this module that a user can reach but not name.
	unnamed map[string]bool
}

func moduleSurface() ([]string, error) {
	listed, err := listPackages()
	if err != nil {
		return nil, err
	}
	s := &surface{
		fset: token.NewFileSet(), info: types.Info{Types: map[ast.Expr]types.TypeAndValue{}},
		lines: map[string]bool{}, own: map[string]bool{}, catalog: map[string]bool{},
		public: map[string]string{}, unnamed: map[string]bool{},
	}
	exports := map[string]string{}
	for _, p := range listed {
		exports[p.ImportPath] = p.Export
		s.own[p.ImportPath] = !p.DepOnly
	}
	config := types.Config{
		Sizes: types.SizesFor("gc", "amd64"),
		Importer: importer.ForCompiler(s.fset, "gc", func(path string) (io.ReadCloser, error) {
			return os.Open(exports[path])
		}),
	}
	var checked []*types.Package
	for _, p := range listed {
		if p.DepOnly || p.Name == "main" || len(p.GoFiles) == 0 || isInternal(p.ImportPath) {
			continue
		}
		files, err := s.parse(p)
		if err != nil {
			return nil, err
		}
		c, err := config.Check(p.ImportPath, s.fset, files, &s.info)
		if err != nil {
			return nil, fmt.Errorf("cannot type-check %s: %w", p.ImportPath, err)
		}
		s.addInitialValues()
		s.findPublicNames(c)
		checked = append(checked, c)
	}
	for _, c := range checked {
		s.addPackage(c)
	}
	return slices.Sorted(maps.Keys(s.lines)), nil
}

func (s *surface) parse(p listedPackage) ([]*ast.File, error) {
	var files []*ast.File
	for _, name := range p.GoFiles {
		path := filepath.Join(p.Dir, name)
		file, err := parser.ParseFile(s.fset, path, nil, parser.ParseComments|parser.SkipObjectResolution)
		if err != nil {
			return nil, err
		}
		s.catalog[path] = len(file.Comments) > 0 && catalogHeader.MatchString(file.Comments[0].Text())
		files = append(files, file)
	}
	return files, nil
}

func (s *surface) inCatalog(object types.Object) bool {
	return s.catalog[s.fset.Position(object.Pos()).Filename]
}

func (s *surface) add(format string, arguments ...any) {
	s.lines[fmt.Sprintf(format, arguments...)] = true
}

func isInternal(path string) bool { return strings.Contains("/"+path+"/", "/internal/") }

func typeKey(object *types.TypeName) string { return object.Pkg().Path() + "." + object.Name() }

func isNameable(object *types.TypeName) bool {
	return object.Exported() && !isInternal(object.Pkg().Path())
}

// findPublicNames lets a type move behind an exported alias without changing the record.
func (s *surface) findPublicNames(c *types.Package) {
	for _, name := range c.Scope().Names() {
		alias, ok := c.Scope().Lookup(name).(*types.TypeName)
		if !ok || !alias.Exported() || !alias.IsAlias() {
			continue
		}
		named, ok := types.Unalias(alias.Type()).(*types.Named)
		if !ok || named.TypeArgs().Len() > 0 || named.Obj().Pkg() == nil || isNameable(named.Obj()) {
			continue
		}
		if key := typeKey(named.Obj()); s.public[key] == "" || name == named.Obj().Name() {
			s.public[key] = c.Name() + "." + name
		}
	}
}

func (s *surface) addPackage(c *types.Package) {
	s.add("%s package %q", c.Name(), c.Path())
	for _, name := range c.Scope().Names() {
		object := c.Scope().Lookup(name)
		if !object.Exported() {
			continue
		}
		path, text, catalog := c.Name()+"."+name, s.text(object.Type()), s.inCatalog(object)
		switch object := object.(type) {
		case *types.Const:
			_, enumerated := types.Unalias(object.Type()).(*types.Named)
			if entry := catalogEntry.FindStringSubmatch(name); !catalog || enumerated {
				s.add("%s const %s = %s", path, text, object.Val().ExactString())
			} else if entry != nil {
				s.add("%s.%s<ENTRY> const %s", c.Name(), entry[1], text)
			} else {
				s.add("%s const %s", path, text)
			}
		case *types.Var:
			s.add("%s var %s", path, text)
		case *types.Func:
			s.add("%s func%s%s", path, s.typeParameters(object.Signature().TypeParams()), s.signature(object.Signature()))
		case *types.TypeName:
			if alias, ok := object.Type().(*types.Alias); ok && text != path {
				s.add("%s alias%s = %s", path, s.typeParameters(alias.TypeParams()), text)
			} else {
				s.addType(path, types.Unalias(object.Type()).(*types.Named), catalog)
			}
		}
	}
}

// addInitialValues prints the constants that the variables of the package checked
// last start with, alone or in a list.
func (s *surface) addInitialValues() {
	for _, initializer := range s.info.InitOrder {
		variable, expressions, verb := initializer.Lhs[0], []ast.Expr{initializer.Rhs}, "starts as"
		if list, ok := initializer.Rhs.(*ast.CompositeLit); ok {
			expressions, verb = list.Elts, "contains"
		}
		for _, expression := range expressions {
			value := s.info.Types[expression].Value
			if value != nil && variable.Exported() && !s.inCatalog(variable) {
				s.add("%s.%s %s %s", variable.Pkg().Name(), variable.Name(), verb, value.ExactString())
			}
		}
	}
}

func (s *surface) addType(path string, named *types.Named, catalog bool) {
	head := path + " type" + s.typeParameters(named.TypeParams())
	if structure, ok := named.Underlying().(*types.Struct); !ok {
		s.add("%s %s", head, s.text(named.Underlying()))
	} else if catalog && strings.HasSuffix(path, "Aliases") {
		s.add("%s struct, one field per catalog entry", head)
		for field := range structure.Fields() {
			s.add("%s.<ENTRY> field %s", path, s.text(field.Type()))
		}
	} else {
		s.add("%s struct, %s", head, structSummary(named, structure))
		s.addFields(path, named, structure, "", 1)
	}
	ofValue := types.NewMethodSet(named)
	for selection := range types.NewMethodSet(types.NewPointer(named)).Methods() {
		method, holders := selection.Obj(), "*T"
		if ofValue.Lookup(method.Pkg(), method.Name()) != nil {
			holders = "T and *T"
		}
		if method.Exported() {
			s.add("%s.%s method%s on %s", path, method.Name(), s.signature(selection.Type().(*types.Signature)), holders)
		}
	}
}

// structSummary lists the fields in order only when a user can write a literal
// without field names, because the order means nothing otherwise.
func structSummary(named *types.Named, structure *types.Struct) string {
	summary := map[bool]string{true: "comparable, ", false: "not comparable, "}[types.Comparable(named)]
	var order []string
	for field := range structure.Fields() {
		if !field.Exported() {
			return summary + "has unexported fields"
		}
		order = append(order, field.Name())
	}
	return summary + "only exported fields {" + strings.Join(order, ", ") + "}"
}

// addFields also follows embedded structs. Their tags count, because they decide
// where an encoder puts the promoted fields.
func (s *surface) addFields(path string, named *types.Named, structure *types.Struct, tags string, depth int) {
	for i := range structure.NumFields() {
		field, text := structure.Field(i), tags
		if tag := structure.Tag(i); tag != "" {
			text += fmt.Sprintf(" %#q", tag)
		}
		selected, index, _ := types.LookupFieldOrMethod(named, true, field.Pkg(), field.Name())
		if field.Exported() && selected == field && len(index) == depth {
			line := path + "." + field.Name() + " field " + s.text(field.Type()) + text
			if field.Embedded() {
				line += ", embedded"
			}
			if depth > 1 {
				// A literal of the outer struct cannot set a promoted field.
				line += ", promoted"
			}
			s.add("%s", line)
		}
		inner := field.Type()
		if pointer, ok := inner.Underlying().(*types.Pointer); ok {
			inner = pointer.Elem()
		}
		// The limit ends the walk of a struct that embeds a pointer to itself.
		if embedded, ok := inner.Underlying().(*types.Struct); ok && field.Embedded() && depth < 8 {
			s.addFields(path, named, embedded, text, depth+1)
		}
	}
}

func (s *surface) typeName(object *types.TypeName) string {
	if object.Pkg() == nil {
		return object.Name()
	}
	if name := s.public[typeKey(object)]; name != "" {
		return name
	}
	if isNameable(object) {
		return object.Pkg().Name() + "." + object.Name()
	}
	if key := typeKey(object); s.own[object.Pkg().Path()] && !s.unnamed[key] {
		s.unnamed[key] = true
		s.addType("~"+object.Name(), object.Type().(*types.Named), false)
	}
	return "~" + object.Name()
}

// text prints a type without the names of parameters and type parameters and
// without aliases: no program can tell those apart.
func (s *surface) text(t types.Type) string {
	switch t := types.Unalias(t).(type) {
	case *types.Basic:
		return types.Typ[t.Kind()].String()
	case *types.Pointer:
		return "*" + s.text(t.Elem())
	case *types.Slice:
		return "[]" + s.text(t.Elem())
	case *types.Array:
		return fmt.Sprintf("[%d]%s", t.Len(), s.text(t.Elem()))
	case *types.Map:
		return "map[" + s.text(t.Key()) + "]" + s.text(t.Elem())
	case *types.Chan:
		return [...]string{"chan ", "chan<- ", "<-chan "}[t.Dir()] + "(" + s.text(t.Elem()) + ")"
	case *types.Signature:
		return "func" + s.signature(t)
	case *types.TypeParam:
		return fmt.Sprintf("T%d", t.Index()+1)
	case *types.Named:
		var arguments []string
		for argument := range t.TypeArgs().Types() {
			arguments = append(arguments, s.text(argument))
		}
		return s.typeName(t.Obj()) + bracketed(arguments)
	case *types.Interface:
		if t.Empty() {
			return "any"
		}
		return "interface{" + strings.Join(s.interfaceParts(t), "; ") + "}"
	default: // an unnamed struct, or a union in a constraint
		return types.TypeString(t, (*types.Package).Name)
	}
}

// interfaceParts ends with what limits who can implement the interface.
func (s *surface) interfaceParts(t *types.Interface) []string {
	var parts, limits []string
	for method := range t.Methods() {
		if method.Exported() {
			parts = append(parts, method.Name()+s.signature(method.Signature()))
		} else {
			limits = []string{"unexported methods"}
		}
	}
	for embedded := range t.EmbeddedTypes() {
		if inner, ok := embedded.Underlying().(*types.Interface); !ok || !inner.IsMethodSet() {
			limits = append(limits, s.text(embedded))
		}
	}
	return append(parts, limits...)
}

func (s *surface) typeParameters(list *types.TypeParamList) string {
	var parameters []string
	for parameter := range list.TypeParams() {
		parameters = append(parameters, s.text(parameter)+" "+s.text(parameter.Constraint()))
	}
	return bracketed(parameters)
}

func bracketed(list []string) string {
	if len(list) == 0 {
		return ""
	}
	return "[" + strings.Join(list, ", ") + "]"
}

func (s *surface) signature(t *types.Signature) string {
	var parameters, results []string
	for parameter := range t.Params().Variables() {
		parameters = append(parameters, s.text(parameter.Type()))
	}
	if last := len(parameters) - 1; t.Variadic() {
		parameters[last] = "..." + strings.TrimPrefix(parameters[last], "[]")
	}
	for result := range t.Results().Variables() {
		results = append(results, s.text(result.Type()))
	}
	text := strings.Join(results, ", ")
	if len(results) > 1 {
		text = "(" + text + ")"
	}
	return strings.TrimSpace("(" + strings.Join(parameters, ", ") + ") " + text)
}
