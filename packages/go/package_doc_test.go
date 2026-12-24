package erpc

import (
	"go/parser"
	"go/token"
	"path/filepath"
	"strings"
	"testing"
)

// go doc shows the comment right before the package clause of each file.
func TestTheDescriptionOfAPackageIsForItsUsers(t *testing.T) {
	for _, directory := range []string{".", "swqos", "suirpcv2"} {
		names, err := filepath.Glob(filepath.Join(directory, "*.go"))
		if err != nil || len(names) == 0 {
			t.Fatalf("%s has %d files, %v", directory, len(names), err)
		}
		descriptions := 0
		for _, name := range names {
			file, err := parser.ParseFile(token.NewFileSet(), name, nil, parser.PackageClauseOnly|parser.ParseComments)
			if err != nil {
				t.Fatal(err)
			}
			if file.Doc == nil {
				continue
			}
			descriptions++
			if text := file.Doc.Text(); !strings.HasPrefix(text, "Package "+file.Name.Name+" ") {
				t.Errorf("%s adds this to the description of its package: %s", name, text)
			}
		}
		if descriptions != 1 {
			t.Errorf("%d files describe the package of %s", descriptions, directory)
		}
	}
}
