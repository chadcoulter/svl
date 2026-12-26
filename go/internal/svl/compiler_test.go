package svl

import (
	"strings"
	"testing"
)

func TestCompileMainDeterministic(t *testing.T) {
	src := "module det { func main() type int { let a: int = 1 let b: int = 2 let c: int = 3 return a + b + c } }"
	first, _, err := CompileMain(src)
	if err != nil {
		t.Fatalf("CompileMain: %v", err)
	}
	if !strings.Contains(first, "(local $a i32)") || !strings.Contains(first, "(local $b i32)") || !strings.Contains(first, "(local $c i32)") {
		t.Fatalf("expected locals a/b/c in WAT:\n%s", first)
	}
	for i := 0; i < 5; i++ {
		next, _, err := CompileMain(src)
		if err != nil {
			t.Fatalf("CompileMain run %d: %v", i, err)
		}
		if next != first {
			t.Fatalf("WAT changed on run %d:\n--- first ---\n%s\n--- next ---\n%s", i, first, next)
		}
	}
}
